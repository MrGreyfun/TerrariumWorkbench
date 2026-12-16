<script setup>
defineProps({ name: { type: String, required: true } })

// Drawn on a 24-unit grid so the 2-unit stroke stays crisp when rendered at 16px.
const icons = {
  bolt: ['M13.5 2 4 14h7l-1 8 10-12h-7.5z'],
  layers: ['M12 3l9 5-9 5-9-5z', 'M3 12l9 5 9-5', 'M3 16l9 5 9-5'],
  sliders: ['M4 7h3m5 0h8M4 17h9m5 0h2', 'M7 5h5v4H7z', 'M13 15h5v4h-5z'],
  pulse: ['M2 12h5l3-7 4 14 3-7h5'],
  plug: ['M9 3v5', 'M15 3v5', 'M6 8h12v3a6 6 0 0 1-12 0z', 'M12 17v4'],
  folder: ['M2 18V6a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.4.6L12 7h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z'],
  folderOpen: [
    'M2 18V6a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.4.6L12 7h6a2 2 0 0 1 2 2v2',
    'M2 18l2-5.7A2 2 0 0 1 5.9 11H21a1.5 1.5 0 0 1 1.4 2l-2 5.7A2 2 0 0 1 18.5 20H4a2 2 0 0 1-2-2Z',
  ],
  plus: ['M12 5v14', 'M5 12h14'],
  copy: ['M10 9h9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z', 'M15 5V3H5a2 2 0 0 0-2 2v10h2'],
  paste: ['M9 3h6v4H9z', 'M9 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3', 'M9 12h6m-6 4h4'],
  trash: ['M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7'],
  minus: ['M5 12h14'],
  expand: ['M3 9V3h6', 'M21 9V3h-6', 'M21 15v6h-6', 'M3 15v6h6', 'M3 3l6 6', 'M21 3l-6 6', 'M21 21l-6-6', 'M3 21l6-6'],
  collapse: ['M4 10h6V4', 'M20 10h-6V4', 'M20 14h-6v6', 'M4 14h6v6', 'M10 10L3 3', 'M14 10l7-7', 'M14 14l7 7', 'M10 14l-7 7'],
  // A spine with three steps: the trajectory of one Creature.
  trajectory: ['M6 7v10', 'M6 3a2 2 0 1 0 0 4a2 2 0 1 0 0-4', 'M6 10a2 2 0 1 0 0 4a2 2 0 1 0 0-4', 'M6 17a2 2 0 1 0 0 4a2 2 0 1 0 0-4', 'M8 5h9', 'M8 12h12', 'M8 19h7'],
  user: ['M8 8a4 4 0 1 0 8 0a4 4 0 1 0-8 0', 'M4 20a8 8 0 0 1 16 0'],
  assistant: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z'],
  tool: ['M5 7l5 5-5 5', 'M12 17h7'],
  subagent: ['M6 7v10', 'M6 3a2 2 0 1 0 0 4a2 2 0 1 0 0-4', 'M6 17a2 2 0 1 0 0 4a2 2 0 1 0 0-4', 'M18 6a2 2 0 1 0 0 4a2 2 0 1 0 0-4', 'M18 10v2a4 4 0 0 1-4 4H8'],
  inbound: ['M4 12h13', 'M13 6l6 6-6 6'],
  context: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18', 'M12 11v6', 'M12 7.5v.5'],
  error: ['M12 4l9 16H3z', 'M12 10v5', 'M12 17.5v.5'],
  job: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18', 'M12 7v5l3 2'],
  search: ['M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14', 'M20 20l-4.4-4.4'],
  back: ['M15 5l-7 7 7 7'],
  chevron: ['M9 5l7 7-7 7'],
  queue: ['M4 6h1', 'M4 12h1', 'M4 18h1', 'M9 6h11', 'M9 12h11', 'M9 18h11'],
  steer: ['M5 19v-4a4 4 0 0 1 4-4h10', 'M15 7l4 4-4 4'],
  edit: ['M4 20l5-1 10-10-4-4L5 15z', 'M13 7l4 4'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  // A page of instructions: the system prompt.
  prompt: ['M6 3h9l4 4v14H6z', 'M15 3v4h4', 'M9 12h7', 'M9 16h7'],
  // A closed padlock: prompt text the Creature cannot edit.
  lock: ['M8 11V8a4 4 0 0 1 8 0v3', 'M6 11h12v9H6z'],
  // The choice a resolved prompt card keeps.
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  gear: [
    'M10.44 2.12L13.56 2.12L13.88 4.74A7.5 7.5 0 0 1 15.81 5.54L17.88 3.91L20.09 6.12L18.46 8.19A7.5 7.5 0 0 1 19.26 10.12'
    + 'L21.88 10.44L21.88 13.56L19.26 13.88A7.5 7.5 0 0 1 18.46 15.81L20.09 17.88L17.88 20.09L15.81 18.46A7.5 7.5 0 0 1 13.88 19.26'
    + 'L13.56 21.88L10.44 21.88L10.12 19.26A7.5 7.5 0 0 1 8.19 18.46L6.12 20.09L3.91 17.88L5.54 15.81A7.5 7.5 0 0 1 4.74 13.88'
    + 'L2.12 13.56L2.12 10.44L4.74 10.12A7.5 7.5 0 0 1 5.54 8.19L3.91 6.12L6.12 3.91L8.19 5.54A7.5 7.5 0 0 1 10.12 4.74Z',
    'M14.6 12a2.6 2.6 0 1 1-5.2 0a2.6 2.6 0 1 1 5.2 0',
  ],
}
</script>

<template>
  <svg
    class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"
  >
    <path v-for="d in icons[name]" :key="d" :d="d" />
  </svg>
</template>
