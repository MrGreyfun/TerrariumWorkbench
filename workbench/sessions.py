"""Project-bound session creation using the local KT runtime."""

from pathlib import Path

import yaml
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from kohakuterrarium.api.deps import get_service, resolve_request_session_dir
from kohakuterrarium.api.routes.persistence.open_sessions import build_open_rows_with_projects
from kohakuterrarium.core.config.load import build_agent_config, load_agent_config
from kohakuterrarium.packages.resolve import resolve_any_path
from kohakuterrarium.studio._runtime import as_engine
from kohakuterrarium.studio.identity.module_defaults import load_defaults
from kohakuterrarium.studio.persistence import projects
from kohakuterrarium.studio.persistence.session_index import get_session_index_default
from kohakuterrarium.studio.sessions import lifecycle
from kohakuterrarium.studio.sessions.module_defaults import initialize_modules
from kohakuterrarium.studio.sessions.registry import register_session_meta, session_pwd
from kohakuterrarium.terrarium.config import load_terrarium_config

router = APIRouter()
PROJECT_KEY = "workbench_project"


class StartRequest(BaseModel):
    project_id: str
    path: str = ""
    name: str = ""
    model: str = ""
    pwd: str = ""
    root: bool = False
    graph_id: str | None = None


def project_by_id(project_id, session_dir, service):
    rows = build_open_rows_with_projects(service, session_dir)
    view = projects.build_view(
        get_session_index_default(session_dir),
        live=projects.live_locations(rows),
    )
    project = view.get(project_id)
    if project is None:
        raise HTTPException(404, "Project not found")
    return project.to_public()


def project_directory(project, value=""):
    try:
        root = Path(project["path"]).resolve(strict=True)
        directory = (root / value).resolve(strict=True)
    except (OSError, RuntimeError) as error:
        raise HTTPException(400, f"Working directory does not exist: {value or project['path']}") from error
    if not directory.is_relative_to(root) or not directory.is_dir():
        raise HTTPException(400, "Choose a directory inside this project")
    return str(directory)


def graph_store(service, graph_id):
    return as_engine(service)._session_stores.get(graph_id)


def graph_project(service, graph_id):
    store = graph_store(service, graph_id)
    if store is not None and not getattr(store, "_closed", False):
        return store.meta.get(PROJECT_KEY)
    return None


def set_graph_project(service, graph_id, project):
    store = graph_store(service, graph_id)
    store.meta[PROJECT_KEY] = {key: project[key] for key in ("id", "path", "name")}
    store.flush()


def resolve_source(value, project):
    if not value:
        raise ValueError("Select a KT configuration file or installed template")
    if value.startswith("@"):
        source = resolve_any_path(value)
    else:
        source = (Path(project["path"]) / value).resolve(strict=True)
    if source.is_dir():
        for name in ("config.yaml", "config.yml", "terrarium.yaml", "terrarium.yml"):
            candidate = source / name
            if candidate.is_file():
                return candidate
    if not source.is_file():
        raise ValueError("Select a KT YAML configuration file")
    return source


def source_kind(path):
    document = yaml.safe_load(path.read_text(encoding="utf-8"))
    if not isinstance(document, dict):
        raise ValueError("The configuration must be a YAML mapping")
    return "recipe" if "terrarium" in document or "creatures" in document else "creature"


@router.get("/workspace")
def workspace(service=Depends(get_service), session_dir=Depends(resolve_request_session_dir)):
    rows = build_open_rows_with_projects(service, session_dir)
    live = projects.live_locations(rows)
    index = get_session_index_default(session_dir)
    result = projects.list_projects(index, live=live)
    for row in rows:
        graph_id = row["runtime_id"]
        if graph_id:
            project = graph_project(service, graph_id)
            if project:
                row["project"] = project
    return {**result, "sessions": rows}


