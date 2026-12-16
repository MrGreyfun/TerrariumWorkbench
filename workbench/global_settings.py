"""Workbench settings operations that are not available through KT's API."""

import asyncio
import re
from contextlib import aclosing
from time import monotonic
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from kohakuterrarium.api.auth import verify_admin_token
from kohakuterrarium.api.routes.identity.llm import ProfileRequest
from kohakuterrarium.bootstrap.llm import create_llm_from_profile_name
from kohakuterrarium.llm.catalog_cache import cached_discover_models
from kohakuterrarium.llm.discovery import ModelDiscoveryError
from kohakuterrarium.llm.presets.catalog import get_all_presets
from kohakuterrarium.llm.presets.drafts import draft_kind, draft_with_matches, matching_presets
from kohakuterrarium.llm.presets.store import load_presets
from kohakuterrarium.llm.profiles.backends import load_backends, load_yaml_store, profile_update
from kohakuterrarium.llm.profiles.resolve import PresetAlreadyExists, _write_profile
from kohakuterrarium.llm.profiles.types import LLMPreset
from kohakuterrarium.llm.profiles.variations import normalize_variation_selections, parse_variation_selector
from kohakuterrarium.studio.identity.llm.profiles import get_preset_definition
from kohakuterrarium.studio.identity.llm.default import resolve_and_set_default

from workbench.model_speed import display_selector, normal_selector

router = APIRouter(prefix="/settings")


def _catalog_presets():
    # Creature-specific overrides share KT's preset store with user-facing aliases.
    return {key: preset for key, preset in load_presets().items()
            if not re.fullmatch(r"workbench-[0-9a-f]{20}", key[1])}


def _discovery_rows(provider, models):
    kind = draft_kind(load_backends().get(provider))
    shipped, saved = get_all_presets(), _catalog_presets()
    rows = []
    for model in models:
        draft, matches = draft_with_matches(provider, model, kind, shipped, saved)
        rows.append({"id": model.id, "name": model.name, "preset": draft,
                     "has_preset": bool(matches), "preset_choices": matches})
    return rows


@router.post("/backends/{provider}/models", dependencies=[Depends(verify_admin_token)])
async def discover_models(provider: str, refresh: bool = False):
    try:
        snapshot = await cached_discover_models(provider, refresh=refresh)
    except ModelDiscoveryError as error:
        raise HTTPException(error.status, str(error)) from None
    rows = await asyncio.to_thread(_discovery_rows, provider, snapshot.models)
    return {"models": rows, "fetched_at": snapshot.fetched_at_iso}


@router.get("/preset-options")
def preset_options():
    """Return editable fields omitted from KT's public model catalog."""
    options = {
        key: {
            "provider_native_tools": row.get("provider_native_tools"),
            "context_aliases": row.get("context_aliases") or {},
            "retry_policy": row.get("retry_policy"),
            "has_shipped_preset": True,
        }
        for key, row in get_all_presets().items()
    }
    for key, preset in load_presets().items():
        options[key] = {
            "provider_native_tools": preset.provider_native_tools,
            "context_aliases": preset.context_aliases,
            "retry_policy": preset.retry_policy,
            "has_shipped_preset": key in options,
        }
    return {
        "presets": {f"{provider}/{name}": row for (provider, name), row in options.items()},
        "configured_default": display_selector(load_yaml_store().get("default_model") or ""),
    }


class DefaultMerge(BaseModel):
    selector: str
    groups: list[Literal["reasoning", "thinking", "effort", "speed"]] = Field(min_length=1)


class PresetRequest(ProfileRequest):
    retry_policy: dict | None = None
    merge_default: DefaultMerge | None = None


