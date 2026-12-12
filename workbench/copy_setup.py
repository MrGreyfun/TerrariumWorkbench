"""Build an independent Terrarium from declarative session setup."""

from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass, replace
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from kohakuterrarium.api.deps import get_service, resolve_request_session_dir
from kohakuterrarium.core.agent.history.selection import (
    MODEL_SELECTION_STATE_KEY,
    PLUGIN_SELECTION_STATE_KEY,
    TOOL_SELECTION_STATE_KEY,
    restore_selections,
)
from kohakuterrarium.core.agent.tools.native_tools import NATIVE_TOOL_OPTIONS_STATE_SUFFIX
from kohakuterrarium.core.agent.tools.options import TOOL_OPTIONS_STATE_SUFFIX
from kohakuterrarium.core.config.serde import pack_agent_config, unpack_agent_config
from kohakuterrarium.session.store import SessionStore
from kohakuterrarium.studio._runtime import as_engine
from kohakuterrarium.studio.persistence.store import delete_session_files, resolve_session_path_in
from kohakuterrarium.studio.persistence.viewer.paths import normalize_session_stem
from kohakuterrarium.studio.sessions import lifecycle
from kohakuterrarium.studio.sessions.registry import register_session_meta
from kohakuterrarium.terrarium.graph.manifest import capture_manifest, load_manifest

from workbench.configuration import SETTINGS_KEY, creature_for, save_settings, settings_for
from workbench.sessions import add_creature, graph_project, graph_store, project_by_id, project_directory, set_graph_project

router = APIRouter()
SETUP_STATE = (
    MODEL_SELECTION_STATE_KEY, PLUGIN_SELECTION_STATE_KEY, TOOL_SELECTION_STATE_KEY,
    NATIVE_TOOL_OPTIONS_STATE_SUFFIX, TOOL_OPTIONS_STATE_SUFFIX,
)


class CopyRequest(BaseModel):
    graph_id: str | None = None
    saved_name: str | None = None
    project_id: str
    name: str = ""
    directories: dict[str, str] = Field(default_factory=dict)
    apply_pending_roles: bool = False


def setup_state(store, name):
    # Only copy preferences. History and live state stay with the source Creature.
    return {
        suffix: deepcopy(store.state[f"{name}:{suffix}"])
        for suffix in SETUP_STATE if store and f"{name}:{suffix}" in store.state
    }


def restore_setup_state(creature, store, state):
    agent = creature.agent
    name = agent.config.name
    for suffix, value in state.items():
        if suffix != MODEL_SELECTION_STATE_KEY:
            store.state[f"{name}:{suffix}"] = value
    # The resolved config already applied the selected model at construction.
    model_key = f"{name}:{MODEL_SELECTION_STATE_KEY}"
    if model_key in store.state:
        del store.state[model_key]
    restore_selections(agent, store)
    if MODEL_SELECTION_STATE_KEY in state:
        store.state[model_key] = state[MODEL_SELECTION_STATE_KEY]
    agent.native_tool_options.apply()
    agent.tool_options.apply()


@dataclass
class CreatureCopy:
    name: str
    project_id: str | None
    pwd: str
    config: dict
    state: dict
    settings: dict


class PasteRequest(BaseModel):
    token: str
    project_id: str
    graph_id: str | None = None


@router.post("/sessions/{graph_id}/creatures/{creature_id}/copy")
async def copy_creature(graph_id: str, creature_id: str, request: Request, service=Depends(get_service)):
    creature = creature_for(service, graph_id, creature_id)
    agent = creature.agent
    project = graph_project(service, graph_id)
    state = setup_state(graph_store(service, graph_id), agent.config.name)
    config = pack_agent_config(agent.config)
    selector = state.get(MODEL_SELECTION_STATE_KEY) or getattr(agent, "_llm_spec", None)
    if isinstance(selector, str) and selector:
        config["llm_profile"] = selector
    settings = settings_for(service, creature)
    settings.pop("root", None)
    settings.pop("saved_path", None)
    # Keep potentially sensitive configuration on the server, including after source deletion.
    copies = request.app.state.creature_copies
    token = uuid4().hex
    copies[token] = CreatureCopy(
        creature.name, project and project["id"], creature.build_pwd, deepcopy(config), state, deepcopy(settings),
    )
    if len(copies) > 32:
        del copies[next(iter(copies))]
    return {"token": token}


