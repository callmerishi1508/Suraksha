# Long-run stability

- Status: COMPLETED_WITH_OBSERVED_DRIFT
- Requested duration: 30.0 minutes
- Actual duration: 30.1 minutes
- Iterations: 258
- Frames: 4644
- RSS growth: 51.3 MB
- Latency drift: 76.9 ms
- CPU: 50.0% normalized process CPU
- Queue depth: 0; dropped frames: 0

- Stability decision: Not GREEN: the run completed, but observed latency/RSS drift requires investigation before claiming stable long-run operation.

This is a repeated real-video semantic-engine run. RTSP decoder, database-growth and reconnect claims require the separate Windows RTSP validation.
