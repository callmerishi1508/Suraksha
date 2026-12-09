# Yellow-stage regression results

## Baseline

The accepted public control baseline remains unchanged:

- Precision `0.6667`
- Recall `0.7273`
- Mean IoU `0.8205`
- IDF1 `0.6957`
- MOTA `0.3636`
- MOTP `0.8205`
- Average inference `261.7 ms`
- p95 inference `384.4 ms`

## Evidence-backed changes

| Change                         | Reason                                                                       | Result                                                                                                                                                                                              | Decision                                        |
| ------------------------------ | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Bounded track persistence      | Dense real tracks exceeded the 24 KiB track payload contract.                | Detailed detections remain in `semantic_detections`; trajectory payload remains bounded; real API workflow completed.                                                                               | Keep.                                           |
| HOTA evaluation                | Sparse tracking metrics needed stronger sequence reporting.                  | HOTA is now reported across IoU thresholds; existing evaluation tests pass.                                                                                                                         | Keep; await representative sequences.           |
| Input robustness experiment    | Determine whether resize is a possible future path without hiding rejection. | Original 1920×1080 control rejects with `SEMANTIC_FRAME_DIMENSIONS`; separately labeled 1280×720 resize completes with 34 detections and 319.9 ms average inference. No accuracy comparison exists. | Keep bounded rejection as default.              |
| Ambiguous access state         | Ambiguous authorization must not suppress or become a false no-match claim.  | Ambiguous access creates a review situation with explicit correlation state; suppression remains zero.                                                                                              | Keep.                                           |
| Dimension failure UX           | Operator needed a truthful explanation.                                      | UI explains the bounded 1280×1280 contract and no-substitute behavior.                                                                                                                              | Keep.                                           |
| Long-run stability measurement | Establish whether repeated real inference remains stable.                    | 30-minute run completed with zero queue/drops, but RSS grew 93.7 MB and average latency drifted 117.3 ms.                                                                                           | Investigate drift; do not mark stability GREEN. |

Full regression is recorded in `evaluation/reports/full-regression-v1.md`:
274 passed, 13 environment-blocked failures and 7 skipped under Node 24/Linux.
The targeted semantic regression set passed. Windows FFmpeg/MediaMTX and
race-safe-publication failures remain external gates. Retention cleanup now has
a bounded asynchronous completion observation; it is not a capacity or latency
guarantee.
