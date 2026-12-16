"""Read and update the configuration of a local Creature."""

import asyncio
import hashlib
import json
import re
from pathlib import Path
from weakref import WeakValueDictionary

import yaml
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from kohakuterrarium.api.deps import get_service
from kohakuterrarium.bootstrap.subagents import create_subagent_config
from kohakuterrarium.core.config.serde import pack_agent_config
from kohakuterrarium.core.config.types import AgentConfig, SubAgentConfigItem
from kohakuterrarium.core.agent.tools.enablement import framework_tool_warning
from kohakuterrarium.core.agent.tools.options import agent_tool_inventory
from kohakuterrarium.llm.anthropic.format import model_accepts_sampling
from kohakuterrarium.llm.profiles.resolve import create_preset, get_profile, resolve_controller_llm
from kohakuterrarium.llm.profiles.types import LLMPreset
from kohakuterrarium.prompt.template import render_template_safe
from kohakuterrarium.studio._runtime import as_engine
from kohakuterrarium.studio.identity.llm.profiles import get_preset_definition
from kohakuterrarium.studio.sessions.registry import session_pwd

from workbench.sessions import graph_project, graph_store, project_directory
from workbench.model_speed import display_selector, normal_selector

router = APIRouter(prefix="/sessions/{graph_id}/creatures/{creature_id}")
SETTINGS_KEY = "workbench_settings"
SETTINGS_LOCKS = WeakValueDictionary()
SUBAGENT_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,39}$")
MODEL_FIELDS = (
    "llm_profile", "model", "provider", "variation", "variation_selections", "auth_mode",
    "temperature", "max_tokens", "reasoning_effort", "service_tier", "extra_body", "retry_policy",
)
PROMPT_VARIABLES = {
    "agent_name": "The Creature's name.",
    "creature_name": "The Creature's name (same as agent_name).",
    "pwd": "The Creature's working directory.",
    "model": "The active model identifier.",
    "tools": "The tools currently visible to the Creature.",
}


class Sampling(BaseModel):
    temperature: float | None = Field(None, ge=0, le=2)
    top_p: float | None = Field(None, gt=0, le=1)
    top_k: int | None = Field(None, gt=0)
    max_output: int | None = Field(None, gt=0)
    reasoning_effort: str | None = None


class SettingsUpdate(BaseModel):
    prompt: str
    model: str = ""
    parameters: Sampling = Field(default_factory=Sampling)
    tools: dict[str, bool] = Field(default_factory=dict)
    root: bool


class ModelSettingsUpdate(BaseModel):
    model: str | None = Field(None, min_length=1)
    reasoning_effort: str | None = None


class PathRequest(BaseModel):
    path: str


class CommandRequest(BaseModel):
    command: str
    args: str = ""


class SubAgentRequest(BaseModel):
    name: str
    description: str = ""
    tools: list[str] = Field(default_factory=list)
    can_modify: bool = False
    interactive: bool = False
    system_prompt: str = ""


def creature_for(service, graph_id, creature_id):
    try:
        creature = as_engine(service).get_creature(creature_id)
    except KeyError as error:
        raise HTTPException(404, "Creature not found") from error
    if creature.graph_id != graph_id:
        raise HTTPException(404, "Creature not found in this session")
    return creature


def ensure_idle(agent):
    if agent.is_processing:
        raise HTTPException(409, "Wait for the Creature to finish before applying changes")


def ensure_persistent(service, graph_id):
    if graph_store(service, graph_id) is None:
        raise HTTPException(409, "This Creature has no persistent session")


def project_for(service, graph_id):
    project = graph_project(service, graph_id)
    if project:
        return project
    root = session_pwd(service, graph_id)
    if not root:
        raise HTTPException(409, "This session has no project directory")
    return {"path": root}


def profile_capabilities(profile):
    if profile is None:
        return {}
    model = profile.model.lower()
    backend = profile.backend_type
    reasoning = {}
    preset = get_preset_definition(profile.name, profile.provider)
    groups = preset.variation_groups if preset else {}
    choices = next((groups[key] for key in ("reasoning", "thinking", "effort") if groups.get(key)), {})
    if choices:
        # Only expose legacy top-level overrides for matching wire formats.
        levels = [patch["reasoning_effort"] for patch in choices.values() if set(patch) == {"reasoning_effort"}]
        if levels:
            reasoning["reasoning_effort"] = levels
    elif profile.reasoning_effort or backend in {"openai-codex", "openai-codex-chatgpt", "codex-oauth"}:
        reasoning["reasoning_effort"] = ["none", "minimal", "low", "medium", "high", "xhigh"]
    anthropic = backend.startswith("anthropic")
    openai = backend == "openai"
    sampling = (anthropic and model_accepts_sampling(model)) or (
        openai and not model.startswith(("gpt-5", "o1", "o3", "o4"))
    )
    return {
        **({"temperature": True, "top_p": True} if sampling else {}),
        **({"top_k": True} if (anthropic and sampling) or "top_k" in profile.extra_body else {}),
        **({"max_output": True} if anthropic or openai else {}),
        **reasoning,
    }


