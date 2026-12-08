"""Queue independent user turns without submitting them to KT's live inbox early."""

import asyncio
import json
from contextlib import asynccontextmanager
from dataclasses import dataclass
from uuid import UUID, uuid4
from weakref import WeakKeyDictionary

from fastapi import APIRouter, Depends, HTTPException, Request
from kohakuterrarium.api.deps import get_service
from kohakuterrarium.core.events import create_user_input_event
from kohakuterrarium.llm.message import content_parts_to_dicts, normalize_content_parts
from kohakuterrarium.modules.output.base import BaseOutputModule
from kohakuterrarium.modules.user_command.base import parse_slash_command
from kohakuterrarium.skills import build_user_skill_turn
from kohakuterrarium.studio._runtime import as_engine
from pydantic import BaseModel

from workbench.configuration import creature_for, waiting_prompts


router = APIRouter(prefix="/sessions/{graph_id}/creatures/{creature_id}/message-queue")
MAX_MESSAGE_BYTES = 15 * 1024 * 1024
CHECK_INTERVAL = 0.1
Content = str | list[dict]


class Submission(BaseModel):
    id: UUID
    content: Content


class Edit(BaseModel):
    text: str


def normalize_message(content: Content) -> Content:
    if isinstance(content, str):
        content = content.strip()
    else:
        for part in content:
            if part.get("type") == "text" and isinstance(part.get("text"), str):
                continue
            image = part.get("image_url")
            url = image.get("url") if isinstance(image, dict) else None
            if (
                part.get("type") != "image_url"
                or not isinstance(url, str)
                or not url.startswith(("data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64,"))
                or not isinstance(part.get("meta", {}), dict)
            ):
                raise HTTPException(422, "Use text or attached PNG, JPEG, or WebP images")
        content = content_parts_to_dicts(normalize_content_parts(content) or [])
        content = [part for part in content if part["type"] != "text" or part["text"].strip()]
    if not content:
        raise HTTPException(422, "Enter a message or attach an image")
    if len(json.dumps(content, ensure_ascii=False, separators=(",", ":")).encode()) > MAX_MESSAGE_BYTES:
        raise HTTPException(413, "This message is too large to send")
    return content


@dataclass
class QueuedMessage:
    id: str
    content: Content
    status: str = "queued"
    error: str = ""

    @property
    def images(self):
        return [] if isinstance(self.content, str) else [
            part for part in self.content if part["type"] == "image_url"
        ]

    def summary(self):
        text = self.content if isinstance(self.content, str) else "\n".join(
            part["text"] for part in self.content if part["type"] == "text"
        )
        return {
            "id": self.id, "text": text, "image_count": len(self.images),
            "status": self.status, "error": self.error,
        }


class DeliveryOutput(BaseOutputModule):
    def __init__(self, queue, message):
        super().__init__()
        self.queue = queue
        self.message = message

    async def write(self, content):
        pass

    async def emit(self, event):
        if event.type == "user_input" and event.payload.get("pending_id") == self.message.id:
            self.queue.remove(self.message.id)

    def on_activity_with_metadata(self, activity_type, detail, metadata):
        if activity_type == "user_input_injected" and metadata.get("pending_id") == self.message.id:
            self.queue.remove(self.message.id)


def active_turn(agent):
    completion = getattr(agent, "_turn_completion", None)
    return completion if completion is not None and not completion.done() else None


def foldable_turn(agent):
    """Whether KT would fold a steer into the turn that is running now.

    A turn that takes no folded input, such as startup, leaves an injected event for
    a turn of its own, so a steer sent into it would miss the turn it was meant for.
    """
    lock = getattr(agent, "_processing_lock", None)
    return lock is not None and lock.locked() and getattr(agent, "_active_turn_stackable", True)


def expand_skill(agent, content):
    # Slash commands have their own HTTP endpoint. Treat queued edits as input,
    # while still expanding a user-invocable skill the composer sent here.
    if isinstance(content, str) and content.startswith("/"):
        name, args = parse_slash_command(content)
        skill = agent.skills.get(name) if agent.skills is not None else None
        if skill and skill.enabled and not skill.invocation_blocked:
            return build_user_skill_turn(skill, args)
    return content