def copy_name(service, graph_id, original):
    taken = set()
    if graph_id:
        engine = as_engine(service)
        for member in engine.get_graph(graph_id).creature_ids:
            creature = engine.get_creature(member)
            taken.update((creature.name, creature.agent.config.name))
        # Deleted Creatures may still have a namespace in the saved conversation.
        if store := graph_store(service, graph_id):
            taken.update(store.load_meta().get("agents") or [])
    base = f"{original}-copy"
    name = base
    index = 2
    while name in taken:
        name = f"{base}-{index}"
        index += 1
    return name


@router.post("/paste-creature")
async def paste_creature(
    req: PasteRequest, request: Request, service=Depends(get_service), session_dir=Depends(resolve_request_session_dir),
):
    snapshot = request.app.state.creature_copies.get(req.token)
    if snapshot is None:
        raise HTTPException(410, "Copy the Creature again before pasting")
    project = project_by_id(req.project_id, session_dir, service)
    pwd = project_directory(project, snapshot.pwd if snapshot.project_id == req.project_id else "")

    def restore(creature, store):
        restore_setup_state(creature, store, deepcopy(snapshot.state))
        if snapshot.settings:
            save_settings(service, creature, deepcopy(snapshot.settings))

    try:
        config = unpack_agent_config(deepcopy(snapshot.config))
        config.name = copy_name(service, req.graph_id, snapshot.name)
        config.output_wiring = []
        config.session_key = None
        return await add_creature(
            service, config, project=project, pwd=pwd, graph_id=req.graph_id, name=config.name, restore_setup=restore,
        )
    except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
        raise HTTPException(400, str(error)) from error


@contextmanager
def source_setup(service, req, session_dir):
    if bool(req.graph_id) == bool(req.saved_name):
        raise ValueError("Select one source session")
    if req.graph_id:
        engine = as_engine(service)
        store = graph_store(service, req.graph_id)
        manifest = capture_manifest(engine, req.graph_id)
        name = lifecycle.get_session_meta(service, req.graph_id).get("name")
        yield manifest, store, name
        return
    path = resolve_session_path_in(req.saved_name, session_dir)
    if path is None:
        raise HTTPException(404, "Saved session not found")
    store = SessionStore.open_readonly(path)
    try:
        manifest = load_manifest(store)
        if manifest is None:
            raise ValueError("This saved session has no complete graph manifest")
        yield manifest, store, store.meta.get("terrarium_name")
    finally:
        store.close()


def build_copy(service, req, session_dir, project):
    with source_setup(service, req, session_dir) as (manifest, store, name):
        members = []
        new_ids = {node.creature_id: uuid4().hex for node in manifest.creatures}
        original = {node.creature_id: node for node in manifest.creatures}
        by_name = {node.name: node.creature_id for node in manifest.creatures}
        root_id = next((node.creature_id for node in manifest.creatures if node.is_privileged), None)
        settings = dict(store.meta.get(SETTINGS_KEY) or {}) if store else {}
        if not manifest.creatures:
            raise ValueError("The source session has no Creatures")
        if set(req.directories) - new_ids.keys():
            raise ValueError("The source members changed. Preview the session again")
        for node in manifest.creatures:
            try:
                pwd = project_directory(project, req.directories.get(node.creature_id, node.pwd))
            except HTTPException as error:
                raise HTTPException(error.status_code, f"{node.name}: {error.detail}") from error
            config = node.unpack_config()
            state = setup_state(store, config.name)
            if selector := state.get(MODEL_SELECTION_STATE_KEY):
                config.llm_profile = selector
            output = []
            for edge in config.output_wiring:
                target = edge.to if edge.to in original else by_name.get(edge.to)
                if edge.to == "root" and not target:
                    target = root_id
                if not target:
                    raise ValueError(f"{node.name}: output target {edge.to!r} is missing from this graph")
                output.append(replace(edge, to=new_ids[target]))
            config.output_wiring = output
            config.session_key = None
            saved = dict(settings.get(node.creature_id) or {})
            saved.pop("saved_path", None)
            privileged = saved.get("root", node.is_privileged) if req.apply_pending_roles else node.is_privileged
            members.append((node, config, state, saved, pwd, privileged))
        return manifest, new_ids, members, req.name.strip() or f"{name or manifest.creatures[0].name} copy"


