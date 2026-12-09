# External evidence and release acceptance checklist

**Checkpoint:** 2026-10-15  
**Architecture:** frozen  
**Model:** YOLOX-S `REGISTERED`  
**Decision:** schema-11 release acceptance is **BLOCKED / NOT GREEN**. Evidence
preparation is complete, but current Windows packaging, zero-skip regression,
persisted live-recording recovery, authorized-source and representative-data gates
remain open. YOLOX-S remains `REGISTERED`.

| Checklist item                                                                                                           | Status                                                                                           | Evidence / remaining work                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inventory current gates, reports, release procedures and dataset/intake artifacts                                        | `[x]`                                                                                            | `evaluation/reports/external-evidence-blocker-ledger-v1.json`, this checklist, `docs/SURAKSHA_END_STATE_ALIGNMENT_REPORT.md` and the separate gate reports.                                                                                                                                                                                                                     |
| Create definitive blocker ledger with prerequisites, commands, artifacts, acceptance criteria and owner                  | `[x]`                                                                                            | Ledger covers authorized footage, adjudication, detection/tracking, RTSP, Windows release, backup/publication, browser, accessibility, stability, workload and promotion. Each row has `owner`, `kind`, `status`, `nextAction`, `procedure`, `expectedArtifact`, `acceptanceCriteria`, `astraCanProceed` and `requiresUserInput`.                                               |
| Prepare authorized-footage recording, annotation, adjudication, licensing, registration and evaluation kit               | `[x]` preparation / `[ ]` evidence                                                               | `evaluation/AUTHORIZED_FOOTAGE_INTAKE_KIT.md`, the plan, manifest template and fail-closed registration/evaluation scripts are ready. Assets registered: `0`; independent authorized adjudication: `0`.                                                                                                                                                                         |
| Document supported Windows, RTSP, release, backup/publication, browser, accessibility, workload and stability procedures | `[x]`                                                                                            | `docs/WINDOWS_RELEASE_RTSP_ACCEPTANCE.md`, `docs/BROWSER_VALIDATION_PREREQUISITE.md`, `evaluation/ACCESSIBILITY_OPERATOR_CHECKLIST.md`, `evaluation/WORKLOAD_CAPACITY_PROTOCOL.md` and `evaluation/STABILITY_DRIFT_PROTOCOL.md`.                                                                                                                                                |
| Run supported local validation and reconcile reports without changing promotion state                                    | `[x]` feasible local scope / `[ ]` current schema-11 Windows scope / `[ ]` external source scope | Linux focused schema-11 retention/live checks pass (`93` passed); the full current Linux suite is `308 / 339` passed with `22` failures and `9` skips. Historical Windows `318/318`, desktop `17/17`, browser `25/25` and RTSP receipts are pre-schema-11 controls only. Current package, authorized source, representative data, workload and persisted stability remain open. |

## Current gate receipts

- Authorized data: `evaluation/reports/authorized-representative-status.json`
- Historical full regression: `evaluation/reports/full-regression-v4.json` (not schema-11 acceptance)
- Historical RTSP: `evaluation/reports/rtsp-validation-v1.json` (not current packaged acceptance)
- Current schema-11 target receipts: `release-preflight-windows-schema11-v1.json`, `release-verification-windows-schema11-v1.json`, `windows-full-regression-schema11-v1.log`, `rtsp-validation-schema11-v1.json/.md`
- Latest execution/blocker receipt: `evaluation/reports/schema11-acceptance-attempt-2026-10-15.json` and `evaluation/reports/schema11-blocker-closure-2026-10-15.md`; these record unavailable native Windows execution and are not acceptance passes.
- Intake tooling readiness: `evaluation/reports/authorized-intake-readiness-2026-10-15-v2.md`.
- Windows execution handoff: `evaluation/reports/windows-schema11-execution-handoff-2026-10-15.md`.
- Browser v2: `evaluation/reports/operator-walkthrough-real-video-v2-status.json`
- Keyboard: `evaluation/reports/keyboard-walkthrough-v1.json`
- Workload: `evaluation/reports/workload-capacity-v1.json`
- Stability: `evaluation/reports/stability-drift-investigation-v1.json`
- End-state decision: `docs/SURAKSHA_END_STATE_ALIGNMENT_REPORT.md`

No receipt in this checklist converts a blocked, Yellow or Orange gate into a
pass. The successful public-video v1 walkthrough and public control metrics
remain separate control evidence.