@router.get("/model-capabilities")
def model_capabilities(model: str):
    return profile_capabilities(resolve_controller_llm({}, llm=model))


def settings_for(service, creature):
    store = graph_store(service, creature.graph_id)
    return dict((store.meta.get(SETTINGS_KEY) or {}).get(creature.creature_id, {})) if store else {}


def save_settings(service, creature, values):
    store = graph_store(service, creature.graph_id)
    if store is None:
        raise HTTPException(409, "This Creature has no persistent session")
    all_settings = dict(store.meta.get(SETTINGS_KEY) or {})
    all_settings[creature.creature_id] = values
    store.meta[SETTINGS_KEY] = all_settings
    store.flush()


def available_model_choices(selector):
    """Drop retired effort and speed choices from an existing Creature's picker."""
    if not selector or "@" not in selector:
        return selector
    base, _, suffix = selector.partition("@")
    preset = get_preset_definition(base)
    if not preset:
        return selector
    # KT stores canonical group=option pairs. Leave context aliases and
    # provider-specific groups untouched, and validate new requests normally.
    retained = []
    for choice in suffix.split(","):
        group, _, option = choice.partition("=")
        if group in {"reasoning", "thinking", "effort", "speed"} and option not in preset.variation_groups.get(group, {}):
            continue
        retained.append(choice)
    return base + ("@" + ",".join(retained) if retained else "")


def describe(service, creature):
    agent = creature.agent
    saved = settings_for(service, creature)
    selected = agent.llm_identifier()
    original = saved.get("model", selected) if selected == saved.get("effective_model") else selected
    model = available_model_choices(original)
    # KT may reorder options or bind a derived profile for sampling overrides.
    effective = model if original == selected else available_model_choices(selected)
    profile = resolve_controller_llm({}, llm=effective) if effective else None
    tools = [
        {
            "name": item["name"],
            "enabled": item.get("enabled", True),
            "description": item.get("description", ""),
            "origin": item.get("origin", {}),
            # Empty for ordinary tools; a framework tool explains what its switch turns off.
            "warning": framework_tool_warning(item["name"]),
        }
        for item in agent_tool_inventory(agent)
    ]
    return {
        "prompt": agent.config.system_prompt,
        "model": display_selector(model) if model else model,
        "fast_mode": bool(profile and (profile.selected_variations.get("speed") == "fast"
                                      or "priority" in (profile.service_tier, profile.extra_body.get("service_tier")))),
        "effective_model": selected,
        "effective_reasoning_effort": profile.reasoning_effort if profile else None,
        "context_window": profile.context_window if profile else None,
        "parameters": saved.get("parameters", {}) if selected == saved.get("effective_model") else {},
        "capabilities": profile_capabilities(profile),
        "tools": tools,
        "root": creature.is_privileged,
        "pending_root": saved.get("root", creature.is_privileged),
        "pwd": creature.build_pwd,
        "saved_path": saved.get("saved_path", ""),
    }


@router.get("/settings")
def get_settings(graph_id: str, creature_id: str, service=Depends(get_service)):
    return describe(service, creature_for(service, graph_id, creature_id))


def prompt_before_suffixes(text, managed, appends):
    """Recover the aggregate from KT's ordered, known suffixes."""
    sections = list(managed.values())
    suffixes = [section.rstrip() for section in sections[:-1]] + sections[-1:] + appends
    for suffix in reversed(suffixes):
        separator = "\n\n" + suffix
        if not text.endswith(separator):
            return None
        text = text[: -len(separator)]
    return text


def prompt_range_data(region):
    return {
        "startLine": region.start_line,
        "endLine": region.end_line,
        "children": [prompt_range_data(child) for child in region.children],
    }


