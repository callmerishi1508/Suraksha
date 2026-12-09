# Windows schema-11 execution handoff

**State:** operator handoff only; do not retry native acceptance in WSL2/Linux.  
**Acceptance:** blocked until this checklist passes on a native Windows x64 checkout.  
**Historical receipts:** schema-9/10 results are excluded.

## Native Windows PowerShell checklist

Run the following in one native Windows x64 PowerShell session. Do not run it in
WSL, Wine or a Linux substitute. Stop on the first failure and preserve the
failure log; never continue against a pre-existing package. The approved source
identity is valid only for this current acceptance process.

```powershell
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath 'C:\Suraksha'

$RunId = (Get-Date).ToUniversalTime().ToString('yyyyMMdd_HHmmss_fffZ') + '-' + [guid]::NewGuid().ToString('N')
$Evidence = "C:\SurakshaEvidence\schema11-$RunId"
if (Test-Path -LiteralPath $Evidence) { throw "Evidence directory exists: $Evidence" }
New-Item -ItemType Directory -Path `
  "$Evidence\logs", "$Evidence\reports", "$Evidence\package", `
  "$Evidence\backup", "$Evidence\screenshots" | Out-Null

$Checkout = (Get-Location).Path.TrimEnd('\', '/')
$ApprovedSourceTreeSha256 = '9ec2229cde311029cd54bb9568a426a3614382c03829535b365b0720316517fa'
$ApprovedPackageLockSha256 = '84f465a82dce4fd6d93ce9ee213e1c6398d0f8e49d130acec3312209070fc45f'
$SourceManifestPath = 'evaluation\reports\source-traceability-manifest-2026-10-17.json'
if (-not (Test-Path -LiteralPath $SourceManifestPath)) {
  throw 'Source traceability manifest is missing.'
}
$SourceManifest = Get-Content -Raw $SourceManifestPath | ConvertFrom-Json
if ($SourceManifest.authority.approval.status -ne 'approved' -or
    $SourceManifest.authority.approval.scope -ne 'Current SURAKSHA schema-11 acceptance process only.' -or
    $SourceManifest.sourceTree.sourceTreeSha256 -ne $ApprovedSourceTreeSha256 -or
    $SourceManifest.componentHashes.'package-lock.json'.sha256 -ne $ApprovedPackageLockSha256) {
  throw 'Source identity is not the approved current acceptance identity.'
}
if ($SourceManifest.authority.gitDirectoryPresent -or $SourceManifest.authority.revision) {
  throw 'This handoff expects the recorded no-Git source state; replace the source manifest only with an approved immutable source identity.'
}

function Get-ByteSha256 {
  param([byte[]]$Bytes)
  $Sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    return ([BitConverter]::ToString($Sha.ComputeHash($Bytes))).Replace('-', '').ToLowerInvariant()
  } finally {
    $Sha.Dispose()
  }
}

function Get-PathSha256 {
  param([string]$Path)
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Get-SourceIdentity {
  param(
    [string]$CheckoutRoot,
    [object]$Manifest
  )

  $Files = @()
  foreach ($SourceRoot in @($Manifest.sourceTree.sourceRoots)) {
    $RootPath = Join-Path $CheckoutRoot ($SourceRoot -replace '/', '\')
    if (-not (Test-Path -LiteralPath $RootPath)) {
      throw "Source root is missing: $SourceRoot"
    }
    $RootItem = Get-Item -LiteralPath $RootPath -Force
    if ($RootItem.PSIsContainer) {
      $RootFiles = @(Get-ChildItem -LiteralPath $RootPath -File -Recurse -Force | Sort-Object FullName)
    } else {
      $RootFiles = @($RootItem)
    }
    foreach ($File in $RootFiles) {
      $RelativePath = $File.FullName.Substring($CheckoutRoot.Length).TrimStart('\', '/').Replace('\', '/')
      $Bytes = [System.IO.File]::ReadAllBytes($File.FullName)
      $Files += [pscustomobject]@{
        path = $RelativePath
        bytes = $Bytes.Length
        sha256 = Get-PathSha256 $File.FullName
      }
    }
  }

  $OrderedFiles = @($Files | Sort-Object path)
  $Canonical = [System.Text.StringBuilder]::new()
  foreach ($File in $OrderedFiles) {
    [void]$Canonical.Append($File.path).Append("`t").Append($File.bytes).Append("`t").Append($File.sha256).Append("`n")
  }
  $LockPath = Join-Path $CheckoutRoot 'package-lock.json'
  return [pscustomobject]@{
    fileCount = $OrderedFiles.Count
    totalBytes = ($OrderedFiles | Measure-Object -Property bytes -Sum).Sum
    sourceTreeSha256 = Get-ByteSha256 ([System.Text.Encoding]::UTF8.GetBytes($Canonical.ToString()))
    packageLockSha256 = Get-PathSha256 $LockPath
  }
}

