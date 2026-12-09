[CmdletBinding()]
param(
  [string]$Checkout = 'C:\Suraksha',
  [string]$EvidenceRoot = 'C:\SurakshaEvidence',
  [string]$Evidence,
  [switch]$Resume,
  [switch]$SmokeOnly,
  [string]$Approval,
  [string]$SourceManifest,
  [string]$Database,
  [string]$Manifest,
  [string]$MediaRoot,
  [string]$AuthorizationRoot,
  [switch]$NoReportUpdate
)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $Checkout

$Arguments = @(
  'tools/acceptance-orchestrator.mjs',
  '--mode', 'windows-acceptance',
  '--checkout', (Get-Location).Path,
  '--evidence-root', $EvidenceRoot
)
if ($Evidence) { $Arguments += @('--evidence', $Evidence) }
if ($Resume) { $Arguments += '--resume' }
if ($SmokeOnly) { $Arguments += '--smoke-only' }
if ($Approval) { $Arguments += @('--approval', $Approval) }
if ($SourceManifest) { $Arguments += @('--source-manifest', $SourceManifest) }
if ($Database) { $Arguments += @('--database', $Database) }
if ($Manifest) { $Arguments += @('--manifest', $Manifest) }
if ($MediaRoot) { $Arguments += @('--media-root', $MediaRoot) }
if ($AuthorizationRoot) { $Arguments += @('--authorization-root', $AuthorizationRoot) }
if ($NoReportUpdate) { $Arguments += '--no-report-update' }

& node @Arguments
$ExitCode = $LASTEXITCODE
if ($ExitCode -ne 0) {
  [Console]::Error.WriteLine("Schema-11 acceptance orchestration finished with exit code $ExitCode. Inspect the external evidence report before retrying.")
}
exit $ExitCode