def prompt_sections(agent):
    """Describe the current system prompt and the template variables KT supplies."""
    base = agent.config.system_prompt or ""
    override = getattr(agent, "_system_prompt_override", None)
    text = agent.get_system_prompt()
    managed = getattr(agent, "_managed_prompt_sections", None) or {}
    appends = list(getattr(agent, "_system_prompt_appends", None) or [])
    assembly = getattr(agent, "_prompt_assembly", None)
    if assembly is not None:
        variable_names = assembly.variable_names
    else:
        has_tools = getattr(agent, "registry", None) and getattr(agent.config, "include_tools_in_prompt", False)
        variable_names = tuple(name for name in PROMPT_VARIABLES if name != "tools" or has_tools)

    framework = override or ""
    framework_ranges = ()
    framework_complete = override is not None
    if override is None:
        aggregate = prompt_before_suffixes(text, managed, appends)
        if assembly is not None:
            built = assembly.text.rstrip() if managed else assembly.text
            if aggregate == built:
                framework = assembly.framework
                framework_ranges = getattr(assembly, "framework_ranges", ())
                framework_complete = assembly.framework_complete
        elif aggregate is not None and not any(marker in base for marker in ("{{", "{%", "{#")):
            # The older runtime exposes a reliable boundary for plain text only.
            rendered = render_template_safe(base)
            if aggregate.startswith(rendered):
                remainder = aggregate[len(rendered):]
                if not remainder or remainder.startswith("\n\n"):
                    framework = remainder.lstrip("\n")
                    framework_complete = True
    return {
        "text": text,
        "base": base,
        "framework": framework,
        "framework_ranges": [prompt_range_data(region) for region in framework_ranges],
        "framework_complete": framework_complete,
        "graph": managed.get("runtime-graph", ""),
        "managed_sections": [{"owner": owner, "text": section} for owner, section in managed.items()],
        "appends": appends,
        "variables": [
            {"name": name, "description": PROMPT_VARIABLES[name]}
            for name in variable_names if name in PROMPT_VARIABLES
        ],
        # An external host can replace the whole prompt; edits to the base then do not apply.
        "overridden": override is not None,
    }


@router.get("/system-prompt")
async def system_prompt(graph_id: str, creature_id: str, service=Depends(get_service)):
    return prompt_sections(creature_for(service, graph_id, creature_id).agent)


def waiting_prompts(agent):
    """List the interactive prompts the Creature is still waiting on.

    A websocket attachment receives a widget frame only when its prompt opens, so a
    page reload or a reconnect loses a prompt that is still waiting. The widget
    service keeps one pending reply per event id, and a record with what the frame
    carried. A KT change to either leaves the list empty.
    """
    widgets = getattr(getattr(agent, "output_router", None), "widgets", None)
    pending = getattr(widgets, "pending_replies", None)
    registry = getattr(widgets, "registry", None)
    if not isinstance(pending, dict) or registry is None:
        return []
    prompts = []
    for event_id in pending:
        record = registry.get(event_id)
        if record is None or record.closed or not record.interactive:
            continue
        prompts.append({
            "event_id": event_id,
            "renderer": record.renderer,
            "spec": record.spec if isinstance(record.spec, dict) else {},
            "surface": record.surface,
        })
    return prompts


def awaiting_widgets(agent):
    """Snapshot one-shot waits. KT emits 'awaiting' live but omits it from history.

    KT 2.2.5 has no public registry iterator. If the layout changes, omit the
    snapshot so a client can still rely on live frames. Specs and saved state
    belong to the paged history, not the registry.
    """
    widgets = getattr(getattr(agent, "output_router", None), "widgets", None)
    records = getattr(getattr(widgets, "registry", None), "_records", None)
    if not isinstance(records, dict):
        return None
    waiting = []
    for event_id, record in list(records.items()):
        if getattr(record, "renderer", None) not in ("kt.ui", "kt.app") or record.closed:
            continue
        consumers = getattr(record, "consumers", None)
        if consumers is None or any(not hasattr(consumer, "once") for consumer in consumers):
            return None
        if any(consumer.once for consumer in consumers):
            waiting.append({"event_id": event_id, "title": record.title})
    return waiting


@router.get("/turn-state")
async def turn_state(graph_id: str, creature_id: str, service=Depends(get_service)):
    agent = creature_for(service, graph_id, creature_id).agent
    state = {"processing": bool(agent.is_processing), "prompts": waiting_prompts(agent)}
    waiting = awaiting_widgets(agent)
    if waiting is not None:
        state["awaiting_widgets"] = waiting
    return state


def subagent_items(agent):
    return {item.name: item for item in agent.config.subagents}


