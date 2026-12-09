# Windows acceptance orchestrator repair

**Date:** 2026-10-21  
**Status:** FIX VERIFIED LOCALLY; NATIVE WINDOWS RETRY NOT YET EXECUTED  
**Release:** `BLOCKED`  
**Live tracking:** `NOT GREEN`  
**YOLOX-S:** `REGISTERED`

## Observed failure

The first native Windows run reached the supported host and passed:

- approved source identity verification;
- native `win32 x64` platform check;
- Node `v24.16.0` check;
- schema 11 check.

It then recorded `spawn EINVAL` before child-process execution for installation,
formatting, lint, focused tests and full regression. The dependent stages were
correctly recorded as `unexecuted`; no test result was inferred from the runner
failure.

First-run report:

`C:\SurakshaEvidence\schema11-20261021T132437933Z-0dcad2e5370f28\reports\acceptance-report.json`

The previous orchestrator resolved every `npm` command to `npm.cmd` and called
Node `spawn` with:

- executable: `npm.cmd` on Windows;
- the original npm arguments, such as `run format:check`, `run lint`, `ci` and
  `exec --yes --package=node@24.21.0 -- node ...`;
- cwd: `C:\Suraksha`;
- `shell: false`;
- `windowsHide: true`.

The common `npm.cmd` shim was therefore the runner failure boundary. The receipts
contain no child exit code or test output for those stages, confirming that this
was not an application or test failure.

## Repair

`tools/acceptance-orchestrator.mjs` now resolves Windows launches without directly
spawning `.cmd` shims:

- known `npm run` JavaScript scripts execute as `node.exe <script> <args>`;
- `npm exec ... -- node ...` executes directly under the current Node executable;
- other npm commands use `node.exe <npm-cli.js> <args>`;
- `shell: false` remains enforced;
- each command receipt records requested and resolved commands, arguments, cwd,
  shell setting, `windowsHide`, strategy and platform;
- synchronous and asynchronous spawn errors remain failed results with launch
  details and no fabricated exit code.

A new `launcher-smoke` stage runs a harmless direct Node process on native
Windows before installation. It must pass before dependency installation or
acceptance stages execute. Use:

```powershell
Set-Location -LiteralPath 'C:\Suraksha'
& .\tools\run-schema11-acceptance.ps1 -SmokeOnly
```

The smoke run must use a new evidence directory. It does not install dependencies,
build the application, run tests or touch an application database.

## Identity handling

The prior Windows evidence is invalid for acceptance because the orchestrator
identity changed. It remains preserved for diagnosis only; do not resume or reuse
it.

Current approved source identity remains unchanged:

- file count: `201`;
- bytes: `3,894,261`;
- source-tree SHA-256:
  `9ec2229cde311029cd54bb9568a426a3614382c03829535b365b0720316517fa`;
- package-lock SHA-256:
  `84f465a82dce4fd6d93ce9ee213e1c6398d0f8e49d130acec3312209070fc45f`.

Current orchestrator identity after the repair:

- file count: `3`;
- bytes: `60,161`;
- orchestrator SHA-256:
  `6aa1c49ecfcc39ec806131afcf7eea7bfee580634e2585856bbf571d0d2829e7`.

The next smoke and full acceptance run will create fresh before/after identity
receipts and invalidate its receipts if either identity changes.

## Verification performed before retry

Passed locally in the available Linux environment:

- `npm run format:check`;
- `npm run lint`;
- `node --check tools/acceptance-orchestrator.mjs`;
- `node --check tools/acceptance-orchestrator.test.mjs`;
- orchestrator tests: **10 passed, 0 failed, 0 skipped**;
- harmless direct Node smoke equivalent: emitted `{ "smoke": "ok" }` under Linux
  Node `v24.21.0`;
- source identity recomputation: passed;
- current orchestrator identity recomputation: passed.

Automated coverage includes Windows command resolution, direct Node argument
preservation, npm-cli fallback resolution, shell-disabled launch settings,
launch-error propagation, exit/skip classification, fail-closed hash checking
and passed-receipt resume behavior.

## Next external action

On the native Windows machine, run the new `-SmokeOnly` command first. If it
passes, create a separate new evidence directory and run the full entry point
without `-Resume`:

```powershell
Set-Location -LiteralPath 'C:\Suraksha'
& .\tools\run-schema11-acceptance.ps1
```

Do not use the first-run evidence directory. Keep authorized footage,
independent annotation review, real-camera validation and model promotion as
separate gates. No acceptance or promotion conclusion is made by this repair.
