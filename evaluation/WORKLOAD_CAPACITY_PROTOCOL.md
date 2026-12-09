# Real workload and capacity protocol

Synthetic runtime baselines and direct PNG stability runs are controls. They do
not establish RTSP capacity. This protocol measures the actual offered load and
end-to-end behavior on the supported Windows RTSP environment.

## Workload matrix

Run each row separately and preserve the source/media receipt:

| Row |                                Source load | Scene load                            | Minimum observation                           |
| --- | -----------------------------------------: | ------------------------------------- | --------------------------------------------- |
| W1  |                              1 RTSP stream | one consenting person                 | 10 minutes, entry/exit/dwell                  |
| W2  |                             3 RTSP streams | one person per stream                 | 10 minutes, synchronized receipts             |
| W3  | 10 RTSP streams if hardware/source permits | mixed single/multi-person             | 10 minutes or explicit unsupported capacity   |
| W4  |                              1 RTSP stream | 2–3 consenting people, occlusion      | 10 minutes, stable IDs reviewed               |
| W5  |                              1 RTSP stream | object-scene classes actually visible | 10 minutes, per-class labels                  |
| W6  |                              1 RTSP stream | sustained repeated workload           | 30 minutes, reconnect and storage observation |

Do not fabricate the W3/W4/W5 rows. Mark them `not_run` or `blocked` when the
source, consent or hardware is unavailable. Attempt a 25-person case only if it
is safe, authorized and measurable.

## Measurements

Record at capture, decoder, detector, persistence and UI boundaries:

- offered source FPS and decoded FPS;
- frame receipt-to-analysis and end-to-end latency p50/p95/p99;
- inference time separately from decode, preprocessing, orchestration and DB;
- CPU utilization, RSS, JS heap and available system memory;
- queue depth, backpressure and dropped frames;
- storage bytes, database/WAL growth and cleanup state;
- decoder reconnects, source stalls and error recovery;
- situation/event/review/evidence/audit IDs;
- thermal/GPU/VRAM readings where the deployment uses them.

## Acceptance

The report must state the tested hardware, source, build, model hash, Node,
Electron, FFmpeg/MediaMTX, database, retention settings and concurrent work.
Capacity is only claimed for completed rows with no unexplained drops or late
results under the declared workload. PNG-only, synthetic and idle results remain
separate control reports.
