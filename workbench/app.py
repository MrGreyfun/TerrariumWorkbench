"""Compose Workbench routes with the standalone KohakuTerrarium application."""

import os
import sys
from importlib.metadata import version
from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from kohakuterrarium.api.app import create_app as create_kt_app

from workbench import configuration, copy_setup, message_queue, path_picker_api, sessions

router = APIRouter(prefix="/api/workbench")


@router.get("/info")
def info():
    return {"name": "Terrarium Workbench", "kt_version": version("kohakuterrarium")}


def create_app(*, serve_frontend=True):
    if sys.platform == "win32" and not os.environ.get("PYTHONIOENCODING"):
        # KT decodes Python subprocess output as UTF-8, even on legacy Windows code pages.
        os.environ["PYTHONIOENCODING"] = "utf-8"
    app = create_kt_app()
    message_queue.install_lifespan(app)
    app.include_router(router)
    app.include_router(sessions.router, prefix="/api/workbench")
    app.include_router(configuration.router, prefix="/api/workbench")
    app.include_router(message_queue.router, prefix="/api/workbench")
    app.include_router(copy_setup.router, prefix="/api/workbench")
    app.include_router(path_picker_api.router, prefix="/api/workbench")
    dist = Path(__file__).resolve().parents[1] / "web" / "dist"
    index = dist / "index.html"
    if serve_frontend and index.is_file():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="workbench-assets")

        @app.get("/", include_in_schema=False)
        def index_page():
            return FileResponse(index)

    return app