def _merge_default(merge: DefaultMerge, stored: LLMPreset, preset: LLMPreset):
    # profile_update holds the lock and _write_profile serializes this same
    # in-memory snapshot. No default change reaches disk if validation fails.
    snapshot = load_yaml_store()
    current = display_selector(snapshot.get("default_model") or "")
    if current != merge.selector:
        raise HTTPException(409, "The default model changed. Reload settings before saving.")
    base, options = parse_variation_selector(current)
    source = get_preset_definition(base)
    if not source or (source.provider, source.name) != (preset.provider, preset.name):
        raise HTTPException(409, "The default preset changed. Reload settings before saving.")
    choices = normalize_variation_selections(options, stored)
    if not set(merge.groups).issubset(choices):
        raise HTTPException(409, "The model options changed. Reload settings before saving.")
    remaining = {key: value for key, value in choices.items() if key not in merge.groups}
    normalize_variation_selections(remaining, preset)
    suffix = ",".join(f"{key}={value}" for key, value in remaining.items())
    snapshot["default_model"] = f"{preset.provider}/{preset.name}" + (f"@{suffix}" if suffix else "")


@router.post("/profiles", dependencies=[Depends(verify_admin_token)])
def save_preset(body: PresetRequest):
    """Save the KT profile fields plus the retry policy omitted by KT's route."""
    if not all(value.strip() for value in (body.name, body.model, body.provider)):
        raise HTTPException(400, "Name, model, and provider are required.")
    if body.catalog_model_id is not None and (not body.create_only or body.catalog_model_id != body.model):
        raise HTTPException(400, "A catalog save requires create_only and its original model ID.")
    fields = body.model_dump(exclude={"create_only", "catalog_model_id", "merge_default"})
    fields["extra_body"] = fields["extra_body"] or {}
    try:
        with profile_update():
            stored = get_preset_definition(body.name, body.provider)
            if body.create_only and stored:
                raise PresetAlreadyExists("A preset with this name already exists.")
            if body.catalog_model_id is not None and matching_presets(
                body.provider, body.model, get_all_presets(), _catalog_presets()
            ):
                raise PresetAlreadyExists("A matching preset now exists. Reload models and open it.")
            if stored:
                if fields["context_window"] is None:
                    fields["context_window"] = stored.context_window
                if "retry_policy" not in body.model_fields_set:
                    fields["retry_policy"] = stored.retry_policy
            preset = LLMPreset(**fields)
            if not body.create_only:
                preset.inherit_context_fold(stored)
            if body.merge_default:
                if not stored or body.create_only:
                    raise HTTPException(409, "Only an existing default preset can import model options.")
                _merge_default(body.merge_default, stored, preset)
            _write_profile(preset)
    except PresetAlreadyExists as error:
        raise HTTPException(409, str(error)) from None
    except ValueError as error:
        status = 404 if str(error).startswith("Provider not found") else 400
        raise HTTPException(status, str(error)) from None
    return {"status": "saved", "name": body.name, "provider": body.provider}


class ModelTestRequest(BaseModel):
    model: str = Field(min_length=1, max_length=512)


@router.post("/normal-default", dependencies=[Depends(verify_admin_token)])
def normal_default(body: ModelTestRequest):
    try:
        identifier, error = resolve_and_set_default(normal_selector(body.model))
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    if error:
        raise HTTPException(400, error)
    return {"status": "set", "default_model": display_selector(identifier)}


@router.post("/test-model", dependencies=[Depends(verify_admin_token)])
async def test_model(body: ModelTestRequest):
    """Send a short isolated prompt using the saved KT model and credentials."""
    owner, _, name = body.model.partition("/")
    if not owner.strip() or not name.strip():
        raise HTTPException(400, "Select a provider-qualified model.")
    start = monotonic()
    provider = None
    try:
        async with asyncio.timeout(30):
            provider = create_llm_from_profile_name(normal_selector(body.model))
            limit = min(provider.config.max_tokens or 256, 256)
            messages = [{"role": "user", "content": "Reply with OK."}]
            received_text = False
            async with aclosing(provider.chat(messages, max_tokens=limit)) as stream:
                async for chunk in stream:
                    received_text = received_text or bool(chunk.strip())
            if not received_text:
                raise HTTPException(502, "The provider returned no text.")
    except TimeoutError:
        raise HTTPException(504, "The provider did not finish within 30 seconds.") from None
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            502, "Model test failed. Check the provider credentials, endpoint, and model access."
        ) from None
    finally:
        if provider is not None:
            try:
                async with asyncio.timeout(5):
                    await provider.close()
            except Exception:
                pass
    return {"elapsed_ms": round((monotonic() - start) * 1000)}