def describe_subagents(agent):
    """List the registered sub-agents with where each one comes from."""
    items = subagent_items(agent)
    listed = []
    for name in agent.subagent_manager.list_subagents():
        config = agent.subagent_manager.get_config(name)
        if config is None:
            continue
        item = items.get(name)
        if item is None or item.type == "builtin":
            source = "fork" if name == "fork" else "builtin"
        elif item.type == "custom" and not item.module:
            source = "custom"
        else:
            source = "package"
        listed.append({
            "name": name,
            "description": config.description,
            "tools": list(config.tools),
            "can_modify": bool(config.can_modify),
            "interactive": bool(config.interactive),
            "system_prompt": config.system_prompt,
            "source": source,
            "editable": source == "custom",
        })
    return listed


def check_subagent(agent, name, req, *, replacing):
    if not SUBAGENT_NAME.match(name):
        raise HTTPException(400, "Use letters, digits and underscores for the sub-agent name")
    registered = agent.subagent_manager.list_subagents()
    if replacing and name not in registered:
        raise HTTPException(404, "Sub-agent not found")
    if not replacing and name in registered:
        raise HTTPException(409, f"A sub-agent named {name} already exists")
    if not req.description.strip():
        raise HTTPException(400, "Describe what the sub-agent does")
    loaded = {item["name"] for item in agent_tool_inventory(agent)}
    missing = [tool for tool in req.tools if tool not in loaded]
    if missing:
        raise HTTPException(400, f"These tools are not loaded on this Creature: {', '.join(missing)}")


def install_subagent(agent, name, req):
    """Register an inline custom sub-agent and keep its config entry for snapshots and export."""
    options = {"system_prompt": req.system_prompt.strip()} if req.system_prompt.strip() else {}
    item = SubAgentConfigItem(
        name=name,
        type="custom",
        description=req.description.strip(),
        tools=list(dict.fromkeys(req.tools)),
        can_modify=req.can_modify,
        interactive=req.interactive,
        options=options,
    )
    config = create_subagent_config(item, getattr(agent, "_loader", None))
    if config is None:
        raise HTTPException(400, "The sub-agent configuration could not be built")
    entries = list(agent.config.subagents)
    index = next((position for position, entry in enumerate(entries) if entry.name == name), None)
    if index is None:
        entries.append(item)
    else:
        entries[index] = item
    agent.config.subagents = entries
    # Both registries matter: the manager runs the sub-agent, the registry lets the
    # parser and the native tool schema see its name.
    agent.subagent_manager.register(config)
    agent.registry.register_subagent(name, config)
    agent.refresh_system_prompt()


@router.get("/subagents")
def list_subagents(graph_id: str, creature_id: str, service=Depends(get_service)):
    return {"subagents": describe_subagents(creature_for(service, graph_id, creature_id).agent)}


@router.post("/subagents")
async def create_subagent(graph_id: str, creature_id: str, req: SubAgentRequest, service=Depends(get_service)):
    creature = creature_for(service, graph_id, creature_id)
    async with SETTINGS_LOCKS.setdefault((graph_id, creature_id), asyncio.Lock()):
        ensure_idle(creature.agent)
        ensure_persistent(service, graph_id)
        name = req.name.strip()
        check_subagent(creature.agent, name, req, replacing=False)
        install_subagent(creature.agent, name, req)
        await as_engine(service).checkpoint_graph(graph_id)
    return {"subagents": describe_subagents(creature.agent)}


@router.put("/subagents/{name}")
async def update_subagent(
    graph_id: str, creature_id: str, name: str, req: SubAgentRequest, service=Depends(get_service),
):
    creature = creature_for(service, graph_id, creature_id)
    async with SETTINGS_LOCKS.setdefault((graph_id, creature_id), asyncio.Lock()):
        ensure_idle(creature.agent)
        ensure_persistent(service, graph_id)
        check_subagent(creature.agent, name, req, replacing=True)
        item = subagent_items(creature.agent).get(name)
        if item is None or item.type != "custom" or item.module:
            raise HTTPException(409, "Only custom sub-agents can be edited")
        install_subagent(creature.agent, name, req)
        await as_engine(service).checkpoint_graph(graph_id)
    return {"subagents": describe_subagents(creature.agent)}