$BeforeIdentity = Get-SourceIdentity -CheckoutRoot $Checkout -Manifest $SourceManifest
if ($BeforeIdentity.fileCount -ne $SourceManifest.sourceTree.fileCount -or
    $BeforeIdentity.totalBytes -ne $SourceManifest.sourceTree.totalBytes -or
    $BeforeIdentity.sourceTreeSha256 -ne $ApprovedSourceTreeSha256 -or
    $BeforeIdentity.packageLockSha256 -ne $ApprovedPackageLockSha256) {
  throw 'Pre-acceptance source identity verification failed.'
}

Copy-Item -LiteralPath $SourceManifestPath -Destination "$Evidence\source-traceability-manifest.json"
$ManifestCopyBytes = [System.IO.File]::ReadAllBytes("$Evidence\source-traceability-manifest.json")
[pscustomobject]@{
  receiptId = "source-traceability-before-$RunId"
  phase = 'before'
  generatedAt = (Get-Date).ToUniversalTime().ToString('o')
  artifact = 'source-traceability-manifest.json'
  artifactBytes = $ManifestCopyBytes.Length
  artifactSha256 = Get-ByteSha256 $ManifestCopyBytes
  fileCount = $BeforeIdentity.fileCount
  totalBytes = $BeforeIdentity.totalBytes
  sourceTreeSha256 = $BeforeIdentity.sourceTreeSha256
  packageLockSha256 = $BeforeIdentity.packageLockSha256
  approvalScope = $SourceManifest.authority.approval.scope
} | ConvertTo-Json -Depth 10 | Set-Content "$Evidence\source-traceability-manifest-sha256.json"

$Node = node --version
$Npm = npm --version
$Node | Set-Content "$Evidence\logs\node-version.txt"
$Npm | Set-Content "$Evidence\logs\npm-version.txt"
if ($Node -notmatch '^v24\.') { throw 'Node 24.x is required.' }
if ((node -p "process.platform + ' ' + process.arch").Trim() -ne 'win32 x64') {
  throw 'Native Windows x64 Node is required.'
}

Get-ComputerInfo -Property WindowsProductName,WindowsVersion,OsBuildNumber,OsArchitecture |
  ConvertTo-Json | Set-Content "$Evidence\environment.json"
Get-CimInstance Win32_ComputerSystem |
  Select-Object Manufacturer,Model,TotalPhysicalMemory,NumberOfLogicalProcessors |
  ConvertTo-Json | Set-Content "$Evidence\hardware.json"

npm ci 2>&1 | Tee-Object "$Evidence\logs\npm-ci.log"
if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }
npm run semantic:model:install 2>&1 | Tee-Object "$Evidence\logs\model-install.log"
if ($LASTEXITCODE -ne 0) { throw 'Model installation failed.' }
npm run media:install 2>&1 | Tee-Object "$Evidence\logs\ffmpeg-install.log"
if ($LASTEXITCODE -ne 0) { throw 'FFmpeg installation failed.' }
npm run test:browser:install 2>&1 | Tee-Object "$Evidence\logs\browser-install.log"
if ($LASTEXITCODE -ne 0) { throw 'Browser installation failed.' }

if (-not $env:SURAKSHA_TEST_FFMPEG) {
  $env:SURAKSHA_TEST_FFMPEG = (Resolve-Path '.local\media-tools\ffmpeg\ffmpeg-n9.0-latest-win64-lgpl-shared-9.0\bin\ffmpeg.exe').Path
}
if (-not $env:SURAKSHA_TEST_RTSP) {
  $env:SURAKSHA_TEST_RTSP = (Resolve-Path '.local\rtsp-test-tools-v1.21.1\extracted\mediamtx.exe').Path
}
$env:SURAKSHA_FFMPEG_PATH = $env:SURAKSHA_TEST_FFMPEG
$env:SURAKSHA_TEST_RTSP_FIXTURE = '1'
$env:SURAKSHA_TEST_ANALYSIS_FIXTURE = '1'

