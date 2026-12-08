import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException

from workbench import message_queue
from workbench.message_queue import CreatureQueue, QueuedMessage


class StubOutputRouter:
    def __init__(self):
        self.secondary = []

    def add_secondary(self, output):
        self.secondary.append(output)

    def remove_secondary(self, output):
        self.secondary.remove(output)


class StubAgent:
    """The parts of a KT agent the queue reads, with no model or tools behind them."""

    def __init__(self):
        self.paused = False
        self.is_processing = False
        self.skills = None
        self.output_router = StubOutputRouter()
        self._turn_completion = None
        self._processing_lock = asyncio.Lock()
        self._active_turn_stackable = True

    async def run_event(self, event):
        # A real turn reports the input it consumed, which is what takes the message out of the queue.
        for output in list(self.output_router.secondary):
            output.on_activity_with_metadata("user_input_injected", "", {"pending_id": event.context.get("pending_id")})
        return SimpleNamespace(error=None)

    async def inject_event(self, event):
        return False


class StubCreature:
    def __init__(self):
        self.creature_id = "root_1"
        self.agent = StubAgent()
        self.is_running = True


class StubEngine:
    def __init__(self, creature):
        self.creature = creature
        self.wakes = 0

    def get_creature(self, creature_id):
        if creature_id != self.creature.creature_id:
            raise KeyError(creature_id)
        return self.creature

    async def wake(self, creature):
        self.wakes += 1
        creature.is_running = True
        creature.agent.paused = False
        return True


def queued(queue, text):
    message = QueuedMessage(str(uuid4()), text)
    queue.messages[message.id] = message
    return message


class DrainTest(unittest.IsolatedAsyncioTestCase):
    async def test_stopping_a_paused_creature_fails_the_head_and_a_later_submission_wakes_it(self):
        creature = StubCreature()
        creature.agent.paused = True
        engine = StubEngine(creature)
        queue = CreatureQueue()
        first = queued(queue, "First")
        with patch.object(message_queue, "CHECK_INTERVAL", 0.01):
            queue.kick(engine, creature, wake=True)
            await asyncio.sleep(0.05)
            self.assertFalse(queue.worker.done())
            self.assertEqual(first.status, "queued")

            # Stopping leaves the Creature paused, and the worker must not wait on that pause.
            creature.is_running = False
            await asyncio.sleep(0.05)
            self.assertTrue(queue.worker.done())
            self.assertEqual(first.status, "failed")
            self.assertEqual(first.error, "The Creature stopped before this message was sent")

            second = queued(queue, "Second")
            queue.kick(engine, creature, wake=True)
            await asyncio.sleep(0.05)
            self.assertEqual(engine.wakes, 1)
            self.assertTrue(creature.is_running)
            # The failed head still waits for the reader to retry or withdraw it, as after any failure.
            self.assertEqual(second.status, "queued")
        await queue.close()

    async def test_a_running_creature_still_receives_its_queue_in_order(self):
        creature = StubCreature()
        engine = StubEngine(creature)
        queue = CreatureQueue()
        first = queued(queue, "First")
        second = queued(queue, "Second")
        with patch.object(message_queue, "CHECK_INTERVAL", 0.01):
            queue.kick(engine, creature, wake=True)
            for _ in range(100):
                await asyncio.sleep(0.01)
                if not queue.messages:
                    break
        self.assertEqual(engine.wakes, 0)
        self.assertEqual([first.status, second.status], ["sending", "sending"])
        self.assertEqual(queue.messages, {})
        await queue.close()


class SteerTest(unittest.IsolatedAsyncioTestCase):
    async def test_steer_is_refused_while_the_running_turn_takes_no_folded_input(self):
        creature = StubCreature()
        agent = creature.agent
        agent._turn_completion = asyncio.get_running_loop().create_future()
        await agent._processing_lock.acquire()
        try:
            queue = CreatureQueue()
            message = queued(queue, "Change direction")
            agent._active_turn_stackable = False
            with self.assertRaises(HTTPException) as refused:
                queue.steer(creature, message)
            self.assertEqual(refused.exception.status_code, 409)
            self.assertEqual(message.status, "queued")
            self.assertEqual(queue.steers, set())

            agent._active_turn_stackable = True
            queue.steer(creature, message)
            self.assertEqual(message.status, "sending")
            self.assertEqual(len(queue.steers), 1)
            await queue.close()
        finally:
            agent._processing_lock.release()

    async def test_steer_is_refused_while_the_turn_holds_no_processing_lock(self):
        creature = StubCreature()
        agent = creature.agent
        agent._turn_completion = asyncio.get_running_loop().create_future()
        queue = CreatureQueue()
        message = queued(queue, "Change direction")
        with self.assertRaises(HTTPException) as refused:
            queue.steer(creature, message)
        self.assertEqual(refused.exception.status_code, 409)
        self.assertEqual(message.status, "queued")
