# Stability drift investigation protocol

The accepted historical 30-minute direct engine run showed approximately
93.7 MiB RSS growth and 117.3 ms latency drift. Two equivalent isolated Node 24
repeats have now completed: one measured 79.3 MiB RSS growth with warm-up-
dominated negative latency drift, and one measured 51.3 MiB RSS growth with
76.9 ms positive latency drift. This narrows the issue to repeatable RSS/native
runtime investigation, but does not explain it or close RTSP/database stability.

## Controlled repeats

The completed receipts are:

- `evaluation/reports/long-run-stability-node24-isolated-1.json`
- `evaluation/reports/long-run-stability-node24-isolated-2.json`

For a future comparison or after a runtime change, run two isolated repeats with:

```bash
NODE_OPTIONS='' SEMANTIC_STABILITY_DURATION_MS=1800000 \
node scripts/benchmark-semantic-stability.mjs \
  evaluation/reports/long-run-stability-node24-isolated-1.json
NODE_OPTIONS='' SEMANTIC_STABILITY_DURATION_MS=1800000 \
node scripts/benchmark-semantic-stability.mjs \
  evaluation/reports/long-run-stability-node24-isolated-2.json
```

Run no browser tests, builds, dependency installation or concurrent benchmark in
the same process/host window. Record Node 24, OS/kernel, logical cores, memory,
CPU governor/power mode and model hash.

## Component evidence

Preserve the existing instrumentation for model inference, orchestration,
RSS/heap and peak RSS. Add no architectural redesign during this gate. Compare:

- first/last/median/p95 inference;
- model-inference versus orchestration fraction;
- RSS/heap growth and peak behavior;
- snapshots around warm-up, threshold crossing and final steady state;
- input buffer and detector session lifetime;
- native ONNX allocations versus JS heap where the runtime exposes it.

## Decision rule

- `completed_with_observed_drift`: duration completed but a configured threshold
  crossed; remains Yellow.
- `repeatable_bounded`: two equivalent runs have the same declared resource and
  latency bounds with no unexplained trend; still does not close RTSP/database
  stability.
- `failed`: run did not complete or produced an explicit error.

Do not call the system stable or GREEN until equivalent repeats explain or bound
the drift and the supported RTSP/database/reconnect run is complete.