@router.get("/configuration-files")
def configuration_files(
    project_id: str, directory: str = "", service=Depends(get_service), session_dir=Depends(resolve_request_session_dir),
):
    project = project_by_id(project_id, session_dir, service)
    root = Path(project_directory(project))
    current = Path(project_directory(project, directory))
    try:
        rows = [
            {
                "name": entry.name,
                "directory": folder,
                "path": str(entry.relative_to(root)),
            }
            for entry in current.iterdir()
            if not entry.name.startswith(".")
            and ((folder := entry.is_dir()) or entry.suffix.lower() in {".yaml", ".yml"})
        ]
    except OSError as error:
        raise HTTPException(400, str(error)) from error
    return {
        "directory": str(current.relative_to(root)),
        "parent": str(current.parent.relative_to(root)) if current != root else None,
        "entries": sorted(rows, key=lambda row: (not row["directory"], row["name"].casefold())),
    }


@router.post("/preview")
def preview(
    req: StartRequest, service=Depends(get_service), session_dir=Depends(resolve_request_session_dir),
):
    project = project_by_id(req.project_id, session_dir, service)
    pwd = project_directory(project, req.pwd)
    try:
        source = resolve_source(req.path, project)
        kind = source_kind(source)
        if kind == "recipe":
            config = load_terrarium_config(source)
            members = [
                {"name": entry.name, "listen": entry.listen_channels, "send": entry.send_channels}
                for entry in config.creatures
            ]
            if config.root:
                members.insert(0, {"name": "root", "root": True})
            channels = [channel.name for channel in config.channels]
        else:
            config = load_agent_config(source)
            members = [{"name": config.name}]
            channels = []
    except (OSError, ValueError, TypeError, yaml.YAMLError) as error:
        raise HTTPException(400, str(error)) from error
    return {"kind": kind, "name": config.name, "pwd": pwd, "members": members, "channels": channels}


async def add_creature(
    service, config, *, project, pwd, graph_id=None, root=False, name=None, model=None, restore_setup=None,
):
    engine = as_engine(service)
    if graph_id:
        engine.get_graph(graph_id)
        current = graph_project(service, graph_id)
        if current and current["id"] != project["id"]:
            raise ValueError("This session belongs to another project")
        if not current:
            project_directory(project, session_pwd(service, graph_id) or "")

    creature = await engine.add_creature(
        config, graph=graph_id, pwd=pwd, name=name, llm=model, io="none",
        start=False, strict=False, is_privileged=root,
    )
    graph_id = creature.graph_id
    try:
        source = str(config) if isinstance(config, (str, Path)) else ""
        await lifecycle.attach_session_store_for_creature(service, creature, config_path=source)
        if not session_pwd(service, graph_id) or not lifecycle.get_session_meta(service, graph_id):
            register_session_meta(service, graph_id, {
                "name": creature.name, "pwd": project["path"], "config_path": source,
            })
        set_graph_project(service, graph_id, project)
        if root:
            await engine.assign_root(creature.creature_id)
        if restore_setup is None:
            await initialize_modules(service, creature.creature_id, load_defaults())
        else:
            restore_setup(creature, graph_store(service, graph_id))
            await engine.checkpoint_graph(graph_id)
        await engine.start(creature.creature_id)
        lifecycle._live.track(engine)
        lifecycle._summary.track(engine)
    except BaseException:
        await engine.remove_creature(creature.creature_id, split=False)
        raise
    return {"session_id": graph_id, "creature_id": creature.creature_id}


@router.post("/sessions")
async def start_session(
    req: StartRequest, service=Depends(get_service), session_dir=Depends(resolve_request_session_dir),
):
    project = project_by_id(req.project_id, session_dir, service)
    pwd = project_directory(project, req.pwd)
    try:
        if req.path:
            path = resolve_source(req.path, project)
            if source_kind(path) == "recipe":
                if req.graph_id:
                    raise ValueError("Open a recipe as a new session")
                session = await lifecycle.start_terrarium(
                    service, config_path=str(path), pwd=pwd, name=req.name or None, llm=req.model or None,
                )
                set_graph_project(service, session.session_id, project)
                return session.to_dict()
            config = str(path)
        else:
            if not req.name.strip() or not req.model:
                raise ValueError("Enter a name and select a model")
            config = build_agent_config(
                {"name": req.name.strip(), "llm_profile": req.model}, agent_path=Path(pwd),
            )
        return await add_creature(
            service, config, project=project, pwd=pwd, graph_id=req.graph_id,
            root=req.root, name=req.name.strip() or None, model=req.model or None,
        )
    except (OSError, ValueError, TypeError, KeyError, yaml.YAMLError) as error:
        raise HTTPException(400, str(error)) from error
