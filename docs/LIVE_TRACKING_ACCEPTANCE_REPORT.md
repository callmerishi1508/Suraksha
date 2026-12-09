# Live tracking acceptance and reliability gate

**Assessment date:** 2026-10-15  
**Decision:** BLOCKED / NOT ACCEPTED; live tracking has not earned GREEN.  
**Model state:** `REGISTERED`; no promotion or new intelligence implementation.  
**Scope:** current schema-11 workspace source, not the historical Windows artifact.

## Execution status

The 2026-10-15 final-plan attempt is recorded in
`evaluation/reports/schema11-acceptance-attempt-2026-10-15.json` and
`evaluation/reports/schema11-blocker-closure-2026-10-15.md`. It used Node
24.21.0 for source checks but ran in WSL2 Linux. Native Windows was unavailable,
so no current Windows package, RTSP, backup/restore or packaged-operator receipt
was generated. The historical schema-9 artifact remains excluded.

Execution is available again. The current reproducible runtime probe measured
Node `v24.21.0` through the project-local npm cache; the host default remains
Node `v22.23.3`. The project requires Node `>=24.0.0 <25`, so acceptance commands
below use the Node 24 wrapper.

The registered acceptance prerequisites include the Windows FFmpeg/MediaMTX
fixture files and YOLOX-S model under `.local/`, but their paths are Windows
executables and the current host is Linux. No authorized customer/local RTSP
source, authorization record, or representative independently adjudicated
footage is registered. No credentials were read or used.

This gate therefore has new focused source/API/build evidence, but no current
Windows, real-source, packaged-live, or sustained-capacity acceptance evidence.
Those gaps are blockers, not passing checks, and are kept separate from the
historical schema-9 Windows receipt.

## Commands executed in this gate

| Command                                              | Result                                                                                                                                                                                                           |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node 24 focused live/desktop test command            | **39 passed, 0 failed, 1 skipped**. The skip is the Windows-only real FFmpeg/MediaMTX fixture.                                                                                                                   |
| Node 24 schema/retention/live regression subset      | **93 passed, 0 failed, 0 skipped** after schema-11 migration-fixture, retention-hold and audit-retry repairs.                                                                                                    |
| Node 24 focused maintenance live-recording selection | **1 passed, 0 failed, 1 skipped**. Live manifest verification passed; Windows publication/restore was skipped on Linux.                                                                                          |
| Node 24 Vite production build                        | **Passed**; production Vite build completed.                                                                                                                                                                     |
| Prettier on changed source/docs                      | **Passed after formatting corrections**.                                                                                                                                                                         |
| Historical release verification                      | **Passed**: 136 files, 422,042,751 bytes, pinned manifest, schema 9, unsigned. It is not a schema-11/live acceptance result.                                                                                     |
| Current release preflight                            | **Blocked as expected on Linux**: requires Windows Node 24 and project-local Windows Electron.                                                                                                                   |
| Full browser suite after Linux dependency repair     | **19 passed, 0 failed, 6 skipped**. Skips are fixture/platform-limited; no live-tracking browser test exists in this suite.                                                                                      |
| Synthetic 1/2/4-stream runtime control               | **Completed** in `evaluation/reports/live-runtime-control-2026-10-15.json`: 3/6/12 frames, 0 drops, 0 queue depth; aggregate FPS 0.95/1.71/1.37. This is not RTSP capacity.                                      |
| Full current Linux regression                        | **308 passed, 22 failed, 9 skipped** across 339 tests. This is not a release pass; the unresolved failures are recorded below and include Linux-only publication plus existing fixture/model-dependent failures. |

Exact commands for the focused receipts:

