# Windows release and RTSP acceptance procedure

This procedure is the supported-environment gate for the current frozen
semantic architecture. It must be executed on Windows, not WSL/Linux. Do not
replace the Windows-only fixture with a PNG-only or Linux substitute and do not
change the tests to make the gate pass.

## Prerequisites

- Windows x64 workstation or CI runner.
- Node.js 24.x, verified with `node --version`.
- Repository checkout at the exact commit under evaluation.
- Project-local Electron `44.5.1` installed by `npm ci`.
- Project-local FFmpeg/MediaMTX installed by the pinned media procedure, or
  explicit approved overrides.
- `npm run media:install` provisions only the pinned Windows FFmpeg runtime;
  MediaMTX v1.21.1 must be provisioned separately from an approved archive, with
  its archive hash/version recorded in the evidence directory. Do not infer
  MediaMTX installation from the FFmpeg installer.
- A separate test database and test workspace. Never use customer data or the
  default installation database.
- For actual local RTSP, a source owner has authorized the source and its
  retention/recording purpose.

## Definitive schema-11 run order

The following is the authoritative order for the current gate. Run it from a
native Windows x64 PowerShell session, not WSL, Wine or a Linux substitute. Keep
the evidence directory outside the checkout and do not overwrite historical
schema-9/10 receipts.

```powershell
$ErrorActionPreference = "Stop"
Set-Location "C:\Suraksha"
$RunId = (Get-Date).ToUniversalTime().ToString("yyyyMMdd_HHmmss_fffZ") + "-" + [guid]::NewGuid().ToString('N')
$Evidence = "C:\SurakshaEvidence\schema11-$RunId"
if (Test-Path -LiteralPath $Evidence) { throw "Evidence directory already exists: $Evidence" }
New-Item -ItemType Directory `
  "$Evidence\logs", "$Evidence\reports", "$Evidence\package", `
  "$Evidence\screenshots", "$Evidence\backup" | Out-Null

node --version | Tee-Object "$Evidence\logs\node-version.txt"
npm --version | Tee-Object "$Evidence\logs\npm-version.txt"
Get-ComputerInfo -Property WindowsProductName,WindowsVersion,OsBuildNumber,OsArchitecture |
  ConvertTo-Json | Set-Content "$Evidence\environment.json"
Get-CimInstance Win32_ComputerSystem |
  Select-Object Manufacturer,Model,TotalPhysicalMemory,NumberOfLogicalProcessors |
  ConvertTo-Json | Set-Content "$Evidence\hardware.json"
if (-not (node --version).StartsWith('v24.')) { throw 'Node 24 is required.' }
```

The first command that exits nonzero stops the gate. Preserve its complete log,
exit code, runtime receipt and source/package hash; do not continue by changing an
assertion or substituting a platform-specific fixture.

### 1. Install the exact project-local runtime and tools

```powershell
npm ci 2>&1 | Tee-Object "$Evidence\logs\npm-ci.log"
if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
npm run semantic:model:install 2>&1 |
  Tee-Object "$Evidence\logs\semantic-model-install.log"
if ($LASTEXITCODE -ne 0) { throw 'semantic model installation failed' }
npm run media:install 2>&1 | Tee-Object "$Evidence\logs\media-install.log"
if ($LASTEXITCODE -ne 0) { throw 'FFmpeg runtime installation failed' }
npm run test:browser:install 2>&1 |
  Tee-Object "$Evidence\logs\browser-install.log"
if ($LASTEXITCODE -ne 0) { throw 'browser installation failed' }

if (-not $env:SURAKSHA_TEST_FFMPEG) {
  $env:SURAKSHA_TEST_FFMPEG =
    (Resolve-Path '.local\media-tools\ffmpeg\ffmpeg-n9.0-latest-win64-lgpl-shared-9.0\bin\ffmpeg.exe').Path
}
if (-not $env:SURAKSHA_TEST_RTSP) {
  $env:SURAKSHA_TEST_RTSP =
    (Resolve-Path '.local\rtsp-test-tools-v1.21.1\extracted\mediamtx.exe').Path
}
$env:SURAKSHA_FFMPEG_PATH = $env:SURAKSHA_TEST_FFMPEG
$env:SURAKSHA_TEST_RTSP_FIXTURE = '1'
$env:SURAKSHA_TEST_ANALYSIS_FIXTURE = '1'

Get-FileHash '.local\models\opencv-yolox\object_detection_yolox_2022nov.onnx' -Algorithm SHA256 |
  ConvertTo-Json | Set-Content "$Evidence\model-hash.json"
& $env:SURAKSHA_TEST_FFMPEG -version 2>&1 |
  Tee-Object "$Evidence\logs\ffmpeg-version.log"
if ($LASTEXITCODE -ne 0) { throw 'Approved FFmpeg did not execute successfully' }
& $env:SURAKSHA_TEST_RTSP --version 2>&1 |
  Tee-Object "$Evidence\logs\mediamtx-version.log"
if ($LASTEXITCODE -ne 0) { throw 'Approved MediaMTX did not execute successfully' }
if (-not (Select-String "$Evidence\logs\mediamtx-version.log" -Pattern '1\.21\.1')) {
  throw 'MediaMTX version is not the approved v1.21.1 fixture.'
}
```