class CreatureQueue:
    def __init__(self):
        self.instance = uuid4().hex
        self.revision = 0
        self.messages: dict[str, QueuedMessage] = {}
        self.submitted: set[str] = set()
        self.worker: asyncio.Task | None = None
        self.steers: set[asyncio.Task] = set()

    def snapshot(self):
        return {
            "instance": self.instance,
            "revision": self.revision,
            "messages": [message.summary() for message in self.messages.values()],
        }

    def remove(self, message_id):
        if self.messages.pop(message_id, None) is not None:
            self.revision += 1

    def update(self, message, status, error=""):
        message.status = status
        message.error = error
        self.revision += 1

    def editable(self, message_id):
        message = self.messages.get(str(message_id))
        if message is None or message.status == "sending":
            raise HTTPException(409, "This message is no longer waiting in the queue")
        return message

    def kick(self, engine, creature, *, wake=False):
        if self.messages and (self.worker is None or self.worker.done()):
            self.worker = asyncio.create_task(self.drain(engine, creature, wake))

    async def drain(self, engine, creature, wake):
        agent = creature.agent
        if wake and not creature.is_running:
            try:
                await engine.wake(creature)
            except Exception as error:
                head = next(iter(self.messages.values()), None)
                if head is not None:
                    self.update(head, "failed", str(error) or "Could not start the Creature")
                return
        while self.messages:
            head = next(iter(self.messages.values()))
            if head.status == "failed":
                return
            try:
                live = engine.get_creature(creature.creature_id) is creature
            except KeyError:
                live = False
            if not live:
                return
            # Stopping a Creature leaves it paused, so the stop is noticed before the pause:
            # a worker that waited on the pause would outlive the Creature and hold the queue.
            if not creature.is_running:
                self.update(head, "failed", "The Creature stopped before this message was sent")
                return
            if agent.paused or head.status == "sending":
                await asyncio.sleep(CHECK_INTERVAL)
                continue
            if agent.is_processing:
                await asyncio.sleep(CHECK_INTERVAL)
                continue
            self.update(head, "sending")
            await self.deliver(creature, head)

    def steer(self, creature, message):
        agent = creature.agent
        turn = active_turn(agent)
        if not creature.is_running or agent.paused or turn is None or waiting_prompts(agent):
            raise HTTPException(409, "The Creature is no longer ready to steer. The message is still queued.")
        if not foldable_turn(agent):
            raise HTTPException(409, "The current turn cannot take a steer. The message is still queued.")
        self.update(message, "sending")
        task = asyncio.create_task(self.deliver(creature, message, turn=turn))
        self.steers.add(task)
        task.add_done_callback(self.steers.discard)

    async def deliver(self, creature, message, *, turn=None):
        agent = creature.agent
        if turn is not None and turn is not active_turn(agent):
            self.update(message, "queued")
            return
        output = DeliveryOutput(self, message)
        agent.output_router.add_secondary(output)
        try:
            content = expand_skill(agent, message.content)
            event = create_user_input_event(
                content, source="web", pending_id=message.id, request_id=message.id,
            )
            if turn is not None:
                await agent.inject_event(event)
                # A fold is acknowledged when KT consumes it, after inject_event returns.
                while message.id in self.messages and agent.is_processing and creature.is_running:
                    await asyncio.sleep(CHECK_INTERVAL)
                error = event.context.get("settlement_error")
            else:
                result = await agent.run_event(event)
                error = result.error
        except Exception as exc:
            error = str(exc)
        finally:
            agent.output_router.remove_secondary(output)
        if message.id in self.messages:
            self.update(message, "failed", error or "The Creature did not receive this message")

    async def close(self):
        tasks = {task for task in (self.worker, *self.steers) if task is not None and not task.done()}
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


def install_lifespan(app):
    kt_lifespan = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(app):
        queues = WeakKeyDictionary()
        app.state.message_queues = queues
        async with kt_lifespan(app) as state:
            try:
                yield state
            finally:
                await asyncio.gather(*(queue.close() for queue in list(queues.values())))

    app.router.lifespan_context = lifespan


async def queue_target(graph_id: str, creature_id: str, service=Depends(get_service)):
    return as_engine(service), creature_for(service, graph_id, creature_id)


def get_queue(request, creature):
    queues = request.app.state.message_queues
    queue = queues.get(creature.agent)
    if queue is None:
        queue = queues[creature.agent] = CreatureQueue()
    return queue


@router.get("")
async def list_messages(request: Request, target=Depends(queue_target)):
    return get_queue(request, target[1]).snapshot()


@router.post("", status_code=202)
async def submit_message(request: Request, req: Submission, target=Depends(queue_target)):
    engine, creature = target
    queue = get_queue(request, creature)
    message_id = str(req.id)
    if message_id not in queue.submitted:
        queue.messages[message_id] = QueuedMessage(message_id, normalize_message(req.content))
        queue.submitted.add(message_id)
        queue.revision += 1
        queue.kick(engine, creature, wake=True)
    return queue.snapshot()


@router.patch("/{message_id}")
async def edit_message(request: Request, message_id: UUID, req: Edit, target=Depends(queue_target)):
    engine, creature = target
    queue = get_queue(request, creature)
    message = queue.editable(message_id)
    if message.images:
        message.content = normalize_message([{"type": "text", "text": req.text.strip()}, *message.images])
    else:
        message.content = normalize_message(req.text)
    queue.update(message, "queued")
    queue.kick(engine, creature, wake=True)
    return queue.snapshot()


@router.delete("/{message_id}")
async def withdraw_message(request: Request, message_id: UUID, target=Depends(queue_target)):
    engine, creature = target
    queue = get_queue(request, creature)
    queue.remove(queue.editable(message_id).id)
    queue.kick(engine, creature)
    return queue.snapshot()


@router.post("/{message_id}/steer", status_code=202)
async def steer_message(request: Request, message_id: UUID, target=Depends(queue_target)):
    engine, creature = target
    queue = get_queue(request, creature)
    queue.steer(creature, queue.editable(message_id))
    queue.kick(engine, creature)
    return queue.snapshot()
