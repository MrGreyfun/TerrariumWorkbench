import asyncio
import logging
import sys
import unittest
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic, sleep
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

class PromptSectionsTest(unittest.TestCase):
    """The adapter reports the known parts of the active system prompt."""

    def agent(self, base="You are root.", aggregated="You are root.\n\n## Tools\n- bash", **extra):
        fields = {
            "config": SimpleNamespace(system_prompt=base),
            "_managed_prompt_sections": {"runtime-graph": "<!-- runtime-graph -->\nchannels\n<!-- /runtime-graph -->"},
            "_system_prompt_appends": ["Extra."],
            "_system_prompt_override": None,
            "_build_aggregated_prompt": lambda: aggregated,
            "get_system_prompt": lambda: f"{aggregated}\n\n<!-- runtime-graph -->\nchannels\n<!-- /runtime-graph -->\n\nExtra.",
        }
        fields.update(extra)
        return SimpleNamespace(**fields)

    def test_splits_the_current_prompt_into_its_parts(self):
        from workbench.configuration import prompt_sections

        sections = prompt_sections(self.agent())
        self.assertEqual(sections["base"], "You are root.")
        self.assertEqual(sections["framework"], "## Tools\n- bash")
        self.assertEqual(sections["framework_ranges"], [])
        self.assertTrue(sections["framework_complete"])
        self.assertEqual(sections["graph"], "<!-- runtime-graph -->\nchannels\n<!-- /runtime-graph -->")
        self.assertEqual(sections["managed_sections"], [{"owner": "runtime-graph", "text": sections["graph"]}])
        self.assertEqual(sections["appends"], ["Extra."])
        self.assertFalse(sections["overridden"])
        self.assertEqual([item["name"] for item in sections["variables"]], ["agent_name", "creature_name", "pwd", "model"])

    def test_older_kt_omits_the_framework_when_the_split_is_unknown(self):
        from workbench.configuration import prompt_sections

        agent = self.agent(base="Tools: {{ tools }}", aggregated="Tools: bash, read\n\n## Tools\n- bash")
        sections = prompt_sections(agent)
        self.assertEqual(sections["framework"], "")
        self.assertFalse(sections["framework_complete"])
        self.assertTrue(sections["text"].startswith("Tools: bash, read"))
        self.assertTrue(sections["graph"])

    def test_an_override_replaces_the_aggregated_prompt(self):
        from workbench.configuration import prompt_sections

        agent = self.agent(_system_prompt_override="Only this.", _managed_prompt_sections={}, _system_prompt_appends=[])
        sections = prompt_sections(agent)
        self.assertEqual(sections["framework"], "Only this.")
        self.assertEqual(sections["graph"], "")
        self.assertEqual(sections["appends"], [])
        self.assertTrue(sections["overridden"])