@router.post("/copy-preview")
def copy_preview(req: CopyRequest, service=Depends(get_service), session_dir=Depends(resolve_request_session_dir)):
    project = project_by_id(req.project_id, session_dir, service)
    try:
        with source_setup(service, req, session_dir) as (manifest, _, name):
            members = []
            for node in manifest.creatures:
                try:
                    pwd = project_directory(project, node.pwd)
                except HTTPException:
                    pwd = ""
                members.append({"id": node.creature_id, "name": node.name, "source_pwd": node.pwd, "pwd": pwd})
            return {"name": f"{name or manifest.creatures[0].name} copy", "members": members, "project_path": project["path"]}
    except (OSError, ValueError, KeyError, IndexError) as error:
        raise HTTPException(400, str(error)) from error


async def launch_copy(service, manifest, ids, members, name, project, *, apply_pending_roles):
    engine = as_engine(service)
    graph_id = None
    created = []
    store_name = None
    try:
        for node, config, _, _, pwd, privileged in members:
            creature = await engine.add_creature(
                config, graph=graph_id, creature_id=ids[node.creature_id], name=node.name,
                pwd=pwd, is_privileged=privileged, parent_creature_id=ids.get(node.parent_creature_id),
                io="none", start=False, strict=False, session=False,
            )
            created.append(creature)
            graph_id = creature.graph_id
        roles = {node.creature_id: privileged for node, _, _, _, _, privileged in members}
        had_root = any(node.is_privileged for node in manifest.creatures)
        has_root = any(roles.values())
        remove_report = apply_pending_roles and had_root and not has_root and any(
            channel.name == "report_to_root" and channel.description.startswith("Reports back to ")
            for channel in manifest.channels
        )
        for channel in manifest.channels:
            if not (remove_report and channel.name == "report_to_root"):
                await engine.add_channel(graph_id, channel.name, channel.description, direct=channel.direct)
        for direction, edges in (("listen", manifest.listen), ("send", manifest.send)):
            for old_id, channel in edges:
                if not (remove_report and channel == "report_to_root"):
                    await service.wire_creature(graph_id, ids[old_id], channel, direction)
        if apply_pending_roles:
            for node in manifest.creatures:
                if roles[node.creature_id] and not node.is_privileged:
                    await engine.assign_root(ids[node.creature_id])
        await lifecycle.attach_session_store_for_creature(service, created[0], config_type="terrarium")
        store = graph_store(service, graph_id)
        store_name = normalize_session_stem(Path(store.path))
        for creature in created[1:]:
            await lifecycle.attach_session_store_for_creature(service, creature, config_type="terrarium")
        register_session_meta(service, graph_id, {"name": name, "pwd": project["path"]})
        set_graph_project(service, graph_id, project)
        store.meta[SETTINGS_KEY] = {
            creature.creature_id: saved for creature, (_, _, _, saved, _, _) in zip(created, members) if saved
        }
        for creature, (_, _, state, _, _, _) in zip(created, members):
            restore_setup_state(creature, store, state)
        lifecycle.persist_session_name(service, graph_id, name)
        await engine.checkpoint_graph(graph_id)
        for creature in created:
            await engine.start(creature.creature_id)
        lifecycle._live.track(engine)
        lifecycle._summary.track(engine)
    except BaseException:
        if not store_name and graph_id and (store := graph_store(service, graph_id)):
            store_name = normalize_session_stem(Path(store.path))
        if store_name:
            await lifecycle.stop_session(service, graph_id)
            delete_session_files(store_name)
        else:
            for creature in reversed(created):
                await engine.remove_creature(creature.creature_id, split=False)
        raise
    return {"session_id": graph_id, "name": name}


@router.post("/copy-setup")
async def copy_setup(req: CopyRequest, service=Depends(get_service), session_dir=Depends(resolve_request_session_dir)):
    project = project_by_id(req.project_id, session_dir, service)
    try:
        manifest, ids, members, name = build_copy(service, req, session_dir, project)
        return await launch_copy(service, manifest, ids, members, name, project, apply_pending_roles=req.apply_pending_roles)
    except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
        raise HTTPException(400, str(error)) from error