The browser installer receipt must also report a configured installed executable
path with `installedPathExists: true` and `launchability.status: "passed"`.
Playwright's installation marker or an installer exit code by itself is not
readiness. If the configured cache contains another platform's payload, the
installer force-repairs it; a missing or unlaunchable executable remains a
failed installation.

Expected: Node 24.x, project Electron 44.5.1 in `node_modules`, approved Windows
FFmpeg, MediaMTX v1.21.1, and the registered YOLOX-S model hash. Missing or
unverified tools are a blocked result, not a skipped acceptance step.

### 2. Check source schema and preflight before building

```powershell
node --input-type=module -e "import {SCHEMA_VERSION} from './server/database.mjs'; if (SCHEMA_VERSION !== 11) throw new Error('Expected schema 11, got ' + SCHEMA_VERSION); console.log(JSON.stringify({schemaVersion: SCHEMA_VERSION}))" |
  Tee-Object "$Evidence\source-schema.json"
if ($LASTEXITCODE -ne 0) { throw 'Source schema check failed' }

$Preflight = node scripts/release-preflight.mjs `
  2> "$Evidence\logs\release-preflight-stderr.log" |
  Tee-Object "$Evidence\reports\release-preflight-windows-schema11-v1.json"
if ($LASTEXITCODE -ne 0) { throw 'Schema-11 release preflight failed' }
$PreflightJson = Get-Content -Raw "$Evidence\reports\release-preflight-windows-schema11-v1.json" | ConvertFrom-Json
if (-not $PreflightJson.ready -or $PreflightJson.schemaVersion -ne 11) {
  throw 'Schema-11 release preflight did not report ready/schema 11.'
}
```

Expected preflight JSON has `ready: true`, `platform: "win32"`, Node major 24,
Electron 44.5.1 and `schemaVersion: 11`. This preflight is the source/runtime
check and must be recorded before `build:desktop`.

### 3. Run source schema-11 and full regression checks

```powershell
npm run format:check 2>&1 | Tee-Object "$Evidence\logs\format-check.log"
if ($LASTEXITCODE -ne 0) { throw 'format check failed' }
npm run lint 2>&1 | Tee-Object "$Evidence\logs\lint.log"
if ($LASTEXITCODE -ne 0) { throw 'lint failed' }

node --test --test-concurrency=1 `
  tests/captures.test.mjs tests/sources.test.mjs tests/streams.test.mjs `
  tests/integrations.test.mjs tests/live-analysis.test.mjs `
  tests/live-recording-retention.test.mjs 2>&1 |
  Tee-Object "$Evidence\logs\schema11-focused-live-retention.log"
if ($LASTEXITCODE -ne 0) { throw 'schema-11 focused tests failed' }

node --test --test-concurrency=1 tests/*.test.mjs 2>&1 |
  Tee-Object "$Evidence\logs\windows-full-regression-schema11-v1.log"
if ($LASTEXITCODE -ne 0) { throw 'full Windows regression failed' }

if (Select-String @(
  "$Evidence\logs\schema11-focused-live-retention.log",
  "$Evidence\logs\windows-full-regression-schema11-v1.log"
) -Pattern '# SKIP|\b[1-9][0-9]* skipped\b') {
  throw 'Source TAP logs contain skipped tests.'
}
```

Expected current-checkout target: focused migration/live/retention tests pass with
no skips; the full suite reports every current test pass with no platform skip.
Record the actual TAP totals, not historical `318/318` results.

The authoritative setup, provenance, fixture, migration and full-regression
commands are the numbered steps above. Do not use older checkout-local receipt
snippets or write acceptance evidence under `evaluation/reports/`; all current
receipts belong under the unique `$Evidence` directory created in step 1.

If project-local tools are overridden, set them before step 1 resolves defaults and
record the exact paths, archive hashes and version output:

```powershell
$env:SURAKSHA_TEST_FFMPEG = "C:\approved\ffmpeg.exe"
$env:SURAKSHA_TEST_RTSP = "C:\approved\mediamtx.exe"
```

Acceptance requires the unchanged publication/backup tests and all RTSP tests to
produce actual results with no skipped tests. A remaining failure must include its
original stack, command, platform/runtime receipt and classification. It is not
resolved by changing an assertion or relabeling it as environmental without the
native Windows run.

