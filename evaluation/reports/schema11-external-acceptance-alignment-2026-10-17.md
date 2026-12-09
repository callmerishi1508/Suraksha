# SURAKSHA schema-11 source traceability and external acceptance alignment

**Run date:** 2026-10-17  
**Decision:** **BLOCKED / NOT GREEN**  
**Current schema:** 11  
**YOLOX-S:** `REGISTERED`  
**Architecture:** frozen; no new AI capability started

## Source authority

The current `Suraksha` checkout has no `.git` directory. `git status`, revision,
branch and remote therefore cannot be obtained. A search of the available
workspace/repository locations found no second authoritative `Suraksha` checkout.
No remote, commit, branch or ownership claim is invented here.

An immutable source-tree identity was generated instead:

- Manifest: `evaluation/reports/source-traceability-manifest-2026-10-17.json`
- Source roots: desktop, server, scripts, src, tests, docs, evaluation datasets,
  acceptance/intake docs and root dependency/configuration files
- Files: 201
- Bytes: 3,894,261
- Source-tree SHA-256: `9ec2229cde311029cd54bb9568a426a3614382c03829535b365b0720316517fa`
- `package-lock.json` SHA-256:
  `84f465a82dce4fd6d93ce9ee213e1c6398d0f8e49d130acec3312209070fc45f`
- Schema source `server/database.mjs` SHA-256:
  `9b266999d6da716d627770cdc74805a1334267655ecffd9b303822e19458ba06`

The project owner approved this source-tree digest for the current SURAKSHA
schema-11 acceptance process only. No Git remote or commit is invented. The
manifest must be copied to the external evidence directory with a separate hash
receipt before execution and verified again afterward. Any source identity change
invalidates receipts tied to the previous identity.

## Runtime and dependency readiness

| Item                   | Observed result                                                                                                   | Gate meaning                                               |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Node source check      | Node 24.21.0 reports schema 11 on Linux x64                                                                       | Local source check passed; not Windows acceptance          |
| Lockfile/dependencies  | `npm ls --depth=0` passed; Electron 44.5.1 and pinned packages are listed                                         | Windows must run fresh `npm ci`                            |
| YOLOX-S model          | Present and verified; SHA-256 `c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063`                  | Artifact is ready to transfer/verify                       |
| FFmpeg                 | Windows PE present; executable SHA-256 `f2f10171723ce54438dad4a084bde1dfd79f17567a80169ad90ea98524ebc705`         | Present but not executable on Linux                        |
| MediaMTX               | v1.21.1 Windows PE present; executable SHA-256 `7de0b5c1060f716cc813c6fab302c938f1fe7faccbd92eba6567f3bf18c9054e` | Present but not executable on Linux                        |
| Project-local Electron | Package is listed, but `node_modules/electron/dist/version` is absent in this Linux install                       | `release-preflight` cannot establish a usable runtime here |

The exact artifact and dependency hashes are recorded in the source manifest and
must be copied into the external evidence directory before the Windows run.

## Checks executed in this environment

All commands ran from the current checkout. None are substituted for native
Windows acceptance.

### Passed local controls

- `npm run semantic:model:install` — model already installed and verified.
- `npm run test:browser:install` — completed successfully.
- `npm ls --depth=0` — completed successfully with the lockfile package versions.
- `npm run format:check` — passed.
- `npm run lint` — passed.
- `npm run build` — passed; Vite production web build completed.
- Schema check using Node 24 — passed with `schemaVersion: 11`, `linux`, `x64`.
- Authorized/intake control tests — **11 passed, 0 failed, 0 skipped**.

### Blocked or non-acceptance results

- `npm exec --yes --package=node@24.21.0 -- node scripts/release-preflight.mjs`
  — failed before a valid preflight receipt because
  `node_modules/electron/dist/version` is absent.
- `npm run build:desktop` — blocked by the Windows Node/Electron guard:
  `Build the Windows desktop using Windows Node 24 and the project-local Windows Electron installation.`
- `npm run media:install` — failed closed; the installer is Windows-only and did
  not install an unverified replacement.
- `npm exec --yes --package=node@24.21.0 -- node --test --test-concurrency=1 tests/*.test.mjs`
  — **345 total, 314 passed, 22 failed, 9 skipped**. This is a Linux result,
  not a release result. Failure output includes missing approved decoder/fixture
  behavior and Windows-only race-safe publication paths; no failure is relabeled
  as passed or closed by this report.