Get-FileHash '.local\models\opencv-yolox\object_detection_yolox_2022nov.onnx' -Algorithm SHA256 |
  ConvertTo-Json | Set-Content "$Evidence\model-hash.json"
& $env:SURAKSHA_TEST_FFMPEG -version 2>&1 | Tee-Object "$Evidence\logs\ffmpeg-version.log"
if ($LASTEXITCODE -ne 0) { throw 'Approved FFmpeg did not execute.' }
& $env:SURAKSHA_TEST_RTSP --version 2>&1 | Tee-Object "$Evidence\logs\mediamtx-version.log"
if ($LASTEXITCODE -ne 0) { throw 'Approved MediaMTX did not execute.' }
if (-not (Select-String "$Evidence\logs\mediamtx-version.log" -Pattern '1\.21\.1')) {
  throw 'MediaMTX v1.21.1 is required.'
}

node --input-type=module -e "import {SCHEMA_VERSION} from './server/database.mjs'; if (SCHEMA_VERSION !== 11) throw new Error('Expected schema 11'); console.log(JSON.stringify({schemaVersion:SCHEMA_VERSION}))" |
  Tee-Object "$Evidence\source-schema.json"
if ($LASTEXITCODE -ne 0) { throw 'Source schema check failed.' }

node scripts/release-preflight.mjs 2> "$Evidence\logs\preflight-stderr.log" |
  Tee-Object "$Evidence\reports\release-preflight-windows-schema11-v1.json"
if ($LASTEXITCODE -ne 0) { throw 'Release preflight failed.' }
$Preflight = Get-Content -Raw "$Evidence\reports\release-preflight-windows-schema11-v1.json" | ConvertFrom-Json
if (-not $Preflight.ready -or $Preflight.platform -ne 'win32' -or $Preflight.schemaVersion -ne 11 -or $Preflight.electron -ne '44.5.1' -or $Preflight.node -notmatch '^24\.') {
  throw 'Preflight did not prove the schema-11 Windows runtime.'
}

npm run format:check 2>&1 | Tee-Object "$Evidence\logs\format.log"
if ($LASTEXITCODE -ne 0) { throw 'Format check failed.' }
npm run lint 2>&1 | Tee-Object "$Evidence\logs\lint.log"
if ($LASTEXITCODE -ne 0) { throw 'Lint failed.' }

node --test --test-concurrency=1 tests/captures.test.mjs tests/sources.test.mjs tests/streams.test.mjs tests/integrations.test.mjs tests/live-analysis.test.mjs tests/live-recording-retention.test.mjs 2>&1 |
  Tee-Object "$Evidence\logs\schema11-focused-live-retention.log"