```text
npm exec --yes --package=node@24.21.0 -- node --test --test-concurrency=1 tests/live-analysis.test.mjs tests/live-recorder.test.mjs tests/live-tracker.test.mjs tests/virtual-follow.test.mjs tests/desktop.test.mjs
npm exec --yes --package=node@24.21.0 -- node --test --test-concurrency=1 tests/captures.test.mjs tests/sources.test.mjs tests/streams.test.mjs tests/integrations.test.mjs tests/live-analysis.test.mjs tests/live-recording-retention.test.mjs
npm exec --yes --package=node@24.21.0 -- node --test --test-concurrency=1 tests/*.test.mjs
npm exec --yes --package=node@24.21.0 -- node node_modules/vite/bin/vite.js build
npm exec --yes --package=node@24.21.0 -- node scripts/verify-release.mjs --directory release/Suraksha-win32-x64 --manifest-sha256 ff0c0b27759892e885d78b054d84cb53ade649f2012680b5971d0cfd7d602412
npm exec --yes --package=node@24.21.0 -- node scripts/release-preflight.mjs
npm exec --yes --package=node@24.21.0 -- node node_modules/@playwright/test/cli.js test tests/browser/workspace.spec.js --grep='registration persists'
```

## Acceptance matrix

| Gate                                                      | Current result                                         | Evidence needed to close                                                                                                                                                                                                             |
| --------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Complete supported Windows regression                     | BLOCKED / Linux baseline only                          | Current Linux Node 24 full run: 308 passed, 22 failed, 9 skipped across 339 tests. Windows Node 24 remains required; failures include Linux-only maintenance publication and decoder-fixture cascades.                               |
| Live tracker, recorder, multi-source and follow tests     | PASSED focused Linux subset                            | 39/39 executed focused checks passed; one Windows real-fixture check was skipped. This is not packaged acceptance.                                                                                                                   |
| Schema-11 migration and database recovery                 | PARTIAL / focused checks passed                        | Additive schema-10-to-11 retention migration, immutable run snapshots, live-run restart recovery and integrity checks pass in the Linux subset; packaged Windows acceptance remains open.                                            |
| Packaged YOLOX-S loading                                  | NOT VERIFIED                                           | Rebuilt artifact, verified model hash, packaged inference receipt; a source descriptor is insufficient.                                                                                                                              |
| Approved Windows FFmpeg/MediaMTX live route               | BLOCKED / not executed                                 | Actual decode, inference, rotation, stop/reconnect and child-cleanup receipt.                                                                                                                                                        |
| Authorized actual live source                             | BLOCKED                                                | Approved source and recording purpose, permitted test window and credentials entered locally; none was accessed in this gate.                                                                                                        |
| Real tracking quality                                     | NOT MEASURED                                           | Authorized independently annotated sequences; HOTA/IDF1, switches, fragmentation, losses and short-gap association with explicit reset semantics.                                                                                    |
| Virtual-follow operator behavior                          | PARTIAL / focused unit evidence                        | Occlusion/lost/reset behavior is covered by focused tests; browser selection, animation, boundaries, manual control and full-frame walkthrough remain open.                                                                          |
| Recording rotation and hash verification                  | NOT RE-VERIFIED                                        | Actual packet-copy segments, codec/dimensions, rotation, hash read-back, bounded storage and decode/playback verification.                                                                                                           |
| Incident-to-original-video inspection                     | PASSED API/source integration; UI not browser-verified | Scoped media-read/playback route, read-time integrity transitions and live incident rendering are implemented; browser/package walkthrough remains open.                                                                             |
| Recording interruption, retention and deletion            | PARTIAL / focused schema-11 checks passed              | Recorder quarantines/removes unverified final segments; site-scoped expiry, locked/idempotent sweep, explicit audited deletion and unavailable tombstones are implemented. Windows interruption and preservation drills remain open. |
| Recording backup and restore                              | PARTIAL / Linux verification passed                    | Strict live-recording mapping, hash/path verification and restore code exist; live manifest verification passed, but Windows publication and restore round trip remain unexecuted.                                                   |
| One/two/four stream workload and sustained live stability | PARTIAL / synthetic control only                       | Current 1/2/4-stream direct PNG control was measured with 0 drops, but RTSP decode, persistence, recording, reconnects and sustained 10/30-minute workload remain unmeasured.                                                        |
| Packaged operator and keyboard workflow                   | PARTIAL / browser baseline                             | Current browser suite passed 19/19 executed tests with 6 fixture-limited skips; no live-tracking test or packaged-live walkthrough ran.                                                                                              |
| Release preflight and portable inventory                  | PARTIAL                                                | Historical schema-9 inventory verification passed; current schema-11 Windows preflight is blocked on Linux.                                                                                                                          |

