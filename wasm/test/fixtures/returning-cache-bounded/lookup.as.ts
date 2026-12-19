function __fixture_lookup_skip(): PulseResult {
  if (attempted) return failure("claim")
  attempted = true
  return new PulseResult("skipped")
}

function __fixture_lookup_run(key: string): PulseResult {
  if (attempted) return failure("claim")
  attempted = true
  if (!validKey(key)) return failure("key")
  const bytes = String.UTF8.encode("pulse:ct1:" + key)
  const scratch = new ArrayBuffer(40), ptr = changetype<usize>(scratch)
  store<i32>(ptr+16, -1)
  if (!pulseReturningActive()) return failure("budget")
  if (__fixture_lookup(changetype<usize>(bytes), bytes.byteLength, 0, ptr, ptr+16) != 0) return failure("lookup")
  const pending = load<i32>(ptr+16)
  if (pending < 0) return failure("lookup")
  const outcome = pulseReturningWait(pending)
  if (outcome != "ready") {
    // A pending lookup has no transaction authority. Drop only our waiter.
    const closed = pulseReturningCleanup(__fixture_lookup_close_busy(pending))
    if (outcome == "closed") return failure("budget")
    if (outcome == "error") return failure("lookup")
    if (closed != 0) return failure("close")
    return new PulseResult(outcome)
  }

  // Wait consumes the pending handle. Never close or retry it after transfer.
  store<i32>(ptr+16, -1)
  if (__fixture_lookup_cache_busy_handle_wait(pending, ptr+16) != 0) return failure("lookup")
  const h = load<i32>(ptr+16)
  if (h < 0) return failure("lookup")
  let result: PulseResult
  if (!pulseReturningActive()) result = failure("budget")
  else if (__fixture_lookup_get_state(h, ptr+20) != 0) result = failure("state", "unknown")
  else {
    const state = load<i32>(ptr+20)
    // A cancelled leader can leave this caller responsible for the fill.
    if ((state & 8) != 0) {
      const claim = pulseReturningHold(key)
      if (!claim.length) {
        releaseClaim(h)
        return failure("claim")
      }
      held = h
      return new PulseResult("miss").text("claim", claim)
    }
    if ((state & 7) == 3) result = openHit(h, ptr)
    else result = bypass((state & 4) != 0 ? "stale" : "unavailable")
  }
  return finishRead(result, __fixture_lookup_close(h))
}
