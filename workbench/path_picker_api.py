"""Return the path selected in the local Workbench's native dialog."""

import json
import subprocess
import sys
from pathlib import Path
from threading import Lock
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from workbench.path_picker import native_dialog

router = APIRouter()
dialog_lock = Lock()


class PathSelection(BaseModel):
    kind: Literal["file", "directory", "save"]
    path: str = ""
    directory: str = ""


def dialog_options(selection):
    directory = Path(selection.directory).expanduser().absolute() if selection.directory else Path.home()
    path = directory / Path(selection.path).expanduser() if selection.path else directory
    if path.is_dir():
        return {"initialdir": str(path)}
    start = path.parent if path.parent.is_dir() else directory
    options = {"initialdir": str(start if start.is_dir() else Path.home())}
    if selection.path and selection.kind != "directory":
        options["initialfile"] = path.name
    return options


def select_path(selection):
    options = dialog_options(selection)
    if sys.platform == "win32":
        # The synchronous route already runs on a worker thread.
        return native_dialog(selection.kind, options)
    # Tk needs the main thread, so run it outside the API process.
    result = subprocess.run(
        [sys.executable, "-m", "workbench.path_picker"],
        input=json.dumps({"kind": selection.kind, "options": options}),
        capture_output=True, encoding="utf-8", check=True,
    )
    return json.loads(result.stdout)


@router.post("/select-path")
def pick_path(selection: PathSelection, request: Request):
    site = request.headers.get("sec-fetch-site")
    origin = request.headers.get("origin")
    expected_origin = f"{request.url.scheme}://{request.url.netloc}"
    loopback = request.url.hostname in {"localhost", "127.0.0.1", "::1"}
    same_origin = site == "same-origin" or (site is None and origin in {None, expected_origin})
    if not (loopback and same_origin):
        raise HTTPException(403, "Open the path chooser from the local Workbench page")
    if not dialog_lock.acquire(blocking=False):
        raise HTTPException(409, "Finish choosing a path in the open system dialog first")
    try:
        return {"path": select_path(selection)}
    except (OSError, RuntimeError, ValueError, subprocess.CalledProcessError) as error:
        raise HTTPException(503, "The system path chooser is unavailable. Enter the path manually.") from error
    finally:
        dialog_lock.release()