The prior 318/318 Windows result predates this live surface. The current
39-pass/1-skip focused result uses injected components for the live API and
pure/unit recorder-follow checks; it does not prove the packaged operator
workflow, real model throughput, or authorized-source performance. The current
browser suite passes 19/19 executed tests with 6 skips, but no live-tracking
browser test exists. The current synthetic 1/2/4-stream control is useful for
runtime comparison only; it does not establish RTSP capacity or stability.

The current full Linux regression command completed **308 passed, 22 failed,
and 9 skipped**. The failed set is not a GREEN release result: several
maintenance publication assertions require Windows, and several analysis and
network-capture failures are retained as unresolved fixture/model/runtime
failures rather than relabeled as passes. The focused live/evidence subset is
green only within its declared injected/unit scope.

## Schema-11 retention and evidence-recovery status

The locally actionable retention defects found during this gate were fixed and
regression-tested:

- Expired purge now verifies the recorded SHA-256 before unlinking; same-size
  tampering becomes `unavailable` and remains on disk for investigation.
- Incident detail re-reads the segment tombstone after read-time cleanup, so
  `retained`, `purge_pending`, `purged` and `unavailable` responses match the
  persisted row.
- Open live review situations in `new`, `acknowledged` or `investigating` state
  hold associated expired media; dismissal/resolution releases the hold.
- Explicit deletion reports `state`, `pending`, `preserved` and `auditRecorded`,
  and an audit failure leaves media in retryable `purge_pending` rather than
  silently deleting it.
- Focused retention/live checks cover persisted record, hash, playback,
  expiration, tampering, preservation, audit failure, tombstone and retry paths.

The complete backup/publication and isolated restore chain still requires native
Windows because race-safe publication is intentionally unavailable on Linux.
No schema-11 packaged receipt or real authorized source receipt has been created.

## Failure-by-failure classification

The following table is the authoritative classification of the 22 failures in the
current Linux run. The test names and line references are retained so the same
cases can be matched against the supported Windows receipt. No failure is being
relabelled as passed; the decoder and publication causes were reproduced directly.

### Decoder-dependent analysis and network cases

|   # | Test                                                                             | Primary cause                                                                                             | Root/cascade | Category                         | Locally actionable | Required resolution/evidence                                                                                     |
| --: | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------ | -------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------- |
|   1 | `analyses.test.mjs:479` actual decoder → episode → review → provenance           | `DEFAULT_TEST_FFMPEG` is a Windows `ffmpeg.exe`; Linux spawn returns `ENOENT`, producing `DECODE_FAILED`. | Root         | Test-fixture/platform limitation | No                 | Windows Node 24: completed run, 7 observations, 1 episode, review, restart read-back and audit.                  |
|   2 | `analyses.test.mjs:838` site health exposes measured pipeline state              | The prerequisite analysis fails, so the completed-analysis count remains 0.                               | Cascade      | Test-fixture limitation          | No                 | Windows decoder run: `analysis.completed=1`, one incident and one open incident.                                 |
|   3 | `analyses.test.mjs:878` incident references disclose expiry                      | No situation is created because the analysis fails.                                                       | Cascade      | Test-fixture limitation          | No                 | Complete a decoder-backed run, then verify expiry state, hashes and restart identity.                            |
|   4 | `analyses.test.mjs:905` genuine v7 migration preserves reviewed legacy situation | `run.situations[0]` is absent before migration setup.                                                     | Cascade      | Test-fixture limitation          | No                 | Migrate a completed reviewed run; preserve legacy review and create no normalized event.                         |
|   5 | `analyses.test.mjs:956` static/broad-exposure controls                           | The first visual-control run fails in the unavailable Windows decoder path.                               | Root         | Test-fixture/platform limitation | No                 | Windows: quiet/global-change/outside-zone complete with observations and zero situations.                        |
|   6 | `analyses.test.mjs:1029` viewer scoped results and permissions                   | Viewer/foreign checks cannot construct an incident ID because no situation exists.                        | Cascade      | Test-fixture limitation          | No                 | Windows: foreign IDs return 404; viewers read only and cannot analyze/review/delete.                             |
|   7 | `analyses.test.mjs:1077` concurrent reviews                                      | Review URL cannot be constructed without a situation.                                                     | Cascade      | Test-fixture limitation          | No                 | Windows: first review persists; stale revision returns `409 REVIEW_CONFLICT`.                                    |
|   8 | `analyses.test.mjs:1325` analysis deletion and honest manifest                   | Failed analysis has `result=null`, so deletion assertions are never reached.                              | Cascade      | Test-fixture limitation          | No                 | Windows: capture deletion preserves result references/statuses; analysis deletion removes only derived metadata. |
|   9 | `analyses.test.mjs:1404` offline backup/restore measured runs                    | Setup fails while reviewing the missing situation; backup is not reached.                                 | Cascade      | Test-fixture limitation          | No                 | Windows: completed review, backup/restore, PNGs, reviews, interrupted rows and invalidated authority.            |
|  10 | `network-captures.test.mjs:190` network authorization/provenance linkage         | Mocked network sampling succeeds, but visual analysis uses the unavailable Windows FFmpeg path.           | Root         | Test-fixture/platform limitation | No                 | Windows: completed RTSP-origin analysis, decoder receipts, 8 frames, episode, review and restart read-back.      |

