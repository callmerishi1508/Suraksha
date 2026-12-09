# RTSP validation

**Status: WINDOWS FIXTURE PASSED; AUTHORIZED LOCAL SOURCE PENDING**

The supported Windows synthetic RTSP path passed through the full regression,
browser wall and packaged desktop checks. It includes actual MediaMTX and
FFmpeg decoding, four-stream delivery, fresh-frame/interrupt cleanup, network
sampling and packaged semantic analysis. The retained PNG API demonstration
remains separate evidence.

Remaining requirement: run an authorized local RTSP source through the same
application path, including normal, authorized, ambiguous and no-match controls,
reconnect behavior, resource measurements and review/evidence/audit receipts.

Receipts: `windows-full-regression-v4.log`, `windows-desktop-tests-v4.log` and
`windows-browser-tests-v3.log`.
