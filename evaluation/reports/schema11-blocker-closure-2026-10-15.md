# SURAKSHA schema-11 blocker closure report

**Run date:** 2026-10-15  
**Decision:** **BLOCKED / NOT GREEN**  
**Schema:** 11 in current source  
**YOLOX-S:** `REGISTERED`  
**Architecture:** preserved; no new AI capability started

## What passed locally

- Source schema check under Node v24.21.0: schema 11.
- Focused current schema/live/retention suite: **93 passed, 0 failed, 0 skipped**.
- Full formatting and ESLint checks: passed.
- Vite production web build: passed.
- Evaluation/intake safety checks: **5 passed, 0 failed, 0 skipped**.
- Registered YOLOX-S model: already present and hash-verified.
- Browser baseline without RTSP fixture: **19 passed, 0 failed, 6 skipped**.
- Desktop/unit baseline: **9 passed, 0 failed, 8 skipped**.
- Backup/restore CLI help and argument surface: passed.

## What failed or was blocked

- Native Windows was unavailable. Host is WSL2 Linux; no `powershell.exe`, `pwsh`,
  `cmd.exe` or Wine runtime is available.
- `release-preflight`: blocked by its Windows Node/Electron guard.
- `build:desktop`: blocked by its Windows Node/Electron guard.
- `npm run media:install`: failed closed because the installer is Windows-only.
- `npm ci`: timed out after 300 seconds under the host's Node v22 environment; no
  acceptance claim is based on this attempt.
- RTSP fixture browser run: failed to start because the approved Windows MediaMTX/
  FFmpeg executables cannot run on Linux.
- Full current suite: **339 total, 308 passed, 22 failed, 9 skipped**. The failures
  are the previously audited Windows decoder/publication cases.
- Historical portable verifier returned success for a schema-9 artifact only;
  `schemaVersion: 9` and `manifestPinned: false`. It is excluded from this gate.

## What remains unexecuted

- Native Windows schema-11 preflight and package build.
- Schema-11 portable manifest and package verification.
- Zero-skip Windows full regression.
- Real Windows FFmpeg/MediaMTX fixture.
- Packaged live operator walkthrough and screenshots.
- Persisted recording lifecycle through backup, isolated restore, verification and
  audit with `live-recordings/`.
- Authorized actual RTSP source, reconnect and sustained workload/stability.
- Representative footage evaluation and independent annotation adjudication.
- Human accessibility/operator sign-off.

## Required next decision inputs

### Windows execution

Provide a native Windows x64 workstation or supported CI runner with Node 24.x,
Electron 44.5.1, the pinned FFmpeg runtime, separately provisioned/versioned
MediaMTX v1.21.1, Playwright and an isolated database. Run the procedure in
`docs/WINDOWS_RELEASE_RTSP_ACCEPTANCE.md` and preserve new schema-11 receipts
outside the checkout.

### Authorized live source

Provide source-owner authorization, purpose, permitted test window, credential
handling approval, retention/deletion decision and permission for disconnect,
reconnect and restart drills.

### Representative data

Provide original footage outside the repository, consent/license records, original
hashes, a completed derivative manifest and the documented scenario coverage.

### Independent annotation review

Provide frame annotations, independent reviewer and adjudicator identities,
disagreement decisions, final annotation-manifest hash and an adjudicated review
record. The intake readiness review is at
`evaluation/reports/authorized-intake-readiness-2026-10-15.md`.

Until these prerequisites are supplied and demonstrated, schema-11 release
acceptance remains blocked, live tracking remains not green, and YOLOX-S remains
`REGISTERED`.

The intake-tooling follow-up is now complete locally. See
`evaluation/reports/authorized-intake-readiness-2026-10-15-v2.md` and the Windows
handoff at `evaluation/reports/windows-schema11-execution-handoff-2026-10-15.md`.
