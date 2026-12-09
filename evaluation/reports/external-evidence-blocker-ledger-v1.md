# External evidence and release acceptance blocker ledger

**Status:** Active gate ledger  
**Model:** YOLOX-S `REGISTERED`  
**Architecture:** Frozen for this gate  
**Generated:** 2026-10-17

The machine-readable source is `external-evidence-blocker-ledger-v1.json`, now
updated as the active schema-11 ledger. Historical schema-9/10 receipts named in
that JSON remain preserved for comparison only and cannot close the current gate.
Statuses distinguish missing data, independent review, supported-environment
requirements, operator acceptance and locally executable work. A blocked row is
not evidence of a product defect unless the prescribed supported procedure
produces a product failure.

## Source traceability

The current checkout has no `.git` directory, so no commit, branch or remote can
be claimed. No alternate authoritative `Suraksha` checkout was found in the
available workspace/repository locations. The immutable replacement identity is
recorded in `source-traceability-manifest-2026-10-17.json`:

- 201 source files;
- 3,894,261 source bytes;
- source-tree SHA-256
  `9ec2229cde311029cd54bb9568a426a3614382c03829535b365b0720316517fa`;
- lockfile SHA-256
  `84f465a82dce4fd6d93ce9ee213e1c6398d0f8e49d130acec3312209070fc45f`.

The project owner approved this source-tree digest for the current SURAKSHA
schema-11 acceptance process only. The Windows handoff copies this manifest and
records its separate evidence-file hash. The source identity must be verified
again after execution; any change invalidates receipts tied to this identity.

The `owner` field in the JSON ledger names the person or environment that must
produce the next receipt. `astraCanProceed` means Astra can execute the listed
procedure once its stated inputs exist; `requiresUserInput` means those inputs
cannot be invented or obtained from this checkout.

## Current summary

| Gate                              | Status                                                 | Owner / dependency                                                          |
| --------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------- |
| Authorized representative footage | BLOCKED_USER_INPUT                                     | User must provide consented/licensed media and authorization records        |
| Annotation adjudication           | BLOCKED_INDEPENDENT_REVIEW                             | Independent human reviewer required                                         |
| Detection/tracking evaluation     | YELLOW_INSUFFICIENT_DATA                               | Astra can run unchanged evaluation after authorized data arrives            |
| Source authority                  | APPROVED_IMMUTABLE_TREE_ID                             | Reverify before/after Windows execution; invalidate receipts on change      |
| Actual RTSP                       | BLOCKED_SCHEMA11_WINDOWS_AND_AUTHORIZED_SOURCE_PENDING | Windows Node 24, FFmpeg/MediaMTX and authorized source                      |
| Windows release                   | BLOCKED_SCHEMA11_PACKAGE_UNAVAILABLE                   | Current packaged schema 11 receipt required                                 |
| Backup/publication                | BLOCKED_SCHEMA11_WINDOWS_PUBLICATION_PENDING           | Windows race-safe publication and live-recording restore                    |
| Browser repeat                    | BLOCKED_SCHEMA11_PACKAGED_WALKTHROUGH_PENDING          | Current schema-11 packaged browser/operator receipt                         |
| Accessibility                     | YELLOW_NOT_RUN                                         | Browser plus operator review required                                       |
| Long-run stability                | YELLOW_DRIFT_UNEXPLAINED                               | Astra can run isolated direct profiles; RTSP/database requires Windows      |
| Workload capacity                 | YELLOW_REAL_CAPACITY_NOT_MEASURED                      | Authorized scene load and actual RTSP required                              |
| Schema-11 release acceptance      | BLOCKED_SCHEMA11_NOT_ACCEPTED                          | Native Windows package, zero-skip current suite and persisted live evidence |
| Model promotion                   | BLOCKED_REGISTERED                                     | Explicitly blocked until all required rows close                            |

## How to use this ledger

1. Do not change a row to `passed` without the named artifact and acceptance criteria.
2. Attach command output, exit code, runtime versions and source hashes to the artifact.
3. Preserve failed attempts and distinguish `blocked_by_environment` from a product failure.
4. Re-run the unchanged model and pipeline before considering a code or threshold change.
5. Keep public control, authorized representative, runtime, RTSP, release and operator evidence separate.
