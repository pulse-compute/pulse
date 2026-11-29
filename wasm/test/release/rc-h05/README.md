# RC-H05 — RC1 release candidate

The release owner requested “Implement RC-H05” after merging RC-H04 (#615).
Prepare `1.0.0-rc.1` on the `rc` channel, with the existing twenty-package set,
support tiers, target eligibility and explicit `latest` npm dist-tag policy.
The RC label does not promote experimental interfaces or promise stable 1.0
compatibility. Publication, merge and tagging remain separate human actions.

The OR-05 development input is `c749d48189e0c99241bb2cf1f82c974252965e62`
(`latest` through #647). The preceding RC candidate at
`3e9b3e3e98f64a2b962917d920dd20f91ed641fb` is the preparation rollback point.
The published fallback is `v1.0.0-beta.11`. November 29 release direction includes
the public binary upload in RC scope. The release PR targets `main`. Its exact
clean merge candidate owns full CI and Release qualification, including the
aggregate seal and separately required installed feature gates. That workflow retains original source, tree,
base/head identities and accepted package hashes. A failed, incomplete or
untriggered gate remains a blocker. The PR is the live qualification ledger.

## Preparation

- Synchronize version/date, package ranges, display vocabulary and generated
  source/installed documentation through their canonical owners.
- Preserve beta.11's tagged manifest, published changelog and website-owned
  historical delivery metadata. Do not replace published beta.11 bytes.
- Admit the Release Candidate label only on the `rc` channel; continue rejecting
  mismatched labels and unknown channels. Preserve beta history validation.
- Include the merged bounded S3 list/delete, secret-backed HMAC text verification,
  Native JWT/schema composition repairs, conditional-KV deadline hardening,
  package response declarations, compiler import-admission optimization and
  provider asset-body fixes. Preserve their existing target eligibility.
- Include the merged Native hardening, Fastly handle repair, suite ownership
  correction and installed upload corpus. Qualify the public `s3.putBody`
  operation on Node JavaScript, Node Native and Fastly Native. Hosted transfer
  size, concurrency and post-timeout resource reclamation remain open.
- Retain the package hashes from the single frozen pack for downstream installs,
  hosted consumers and comparison with qualification output. A digest mismatch
  requires a new candidate identity and review of affected evidence.
- OpenAPI export and new provider phase-timeout controls remain deferred.

## Provider evidence boundary

RC-H04's local/deployed receipts remain under `../rc-h04/` with their original
source and package identities. Its 15-cell hosted terminal replay, 58-request
IAD/LHR KV corpus and 16-case live S3/fetch proof do not automatically qualify
newly versioned RC tarballs. The earlier unexplained held-response timeout also
remains visible. No new provider waiver is created by this release snapshot.

The dedicated installed local K4 gate must execute against the RC candidate;
only the pre-existing narrow Viceroy 0.21.0/0.21.1 missing-key discrepancy has
an owner disposition. Deployed RC identity requires fresh proof or an explicit
reviewed binding. The aggregate seal alone cannot close those separate gates.

## Refreshed-candidate stability evidence

The merged #631 proof passed 56/56 Viceroy HTTP checks on its original four
installed Native composition artifacts. Its prepared deployed Fastly campaign
has not run. Rebuild/replay or an explicitly reviewed identity binding is needed
for the RC artifacts; local Viceroy evidence is not deployed acceptance.

The merged #632 campaign completed 11,431 Native requests and reconciled 2,247
accepted commands over three local fault/recovery cycles. Backlog drains were
4.035–4.412 seconds. Post-GC heap increased 3.24 MiB over the finite campaign;
a plateau was not established. The Node asset-byte defect found by this proof
is fixed, but longer same-process retention investigation remains open. These
observations retain their original source/package identities and do not establish
leak-free operation or stability of the refreshed RC bytes.

Actual downstream package migration and application acceptance remain separate.
This repository retains generic synthetic acceptance only. No deployed-proof,
memory-retention or downstream-migration gap is waived by the RC refresh.

## Release handoff

Review the PR's exact-source terminal CI and qualification artifacts before
merge. Retain the accepted qualification artifact, then bind the human-reviewed
main merge and exact tag through the existing release controller. npm publication
and website delivery remain separate protected operations. Do not tag or publish
from this preparation branch, and do not relabel old evidence as RC1 execution.
