// One borrowed handle and one timed select per active returning ticket.
// The package retains ownership on every path, including a failed clock.
let __pulse_returning_cutoff: i64 = -1
const __pulse_returning_handles = new StaticArray<i32>(1)
const __pulse_returning_ready = new StaticArray<i32>(1)

function __pulse_returning_prepare_wait(capMs: i32, reserveMs: i32): bool {
  // The grant bounds both constants to [0, 30000]. The preceding active
  // check established 0 <= start < deadline. Clamp before adding to start.
  const start = __request_last_clock
  const room = (__request_deadline - start) - i64(reserveMs) * 1000000
  const allowance = min<i64>(i64(capMs) * 1000000, room)
  if (allowance < 1000000) return false
  __pulse_returning_cutoff = start + allowance
  return true
}

function pulseReturningWait(pending: i32): string {
  const site = __pulse_returning_site
  const cutoff = __pulse_returning_cutoff
  // Consume before any host call. Neither a second call nor a spurious
  // wake can re-arm the wait. A synchronous sibling has no cutoff.
  __pulse_returning_cutoff = -1
  if (cutoff < 0 || site < 0 || __pulse_returning_ticket <= 0 ||
      unchecked(__pulse_invocation_tickets[site]) != __pulse_returning_ticket) {
    __pulse_fastly_fail(PULSE_ERROR_STATE, 294, site)
    return "closed"
  }
  if (!pulseReturningActive()) return "closed"
  if (pending < 0) return "error"
  const remaining = cutoff - __request_last_clock
  if (remaining <= 0) return "timeout"
  // Floor the positive difference. A zero select timeout can block forever.
  const ticks = i32(remaining / 1000000)
  if (ticks == 0) return "skipped"
  __pulse_returning_handles[0] = pending
  __pulse_returning_ready[0] = -2
  const status = __request_select(changetype<usize>(__pulse_returning_handles), 1, ticks,
    changetype<usize>(__pulse_returning_ready))
  __pulse_returning_handles[0] = -1
  if (!pulseReturningActive()) return "closed"
  const ready = __pulse_returning_ready[0]
  if (status != 0 || (ready != 0 && ready != -1)) return "error"
  if (ready == -1 || __request_last_clock >= cutoff) return "timeout"
  return "ready"
}
