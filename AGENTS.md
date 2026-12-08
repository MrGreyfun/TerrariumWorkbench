# Repository Guidelines

## Project Structure & Module Organization

Terrarium Workbench is a canvas-based interface for KohakuTerrarium (KT), built with Vue 3 and Vue Flow. It includes embedded and focused chat views, Creature settings, and a Trajectory view for inspecting agent runs.

- `web/src/api/` contains HTTP clients and URL helpers for KT and the Workbench adapter.
- `web/src/stores/` holds shared workspace, canvas, chat, and trajectory state.
- `web/src/components/` contains Vue components for the canvas, chat, settings, and Trajectory views.
- `workbench/` hosts the Python adapter and KT FastAPI application in one process.
- `test/` holds Python and JavaScript tests. Integration test fixtures live in `test/fixtures/`.
- Public development tasks are listed in [docs/TODO.md](docs/TODO.md).

## Build, Test, and Development Commands

- `npm --prefix web ci` installs the locked frontend dependencies.
- `python -m workbench` starts the local API in the KT Python environment and serves the frontend when `web/dist/` is present.
- `npm --prefix web run dev` starts Vite with proxies for `/api` and `/ws/`.
- `npm --prefix web run build` builds the UI into `web/dist/`.
- `git diff --check` checks for whitespace errors before submission.

Use the maintained KT backend and Python environment described in the [installation guide](README.md#installation). Run the backend and Vite in separate terminals for frontend development. If you change the backend port, set `WORKBENCH_API_TARGET` to the new backend URL before starting Vite.

## Coding Style & Naming Conventions

Use two-space indentation, PascalCase component filenames, and camelCase functions in JavaScript. Use four-space indentation and snake_case in Python. Match the surrounding style.

Keep frontend HTTP requests in `web/src/api/`. The chat store manages WebSocket connections. Reuse per-node chat and trajectory state across the canvas and focused views so switching views preserves drafts and streaming replies. Read saved conversations through the KT history APIs.

## Testing Guidelines

Run `npm --prefix web test` for `*.test.mjs` tests and `python -m unittest discover -s test -v` for `test_*.py` tests. Use temporary KT config and session directories and scripted model responses in integration tests. Check streaming continuity, per-node routing, reconnect deduplication, and viewport restoration when changing the canvas or chat.

For Trajectory changes, check event ordering and deduplication across live updates, paginated history, and reconnects.

## Commit & Pull Request Guidelines

Use concise, imperative commit subjects, such as `Add Creature selection panel`. Keep commits focused.

PRs should explain the behavior changed, link relevant issues when available, and report validation performed and any remaining gaps. Include screenshots or recordings for interface changes.

Follow the [contribution guidelines](README.md#contributing) and use the [pull request template](.github/pull_request_template.md). Start a GitHub Discussion before opening a PR for a TODO item, a new feature, or a change to existing behavior, and link the discussion in the PR.

## Configuration & Local Files

Keep credentials in local KT configuration or ignored `.env` files. Keep dependencies, virtual environments, and generated output out of Git.