### Windows publication and maintenance cases

The common cause is the deliberate guard in `server/maintenance.mjs:543-570`:
`destinationPath()` rejects non-Windows publication before lock/schema validation.
This preserves the no-overwrite contract; Linux cannot substitute a weaker rename
implementation.

|   # | Test                                                                    | Primary cause                                                                     | Root/cascade       | Category               | Locally actionable | Required resolution/evidence                                                                              |
| --: | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------ | ---------------------- | ------------------ | --------------------------------------------------------------------------------------------------------- |
|  11 | `installation-lifecycle.test.mjs:29` API lock held until close          | Publication guard runs before lock acquisition, masking `Installation is locked`. | Masked cascade     | Environment limitation | No                 | Windows: busy backup rejects with lock error; after close, empty backup succeeds.                         |
|  12 | `maintenance.test.mjs:357` offline round trip accounts/reports/frames   | Expected-success backup is rejected by the non-Windows publication guard.         | Root               | Environment limitation | No                 | Windows: source DB/WAL unchanged; records, expiry, frames, sessions and credentials verify after restore. |
|  13 | `maintenance.test.mjs:499` uncheckpointed WAL snapshot                  | Publication guard prevents SQLite snapshot path.                                  | Root               | Environment limitation | No                 | Windows: WAL-inclusive snapshot succeeds and source DB/WAL/SHM hashes remain unchanged.                   |
|  14 | `maintenance.test.mjs:521` malformed/tampered/traversal backup cases    | Initial fixture backup cannot be published on Linux.                              | Root setup blocker | Environment limitation | No                 | Windows: each altered input rejects without destination publication or staging leakage.                   |
|  15 | `maintenance.test.mjs:740` existing targets are never overwritten       | Initial backup required for target tests is blocked by platform guard.            | Root setup blocker | Environment limitation | No                 | Windows: file, empty directory, nonempty directory and nested targets remain unchanged.                   |
|  16 | `maintenance.test.mjs:771` publication race with empty target           | Expected `already exists` race error is masked by Linux platform guard.           | Masked cascade     | Environment limitation | No                 | Windows: observer-created target is rejected and staging is cleaned.                                      |
|  17 | `maintenance.test.mjs:801` symlink/junction traversal rejection         | Initial backup required for linked-path cases is blocked.                         | Root setup blocker | Environment limitation | No                 | Windows: linked roots/media/ancestors reject without traversal or mutation.                               |
|  18 | `maintenance.test.mjs:856` busy lock before DB/port                     | Destination platform validation precedes lock validation.                         | Masked cascade     | Environment limitation | No                 | Windows: backup, setup and API reject busy lock before opening DB/port.                                   |
|  19 | `maintenance.test.mjs:891` schema refusal/hard links/journal            | Platform guard masks expected schema-11 refusal and later safety cases.           | Masked cascade     | Environment limitation | No                 | Windows: exact schema refusal, hard-link rejection and journal refusal leave source unchanged.            |
|  20 | `maintenance.test.mjs:937` strict CLI backup/restore and sanitization   | Expected successful CLI backup exits 1 at publication guard.                      | Masked cascade     | Environment limitation | No                 | Windows: backup/restore exit 0, messages are sanitized and no credentials leak.                           |
|  21 | `maintenance.test.mjs:989` empty installation and open-capture recovery | Empty backup is blocked before restore/recovery.                                  | Root               | Environment limitation | No                 | Windows: empty round trip succeeds and open capture becomes the expected recovery state.                  |
|  22 | `network-captures.test.mjs:426` offline network-sample recovery         | Sampling succeeds with injected sampler; backup publication is Windows-only.      | Root               | Environment limitation | No                 | Windows: restored 3-frame provenance/media, no active sampler, no source reconnect.                       |

