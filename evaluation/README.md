# Semantic evaluation gate

## Reproducible harness

```text
npm run semantic:benchmark
```

The command reads the registered dataset manifest and prediction fixture,
calculates per-class precision/recall/IoU, interpolated 11-point mAP,
confidence calibration, HOTA, IDF1, MOTA, MOTP, switches, losses and
fragmentation, then writes:

- `evaluation/reports/semantic-baseline.json`
- `evaluation/reports/semantic-baseline.md`

The checked-in baseline uses `synthetic_control` data. It validates harness
repeatability and report shape only. It is not a model-accuracy or promotion
claim.

For the local CPU/provider baseline, run:

```text
npm run semantic:runtime
```

This measures idle, 1-stream, 2-stream and 4-stream synthetic frame workloads
and writes `evaluation/reports/semantic-runtime-baseline.json`. It records
latency percentiles, aggregate FPS, normalized process CPU, RSS, dropped-frame
and queue counters, selected provider and fallback telemetry. It deliberately
does not claim RTSP capacity or scene accuracy.

## Public real-video benchmark

The current supplemental public benchmark is registered at
`evaluation/datasets/commons-real-video-v1.json`. It records the source URL,
author, per-clip license, downloaded-media hash and the selected keyframe
annotations. It is a `public_benchmark`, not an `authorized_local` dataset.

Run the real-video pipeline against the locally downloaded samples with:

```text
npm run semantic:real-video
```

This writes `evaluation/reports/commons-real-video-v1.json` and `.md`. Accuracy
metrics use only manually annotated keyframes; every sampled frame contributes
to the runtime and failure results. The current report intentionally preserves
the 1920×1080 landscape-input `SEMANTIC_FRAME_DIMENSIONS` failure and keeps promotion
`REGISTERED`.

The reviewed sampled sequence for the public Walking in the sands clip is
registered separately at `evaluation/datasets/commons-real-video-sequence-v1.json`.
It contains one visually reviewed person track across all 18 one-second sampled
derivatives, derivative/source hash verification, and single-reviewer limits.
Run the unchanged detector and sequence metrics with:

```text
npm run semantic:real-sequence
```

This writes `evaluation/reports/commons-real-video-sequence-v1.json` and `.md`.
It is useful sequence evidence but is not representative authorized site
evidence or promotion evidence. Two unchanged-detector repeats and their
output-identity comparison are recorded in
`evaluation/reports/commons-real-video-sequence-v1-repeatability.json`; runtime
latency is compared separately.

For a persisted API/UI operator run, first prepare the bounded PNG derivatives:

```text
node scripts/prepare-real-api-frames.mjs
SURAKSHA_VALIDATION_PASSWORD='<local validation password>' npm run semantic:real-api
SURAKSHA_DEV_API_PORT=3002 npm run dev -- --port 5174
```

The API validation command creates a new local-only database under
`.local/evaluation/`, runs a no-match lead and a matching-authorized-access
control through the real capture and analysis endpoints, records review,
evidence and audit results, then keeps the API running until interrupted. Open
`http://127.0.0.1:5174/` to inspect the live local UI. It does not use the
default installation database.

## Authorized local dataset run

Use `evaluation/AUTHORIZED_FOOTAGE_INTAKE_KIT.md` and start from the schema-2
template `evaluation/datasets/authorized-representative-v1-manifest.template.json`.
The plan's 16 scenario IDs are canonical. Register only consented/licensed media
with immutable source and derivative hashes plus hash-addressed authorization and
review records:

```text
node scripts/register-authorized-dataset.mjs --manifest <manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root>
```

The command writes a registration receipt, explicit scenario coverage report and a
normalized registered manifest under `.local/evaluation/authorized/<dataset-id>/<version>/`.
It verifies authorization-record files and hashes, privacy review evidence,
asset references, derivative IDs/paths and all 16 scenario rows. After independent
annotation adjudication, run the unchanged detector and sequence metrics:

```text
node scripts/run-authorized-sequence-evaluation.mjs --manifest <registered-manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root> --output <report.json>
```

The evaluator requires complete adjudication evidence, including reviewer and
adjudicator evidence, zero unresolved material disagreements and the final
annotation-manifest hash. It checks original/derivative/annotation hashes,
canonical scenario coverage, duplicate IDs/paths, access-control and zone-event
metadata, supports multiple objects per frame, and preserves temporary prediction
track IDs. It emits `<report>.frame-receipts.jsonl` and
`<report>.raw-predictions.jsonl` with hashes. It fails closed on missing
annotations, unsupported classes, invalid/zero-area boxes, missing string track
IDs or path escape; it never replaces missing predictions with ground truth.

Required scenario statuses must be explicit: `fixture_only`, `passed`,
`failed`, `not_run`, or `blocked_by_environment`. A missing scenario is not a
pass.

Failure expectations and current coverage are registered in
`evaluation/failure-cases-v1.json`; `semantic:benchmark` includes that file in
the machine-readable report rather than treating untested failures as passes.

## Promotion gate

Promotion records use `server/model-lifecycle.mjs` and require:

- lifecycle transition validity;
- approver and approval timestamp;
- evaluation ID and benchmark ID;
- dataset ID/version;
- model artifact hash;
- thresholds and runtime/provider receipt.

The current YOLOX-S model remains `REGISTERED`. The realistic scenario rows,
site calibration and actual RTSP/Windows desktop verification are not complete.

The current phase alignment is recorded in
`docs/SURAKSHA_END_STATE_ALIGNMENT_REPORT.md`. The authorized representative
collection and annotation requirements are in
`evaluation/datasets/authorized-representative-v1-plan.json` and
`evaluation/AUTHORIZED_DATASET_PLAN.md`. Current public-baseline error ordering
is recorded in `evaluation/failure-taxonomy-v1.json`.

Yellow-stage evidence reports remain separate so incomplete or
environment-blocked gates cannot be hidden by a combined score:

- `evaluation/reports/authorized-representative-status-v1.md`
- `evaluation/reports/detection-evaluation-commons-real-video-v1.md`
- `evaluation/reports/tracking-hota-commons-real-video-v1.md`
- `evaluation/reports/input-robustness-v1.md`
- `evaluation/reports/rtsp-validation-v1.md`
- `evaluation/reports/workload-benchmark-v1.md`
- `evaluation/reports/long-run-stability-v1.md`
- `evaluation/reports/failure-coverage-v1.md`
- `evaluation/reports/operator-ux-validation-v1.md`
- `evaluation/reports/operator-walkthrough-real-video-v1.json`
- `evaluation/reports/keyboard-walkthrough-v1.json`
- `evaluation/reports/workload-capacity-v1.json`
- `evaluation/reports/stability-drift-investigation-v1.json`
- `evaluation/reports/investigation-validation-v1.md`
- `evaluation/reports/negative-case-validation-v1.md`
- `evaluation/reports/privacy-security-validation-v1.md`
- `evaluation/reports/evidence-traceability-v1.json`
- `evaluation/reports/regression-results-v1.md`

The explicit transition command is:

```text
npm run semantic:promote -- --state evaluating --benchmark evaluation/reports/semantic-baseline.json
```

Approval or production transitions additionally require an `authorized_local`
benchmark and all registered failure tests to be `passed`; the current
synthetic report is intentionally ineligible.

## Environment-blocked gates

The current WSL environment cannot truthfully complete Windows-only portable
release publication or the repository's Windows FFmpeg/MediaMTX RTSP fixtures.
Run the following on Windows Node 24 with the approved local media runtime:

```text
npm install
npm run semantic:model:install
npm run test
npm run test:desktop
npm run test:browser
npm run build:desktop
npm run release:preflight
npm run verify:release
```

Then execute the operator path against a local RTSP fixture and attach the
resulting benchmark report without changing `blocked_by_environment` to
`passed` unless the actual command completed.
