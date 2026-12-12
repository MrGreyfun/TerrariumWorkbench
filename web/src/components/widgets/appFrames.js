export const appContext = Symbol('chat-app')

// NodeChat mounts in a different subtree in Focus Chat. Keep the live frame
// connected during that handoff so its document, JS heap and focus survive.
// Older browsers recreate the document using the shared KT state instead.
const parked = new WeakMap()

export function hasParkedFrame(row) {
  return Boolean(parked.get(row)?.size)
}

export function parkFrame(row, slot, entry) {
  const { frame } = entry
  if (!frame.isConnected || !document.body.moveBefore) return
  const holder = document.createElement('div')
  holder.hidden = true
  document.body.append(holder)
  holder.moveBefore(frame, null)
  if (!parked.has(row)) parked.set(row, new Map())
  const frames = parked.get(row)
  const dispose = () => {
    holder.remove()
    if (frames.get(slot)?.entry === entry) frames.delete(slot)
  }
  // Allow the other view's async component imports to finish mounting.
  const timer = setTimeout(dispose, 250)
  frames.set(slot, { entry, dispose, timer })
}

export function resumeFrame(row, slot, version, container) {
  const saved = parked.get(row)?.get(slot)
  if (!saved) return null
  clearTimeout(saved.timer)
  const same = version === saved.entry.version
  if (same) container.moveBefore(saved.entry.frame, null)
  saved.dispose()
  return same ? saved.entry : null
}
