import asyncio
import unittest
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException


class ModelTest(unittest.IsolatedAsyncioTestCase):
    async def check_model(self, provider):
        from workbench import global_settings

        request = global_settings.ModelTestRequest(model="demo/model@reasoning=low")
        with patch.object(global_settings, "create_llm_from_profile_name", return_value=provider) as factory:
            try:
                return await global_settings.test_model(request)
            finally:
                factory.assert_called_once_with(request.model)

    async def test_generation_uses_one_short_prompt_and_closes_the_provider(self):
        provider = self.provider()
        result = await self.check_model(provider)
        self.assertGreaterEqual(result["elapsed_ms"], 0)
        self.assertTrue(provider.closed)
        self.assertEqual(provider.calls, [
            ([{"role": "user", "content": "Reply with OK."}], {"max_tokens": 256}),
        ])

    async def test_failure_does_not_return_provider_error_or_skip_cleanup(self):
        provider = self.provider(RuntimeError("upstream payload containing a credential"))
        with self.assertRaises(HTTPException) as failure:
            await self.check_model(provider)
        self.assertEqual(failure.exception.status_code, 502)
        self.assertNotIn("upstream payload", failure.exception.detail)
        self.assertTrue(provider.closed)

    async def test_timeout_closes_the_provider(self):
        from workbench import global_settings

        provider = self.provider(delay=True)
        timeout = asyncio.timeout
        with patch.object(global_settings.asyncio, "timeout", side_effect=lambda _: timeout(0.01)):
            with self.assertRaises(HTTPException) as failure:
                await self.check_model(provider)
        self.assertEqual(failure.exception.status_code, 504)
        self.assertTrue(provider.closed)

    @staticmethod
    def provider(error=None, delay=False):
        provider = SimpleNamespace(config=SimpleNamespace(max_tokens=16000), calls=[], closed=False)

        async def chat(messages, **kwargs):
            provider.calls.append((messages, kwargs))
            if delay:
                await asyncio.sleep(1)
            if error:
                raise error
            yield "OK"

        async def close():
            provider.closed = True

        provider.chat = chat
        provider.close = close
        return provider


class PresetOptionsTest(unittest.TestCase):
    def test_normal_clears_priority_without_changing_the_source_preset(self):
        from kohakuterrarium.llm.profiles.resolve import resolve_controller_llm
        from workbench import global_settings as settings
        from workbench.configuration import effective_selector, profile_capabilities

        with TemporaryDirectory() as folder, patch.dict("os.environ", {"KT_CONFIG_DIR": folder}):
            for path in ("service_tier", "extra_body.service_tier"):
                fields = {"service_tier": "priority"} if path == "service_tier" else {"extra_body": {"service_tier": "priority"}}
                name = "priority-" + path.split(".")[0]
                settings.save_preset(settings.PresetRequest(
                    provider="openai", name=name, model="example", variation_groups={
                        "speed": {"normal": {}, "fast": {path: "priority"}},
                        "reasoning": {"ultra": {"reasoning_effort": "ultra"}},
                    }, **fields,
                ))
                base = "openai/" + name
                selector = base + "@reasoning=ultra,speed=normal"
                result = settings.normal_default(settings.ModelTestRequest(model=selector))
                self.assertEqual(result["default_model"], selector)
                self.assertEqual(settings.preset_options()["configured_default"], selector)
                for values in ({}, {"temperature": 0.3}):
                    profile = resolve_controller_llm({}, llm=effective_selector("test", selector, values))
                    self.assertFalse(profile.service_tier)
                    self.assertNotIn("service_tier", profile.extra_body)
                    self.assertEqual(profile.reasoning_effort, "ultra")
                source = resolve_controller_llm({}, llm=base)
                self.assertIn("priority", (source.service_tier, source.extra_body.get("service_tier")))
                self.assertEqual(profile_capabilities(source)["reasoning_effort"], ["ultra"])

    def test_discovery_ignores_creature_overrides_when_matching_and_importing(self):
        from kohakuterrarium.llm.discovery import DiscoveredModel
        from workbench import global_settings

        model = DiscoveredModel(id="fixture-discovered-model", max_output=1234)
        fields = {"provider": "openai", "model": model.id, "create_only": True}
        with TemporaryDirectory() as folder, patch.dict("os.environ", {"KT_CONFIG_DIR": folder}):
            for suffix in ("a", "b"):
                global_settings.save_preset(global_settings.PresetRequest(
                    **fields, name="workbench-" + suffix * 20, temperature=0.2,
                ))
            row, = global_settings._discovery_rows("openai", [model])
            self.assertFalse(row["has_preset"])
            self.assertEqual(row["preset"]["name"], model.id)
            self.assertNotEqual(row["preset"].get("temperature"), 0.2)

            request = global_settings.PresetRequest(**fields, name="workbench-custom", catalog_model_id=model.id)
            global_settings.save_preset(request)
            row, = global_settings._discovery_rows("openai", [model])
            self.assertEqual(row["preset_choices"], ["workbench-custom"])
            with self.assertRaises(HTTPException) as conflict:
                global_settings.save_preset(request)
            self.assertEqual(conflict.exception.status_code, 409)

    def test_preset_save_round_trips_advanced_fields_in_kt_store(self):
        from workbench import global_settings

        fields = {
            "provider": "openai",
            "name": "workbench-fixture",
            "model": "example-model",
            "context_window": 16384,
            "context_aliases": {"long": 16384},
            "provider_native_tools": [],
            "retry_policy": {"max_retries": 2},
        }
        with TemporaryDirectory() as folder, patch.dict("os.environ", {"KT_CONFIG_DIR": folder}):
            create = global_settings.PresetRequest(**fields, create_only=True)
            global_settings.save_preset(create)
            with self.assertRaises(HTTPException) as conflict:
                global_settings.save_preset(create)
            self.assertEqual(conflict.exception.status_code, 409)
            fields.pop("retry_policy")
            global_settings.save_preset(global_settings.PresetRequest(**fields, temperature=0.2))
            saved = global_settings.get_preset_definition("workbench-fixture", "openai")
            self.assertEqual(saved.context_window, 16384)
            self.assertEqual(saved.context_aliases, {"long": 16384})
            self.assertEqual(saved.provider_native_tools, [])
            self.assertEqual(saved.retry_policy, {"max_retries": 2})
            self.assertEqual(saved.temperature, 0.2)

    def test_combines_only_the_editable_options_with_shipped_preset_metadata(self):
        from workbench import global_settings

        shipped = {
            ("demo", "model"): {"provider_native_tools": ["test"], "api_key": "do not expose"},
            ("demo", "other"): {"context_aliases": {"long": 256000}},
        }
        saved = {
            ("demo", "model"): SimpleNamespace(provider_native_tools=[], context_aliases={}, retry_policy={"max_retries": 2}),
            ("demo", "custom"): SimpleNamespace(provider_native_tools=None, context_aliases={}, retry_policy=None),
        }
        with patch.object(global_settings, "get_all_presets", return_value=shipped), patch.object(
            global_settings, "load_presets", return_value=saved
        ), patch.object(global_settings, "load_yaml_store", return_value={"default_model": "demo/model"}):
            response = global_settings.preset_options()
        self.assertEqual(response["configured_default"], "demo/model")
        result = response["presets"]
        self.assertEqual(result["demo/model"], {
            "provider_native_tools": [], "context_aliases": {}, "retry_policy": {"max_retries": 2}, "has_shipped_preset": True,
        })
        self.assertEqual(result["demo/other"]["context_aliases"], {"long": 256000})
        self.assertFalse(result["demo/custom"]["has_shipped_preset"])
