function __fixture_cancel_dispose(): void {}
function __fixture_cancel_run(key: string, claim: string): PulseResult {
  const h = takeClaim(key, claim)
  if (h == -1) return failure("claim")
  return releaseClaim(h) == 0 ? new PulseResult("cancelled") : failure("cancel", "unknown")
}
