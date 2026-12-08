# TODO

Before opening a PR for any item on this list, outline your approach in a GitHub Discussion. See [Contributing](../README.md#contributing).

## Trajectory view

- [ ] **Filter events and navigate the timeline.** Text search helps find known content. Event-type filters, zoom, and pan would help isolate tool calls or inspect a busy interval in a long run.
- [ ] **Export trajectory data.** A recorded run can help someone else investigate a bug. Let users export the trajectory so they can share it without reconstructing the run from screenshots.
- [ ] **Show model generation timing.** A slow reply can spend time waiting for the first token or generating the rest. Show time to first token, generation time, and tokens per second when KT records them.
- [ ] **Inspect model API requests in debug mode.** Long agent runs can make many calls with large request bodies. Capture the actual request body KT sends to the provider for each call made while opt-in debug mode is enabled. In the Trajectory view, show the messages, system prompt, and tool definitions from captured requests and let users compare consecutive captures.
- [ ] **Track system prompt changes.** A Creature's prompt can change during a session. Show which prompt version each model request used so users can investigate earlier behavior after the prompt changes.

## Sub-agents

- [ ] **Improve sub-agent run lists and history loading.** Workbench currently reconstructs the run list from events. Expose runs and their status directly if that becomes slow or inaccurate, and paginate long sub-agent conversations so recent messages can load first.
- [ ] **Stream sub-agent replies and record more execution details.** Message-level history leaves gaps when debugging a sub-agent run. Show replies as they arrive and record model calls, tool arguments and results, token usage, and context-window usage.
- [ ] **Show the system prompt for each sub-agent run.** When investigating a completed run, users need to see the instructions that sub-agent actually received.
- [ ] **Allow removing custom sub-agents.** Users can add custom sub-agents in Creature settings. Removing one should update both the running Creature and its saved configuration.

## Chat, canvas, and widgets

- [ ] **Refine the chat composer in narrow canvas nodes.** The input, persistent controls, and status indicators compete for space as a node gets narrower. Make them easy to find and use at that width.
- [ ] **Support KT apps and declarative widgets.** Some KT tools return interactive content, such as a form or panel. Render it in chat or on the canvas as requested, reuse KT's isolation, and restore active interactions after reconnecting.
- [ ] **Support KT proposals to adjust the current view.** An agent helping debug a run could suggest showing only tool calls in the Trajectory view. Show the proposal in the requesting window, apply it after user confirmation, and handle proposals that expire or no longer match the current view.

## Runtime compatibility

- [ ] **Preserve turn and branch IDs for automatically triggered Creatures.** Turns started by output wiring, triggers, or background results can lack these IDs, making related events harder to group in live updates and saved history.
- [ ] **Investigate garbled Bash output on Windows.** A subprocess using the Windows system code page can produce non-ASCII text that appears garbled when read as UTF-8. Check which output paths are affected and preserve the original text.
