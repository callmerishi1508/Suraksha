# Long-run stability

- Status: COMPLETED_WITH_OBSERVED_DRIFT
- Requested duration: 30.0 minutes
- Actual duration: 30.1 minutes
- Iterations: 224
- Frames: 4032
- RSS growth: 10.5 MB
- Latency drift: 133.1 ms
- CPU: 48.5% normalized process CPU
- Queue depth: 0; dropped frames: 0

- Stability decision: Not GREEN: a configured latency threshold was crossed transiently; this is not a stable long-run pass.

This is a repeated real-video semantic-engine run. RTSP decoder, database-growth and reconnect claims require the separate Windows RTSP validation.
