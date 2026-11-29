# Deferred cgroup qualification — unfinished

User deferred this track after asking whether it could run in the Work cloud
image. Do not treat this branch as qualified or merge-ready.

## Baseline and scope

- Remote latest: 42e145373cf9a2418f0c7f33ff5019da18ae9e51, tree
  ad556c71c79492fa12d21f62d4f530f05c01b35c (PR #641 merged).
- Local base: b99013760046b4bdf7aad1cdfbb88eb398bd0c38, identical tree.
- Branch: hardening/node-cgroup-memory-qualification.
- Evidence-only harness work; production runtime unchanged. No named Entry
  Point covers this measurement; ordinary root/wasm instructions apply.

## Current unfinished work

Adds an optional --cgroup-parent=absolute-path mode to run.cjs, a cgroup v2
lease manager, a shell launcher that enters the leaf before execing Node, and
control-protocol tests. Requires an empty dedicated parent with memory already
enabled. No mounting, controller enabling, parent-limit changes or privilege
escalation is attempted. Each server requests memory.max equal to the selected
budget, swap disabled, OOM grouping, exact membership and kernel counters.
Compilation and the load generator remain outside the fresh leaves.

Local preflight returned terminal blocked / exit 2, before compilation or
workload, because /sys/fs/cgroup is absent. No Docker/Podman binary, runtime
socket or systemd manager was found. This is the current Work cloud workspace;
an image alone does not grant host cgroup control. Actual cap/pressure/OOM
qualification has not run. The prior 512 MiB RSS observation pass is unchanged.

## Known blocker in implementation

assert-cgroup.cjs reached its real shell/fork/IPC fixture but timed out waiting
for the ChildProcess close event. A separate diagnostic observed successful
message delivery, matching exec PID, child disconnect and exit 0, but no close
event before timeout. The current run.cjs end() was changed to wait for close;
that change must be repaired before running any soak. Restore/use a bounded
exit/error completion protocol; do not leave the close wait as-is. The test's
fake filesystem models protocol only, never kernel enforcement.

The implementation still needs review of all success/failure/timeout cleanup
paths, a corrected IPC regression, an uncapped smoke regression, capability
negative tests, documentation and required maintainer/docs/scope checks. No
final local validation or new PR exists. Do not infer a pass from the synchronous
protocol assertions that ran before the IPC timeout.

## Recovery artifacts in the current workspace

- /workspace/scratch/355e6994d484/cgroup-blocked-01/report.json
- /workspace/scratch/355e6994d484/cgroup-blocked-01.log
- Failed test session 67257 exited 1 (IPC launcher timeout).
- Diagnostic session 24124 exited 0 after its bounded timer; observed IPC and
  exit 0, not a passing close-completion test.

Next action only when resumed: repair the bounded subprocess completion test,
finish local validation, then obtain an explicitly delegated cgroup v2 runner
before claiming capped behavior. The independent post-idle latency attribution
track remains available and has not started.
