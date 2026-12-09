# Local actionable validation

## Completed

- Provider/model-load failure is distinct from `SEMANTIC_MODEL_UNAVAILABLE`.
  The pipeline fails with `SEMANTIC_MODEL_LOAD_FAILED`, commits no semantic
  rows, appends `analysis.failed`, releases the failed detector, and succeeds on
  a subsequent retry with separate completion audit.
- Low-confidence candidates are filtered at the model-output boundary. A score
  below the configured `0.35` threshold is not emitted as a detection.
- Tracking gaps beyond the bounded association interval record explicit track
  loss, create a new temporary identity, persist the loss metrics and completion
  audit, and do not silently reuse the old ID. `trackRecoveries` remains zero;
  no re-identification algorithm is claimed.
- Confirmed, ambiguous, stale and absent access controls are persisted and
  auditable.
- Invalid dimensions, invalid frame, timeout, missing model, duplicate access
  identity and invalid geometry behavior remain explicit.

## Verification

The targeted semantic/evaluation suite passed after these changes. Full-suite
results remain environment-bound as recorded in
`evaluation/reports/full-regression-v1.md`.

## Remaining local evidence

- Authorized representative media and annotations are not available.
- Long-run drift profiling completed as a separate profiled workload, but its
  latency threshold crossing and cross-environment comparison keep stability
  Yellow.
- Browser visual walkthrough completed against the persisted public-video
  validation database; RTSP and keyboard acceptance remain open.
- RTSP and Windows publication/release remain Orange dependencies.
