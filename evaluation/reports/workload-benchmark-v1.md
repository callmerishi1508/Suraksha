# Workload benchmark

**Status: PARTIAL CONTROL AND REAL VIDEO**

Synthetic controls are recorded for 1, 2 and 4 streams. They show increasing
CPU/RSS/latency pressure and explicitly exclude RTSP decode, storage, UI and
scene accuracy.

The public real-video control processed 75 sampled frames across four completed
clips on CPU. The latest run observed approximately 3.39 aggregate FPS, 48.84%
normalized process CPU, 392.6 MB peak RSS, zero dropped frames and zero queue
depth. This is not a stream-capacity claim.

Controlled 1/3/10/25-person workloads, GPU/VRAM, thermal behavior and real
multi-stream RTSP capacity remain unmeasured.