def effective_selector(creature_id, selector, values):
    selector = normal_selector(selector)
    profile = resolve_controller_llm({}, llm=selector)
    if profile is None:
        raise ValueError(f"Model profile not found: {selector}")
    capabilities = profile_capabilities(profile)
    for name, value in values.items():
        if name not in capabilities:
            raise ValueError(f"{name} is unavailable for {selector}")
        if name == "reasoning_effort" and value not in capabilities[name]:
            raise ValueError(f"Unsupported reasoning effort: {value}")
    if not values:
        return selector
    if profile.backend_type.startswith("anthropic") and "temperature" in values and "top_p" in values:
        raise ValueError("For this provider, set temperature or top_p")
    extra_body = dict(profile.extra_body)
    extra_body.update({key: values[key] for key in ("top_p", "top_k") if key in values})
    preset = LLMPreset(
        name="", model=profile.model, provider=profile.provider,
        max_context=profile.max_context, context_window=profile.context_window,
        max_output=values.get("max_output", profile.max_output),
        temperature=values.get("temperature", profile.temperature),
        reasoning_effort=values.get("reasoning_effort", profile.reasoning_effort),
        service_tier=profile.service_tier, extra_body=extra_body,
        retry_policy=profile.retry_policy, provider_native_tools=profile.backend_native_tools or None,
    )
    encoded = json.dumps([creature_id, selector, preset.to_dict()], sort_keys=True)
    preset.name = "workbench-" + hashlib.sha256(encoded.encode()).hexdigest()[:20]
    if get_profile(preset.name, preset.provider) is None:
        create_preset(preset)
    return f"{preset.provider}/{preset.name}"


def persist_selector(agent, selector):
    defaults = AgentConfig(name=agent.config.name, llm_profile=selector)
    for field in MODEL_FIELDS:
        setattr(agent.config, field, getattr(defaults, field))
    if isinstance(getattr(agent, "_llm_spec", None), str):
        agent._llm_spec = selector


@router.put("/settings")
async def apply_settings(graph_id: str, creature_id: str, req: SettingsUpdate, service=Depends(get_service)):
    creature = creature_for(service, graph_id, creature_id)
    async with SETTINGS_LOCKS.setdefault((graph_id, creature_id), asyncio.Lock()):
        return await update_settings(service, creature, req, describe(service, creature))


@router.patch("/settings")
async def apply_model_settings(graph_id: str, creature_id: str, req: ModelSettingsUpdate, service=Depends(get_service)):
    creature = creature_for(service, graph_id, creature_id)
    async with SETTINGS_LOCKS.setdefault((graph_id, creature_id), asyncio.Lock()):
        ensure_idle(creature.agent)
        original = describe(service, creature)
        selected = req.model or original["model"]
        profile = resolve_controller_llm({}, llm=selected) if selected else None
        if profile is None:
            raise HTTPException(400, f"Model profile not found: {selected}")
        supported = profile_capabilities(profile)
        efforts = supported.get("reasoning_effort", [])
        values = {key: val for key, val in original["parameters"].items() if key in supported}
        if values.get("reasoning_effort") not in efforts:
            values.pop("reasoning_effort", None)
        if "reasoning_effort" in req.model_fields_set:
            if req.reasoning_effort is None:
                values.pop("reasoning_effort", None)
            elif req.reasoning_effort in efforts:
                values["reasoning_effort"] = req.reasoning_effort
            else:
                raise HTTPException(400, f"Unsupported reasoning effort: {req.reasoning_effort}")
        if profile.backend_type.startswith("anthropic") and "temperature" in values:
            values.pop("top_p", None)
        update = SettingsUpdate(prompt=original["prompt"], model=selected, parameters=Sampling(**values), root=original["pending_root"])
        return await update_settings(service, creature, update, original)


async def update_settings(service, creature, req, original):
    graph_id = creature.graph_id
    agent = creature.agent
    ensure_idle(agent)
    ensure_persistent(service, graph_id)
    saved = settings_for(service, creature)
    known_tools = {item["name"] for item in original["tools"]}
    if set(req.tools) - known_tools:
        raise HTTPException(400, "Reload settings to see the current tools")
    values = req.parameters.model_dump(exclude_none=True)
    previous = agent.llm_identifier()
    previous_values = {field: getattr(agent.config, field) for field in MODEL_FIELDS}
    previous_spec = getattr(agent, "_llm_spec", None)
    try:
        selected = req.model or original["model"]
        next_model = previous
        if values or (selected and selected != previous) or original["parameters"]:
            next_model = effective_selector(creature.creature_id, selected, values)
        if next_model != previous:
            next_model = agent.switch_model(next_model)
            persist_selector(agent, next_model)
        agent.config.system_prompt = req.prompt
        for tool, enabled in req.tools.items():
            agent.set_tool_enabled(tool, enabled)
        agent.refresh_system_prompt()
        await as_engine(service).checkpoint_graph(graph_id)
        save_settings(service, creature, {
            **saved, "model": selected,
            "effective_model": next_model, "parameters": values, "root": req.root,
        })
    except (ValueError, RuntimeError) as error:
        if previous and agent.llm_identifier() != previous:
            agent.switch_model(previous)
        for field, value in previous_values.items():
            setattr(agent.config, field, value)
        if isinstance(previous_spec, str):
            agent._llm_spec = previous_spec
        for item in original["tools"]:
            if item["name"] in req.tools:
                agent.set_tool_enabled(item["name"], item["enabled"])
        agent.config.system_prompt = original["prompt"]
        agent.refresh_system_prompt()
        raise HTTPException(400, str(error)) from error
    return describe(service, creature)


