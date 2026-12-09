# SURAKSHA semantic promotion gate

Current model state: **REGISTERED**.

## Passed

- Artifact byte count and SHA-256 verification.
- Apache-2.0 provenance record.
- Semantic contract, multi-entity, object-association and negative-suppression tests.
- Missing-model, invalid-frame and inference-timeout failure tests.
- Synthetic detection/tracking/calibration benchmark harness.
- CPU runtime baseline for idle, 1, 2 and 4 synthetic streams.

## Not yet promotion evidence

- Representative authorized local video evaluation is not registered.
- Crowded, occluded, low-light, small-object and long-duration scenarios are not run.
- Real RTSP end-to-end workflow is blocked in this WSL environment because the repository fixture requires Windows FFmpeg/MediaMTX tooling.
- Windows desktop/release verification is blocked by the Windows Node 24 release policy.

The model must remain `REGISTERED` until those gates produce recorded benchmark
and promotion evidence.