The audit found no genuine product defect among these 22 current failures and no
missing external evidence as the primary cause. Supported Windows execution is
still required to close the environment-limited cases; authorized-source,
representative-footage, capacity, stability and human-operator evidence remain
separate gates.

## RTSP and stability gate outcome

The current host cannot execute the approved RTSP fixture. `file` identifies both
`.local/media-tools/.../ffmpeg.exe` and `.local/rtsp-test-tools-v1.21.1/.../mediamtx.exe`
as PE32+ Windows executables; no Linux FFmpeg/MediaMTX binaries or Wine runtime
are available. The real RTSP test therefore remains skipped with its declared
Windows-only reason. The browser suite has six corresponding fixture-limited
skips, including the RTSP sampler and four-camera wall scenarios.

The new synthetic direct-engine control receipt records 1/2/4 streams, 3/6/12
PNG frames, 0 drops and 0 queue depth, with aggregate FPS 0.95/1.71/1.37 and
RSS 257/491/809 MB on Linux Node 24.16.0. It excludes RTSP decode, recording,
database writes, reconnects, UI latency and scene complexity, so it is not a
capacity or production-stability claim.

The two historical 30-minute direct-engine repeats remain controls only. They
were both recorded as `completed_with_observed_drift`, with no RTSP decoder,
persisted database or recording growth measurement; the stability decision stays
NOT GREEN until the supported Windows persisted live workload is measured.

## Source-visible blockers to repair and reproduce

These observations identify concrete next tests. They are not a substitute for
executing those tests once the runtime is restored.

### 1. Live inference lifecycle was hardened and focused regressions pass

`server/live-analysis.mjs` now applies a bounded inference deadline, post-await
stop/generation suppression, generation-protected decoder callbacks and bounded
processing shutdown. The focused suite passes detector-timeout, late-result and
replaced-decoder regressions. This still needs Windows and real-model evidence.

### 2. Admission and reconnect hardening is focused-tested; packaged evidence remains open

`server/live-analysis.mjs` now reserves concurrent starts, requires a fresh preview
frame, suppresses late callbacks by decoder generation, clears reconnect snapshots,
and resets continuity at the disconnect boundary. These behaviors pass the focused
Linux tests, but still need supported Windows and packaged-browser evidence.

**Remaining risk:** real decoder timing, packaged UI rendering and sustained
reconnect behavior remain unmeasured on the supported Windows runtime.

### 3. Recording completion and retention are implemented but not packaged-accepted

The live service now handles normal recorder completion, waits for pending segment
metadata writes, snapshots site retention policy into new runs, runs startup and
coalesced expiry sweeps, and preserves metadata when media is purged or unavailable.
The retention implementation is covered by schema-11 focused tests.

**Remaining risk:** Windows backup/restore, durable preservation handling, global
quota behavior, actual disk-pressure drills and operator-facing retention workflow
still need explicit acceptance evidence.

### 4. Virtual follow was hardened and focused regressions pass

`src/lib/virtual-follow.js` now rejects `occluded` and `lost` records as fresh
observations, and full-frame reset pauses the selected target until explicit
resume/reselection. Focused tests pass. Browser rendering, animation cadence and
aspect-ratio behavior remain unverified.

**Next checks:** stale delivery, manual pause/resume, normalized aspect ratio and
boundary handling, no switch to another ID, and source-video immutability in the
browser. Source video must remain unchanged throughout.
