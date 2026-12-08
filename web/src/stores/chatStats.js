export function boundedRatio(part, total) {
  if (!Number.isFinite(part) || !Number.isFinite(total) || part < 0 || total <= 0) return null
  return Math.min(100, 100 * part / total)
}

export function recordChatStats(stats, frame, type, at) {
  const branchTurns = Object.keys(frame.branch_view || {}).map(Number).filter(value => Number.isInteger(value) && value > 0)
  const turn = Math.max(Number.isInteger(frame.turn_index) ? frame.turn_index : 0, 0, ...branchTurns)
  if (turn) stats.turns = Math.max(stats.turns ?? 0, turn)

  if (at < stats.cacheAt) return
  if (type === 'token_usage') {
    // The KT adapters often default an absent cache count to zero.
    const hit = frame.cached_tokens ?? frame.cache_read_input_tokens
    stats.cacheHit = hit > 0 && hit <= frame.prompt_tokens ? boundedRatio(hit, frame.prompt_tokens) : null
    stats.cacheAt = at
  } else if (type === 'cache_stats' && Number.isFinite(frame.cache_hit_ratio) && (frame.cache_read > 0 || frame.cache_write > 0)) {
    stats.cacheHit = boundedRatio(frame.cache_hit_ratio, 1)
    stats.cacheAt = at
  }
}

export function contextStats(model, creature, settings) {
  const used = model.context_tokens ?? creature?.context_tokens
  const limit = settings?.context_window || model.context_window || creature?.context_window
  const percent = boundedRatio(used, limit)
  return percent == null ? null : { used, limit, percent: Math.round(percent) }
}