- `SURAKSHA_TEST_RTSP_FIXTURE=1 SURAKSHA_TEST_ANALYSIS_FIXTURE=1 npm run test:browser`
  — failed before browser tests because the synthetic RTSP broker could not start.
- `npm run test:desktop` — **17 total, 9 passed, 0 failed, 8 skipped**; the
  real Windows Electron and RTSP cases were skipped, so this is not acceptance.
- `npm run backup -- --help` and `npm run restore -- --help` — command surfaces
  passed, but no persisted recording backup/restore lifecycle was run.

The current packaged artifact remains historical and reports `schemaVersion: 9`;
it is excluded from the schema-11 gate.

## Windows acceptance handoff

The authoritative procedure is:

`evaluation/reports/windows-schema11-execution-handoff-2026-10-15.md`

It now requires the source-traceability manifest and its hash to be copied into
the unique external evidence directory before preflight. The operator must use a
native Windows x64 runner, Node 24, fresh `npm ci`, Electron 44.5.1, the pinned
FFmpeg runtime, separately provisioned MediaMTX v1.21.1, and an isolated database.
Historical schema-9/10 receipts must not be reused.

Still unexecuted on supported Windows:

1. Schema-11 preflight, source/package identity and fresh dependency receipt.
2. Zero-skip focused and full regression.
3. Schema-11 desktop build, manifest checks and portable verification.
4. Desktop/browser packaged tests without skips.
5. Synthetic RTSP fixture and packaged operator walkthrough.
6. Persisted RECORD → HASH → PLAYBACK → BACKUP → RESTORE → VERIFY → AUDIT.
7. Authorized actual RTSP source, reconnect and sustained workload checks.

## Authorized-data evaluation

No representative authorized media is available. The only local registration is
the synthetic `control-dataset`, whose manifest explicitly says
`promotionUse: "not_authorized"` and marks its only observed scenario
`fixture_only`; its temporary source media/evidence roots are not retained.

The following external inputs remain required:

- permitted local footage outside the repository;
- hash-addressed consent/license and privacy-review records;
- original and derivative SHA-256 manifests;
- complete annotations across the 16 canonical scenarios;
- independent reviewer evidence and named adjudicator decisions;
- final adjudicated annotation-manifest hash.

Only after those inputs exist may the unchanged workflow run registration, one
evaluation, a second comparable evaluation and repeatability comparison. No
accuracy, representative tracking, capacity or promotion claim is made from the
synthetic control fixture or public footage.

## Gate decision and next actions

| Gate              | State        | Next action                                                                                   |
| ----------------- | ------------ | --------------------------------------------------------------------------------------------- |
| Schema-11 release | `BLOCKED`    | Run the native Windows handoff and preserve fresh receipts tied to the approved source digest |
| Live tracking     | `NOT GREEN`  | Complete Windows packaged/RTSP, recording, reconnect and workload evidence                    |
| YOLOX-S           | `REGISTERED` | Do not invoke promotion; complete authorized-data and independent-review gates                |

The next action is external: provide a native Windows runner and a data
owner/reviewer package. No new AI capability or architecture phase may start
before these existing gates are resolved or their external blockers are
explicitly accepted by the project owner.

## Latest autonomous orchestration

- Report: C:\SurakshaEvidence\schema11-20261026-native-fresh-20261026T100457Z\reports\acceptance-report.json
- Generated: 2026-10-26T10:25:20.078Z
- Mode: windows-acceptance
- Summary: {"passed":17,"failed":0,"blocked":3,"skipped":0,"unexecuted":0}
- Source tree: b2f566b64e556e1accda1e3b4ef9fae8722eff219f767837bb4c1c72576eebf4
- Package lock: 84f465a82dce4fd6d93ce9ee213e1c6398d0f8e49d130acec3312209070fc45f
- Orchestrator: 3de290c1e7e731aca150355a094684b3deb3b307e22c8674d00bb2c007349ad8
- Gate states remain: release **BLOCKED**, live tracking **NOT GREEN**, YOLOX-S **REGISTERED**.
- External dependencies remain explicit; blocked, skipped, fixture-only and historical evidence do not close the gate.
