# Terrarium Workbench

https://github.com/user-attachments/assets/284c2c21-ef66-41bf-bb0d-8ee4923ae83f

Terrarium Workbench is a canvas-based interface for [KohakuTerrarium (KT)](https://github.com/Kohaku-Lab/KohakuTerrarium). Chat with Creatures and Channels on the canvas, configure Creatures, inspect system prompts and tool calls, and follow agent activity in the Trajectory view.

Current development focuses on the interface and its Python adapter. Workbench uses a maintained fork of KT as its backend. We aim to keep the fork close to upstream by regularly incorporating KT updates and making Workbench-specific runtime changes as needed.

## Installation

### 1. Install the KT backend

~~~sh
git clone --branch workbench/backend --single-branch https://github.com/MrGreyfun/KohakuTerrarium.git KohakuTerrarium-workbench
cd KohakuTerrarium-workbench
uv venv
uv pip install -e ".[dev]"
~~~

### 2. Build and run Workbench

With the KT virtual environment active, run these commands from the Terrarium Workbench checkout.

~~~sh
npm --prefix web ci
npm --prefix web run build
python -m workbench
~~~

Open [http://127.0.0.1:8010](http://127.0.0.1:8010). Use **Settings** in the lower-left corner to configure a Provider and choose a default model, then add a project folder and start a session. Workbench shares these settings with KT.

Right-click empty canvas space to add or paste a Creature. Select a Creature and press **Ctrl+C**, then move the pointer and press **Ctrl+V** to paste in the same session or another one. The copy keeps the setup and starts with a fresh conversation, no connections and no Root privileges. Pasting into another project uses that project's root directory.

Right-click a Creature or Channel to delete it, or select it and press **Delete**. You can also collapse a project's session list with the arrow beside its name.

### Interactive replies

Try asking a Creature to “show a monthly budget with a slider for the number of seats and a chart of the total.” KT can stream forms, tables, charts, diagrams, and formulas alongside Markdown. Use the expand button on a block to give it more room. The same controls and values appear in the Creature panel and Focus Chat.

Workbench also runs KT `show_app` documents in a sandbox. Applications can use `kt.state` to save values and `kt.send` to send an interaction to their Creature. HTML previews inside `<ui>` blocks have no agent connection. A browser that supports `moveBefore` keeps a running app alive during view changes. Other browsers reload the app with its saved state.

When a tool is waiting for your input outside the visible conversation, select **Show** above the composer to jump to it. Reopening the page reconnects to tools that are still waiting in the running session.

**Local only** marks changes to a reply that KT cannot uniquely identify by turn, branch and block. They survive a switch to Focus Chat but can be lost on reload. **Pending sync** means Workbench is waiting for the reply to finish or for the connection to return. If delivery of an action is uncertain, check the conversation before sending it again.

Development and testing used Python 3.13.18 and Node.js 26.13.1 on Windows.

## Contributing

Pull requests are welcome. Start a GitHub Discussion before opening a PR for any item on the [TODO list](docs/TODO.md), a new feature, or a change to existing behavior. Outline your approach there and link the discussion from the PR. Bug fixes outside the TODO list can go straight to a PR.

Please write issues, discussions, and pull requests in English. Use the [bug report form](.github/ISSUE_TEMPLATE/bug-report.yml) to report bugs and include steps to reproduce them. Use the [pull request template](.github/pull_request_template.md) to describe your changes and how you verified them. For UI bugs and interface changes, include a screenshot or short recording where possible.

We may close an issue or PR when information we requested is still needed to reproduce the bug or review the change. You can ask us to reopen it once you add the missing details.

## License

The original Terrarium Workbench code is licensed under the [MIT License](LICENSE). The separately installed KT backend is distributed under the [KohakuTerrarium License 1.0](https://github.com/MrGreyfun/KohakuTerrarium/blob/workbench/backend/LICENSE).

The [KT UI renderer](web/src/ktui) and the `test/fixtures/kt_ui_*.json` conformance data come from [KohakuTerrarium 2.2.5](https://github.com/MrGreyfun/KohakuTerrarium/tree/c9d10e2d7cf468ab4806da278c5c434d78e092d8) and retain the [KohakuTerrarium License 1.0](web/public/assets/KohakuTerrarium-LICENSE.txt). Workbench adapts the Vue controls, styling, and chat integration. The frontend build includes a copy of that license.

## Acknowledgements

- **KohakuTerrarium (KT)** provides the agent runtime and APIs that Workbench builds on.
- **ComfyUI** inspired the look and feel of Workbench's canvas.
- **DeepSeek Harness** inspired Workbench's Trajectory view.
- **Codex** and **Claude Code** inspired parts of Workbench's visual design.