### 4. Build and verify the schema-11 portable package

```powershell
npm run build:desktop 2>&1 |
  Tee-Object "$Evidence\logs\windows-build-desktop-schema11-v1.log"
if ($LASTEXITCODE -ne 0) { throw 'desktop build failed' }

$Release = (Resolve-Path '.\release\Suraksha-win32-x64').Path
$Manifest = Get-Content -Raw "$Release\build-manifest.json" | ConvertFrom-Json
$Manifest | Select-Object version,platform,arch,electronVersion,schemaVersion,
  unsigned,installer,autoUpdate,asar,externalDecoderBundled,fileCount,totalBytes |
  ConvertTo-Json | Set-Content "$Evidence\package\manifest-summary.json"
if ($Manifest.schemaVersion -ne 11) { throw 'Packaged manifest is not schema 11' }
if ($Manifest.electronVersion -ne '44.5.1') { throw 'Unexpected Electron version' }

$SchemaMatches = @(Select-String "$Release\resources\app\server\database.mjs" `
  -Pattern 'SCHEMA_VERSION\s*=\s*11','PRAGMA\s+user_version\s*=\s*11')
if ($SchemaMatches.Count -lt 2) { throw 'Packaged database source does not prove schema 11.' }
$SchemaMatches | Set-Content "$Evidence\package\packaged-schema-check.txt"

$Verification = node scripts/verify-release.mjs --directory "$Release" `
  2> "$Evidence\logs\release-verification-stderr.log" |
  Tee-Object "$Evidence\reports\release-verification-windows-schema11-v1.json"
if ($LASTEXITCODE -ne 0) { throw 'release verification failed' }
$VerificationJson = Get-Content -Raw "$Evidence\reports\release-verification-windows-schema11-v1.json" | ConvertFrom-Json
if (-not $VerificationJson.verified -or $VerificationJson.schemaVersion -ne 11) {
  throw 'Portable verification did not report a verified schema-11 package.'
}

npm run test:desktop 2>&1 |
  Tee-Object "$Evidence\logs\windows-desktop-tests-schema11-v1.log"
if ($LASTEXITCODE -ne 0) { throw 'desktop tests failed' }
if (Select-String "$Evidence\logs\windows-desktop-tests-schema11-v1.log" -Pattern '# SKIP|\b[1-9][0-9]* skipped\b') {
  throw 'Desktop tests contain skipped tests.'
}

$env:SURAKSHA_TEST_PREVIEW = '1'
npm run test:browser 2>&1 |
  Tee-Object "$Evidence\logs\windows-browser-tests-schema11-v1.log"
if ($LASTEXITCODE -ne 0) { throw 'compiled browser tests failed' }
if (Select-String "$Evidence\logs\windows-browser-tests-schema11-v1.log" -Pattern '\b[1-9][0-9]* skipped\b|# SKIP') {
  throw 'Compiled browser receipt contains skipped tests.'
}
```

Expected package properties are `win32`, `x64`, Electron 44.5.1, schema 11,
unsigned portable mode, no installer/auto-update/ASAR and a complete verified
manifest. The verifier must report a complete inventory with no missing, extra,
linked or unsafe files. A manifest digest from the same folder is not independent
authentication; record `manifestPinned: true` only when a trusted digest is
provided out-of-band.

The browser command in this step uses `SURAKSHA_TEST_PREVIEW=1` and is compiled
asset browser coverage, not a portable Electron launch. `npm run test:desktop` is
the packaged Electron coverage; the operator walkthrough in the next step is
still required for human packaged-live acceptance.

### 5. Execute the packaged live/operator workflow

Launch only the newly built package and use an isolated NEW installation. Select the
approved external decoder, create a site, and run the fixture before any actual
camera. The fixture receipt must contain continuous live analysis, temporary
tracking IDs, virtual-follow selection/reset, reconnect handling, recording
creation, playback, retention, deletion, incident review and audit IDs.

Then, only when authorization is supplied, run the actual source path:

1. Record source owner, purpose, permitted window, retention decision and credential
   handling outside the repository.
2. Register the private RTSP source and explicitly authorize the connection.
3. Confirm a fresh decoded frame before starting live analysis.
4. Start live analysis and packet-copy recording; record run/segment IDs, frame
   sequence/receipt time, FPS, p95 inference/end-to-end latency, CPU, RSS, queue
   depth, drops, stale frames, reconnects, recording bytes and hashes.
5. Exercise virtual-follow target selection, occlusion/loss, manual override and
   full-frame reset. Confirm source-video bytes are unchanged.
6. Create and review an incident. Verify WHY/provenance, evidence hashes, review
   revision and audit entries.
7. Stop, interrupt, reconnect and restart the application. Runs must not resume
   automatically; stale pixels must not be displayed; continuity must reset.