if ($LASTEXITCODE -ne 0) { throw 'Focused schema-11 tests failed.' }
node --test --test-concurrency=1 tests/*.test.mjs 2>&1 |
  Tee-Object "$Evidence\logs\windows-full-regression-schema11-v1.log"
if ($LASTEXITCODE -ne 0) { throw 'Full Windows regression failed.' }
if (Select-String @("$Evidence\logs\schema11-focused-live-retention.log", "$Evidence\logs\windows-full-regression-schema11-v1.log") -Pattern '# SKIP|\b[1-9][0-9]* skipped\b') {
  throw 'Source TAP logs contain skipped tests.'
}

npm run build:desktop 2>&1 | Tee-Object "$Evidence\logs\windows-build-desktop-schema11-v1.log"
if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed.' }
$Release = (Resolve-Path '.\release\Suraksha-win32-x64').Path
$Manifest = Get-Content -Raw "$Release\build-manifest.json" | ConvertFrom-Json
$Manifest | Select-Object version,platform,arch,electronVersion,schemaVersion,unsigned,installer,autoUpdate,asar,externalDecoderBundled,fileCount,totalBytes |
  ConvertTo-Json | Set-Content "$Evidence\package\manifest-summary.json"
if ($Manifest.platform -ne 'win32' -or $Manifest.arch -ne 'x64' -or $Manifest.schemaVersion -ne 11 -or $Manifest.electronVersion -ne '44.5.1' -or -not $Manifest.unsigned -or $Manifest.installer -or $Manifest.autoUpdate -or $Manifest.asar -or $Manifest.externalDecoderBundled) {
  throw 'Portable manifest does not meet the schema-11 contract.'
}
$SchemaMatches = @(Select-String "$Release\resources\app\server\database.mjs" -Pattern 'SCHEMA_VERSION\s*=\s*11','PRAGMA\s+user_version\s*=\s*11')
if ($SchemaMatches.Count -lt 2) { throw 'Packaged source does not prove schema 11.' }
$SchemaMatches | Set-Content "$Evidence\package\packaged-schema-check.txt"

node scripts/verify-release.mjs --directory "$Release" 2> "$Evidence\logs\verification-stderr.log" |
  Tee-Object "$Evidence\reports\release-verification-windows-schema11-v1.json"
if ($LASTEXITCODE -ne 0) { throw 'Portable verification failed.' }
$Verification = Get-Content -Raw "$Evidence\reports\release-verification-windows-schema11-v1.json" | ConvertFrom-Json
if (-not $Verification.verified -or $Verification.schemaVersion -ne 11) { throw 'Portable verification did not prove schema 11.' }

npm run test:desktop 2>&1 | Tee-Object "$Evidence\logs\windows-desktop-tests-schema11-v1.log"
if ($LASTEXITCODE -ne 0) { throw 'Desktop tests failed.' }
if (Select-String "$Evidence\logs\windows-desktop-tests-schema11-v1.log" -Pattern '# SKIP|\b[1-9][0-9]* skipped\b') { throw 'Desktop logs contain skipped tests.' }
$env:SURAKSHA_TEST_PREVIEW = '1'
npm run test:browser 2>&1 | Tee-Object "$Evidence\logs\windows-browser-tests-schema11-v1.log"
if ($LASTEXITCODE -ne 0) { throw 'Compiled browser tests failed.' }
if (Select-String "$Evidence\logs\windows-browser-tests-schema11-v1.log" -Pattern '# SKIP|\b[1-9][0-9]* skipped\b') { throw 'Browser logs contain skipped tests.' }
```

Expected receipt locations:

```text
$Evidence\source-traceability-manifest.json
$Evidence\source-traceability-manifest-sha256.json
$Evidence\reports\release-preflight-windows-schema11-v1.json
$Evidence\reports\release-verification-windows-schema11-v1.json
$Evidence\logs\windows-full-regression-schema11-v1.log
$Evidence\logs\windows-desktop-tests-schema11-v1.log
$Evidence\logs\windows-browser-tests-schema11-v1.log
$Evidence\package\manifest-summary.json
$Evidence\package\packaged-schema-check.txt
```

## Operator-only stages

The following cannot be completed by repository tooling alone:

- launch the newly built package and record the packaged live/operator walkthrough;
- produce `rtsp-validation-schema11-v1.json/.md` and screenshots;
- run the persisted recording lifecycle and isolated backup/restore drill;
- test an actual camera/live source.

The synthetic fixture must run before any actual source. Actual-source testing
requires source-owner authorization, purpose, permitted window, credential handling
approval, retention decision and permission for interruption/reconnect/restart.

The operator must save these human/live receipts; they are not generated by the
repository test runner:

```text
$Evidence\reports\rtsp-validation-schema11-v1.json
$Evidence\reports\rtsp-validation-schema11-v1.md
$Evidence\screenshots\
```

After the packaged operator run, stop the API, desktop and all SQLite writers and
run the isolated backup/restore drill:

```powershell
$Database = 'C:\isolated-schema11-installation\suraksha.sqlite'
$Backup = "$Evidence\backup\backup-001"
$Restore = "$Evidence\backup\restore-001"

npm run backup -- --database "$Database" --output "$Backup" --confirm-service-stopped 2>&1 |
  Tee-Object "$Evidence\logs\windows-backup-schema11-v1.log"
if ($LASTEXITCODE -ne 0) { throw 'Backup failed.' }

npm run restore -- --backup "$Backup" --output "$Restore" 2>&1 |
  Tee-Object "$Evidence\logs\windows-restore-schema11-v1.log"
if ($LASTEXITCODE -ne 0) { throw 'Restore failed.' }
```

Expected backup/restore evidence:

```text
$Evidence\logs\windows-backup-schema11-v1.log
$Evidence\logs\windows-restore-schema11-v1.log
$Backup\manifest.json
$Backup\live-recordings\  (when retained or purge-pending segments exist)
$Restore\suraksha.sqlite
$Restore\sampled-frames\
$Restore\live-recordings\  (when present in the backup)
```

Verify schema 11, exact backup hashes, retention tombstones, invalidated sessions,
revoked feed credentials and restore audit events in the isolated destination. The
backup manifest verifies the source tree; the restored database intentionally
differs after authority invalidation. Do not start a source or service during the
offline restore drill.

## Mandatory post-run source identity check

Run this after the final acceptance/operator command in the same PowerShell
session. If the run stopped and a fresh session is required, re-load the source
variables and helper functions from the first block, set `$Evidence` to the
existing evidence directory, and do not create a second evidence directory. It
must run against the same checkout and the same `$Evidence` directory. A source
change invalidates every receipt under that evidence directory; preserve the
failure evidence, do not interpret it as acceptance, and do not reuse the old
source identity.

```powershell
$AfterIdentity = Get-SourceIdentity -CheckoutRoot $Checkout -Manifest $SourceManifest
$SourceChanged = (
  $AfterIdentity.fileCount -ne $SourceManifest.sourceTree.fileCount -or
  $AfterIdentity.totalBytes -ne $SourceManifest.sourceTree.totalBytes -or
  $AfterIdentity.sourceTreeSha256 -ne $ApprovedSourceTreeSha256 -or
  $AfterIdentity.packageLockSha256 -ne $ApprovedPackageLockSha256
)

[pscustomobject]@{
  receiptId = "source-traceability-after-$RunId"
  phase = 'after'
  generatedAt = (Get-Date).ToUniversalTime().ToString('o')
  sourceChanged = $SourceChanged
  fileCount = $AfterIdentity.fileCount
  totalBytes = $AfterIdentity.totalBytes
  sourceTreeSha256 = $AfterIdentity.sourceTreeSha256
  packageLockSha256 = $AfterIdentity.packageLockSha256
  approvedSourceTreeSha256 = $ApprovedSourceTreeSha256
  approvedPackageLockSha256 = $ApprovedPackageLockSha256
} | ConvertTo-Json -Depth 10 | Set-Content "$Evidence\source-traceability-post-run.json"

if ($SourceChanged) {
  $ReceiptPaths = @(Get-ChildItem -LiteralPath $Evidence -File -Recurse |
    ForEach-Object { $_.FullName.Substring($Evidence.Length).TrimStart('\', '/') })
  [pscustomobject]@{
    status = 'INVALIDATED_SOURCE_CHANGED'
    invalidatedAt = (Get-Date).ToUniversalTime().ToString('o')
    priorSourceTreeSha256 = $ApprovedSourceTreeSha256
    observedSourceTreeSha256 = $AfterIdentity.sourceTreeSha256
    priorPackageLockSha256 = $ApprovedPackageLockSha256
    observedPackageLockSha256 = $AfterIdentity.packageLockSha256
    receiptsUnderEvidence = $ReceiptPaths
    instruction = 'Do not accept or reuse any receipt tied to the prior source identity.'
  } | ConvertTo-Json -Depth 10 | Set-Content "$Evidence\RECEIPTS_INVALIDATED_SOURCE_CHANGED.json"

  $ComponentHashes = [ordered]@{}
  foreach ($ComponentPath in @(
    'package.json',
    'package-lock.json',
    'server/database.mjs',
    'docs/WINDOWS_RELEASE_RTSP_ACCEPTANCE.md',
    'evaluation/datasets/authorized-representative-v1-plan.json'
  )) {
    $ComponentFullPath = Join-Path $Checkout ($ComponentPath -replace '/', '\')
    $ComponentHashes[$ComponentPath] = [ordered]@{ sha256 = Get-PathSha256 $ComponentFullPath }
  }
  [ordered]@{
    manifestId = "suraksha-source-traceability-schema11-$RunId-post-run"
    generatedAt = (Get-Date).ToUniversalTime().ToString('o')
    status = 'SOURCE_CHANGED_NEW_APPROVAL_REQUIRED'
    authority = [ordered]@{
      checkoutName = 'Suraksha'
      gitDirectoryPresent = Test-Path -LiteralPath (Join-Path $Checkout '.git')
      revision = $null
      remote = $null
      approval = $null
    }
    sourceTree = [ordered]@{
      algorithm = $SourceManifest.sourceTree.algorithm
      sourceRoots = @($SourceManifest.sourceTree.sourceRoots)
      fileCount = $AfterIdentity.fileCount
      totalBytes = $AfterIdentity.totalBytes
      sourceTreeSha256 = $AfterIdentity.sourceTreeSha256
    }
    componentHashes = $ComponentHashes
  } | ConvertTo-Json -Depth 20 | Set-Content "$Evidence\source-traceability-manifest-post-run.json"
  throw 'Source identity changed. Previous receipts are invalidated; obtain approval for the new manifest before rerunning acceptance.'
}
```

Expected source-identity evidence:

```text
$Evidence\source-traceability-manifest.json
$Evidence\source-traceability-manifest-sha256.json
$Evidence\source-traceability-post-run.json
```

## Required handoff inputs

The Windows operator must supply the approved MediaMTX archive path/hash and the
machine. The data owner must separately supply authorized footage, consent/license
records, annotations and independent adjudication. No step below these prerequisites
is an acceptance pass until its receipt exists.

## Authorized footage and annotation requirements

These are separate from the Windows release gate. Arrange them with the data
owner, source owner, annotator, independent reviewer and named adjudicator. The
full procedure is `evaluation/AUTHORIZED_FOOTAGE_INTAKE_KIT.md` and the schema-2
readiness report is
`evaluation/reports/authorized-intake-readiness-2026-10-15-v2.md`.

### Footage and authorization package

- Use consenting participants and an owned/authorized local camera, or a license
  that explicitly permits evaluation and derivative annotation. Preserve the
  original media outside the repository and never overwrite it.
- Provide source/camera identifier, capture owner/operator, date/timezone,
  location class, purpose, permitted test window, retention deadline, deletion
  contact and privacy handling. Do not include identity galleries or unauthorized
  personal footage.
- Hash every original before deriving frames. Supply derivative frame paths,
  source frame/timestamp, dimensions, transform/tool version and SHA-256 values.
- Use schema 2 with all 16 canonical scenario rows present. Missing, duplicate or
  unknown scenarios fail closed; `fixture_only` is never promotion evidence.
- Minimum initial descriptive coverage is at least 12 sequences: 3 indoor,
  3 outdoor, 3 low-light/lighting-variation and 3 motion/occlusion/camera-angle
  sequences; at least 4 single-person, 4 multi-person (2–3 visible people),
  2 denser sequences when safely measurable, and 2 supported-object scenes.
- Cover entry/exit/dwell where applicable, varied camera angle, occlusion and
  recovery, motion blur, small/distant subjects, and the authorized, ambiguous and
  no-authorization controls as temporal metadata—not visual identity labels.
- Authorization records must be hash-addressed controlled JSON files and must
  explicitly permit evaluation, annotation, derivative generation, model
  inference and tracking. Include a cleared privacy-review record with its own
  evidence hash.

### Annotation and independent review package

- Annotate every evaluated derivative using only `person`, `vehicle`, `backpack`,
  `book`, `bottle`, `laptop` and `phone`.
- Record normalized `[0,1]` boxes, frame/timestamp/source-frame data, visibility,
  occlusion, truncation, ignore regions and stable ground-truth track IDs within
  each sequence. Do not carry IDs across cameras or sequences.
- Record track start/end, occlusion spans, recovery spans, and zone entry/exit/
  dwell only when geometry and timestamps support them. Keep authorization events
  in a separate control file.
- An independent reviewer—not the annotator—must check every sampled frame for
  class, box extent, visibility, stable IDs, occlusion, ignore regions and event
  boundaries. Preserve reviewer identity, role, timestamp and evidence hash.
- Preserve a disagreement list containing frame/object/field, both values and the
  reason. A named adjudicator must resolve material disagreements while retaining
  the original labels, decision, timestamp and final annotation-manifest SHA-256.
- Evaluation requires `annotationReview.status: "adjudicated"`, independent
  reviewer and adjudicator evidence, zero unresolved material disagreements, one
  annotation per evaluated derivative and the final annotation-manifest hash.

After those inputs exist, use the unchanged commands:

```text
node scripts/register-authorized-dataset.mjs --manifest <manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root>
node scripts/run-authorized-sequence-evaluation.mjs --manifest <registered-manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root> --output <report.json>
node scripts/run-authorized-sequence-evaluation.mjs --manifest <registered-manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root> --output <repeat-1.json>
node scripts/run-authorized-sequence-evaluation.mjs --manifest <registered-manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root> --output <repeat-2.json>
node scripts/compare-sequence-repeats.mjs <repeat-1.json> <repeat-2.json> <repeatability.json>
```