async def change_directory(service, creature, value):
    ensure_idle(creature.agent)
    project = project_for(service, creature.graph_id)
    pwd = project_directory(project, value)
    try:
        return await service.set_working_dir(creature.creature_id, pwd)
    except (ValueError, RuntimeError) as error:
        raise HTTPException(409, str(error)) from error


@router.put("/working-directory")
async def working_directory(graph_id: str, creature_id: str, req: PathRequest, service=Depends(get_service)):
    creature = creature_for(service, graph_id, creature_id)
    return {"pwd": await change_directory(service, creature, req.path)}


@router.post("/command")
async def command(graph_id: str, creature_id: str, req: CommandRequest, service=Depends(get_service)):
    creature = creature_for(service, graph_id, creature_id)
    if req.command in {"workspace", "cd", "cwd", "pwd"}:
        pwd = await service.get_working_dir(creature_id)
        path = req.args.strip().strip('"')
        if path:
            pwd = await change_directory(service, creature, str(Path(pwd) / path))
        return {"output": pwd}
    previous = creature.agent.llm_identifier()
    result = await service.execute_command(
        creature_id, req.command, req.args, principal="user:local", is_operator=True,
    )
    if req.command == "model" and not result.get("error"):
        selector = creature.agent.llm_identifier()
        if selector and selector != previous:
            persist_selector(creature.agent, selector)
            await as_engine(service).checkpoint_graph(graph_id)
    return result


@router.post("/export")
def export_settings(graph_id: str, creature_id: str, req: PathRequest, service=Depends(get_service)):
    creature = creature_for(service, graph_id, creature_id)
    project = project_for(service, graph_id)
    name = Path(req.path)
    if not req.path or name.suffix.lower() not in {".yaml", ".yml"}:
        raise HTTPException(400, "Choose a .yaml or .yml file in the project")
    directory = Path(project_directory(project, str(name.parent)))
    target = directory / name.name
    agent = creature.agent
    data = pack_agent_config(agent.config)
    source = creature.config_ref or creature.source_ref
    for key in ("agent_path", "package_config_refs", "system_prompt_file", "prompt_context_files", "session_key"):
        data.pop(key, None)
    if source and (source.startswith("@pkg/") or Path(source).is_dir()):
        data["base_config"] = source
        data["prompt_mode"] = "replace"
    selector = agent.llm_identifier()
    if selector and resolve_controller_llm({}, llm=selector):
        data["llm"] = selector
    disabled = agent.disabled_tools
    data["tools"] = [tool for tool in data.get("tools", []) if tool.get("name") not in disabled]
    for collection in ("tools", "triggers", "subagents"):
        data[collection] = [yaml_module(entry) for entry in data[collection]]
    data["input"] = yaml_module(data["input"])
    output = data["output"]
    output["named_outputs"] = {
        key: yaml_module(value) for key, value in output["named_outputs"].items()
    }
    data["output"] = yaml_module(output)
    try:
        with target.open("x", encoding="utf-8") as handle:
            yaml.safe_dump(data, handle, allow_unicode=True, sort_keys=False)
    except FileExistsError as error:
        raise HTTPException(409, "A file already exists at that path") from error
    except (OSError, yaml.YAMLError) as error:
        raise HTTPException(400, str(error)) from error
    save_settings(service, creature, {**settings_for(service, creature), "saved_path": str(target)})
    return {"path": str(target)}


def yaml_module(entry):
    """Flatten options into the shape KT's YAML loader expects."""
    result = {**entry}
    if options := result.pop("options", None):
        result.update(options)
    if class_name := result.pop("class_name", None):
        result["class"] = class_name
    if config_name := result.pop("config_name", None):
        result["config"] = config_name
    return result
