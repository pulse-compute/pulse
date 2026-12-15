function __fixture_cancel_dispose(): void {}
function __fixture_cancel_run(key: string, claim: string): PulseResult {
  if (held == -1 || heldKey != key || claim != "first") return failure("claim")
  return releaseClaim() == 0 ? new PulseResult("cancelled") : failure("cancel", "unknown")
}