8. Keep synthetic-fixture and actual-source receipts in separate directories.

Required operator artifacts:

```text
C:\SurakshaEvidence\schema11-<run-id>\reports\rtsp-validation-schema11-v1.json
C:\SurakshaEvidence\schema11-<run-id>\reports\rtsp-validation-schema11-v1.md
C:\SurakshaEvidence\schema11-<run-id>\screenshots\
```

### 6. Verify the persisted recording lifecycle

Use a stopped service, a new backup directory and a new isolated restore directory.
The receipt must demonstrate the complete chain:

```text
RECORD → HASH → PLAYBACK → BACKUP → RESTORE → VERIFY → AUDIT
```

Exercise all of these cases with persisted database rows and files:

- retained active/stopped segment;
- expired segment;
- open `new`, `acknowledged` or `investigating` incident hold;
- dismissed/resolved incident hold release;
- explicit deletion;
- failed/interrupted recording;
- missing file and same-size hash-tampered file;
- backup/restore containing `live-recordings/` and metadata tombstones;
- failed deletion/retry and database/lock failure handling.

Open review situations preserve associated expired segments until dismissed or
resolved. A `purged` or `unavailable` result must retain the database reference,
reason and audit trail; it must never be presented as retained playback. Isolate
the restored installation, verify hashes and schema 11, confirm sessions/feed
credentials are invalidated, and confirm no source reconnect occurs.

```powershell
$Database = '<isolated-schema11-installation>\suraksha.sqlite'
$Backup = "$Evidence\backup\backup-001"
$Restore = "$Evidence\backup\restore-001"
npm run backup -- --database "$Database" --output "$Backup" --confirm-service-stopped 2>&1 |
  Tee-Object "$Evidence\logs\windows-backup-schema11-v1.log"
if ($LASTEXITCODE -ne 0) { throw 'schema-11 backup failed' }
npm run restore -- --backup "$Backup" --output "$Restore" 2>&1 |
  Tee-Object "$Evidence\logs\windows-restore-schema11-v1.log"
if ($LASTEXITCODE -ne 0) { throw 'schema-11 restore failed' }
```

Expected: a new destination is published without overwrite, the manifest includes
database-linked `live-recordings/` files and exact hashes, restored metadata is
intact, preserved/tombstone states are truthful, sessions and feed credentials are
invalidated, and all backup/restore audit records are present.

### 7. Close or preserve the external-evidence gates

If no authorized camera or representative annotated footage is available, leave
those rows blocked. The user must provide source-owner authorization, permitted
purpose/window, credential handling approval, representative media, consent or
license records, original hashes, annotation files and independent adjudication.
Do not claim production accuracy, representative tracking, capacity or production
readiness from synthetic fixtures, public video, direct PNG controls or historical
schema-9/10 receipts.

## Actual RTSP operator path

Run the fixture tests first, then perform an authorized local-source test:

1. Register the source with an authorized purpose.
2. Start the actual RTSP stream and verify decoder receipt timestamps.
3. Save at least three retained samples through the application.
4. Run semantic analysis on those samples.
5. Verify detections, temporary tracks, trajectory, spatial event, situation,
   incident, WHY, review revision, investigation, evidence references and audit.
6. Repeat with confirmed authorized access, ambiguous access and no matching
   authorization. Preserve suppression and review outcomes separately.
7. Stop the source, interrupt it, restore it and record reconnect behavior.

Record per frame/source:

- decoder receipt timestamp and source sequence;
- end-to-end and inference latency percentiles;
- CPU, RSS/heap, queue depth and dropped frames;
- decoder reconnect count and failures;
- retained frame/evidence hashes;
- run, situation, incident, review and audit IDs.

## Release build and verification reference

The authoritative order is the schema-11 run order above: source/runtime
`release:preflight` runs before `build:desktop`, followed by manifest checks,
portable verification and desktop/browser tests. `verify:release` is read-only
and checks the complete release inventory/hashes; its checksum does not
authenticate the publisher.

## Backup/publication acceptance

The backup/recovery tests must run unchanged as part of the Windows suite. They
cover installation locks, WAL-inclusive snapshots, source immutability,
tampered/corrupt/traversal inputs, existing targets, symlinks/junctions,
restore authority invalidation and race-safe destination publication.

Acceptance is the exact test result plus backup/restore receipts. A Linux pass
or a Windows test skipped by platform gating is not release acceptance.

## Required final evidence bundle

Store outside the repository or in the controlled release-evidence directory:

- Windows full-regression TAP log and exit code;
- browser/RTSP log and screenshots;
- release-preflight and release-verification JSON;
- model/media/version/schema receipts;
- RTSP runtime/workload/stability reports;
- backup/restore and publication receipts;
- final operator sign-off naming the tested build and database.
