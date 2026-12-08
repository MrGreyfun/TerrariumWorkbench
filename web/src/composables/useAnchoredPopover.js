import { onBeforeUnmount, ref, useId } from 'vue'

export function useAnchoredPopover({ width, maxHeight, align = 'end' }) {
  const anchor = ref()
  const panel = ref()
  const panelId = useId()
  let frame = 0

  function position() {
    if (!anchor.value || !panel.value) return
    const rect = anchor.value.getBoundingClientRect()
    const gutter = 8
    const gap = 7
    const availableWidth = Math.min(width, window.innerWidth - gutter * 2)
    const left = align === 'start' ? rect.left : rect.right - availableWidth
    const above = rect.top - gutter - gap
    const below = window.innerHeight - rect.bottom - gutter - gap
    const openAbove = above >= Math.min(panel.value.scrollHeight, maxHeight) || above >= below
    const properties = {
      width: `${availableWidth}px`,
      left: `${Math.max(gutter, Math.min(left, window.innerWidth - availableWidth - gutter))}px`,
      bottom: openAbove ? `${window.innerHeight - rect.top + gap}px` : 'auto',
      top: openAbove ? 'auto' : `${rect.bottom + gap}px`,
      maxHeight: `${Math.max(0, Math.min(maxHeight, openAbove ? above : below))}px`,
    }
    for (const [name, value] of Object.entries(properties)) {
      if (panel.value.style[name] !== value) panel.value.style[name] = value
    }
    frame = requestAnimationFrame(position)
  }

  function onToggle(event) {
    cancelAnimationFrame(frame)
    if (event.newState === 'open') position()
  }

  onBeforeUnmount(() => cancelAnimationFrame(frame))
  return { anchor, panel, panelId, onToggle }
}