class AppTest(unittest.TestCase):
    @contextmanager
    def client(self):
        with TemporaryDirectory() as scratch, patch.dict(
            "os.environ",
            {"KT_CONFIG_DIR": scratch, "KT_SESSION_DIR": scratch, "KT_AUTO_RESUME": "0"},
        ):
            try:
                from workbench.app import create_app
                from kohakuterrarium.api.deps import set_service
                from kohakuterrarium.studio.sessions.live.registry import close_all
                from kohakuterrarium.utils.logging import enable_file_logging

                enable_file_logging()
                set_service(None)

                app = create_app(serve_frontend=False)
                try:
                    with TestClient(app) as client:
                        yield client, Path(scratch)
                finally:
                    close_all()
            finally:
                logger = logging.getLogger("kohakuterrarium")
                for handler in list(logger.handlers):
                    logger.removeHandler(handler)
                    handler.close()

    def test_kt_and_workbench_routes_share_an_app(self):
        with self.client() as (client, _):
            result = client.get("/api/workbench/info")
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.json()["kt_version"], "2.2.5")
            self.assertEqual(client.get("/api/runtime/graph").status_code, 200)
            with client.websocket_connect("/ws/runtime/graph") as socket:
                self.assertIsInstance(socket.receive_json(), dict)

    @unittest.skipUnless(sys.platform == "win32", "Windows subprocess encoding")
    def test_python_tool_preserves_chinese_output(self):
        with patch.dict("os.environ", {"PYTHONIOENCODING": "", "PYTHONUTF8": "0"}), self.client() as (client, scratch), patch(
            "kohakuterrarium.bootstrap.llm.create_llm_provider",
        ) as create_provider, patch(
            "kohakuterrarium.bootstrap.agent_init.create_llm_provider",
        ) as initialize_provider, patch(
            "kohakuterrarium.core.agent.model.create_llm_from_profile_name",
        ) as load_model, patch("kohakuterrarium.studio.sessions.summary.tracking.summary_llm", return_value=None):
            from kohakuterrarium.testing.llm import ScriptedLLM

            stdout, stderr = "第一次 sleep 15 秒完成", "标准错误输出"
            code = f"import sys; print({stdout!r}, flush=True); print({stderr!r}, file=sys.stderr)"
            model = ScriptedLLM([f"[/python]\n@@code={code}\n[python/]", "Turn complete."])
            create_provider.return_value = initialize_provider.return_value = load_model.return_value = model
            project = scratch / "python-output"
            project.mkdir()
            (project / "agent.yaml").write_text(
                "name: runner\ntool_format: bracket\ntools:\n  - name: python\n    type: builtin\n",
                encoding="utf-8",
            )
            project_id = client.post("/api/projects", json={"path": str(project)}).json()["id"]
            started = client.post("/api/workbench/sessions", json={"project_id": project_id, "path": "agent.yaml"})
            self.assertEqual(started.status_code, 200, started.text)
            graph = started.json()["session_id"]
            creature = started.json()["creature_id"]
            endpoint = f"/sessions/{graph}/creatures/{creature}"

            with client.websocket_connect("/ws" + endpoint + "/chat") as socket:
                socket.send_json({"type": "input", "target": "runner", "content": "Print both lines."})
                events = []
                for _ in range(75):
                    events.append(socket.receive_json())
                    if events[-1]["type"] in {"processing_end", "error"}:
                        break
                self.assertEqual(events[-1]["type"], "processing_end", events[-1])

            history = client.get("/api" + endpoint + "/history").json()["events"]
            results = [event for event in history if event["type"] == "tool_result" and event["name"] == "python"]
            self.assertEqual(len(results), 1, history)
            self.assertEqual(results[0]["exit_code"], 0)
            self.assertEqual(results[0]["output"].splitlines(), [stdout, stderr])
            streamed = {tuple(event["output"].splitlines()) for event in events if event.get("activity_type") == "tool_done"}
            self.assertEqual(streamed, {(stdout, stderr)})

    def test_image_chat_reaches_model_and_history(self):
        from base64 import b64decode, b64encode
        from io import BytesIO

        from PIL import Image

        image = BytesIO()
        Image.new("RGB", (2, 2), (19, 65, 130)).save(image, format="PNG")
        url = "data:image/png;base64," + b64encode(image.getvalue()).decode("ascii")
        with self.client() as (client, scratch), patch(
            "kohakuterrarium.bootstrap.llm.create_llm_provider",
        ) as create_provider, patch(
            "kohakuterrarium.bootstrap.agent_init.create_llm_provider",
        ) as initialize_provider, patch(
            "kohakuterrarium.core.agent.model.create_llm_from_profile_name",
        ) as load_model, patch(
            "kohakuterrarium.studio.sessions.summary.tracking.summary_llm", return_value=None,
        ), patch(
            "kohakuterrarium.llm.codex.provider.oauth_login", side_effect=AssertionError("Image fixture must not use OAuth"),
        ) as login:
            from kohakuterrarium.testing.llm import ScriptedLLM

            model = ScriptedLLM(["I got the image."])
            create_provider.return_value = initialize_provider.return_value = load_model.return_value = model
            project = scratch / "images"
            project.mkdir()
            (project / "agent.yaml").write_text("name: viewer\n", encoding="utf-8")
            project_id = client.post("/api/projects", json={"path": str(project)}).json()["id"]
            started = client.post("/api/workbench/sessions", json={"project_id": project_id, "path": "agent.yaml"})
            self.assertEqual(started.status_code, 200, started.text)
            graph = started.json()["session_id"]
            creature = started.json()["creature_id"]
            endpoint = f"/sessions/{graph}/creatures/{creature}"
            parts = [{"type": "text", "text": "Inspect this pixel."}, {"type": "image_url", "image_url": {"url": url}}]
            with client.websocket_connect("/ws" + endpoint + "/chat") as socket:
                socket.send_json({"type": "input", "target": "viewer", "event_id": "image-example", "content": parts})
                events = []
                for _ in range(75):
                    events.append(socket.receive_json())
                    if events[-1]["type"] in {"processing_end", "error"}:
                        break
                self.assertEqual(events[-1]["type"], "processing_end", events[-1])
            provider_parts = [part for call in model.call_log for msg in call if msg["role"] == "user"
                              and isinstance(msg["content"], list) for part in msg["content"]]
            received = next(part["image_url"]["url"] for part in provider_parts if part["type"] == "image_url")
            self.assertEqual(Image.open(BytesIO(b64decode(received.split(",", 1)[1]))).getpixel((0, 0)), (19, 65, 130))
            history = client.get("/api" + endpoint + "/history").json()["events"]
            stored = next(event for event in history if event.get("pending_id") == "image-example" and event["type"] == "user_input")
            self.assertTrue(any(part["type"] == "image_url" and part["image_url"]["url"] == url for part in stored["content"]))
            login.assert_not_called()

    def test_creature_message_queue_keeps_distinct_turns_and_steers_selected_message(self):
        from base64 import b64encode
        from io import BytesIO

        from PIL import Image

        with self.client() as (client, scratch), patch(
            "kohakuterrarium.bootstrap.llm.create_llm_provider",
        ) as create_provider, patch(
            "kohakuterrarium.bootstrap.agent_init.create_llm_provider",
        ) as initialize_provider, patch(
            "kohakuterrarium.core.agent.model.create_llm_from_profile_name",
        ) as load_model, patch("kohakuterrarium.studio.sessions.summary.tracking.summary_llm", return_value=None):
            from kohakuterrarium.api import deps
            from kohakuterrarium.modules.tool.base import BaseTool, ExecutionMode, ToolResult
            from kohakuterrarium.testing.llm import ScriptedLLM
            from kohakuterrarium.testing.output import OutputRecorder

            class GateTool(BaseTool):
                tool_name = "testgate"
                description = "Wait for the test to finish the tool"
                execution_mode = ExecutionMode.DIRECT

                def __init__(self):
                    super().__init__()
                    self.started = [Event(), Event()]
                    self.release = [asyncio.Event(), asyncio.Event()]
                    self.calls = 0

                async def _execute(self, args, **kwargs):
                    index = self.calls
                    self.calls += 1
                    self.started[index].set()
                    await self.release[index].wait()
                    return ToolResult(output=f"Tool {index + 1} finished")

            call = "[/testgate]\n[testgate/]"
            model = ScriptedLLM([call, "First turn finished.", call, "Steered.", "Following message.", "Tool result."])
            create_provider.return_value = initialize_provider.return_value = load_model.return_value = model
            project = scratch / "queued-chat"
            project.mkdir()
            (project / "agent.yaml").write_text("name: queue_test\ntool_format: bracket\n", encoding="utf-8")
            project_id = client.post("/api/projects", json={"path": str(project)}).json()["id"]
            started = client.post("/api/workbench/sessions", json={"project_id": project_id, "path": "agent.yaml"})
            self.assertEqual(started.status_code, 200, started.text)
            graph = started.json()["session_id"]
            creature = started.json()["creature_id"]
            endpoint = f"/sessions/{graph}/creatures/{creature}"
            queue_url = "/api/workbench" + endpoint + "/message-queue"
            history_url = "/api" + endpoint + "/history"
            agent = deps._service._engine.get_creature(creature).agent
            tool, output = GateTool(), OutputRecorder()
            client.portal.call(agent.add_tool, tool)
            client.portal.call(agent.output_router.add_secondary, output)

            def submit(content):
                submission = {"id": str(uuid4()), "content": content}
                result = client.post(queue_url, json=submission)
                self.assertEqual(result.status_code, 202, result.text)
                return submission

            def queued_ids():
                return [row["id"] for row in client.get(queue_url).json()["messages"]]

            def await_history(predicate):
                deadline = monotonic() + 5
                while monotonic() < deadline:
                    history = client.get(history_url).json()["events"]
                    match = next((event for event in history if predicate(event)), None)
                    if match is not None:
                        return match
                    sleep(0.02)
                self.fail("The expected queue delivery was missing from history")

            image = BytesIO()
            Image.new("RGB", (2, 2), (19, 65, 130)).save(image, format="PNG")
            image_url = "data:image/png;base64," + b64encode(image.getvalue()).decode("ascii")
            try:
                first = submit("Start an independent turn")
                self.assertTrue(tool.started[0].wait(5), client.get(queue_url).json())
                image_message = submit([
                    {"type": "text", "text": "Original caption"},
                    {"type": "image_url", "image_url": {"url": image_url}},
                ])
                discarded = submit("Do not send")
                last = submit("Wait until the steered turn is complete")
                steer = submit("Change direction now")
                self.assertEqual(queued_ids(), [item["id"] for item in (image_message, discarded, last, steer)])
                image_queue_url = queue_url + "/" + image_message["id"]
                changed = client.patch(image_queue_url, json={"text": "Edited caption"})
                self.assertEqual(changed.status_code, 200, changed.text)
                duplicate = client.post(queue_url, json=image_message)
                self.assertEqual(duplicate.json()["messages"][0]["text"], "Edited caption")
                self.assertEqual(client.delete(queue_url + "/" + discarded["id"]).status_code, 200)
                self.assertEqual(model.call_count, 1)
                self.assertNotIn("task_promoted", output.activity_types())

                client.portal.call(tool.release[0].set)
                self.assertTrue(tool.started[1].wait(5), client.get(queue_url).json())
                self.assertEqual(queued_ids(), [last["id"], steer["id"]])
                self.assertEqual(client.delete(image_queue_url).status_code, 409)
                self.assertNotIn("task_promoted", output.activity_types())
                steering = client.post(queue_url + "/" + steer["id"] + "/steer")
                self.assertEqual(steering.status_code, 202, steering.text)

                def was_input(event, submission, event_type):
                    return event["type"] == event_type and event.get("pending_id") == submission["id"]

                steered = await_history(lambda event: was_input(event, steer, "user_input_injected"))
                self.assertIn("task_promoted", output.activity_types())
                self.assertFalse(tool.release[1].is_set())
                client.portal.call(tool.release[1].set)
                following = await_history(lambda event: was_input(event, last, "user_input") and not queued_ids())
                opening = await_history(lambda event: was_input(event, first, "user_input"))
                queued_image = await_history(lambda event: was_input(event, image_message, "user_input"))
                self.assertLess(opening["turn_index"], queued_image["turn_index"])
                self.assertEqual(queued_image["turn_index"], steered["turn_index"])
                self.assertLess(steered["turn_index"], following["turn_index"])
                self.assertEqual(queued_image["content"][0]["text"], "Edited caption")
                self.assertEqual(queued_image["content"][1]["image_url"]["url"], image_url)
                history = client.get(history_url).json()["events"]
                self.assertFalse(any(event.get("pending_id") == discarded["id"] for event in history))
                self.assertEqual(sum(was_input(event, image_message, "user_input") for event in history), 1)
            finally:
                for gate in tool.release:
                    client.portal.call(gate.set)

    def test_native_path_picker_returns_paths_and_keeps_manual_input_available(self):
        with self.client() as (client, scratch), patch("workbench.path_picker_api.select_path") as native:
            endpoint = "http://127.0.0.1/api/workbench/select-path"
            headers = {"sec-fetch-site": "same-origin", "origin": "http://127.0.0.1:5173"}
            source = {"kind": "file", "directory": str(scratch), "path": "agent.yaml"}
            native.return_value = str(scratch / "配置.yaml")

            blocked = client.post(endpoint, json=source, headers={"sec-fetch-site": "cross-site"})
            self.assertEqual(blocked.status_code, 403)
            native.assert_not_called()

            selection = client.post(endpoint, json=source, headers=headers)
            self.assertEqual(selection.status_code, 200, selection.text)
            self.assertEqual(selection.json(), {"path": str(scratch / "配置.yaml")})
            self.assertEqual(native.call_args.args[0].model_dump(), source)

            native.return_value = None
            cancelled = client.post(endpoint, json={"kind": "directory", "directory": str(scratch)}, headers=headers)
            self.assertEqual(cancelled.json(), {"path": None})

            native.side_effect = OSError("path picker unavailable")
            unavailable = client.post(endpoint, json={"kind": "save"}, headers=headers)
            self.assertEqual(unavailable.status_code, 503)
            self.assertIn("Enter the path manually", unavailable.json()["detail"])

    @unittest.skipUnless(sys.platform == "win32", "Windows dialog dispatch")
    def test_windows_path_picker_does_not_start_a_subprocess(self):
        from workbench.path_picker_api import PathSelection, select_path

        with TemporaryDirectory() as scratch, patch("workbench.path_picker_api.native_dialog") as native, patch(
            "workbench.path_picker_api.subprocess.run",
        ) as worker:
            chosen = str(Path(scratch) / "agent.yaml")
            native.return_value = chosen
            self.assertEqual(select_path(PathSelection(kind="file", directory=scratch, path="agent.yaml")), chosen)
            native.assert_called_once_with("file", {"initialdir": scratch, "initialfile": "agent.yaml"})
            worker.assert_not_called()

    def test_create_project_bound_creatures(self):
        with self.client() as (client, scratch):
            from kohakuterrarium.testing.llm import ScriptedLLM

            providers = []

            def provider(config, selector=None):
                llm = ScriptedLLM(["hello"] * 4)
                providers.append(llm)
                return llm

            project_dir = scratch / "project"
            subdir = project_dir / "review"
            subdir.mkdir(parents=True)
            (project_dir / "agent.yaml").write_text("name: writer\nsystem_prompt: Write.\n", encoding="utf-8")
            project = client.post("/api/projects", json={"path": str(project_dir)})
            self.assertEqual(project.status_code, 200, project.text)
            params = {"project_id": project.json()["id"], "path": "agent.yaml"}
            result = client.post("/api/workbench/preview", json=params)
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(result.json()["members"], [{"name": "writer"}])
            failed = client.post("/api/workbench/sessions", json={**params, "pwd": ".."})
            self.assertEqual(failed.status_code, 400)
            with patch("kohakuterrarium.bootstrap.llm.create_llm_provider", provider), patch(
                "kohakuterrarium.bootstrap.agent_init.create_llm_provider", provider,
            ), patch(
                "kohakuterrarium.core.agent.model.create_llm_from_profile_name",
                lambda name: ScriptedLLM(["hello"] * 4),
            ), patch(
                "kohakuterrarium.core.agent.history.compact.create_llm_from_profile_name",
                lambda name: ScriptedLLM(["summary"]),
            ):
                started = client.post("/api/workbench/sessions", json=params)
                self.assertEqual(started.status_code, 200, started.text)
                graph_id = started.json()["session_id"]
                added = client.post("/api/workbench/sessions", json={
                    **params, "graph_id": graph_id, "pwd": "review", "name": "reviewer", "root": True,
                })
                self.assertEqual(added.status_code, 200, added.text)
                topology = client.get("/api/runtime/graph").json()["graphs"][0]
                nodes = {entry["name"]: entry for entry in topology["creatures"]}
                self.assertEqual(nodes["writer"]["pwd"], str(project_dir))
                self.assertFalse(nodes["writer"]["is_privileged"])
                self.assertEqual(nodes["reviewer"]["pwd"], str(subdir))
                self.assertTrue(nodes["reviewer"]["is_privileged"])
                self.assertIn("report_to_root", nodes["reviewer"]["listen_channels"])
                row = client.get("/api/workbench/workspace").json()["sessions"][0]
                self.assertEqual(row["project"]["id"], params["project_id"])

                writer = started.json()["creature_id"]
                path = f"/api/workbench/sessions/{graph_id}/creatures/{writer}"
                settings = client.get(path + "/settings")
                self.assertEqual(settings.status_code, 200, settings.text)
                for prompt, rendered in [
                    ("First revision, {{ agent_name }}.", "First revision, writer."),
                    ("Second revision.", "Second revision."),
                ]:
                    updated = client.put(path + "/settings", json={"prompt": prompt, "root": True})
                    self.assertEqual(updated.status_code, 200, updated.text)
                    self.assertEqual(updated.json()["prompt"], prompt)
                    sections = client.get(path + "/system-prompt").json()
                    self.assertEqual(sections["base"], prompt)
                    self.assertTrue(sections["text"].startswith(rendered), sections["text"][:120])
                    self.assertTrue(sections["framework_complete"])
                    self.assertTrue(sections["framework"])
                    self.assertEqual(sections["framework_ranges"][0]["startLine"], 0)
                    self.assertLessEqual(sections["framework_ranges"][-1]["endLine"], len(sections["framework"].split("\n")))
                    self.assertNotIn(rendered, sections["framework"])
                    self.assertIn("agent_name", [item["name"] for item in sections["variables"]])
                self.assertNotIn("inherited_prompt", updated.json())
                self.assertNotIn("effective_prompt", updated.json())
                self.assertFalse(updated.json()["root"])
                self.assertTrue(updated.json()["pending_root"])
                response = client.post(f"/api/sessions/{graph_id}/creatures/{writer}/chat", json={"message": "Try this"})
                self.assertEqual(response.json()["response"], "hello")
                inputs = [message for model in providers for call in model.call_log for message in call]
                self.assertTrue(any(
                    message.get("role") == "system" and "Second revision." in message.get("content", "")
                    for message in inputs
                ))
                reviewer = added.json()["creature_id"]
                client.post(f"/api/sessions/{graph_id}/creatures/{reviewer}/chat", json={"message": "Keep this task"})
                from kohakuterrarium.api import deps

                engine = deps._service._engine
                writer_agent = engine.get_creature(writer).agent
                reviewer_agent = engine.get_creature(reviewer).agent
                before_writer = writer_agent.controller.conversation.snapshot_messages()
                before_reviewer = reviewer_agent.controller.conversation.snapshot_messages()
                before_graph = client.get("/api/runtime/graph").json()["graphs"][0]
                confirmation = client.post(path + "/command", json={"command": "clear"}).json()
                self.assertEqual(confirmation["data"]["type"], "confirm")
                self.assertEqual(writer_agent.controller.conversation.snapshot_messages(), before_writer)
                cleared = client.post(path + "/command", json={"command": "clear", "args": "--force"})
                self.assertEqual(cleared.status_code, 200, cleared.text)
                self.assertEqual(cleared.json()["data"]["type"], "notify")
                remaining = writer_agent.controller.conversation.snapshot_messages()
                self.assertTrue(remaining)
                self.assertTrue(all(message["role"] == "system" for message in remaining))
                self.assertEqual(reviewer_agent.controller.conversation.snapshot_messages(), before_reviewer)
                self.assertEqual(client.get("/api/runtime/graph").json()["graphs"][0], before_graph)
                history = client.get(f"/api/sessions/{graph_id}/creatures/{writer}/history").json()["events"]
                self.assertTrue(any(event["type"] == "context_cleared" for event in history))
                self.assertTrue(any(event["type"] == "user_input" for event in history))
                rejected = client.post(path + "/command", json={"command": "workspace", "args": ".."})
                self.assertEqual(rejected.status_code, 400, rejected.text)
                moved = client.put(path + "/working-directory", json={"path": "review"})
                self.assertEqual(moved.status_code, 200, moved.text)
                self.assertEqual(moved.json()["pwd"], str(subdir))
                exported = client.post(path + "/export", json={"path": "saved.yaml"})
                self.assertEqual(exported.status_code, 200, exported.text)
                from kohakuterrarium.core.config.load import load_agent_config

                exported_config = load_agent_config(project_dir / "saved.yaml")
                self.assertEqual(exported_config.system_prompt, "Second revision.")

                copied = client.post("/api/workbench/copy-setup", json={
                    "graph_id": graph_id, "project_id": params["project_id"], "apply_pending_roles": True,
                })
                self.assertEqual(copied.status_code, 200, copied.text)
                new_graph = copied.json()["session_id"]
                self.assertNotEqual(new_graph, graph_id)
                topology = client.get("/api/runtime/graph").json()["graphs"]
                old, new = ({item["graph_id"]: item for item in topology}[key] for key in (graph_id, new_graph))
                self.assertFalse(next(item for item in old["creatures"] if item["name"] == "writer")["is_privileged"])
                self.assertTrue(next(item for item in new["creatures"] if item["name"] == "writer")["is_privileged"])

                from kohakuterrarium.llm.profiles.resolve import create_preset, resolve_controller_llm
                from kohakuterrarium.llm.profiles.types import LLMPreset

                create_preset(LLMPreset(name="chat-switch", provider="openai", model="test-model", reasoning_effort="low"))
                selector = "openai/chat-switch"
                configured = client.put(path + "/settings", json={
                    "prompt": "Second revision.", "root": True, "model": selector, "parameters": {"temperature": 0.2},
                })
                self.assertEqual(configured.status_code, 200, configured.text)
                changed = client.patch(path + "/settings", json={"reasoning_effort": "high"})
                self.assertEqual(changed.status_code, 200, changed.text)
                self.assertEqual(changed.json()["parameters"], {"temperature": 0.2, "reasoning_effort": "high"})
                self.assertEqual(changed.json()["prompt"], "Second revision.")
                self.assertTrue(changed.json()["pending_root"])
                self.assertEqual(changed.json()["pwd"], str(subdir))
                self.assertEqual(client.patch(path + "/settings", json={"reasoning_effort": "invalid"}).status_code, 400)
                reset = client.patch(path + "/settings", json={"reasoning_effort": None})
                self.assertEqual(reset.status_code, 200, reset.text)
                self.assertEqual(reset.json()["parameters"], {"temperature": 0.2})
                self.assertEqual(reset.json()["effective_reasoning_effort"], "low")

                create_preset(LLMPreset(
                    name="chat-native-effort", provider="openai", model="test-model",
                    extra_body={"reasoning": {"effort": "low", "enabled": True}},
                    variation_groups={
                        "reasoning": {"max": {"extra_body.reasoning.effort": "max"}},
                        "speed": {"fast": {"extra_body.service_tier": "priority"}},
                    },
                ))
                native = "openai/chat-native-effort@speed=fast"
                selected = client.patch(path + "/settings", json={"model": native + ",reasoning=max", "reasoning_effort": None})
                self.assertEqual(selected.status_code, 200, selected.text)
                profile = resolve_controller_llm({}, llm=selected.json()["effective_model"])
                self.assertEqual(profile.extra_body["reasoning"], {"effort": "max", "enabled": True})
                self.assertEqual(profile.extra_body["service_tier"], "priority")
                self.assertEqual(profile.temperature, 0.2)
                restored = client.put(path + "/settings", json={
                    "prompt": selected.json()["prompt"], "root": selected.json()["pending_root"],
                    "model": native, "parameters": selected.json()["parameters"],
                })
                self.assertEqual(restored.status_code, 200, restored.text)
                profile = resolve_controller_llm({}, llm=restored.json()["effective_model"])
                self.assertEqual(profile.extra_body["reasoning"]["effort"], "low")
                self.assertEqual(profile.extra_body["service_tier"], "priority")

                # Removing a capability in Global settings must not lock a Creature
                # out of its model picker or discard an independent valid choice.
                from kohakuterrarium.llm.profiles.resolve import save_profile

                direct = client.put(path + "/settings", json={
                    "prompt": selected.json()["prompt"], "root": selected.json()["pending_root"],
                    "model": native + ",reasoning=max", "parameters": {},
                })
                self.assertEqual(direct.status_code, 200, direct.text)
                save_profile(LLMPreset(
                    name="chat-native-effort", provider="openai", model="test-model",
                    variation_groups={"reasoning": {"max": {"extra_body.reasoning.effort": "max"}}},
                ))
                remaining = client.get(path + "/settings")
                self.assertEqual(remaining.status_code, 200, remaining.text)
                self.assertEqual(remaining.json()["model"], "openai/chat-native-effort@reasoning=max")
                self.assertFalse(remaining.json()["fast_mode"])
                switched = client.patch(path + "/settings", json={"model": "openai/chat-native-effort"})
                self.assertEqual(switched.status_code, 200, switched.text)

    def test_settings_describe_tools_and_manage_custom_subagents(self):
        with self.client() as (client, scratch):
            from kohakuterrarium.testing.llm import ScriptedLLM

            def provider(config, selector=None):
                return ScriptedLLM(["hello"] * 4)

            project_dir = scratch / "project"
            project_dir.mkdir()
            (project_dir / "agent.yaml").write_text("name: writer\nsystem_prompt: Write.\n", encoding="utf-8")
            project = client.post("/api/projects", json={"path": str(project_dir)})
            with patch("kohakuterrarium.bootstrap.llm.create_llm_provider", provider), patch(
                "kohakuterrarium.bootstrap.agent_init.create_llm_provider", provider,
            ), patch(
                "kohakuterrarium.core.agent.model.create_llm_from_profile_name",
                lambda name: ScriptedLLM(["hello"] * 4),
            ), patch(
                "kohakuterrarium.core.agent.history.compact.create_llm_from_profile_name",
                lambda name: ScriptedLLM(["summary"]),
            ):
                started = client.post("/api/workbench/sessions", json={
                    "project_id": project.json()["id"], "path": "agent.yaml",
                })
                self.assertEqual(started.status_code, 200, started.text)
                creature_id = started.json()["creature_id"]
                path = f"/api/workbench/sessions/{started.json()['session_id']}/creatures/{creature_id}"

                settings = client.get(path + "/settings").json()
                tools = {tool["name"]: tool for tool in settings["tools"]}
                self.assertTrue(tools)
                self.assertTrue(all({"description", "origin", "warning"} <= set(tool) for tool in tools.values()))
                self.assertTrue(any(tool["warning"] for tool in tools.values()))
                self.assertTrue(any(not tool["warning"] for tool in tools.values()))
                self.assertFalse(client.get(path + "/system-prompt").json()["overridden"])

                listed = client.get(path + "/subagents").json()["subagents"]
                self.assertEqual([(item["name"], item["source"], item["editable"]) for item in listed], [("fork", "fork", False)])
                self.assertEqual(client.put(path + "/subagents/fork", json={
                    "name": "fork", "description": "Mine now.", "tools": [],
                }).status_code, 409)
                self.assertEqual(client.put(path + "/subagents/ghost", json={
                    "name": "ghost", "description": "Missing.", "tools": [],
                }).status_code, 404)

                runner = {"name": "runner", "description": "Run a snippet.", "tools": ["send_channel"],
                          "can_modify": True, "system_prompt": "Run it."}
                created = client.post(path + "/subagents", json=runner)
                self.assertEqual(created.status_code, 200, created.text)
                self.assertEqual(created.json()["subagents"][-1], {
                    **runner, "interactive": False, "source": "custom", "editable": True,
                })
                self.assertEqual(client.post(path + "/subagents", json=runner).status_code, 409)
                for body, status in [
                    ({**runner, "name": "my agent"}, 400),
                    ({**runner, "name": "other", "description": " "}, 400),
                    ({**runner, "name": "other", "tools": ["python"]}, 400),
                ]:
                    rejected = client.post(path + "/subagents", json=body)
                    self.assertEqual(rejected.status_code, status, rejected.text)
                self.assertEqual(len(client.get(path + "/subagents").json()["subagents"]), 2)

                edited = client.put(path + "/subagents/runner", json={
                    **runner, "description": "Run a longer snippet.", "tools": [], "interactive": True,
                })
                self.assertEqual(edited.status_code, 200, edited.text)
                self.assertEqual(edited.json()["subagents"][-1], {
                    "name": "runner", "description": "Run a longer snippet.", "tools": [], "can_modify": True,
                    "interactive": True, "system_prompt": "Run it.", "source": "custom", "editable": True,
                })

                from kohakuterrarium.api import deps

                agent = deps._service._engine.get_creature(creature_id).agent
                self.assertEqual([item.name for item in agent.config.subagents], ["runner"])
                self.assertEqual(agent.subagent_manager.list_subagents(), ["fork", "runner"])
                self.assertEqual(agent.registry.list_subagents(), ["fork", "runner"])

                self.assertEqual(client.post(path + "/export", json={"path": "saved.yaml"}).status_code, 200)
                from kohakuterrarium.core.config.load import load_agent_config

                saved = load_agent_config(project_dir / "saved.yaml").subagents
                self.assertEqual([(item.name, item.type, item.tools, item.options) for item in saved], [
                    ("runner", "custom", [], {"system_prompt": "Run it."}),
                ])

    def test_turn_state_lists_the_prompts_a_creature_still_waits_on(self):
        with self.client() as (client, scratch):
            from kohakuterrarium.testing.llm import ScriptedLLM

            def provider(config, selector=None):
                return ScriptedLLM(["hello"] * 4)

            project_dir = scratch / "project"
            project_dir.mkdir()
            (project_dir / "agent.yaml").write_text("name: writer\nsystem_prompt: Write.\n", encoding="utf-8")
            project = client.post("/api/projects", json={"path": str(project_dir)})
            with patch("kohakuterrarium.bootstrap.llm.create_llm_provider", provider), patch(
                "kohakuterrarium.bootstrap.agent_init.create_llm_provider", provider,
            ), patch(
                "kohakuterrarium.core.agent.model.create_llm_from_profile_name",
                lambda name: ScriptedLLM(["hello"]),
            ):
                started = client.post("/api/workbench/sessions", json={
                    "project_id": project.json()["id"], "path": "agent.yaml",
                })
                self.assertEqual(started.status_code, 200, started.text)
                creature_id = started.json()["creature_id"]
                session_id = started.json()["session_id"]
                path = f"/api/workbench/sessions/{session_id}/creatures/{creature_id}"

                from kohakuterrarium.api import deps
                from kohakuterrarium.modules.output.event import OutputEvent

                widgets = deps._service._engine.get_creature(creature_id).agent.output_router.widgets
                self.assertEqual(client.get(path + "/turn-state").json(), {
                    "processing": False, "prompts": [], "awaiting_widgets": [],
                })
                self.assertEqual(client.get(f"/api/workbench/sessions/{session_id}/creatures/ghost/turn-state").status_code, 404)

                widgets._legacy_widget(OutputEvent(
                    type="ask_text", id="ask_1", interactive=True,
                    payload={"prompt": "Colour?", "placeholder": "Any"},
                ))
                widgets._legacy_widget(OutputEvent(type="card", id="card_1", interactive=True, payload={"title": "Pick"}))
                widgets._legacy_widget(OutputEvent(type="notification", id="note_1", payload={"message": "Hi"}))
                loop = asyncio.new_event_loop()
                try:
                    for event_id in ("ask_1", "card_1"):
                        widgets.pending_replies[event_id] = loop.create_future()
                finally:
                    loop.close()
                self.assertEqual(client.get(path + "/turn-state").json(), {
                    "processing": False,
                    "awaiting_widgets": [],
                    "prompts": [
                        {"event_id": "ask_1", "renderer": "kt.ask_text", "surface": "chat",
                         "spec": {"prompt": "Colour?", "placeholder": "Any"}},
                        {"event_id": "card_1", "renderer": "kt.card", "surface": "chat", "spec": {"title": "Pick"}},
                    ],
                })

                widgets.registry.get("ask_1").closed = True
                self.assertEqual([item["event_id"] for item in client.get(path + "/turn-state").json()["prompts"]], ["card_1"])
                widgets.pending_replies.pop("card_1")
                self.assertEqual(client.get(path + "/turn-state").json()["prompts"], [])

                # A tool can still be waiting even when KT reports an idle turn.
                from kohakuterrarium.modules.output.widgets.service import WidgetRecord

                for renderer in ("kt.ui", "kt.app"):
                    widgets.registry.add(WidgetRecord(widget_id=renderer, renderer=renderer, title=renderer))
                stream = widgets._add_consumer("kt.ui", None, once=False)
                waiter = widgets._add_consumer("kt.app", {"choose"}, once=True)
                try:
                    state = client.get(path + "/turn-state").json()
                    self.assertEqual(state["awaiting_widgets"], [{"event_id": "kt.app", "title": "kt.app"}])
                    self.assertEqual(state["prompts"], [])
                finally:
                    widgets._remove_consumer("kt.app", waiter)
                    widgets._remove_consumer("kt.ui", stream)
                self.assertEqual(client.get(path + "/turn-state").json()["awaiting_widgets"], [])

    def test_permgate_approves_or_denies_a_tool_over_chat(self):
        with self.client() as (client, scratch), patch(
            "kohakuterrarium.bootstrap.llm.create_llm_provider",
        ) as create_provider, patch(
            "kohakuterrarium.bootstrap.agent_init.create_llm_provider",
        ) as initialize_provider, patch(
            "kohakuterrarium.core.agent.model.create_llm_from_profile_name",
        ) as load_model, patch("kohakuterrarium.studio.sessions.summary.tracking.summary_llm", return_value=None):
            from kohakuterrarium.testing.llm import ScriptedLLM

            call = "[/read]\n@@path=sample.txt\n[read/]"
            model = ScriptedLLM([call, "Turn complete.", call, "Turn complete."])
            create_provider.return_value = initialize_provider.return_value = load_model.return_value = model
            project = scratch / "approval"
            project.mkdir()
            (project / "sample.txt").write_text("fixture text from read\n", encoding="utf-8")
            (project / "agent.yaml").write_text(
                "name: reviewer\ntool_format: bracket\ntools:\n  - name: read\n    type: builtin\n"
                "plugins:\n  - name: permgate\n    options:\n      timeout_s: 10\n",
                encoding="utf-8",
            )
            project_id = client.post("/api/projects", json={"path": str(project)}).json()["id"]
            started = client.post("/api/workbench/sessions", json={"project_id": project_id, "path": "agent.yaml"})
            self.assertEqual(started.status_code, 200, started.text)
            graph = started.json()["session_id"]
            creature = started.json()["creature_id"]
            endpoint = f"/sessions/{graph}/creatures/{creature}"

            with client.websocket_connect("/ws" + endpoint + "/chat") as socket:
                for answer in ("allow_once", "deny"):
                    socket.send_json({"type": "input", "target": "reviewer", "content": "Read sample.txt"})
                    for _ in range(75):
                        widget = socket.receive_json()
                        if widget["type"] in {"widget", "processing_end", "error"}:
                            break
                    self.assertEqual(widget["type"], "widget", widget)
                    self.assertEqual(widget["surface"], "modal")
                    self.assertEqual(widget["payload"]["renderer"], "kt.confirm")
                    pending = client.get("/api/workbench" + endpoint + "/turn-state").json()["prompts"]
                    self.assertEqual([row["event_id"] for row in pending], [widget["event_id"]])
                    socket.send_json({"type": "ui_reply", "target": "reviewer", "event_id": widget["event_id"], "action_id": answer})
                    events = []
                    for _ in range(75):
                        events.append(socket.receive_json())
                        if events[-1]["type"] in {"processing_end", "error"}:
                            break
                    self.assertEqual(events[-1]["type"], "processing_end", events[-1])
                    self.assertIn("accepted", [frame["status"] for frame in events if frame["type"] == "ui_reply_ack"])

            history = client.get("/api" + endpoint + "/history").json()["events"]
            results = [event for event in history if event["type"] == "tool_result" and event["name"] == "read"]
            self.assertEqual(len(results), 2)
            self.assertIn("fixture text from read", str(results[0]["output"]))
            self.assertNotIn("fixture text from read", str(results[1]["output"]))
            self.assertTrue(results[1].get("error") or results[1].get("exit_code"))

    def test_canvas_copy_paste_and_delete(self):
        with self.client() as (client, scratch):
            from kohakuterrarium.testing.llm import ScriptedLLM

            def provider(config, selector=None):
                return ScriptedLLM(["Hello."] * 4)

            folder = scratch / "team"
            (folder / "docs").mkdir(parents=True)
            (folder / "agent.yaml").write_text("name: writer\nsystem_prompt: Draft.\n", encoding="utf-8")
            project_id = client.post("/api/projects", json={"path": str(folder)}).json()["id"]
            with patch("kohakuterrarium.bootstrap.llm.create_llm_provider", provider), patch(
                "kohakuterrarium.bootstrap.agent_init.create_llm_provider", provider,
            ):
                started = client.post("/api/workbench/sessions", json={
                    "project_id": project_id, "path": "agent.yaml", "pwd": "docs", "root": True,
                }).json()
                graph = started["session_id"]
                source = started["creature_id"]
                path = f"/api/workbench/sessions/{graph}/creatures"
                client.put(f"{path}/{source}/settings", json={"prompt": "Revision.", "root": True}).raise_for_status()
                copied = client.post(f"{path}/{source}/copy")
                self.assertEqual(set(copied.json()), {"token"})
                body = {"project_id": project_id, "graph_id": graph, **copied.json()}
                client.put(f"{path}/{source}/settings", json={"prompt": "Later.", "root": True}).raise_for_status()
                paste = "/api/workbench/paste-creature"
                self.assertEqual(client.post(paste, json={**body, "token": "expired"}).status_code, 410)
                for name in ("writer-copy", "writer-copy-2"):
                    result = client.post(paste, json=body)
                    self.assertEqual(result.status_code, 200, result.text)
                    self.assertEqual(result.json()["session_id"], graph)
                    target = result.json()["creature_id"]
                    settings = client.get(f"{path}/{target}/settings").json()
                    self.assertEqual(settings["prompt"], "Revision.")
                    self.assertEqual(settings["pwd"], str(folder / "docs"))
                    self.assertFalse(settings["root"] or settings["pending_root"])
                    nodes = client.get("/api/runtime/graph").json()["graphs"][0]["creatures"]
                    node = next(row for row in nodes if row["creature_id"] == target)
                    self.assertEqual(node["name"], name)
                    self.assertFalse(node["listen_channels"] or node["send_channels"])

                client.delete(f"/api/sessions/topology/{graph}/channels/report_to_root").raise_for_status()
                graphs = client.get("/api/runtime/graph").json()["graphs"]
                current = next(g for g in graphs if any(c["creature_id"] == source for c in g["creatures"]))
                self.assertFalse(current["channels"])
                client.delete(f"/api/sessions/active/{current['graph_id']}/creatures/{source}").raise_for_status()
                other = scratch / "other"
                other.mkdir()
                other_id = client.post("/api/projects", json={"path": str(other)}).json()["id"]
                new = client.post(paste, json={"project_id": other_id, **copied.json()}).json()
                new_path = f"/api/workbench/sessions/{new['session_id']}/creatures/{new['creature_id']}"
                settings = client.get(new_path + "/settings").json()
                self.assertEqual(settings["prompt"], "Revision.")
                self.assertEqual(settings["pwd"], str(other))

    def test_copy_live_and_stopped_setup_without_conversation(self):
        with self.client() as (client, scratch):
            from kohakuterrarium.testing.llm import ScriptedLLM

            def provider(config, selector=None):
                return ScriptedLLM(["Review recorded."] * 6)

            project_dir = scratch / "review"
            project_dir.mkdir()
            recipe = Path(__file__).resolve().parent / "fixtures" / "review-team.yaml"
            project_id = client.post("/api/projects", json={"path": str(project_dir)}).json()["id"]
            body = {"project_id": project_id, "path": str(recipe)}
            with patch("kohakuterrarium.bootstrap.llm.create_llm_provider", provider), patch(
                "kohakuterrarium.bootstrap.agent_init.create_llm_provider", provider,
            ), patch(
                "kohakuterrarium.core.agent.model.create_llm_from_profile_name",
                lambda name: ScriptedLLM(["Review recorded."] * 6),
            ), patch(
                "kohakuterrarium.core.agent.history.compact.create_llm_from_profile_name",
                lambda name: ScriptedLLM(["summary"]),
            ):
                started = client.post("/api/workbench/sessions", json=body)
                self.assertEqual(started.status_code, 200, started.text)
                graph = started.json()["session_id"]
                nodes = {node["name"]: node["creature_id"] for node in started.json()["creatures"]}
                wire = client.post(f"/api/sessions/wiring/{graph}/creatures/{nodes['coordinator']}/outputs", json={
                    "to": nodes["reviewer"], "with_content": False,
                })
                self.assertEqual(wire.status_code, 200, wire.text)
                channel = client.post(f"/api/sessions/topology/{graph}/channels/review/send", json={
                    "sender": "human", "content": "Original review request",
                })
                self.assertEqual(channel.status_code, 200, channel.text)
                history = client.get(f"/api/sessions/{graph}/creatures/ch:review/history").json()
                self.assertEqual([row["content"] for row in history["messages"]], ["Original review request"])
                live = {"graph_id": graph, "project_id": project_id}
                preview = client.post("/api/workbench/copy-preview", json=live)
                self.assertEqual(preview.status_code, 200, preview.text)
                self.assertEqual(len(preview.json()["members"]), 3)

                other_dir = scratch / "other"
                other_dir.mkdir()
                other = client.post("/api/projects", json={"path": str(other_dir)}).json()["id"]
                rejected = client.post("/api/workbench/copy-setup", json={**live, "project_id": other})
                self.assertEqual(rejected.status_code, 400, rejected.text)
                copied = client.post("/api/workbench/copy-setup", json={
                    **live, "project_id": other,
                    "directories": {node_id: str(other_dir) for node_id in nodes.values()},
                })
                self.assertEqual(copied.status_code, 200, copied.text)
                self.assert_setup_copy(client, copied.json()["session_id"], other_dir)
                before = set(scratch.glob("*.kohakutr"))
                from kohakuterrarium.terrarium.engine.engine import Terrarium

                with patch.object(Terrarium, "start", side_effect=RuntimeError("Fixture launch failure")):
                    failure = client.post("/api/workbench/copy-setup", json=live)
                self.assertEqual(failure.status_code, 400, failure.text)
                self.assertEqual(set(scratch.glob("*.kohakutr")), before)
                graphs = client.get("/api/runtime/graph").json()["graphs"]
                self.assertEqual({entry["graph_id"] for entry in graphs}, {graph, copied.json()["session_id"]})
                open_sessions = client.get("/api/workbench/workspace").json()["sessions"]
                saved_name = next(row["saved_name"] for row in open_sessions if row["runtime_id"] == graph)
                self.assertTrue(saved_name)
                stopped = client.delete(f"/api/sessions/active/{graph}")
                self.assertEqual(stopped.status_code, 200, stopped.text)

                copied = client.post("/api/workbench/copy-setup", json={
                    "saved_name": saved_name, "project_id": project_id,
                })
                self.assertEqual(copied.status_code, 200, copied.text)
                self.assert_setup_copy(client, copied.json()["session_id"], project_dir)
                resumed = client.post(f"/api/sessions/{saved_name}/resume", json={})
                self.assertEqual(resumed.status_code, 200, resumed.text)
                restored = resumed.json()["session"]
                self.assertEqual({node["pwd"] for node in restored["creatures"]}, {str(project_dir)})

    def assert_setup_copy(self, client, graph_id, directory):
        topology = client.get("/api/runtime/graph").json()["graphs"]
        graph = next(item for item in topology if item["graph_id"] == graph_id)
        nodes = {entry["name"]: entry for entry in graph["creatures"]}
        self.assertEqual(set(nodes), {"coordinator", "reviewer", "verifier"})
        self.assertEqual({entry["pwd"] for entry in nodes.values()}, {str(directory)})
        self.assertEqual(nodes["coordinator"]["send_channels"], ["review"])
        self.assertIn("review", nodes["reviewer"]["listen_channels"])
        self.assertEqual(graph["output_edges"][0]["to_creature_id"], nodes["reviewer"]["creature_id"])
        history = client.get(f"/api/sessions/{graph_id}/creatures/ch:review/history").json()
        self.assertEqual(history["messages"], [])

    def test_wire_activity_preserves_full_content_and_distinct_deliveries(self):
        with self.client():
            from kohakuterrarium.terrarium.wiring.output import notify_inbound_delivery

            activity = []
            agent = SimpleNamespace(output_router=SimpleNamespace(
                notify_activity=lambda kind, detail, metadata: activity.append((kind, metadata)),
            ))
            content = "Long direct message. " * 24
            for _ in range(2):
                notify_inbound_delivery(
                    agent, source="coordinator", to="reviewer", content=content,
                    with_content=True, source_event_type="group_send", turn_index=1,
                )
            self.assertEqual([event[0] for event in activity], ["wire_inbound", "wire_inbound"])
            self.assertEqual([event[1]["content"] for event in activity], [content, content])
            self.assertNotEqual(activity[0][1]["delivery_id"], activity[1][1]["delivery_id"])

    def test_derived_model_presets_are_isolated_and_idempotent(self):
        with self.client():
            from kohakuterrarium.llm.profiles.resolve import create_preset, resolve_controller_llm
            from kohakuterrarium.llm.profiles.types import LLMPreset
            from workbench.configuration import effective_selector

            create_preset(LLMPreset(name="workbench-test", provider="openai", model="test-model", temperature=0.7))
            base = "openai/workbench-test"
            first = effective_selector("first", base, {"temperature": 0.2, "top_p": 0.8})
            second = effective_selector("second", base, {"temperature": 0.9, "max_output": 1000})
            self.assertEqual(first, effective_selector("first", base, {"temperature": 0.2, "top_p": 0.8}))
            self.assertNotEqual(first, second)
            resolved = resolve_controller_llm({}, llm=first)
            self.assertEqual(resolved.temperature, 0.2)
            self.assertEqual(resolved.extra_body["top_p"], 0.8)
            self.assertEqual(resolve_controller_llm({}, llm=second).max_output, 1000)
            self.assertEqual(resolve_controller_llm({}, llm=base).temperature, 0.7)
            with self.assertRaisesRegex(ValueError, "top_k is unavailable"):
                effective_selector("first", base, {"top_k": 12})
