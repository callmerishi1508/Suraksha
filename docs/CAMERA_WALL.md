# Authorized network-camera wall

This increment adds **real RTSP/TCP decoding and a live multi-camera wall**, alongside the existing browser-local preview and sampled PNG capture. It works in the [Windows desktop](DESKTOP.md) and the browser application with an explicitly configured local decoder.

It is a reduced-rate, foreground-owned preview adapter—not a full-rate VMS replacement, persistent recording service, detector, ONVIF client or commissioned control-room deployment.

## Operator workflow

1. Register/select the actual operational site.
2. Configure an independently approved **external FFmpeg runtime**. In desktop use **Installation → Select approved decoder…** and restart deliberately. For the browser/API use an absolute `SURAKSHA_FFMPEG_PATH` before starting the API.
3. Open **Camera wall → Register network camera**. Supply a descriptive label, a permitted RTSP endpoint, a purpose and explicit confirmation that access is approved. Registration stores configuration; it **does not connect** to the source.
4. Select **Start camera**. Supply credentials if required and explicitly authorize live viewing. Credentials remain in process memory for that lease; they are not stored in SQLite, audit or desktop settings.
5. Inspect actual decoded-frame count, dimensions and decode age. A fresh image is shown only after a real decoded JPEG arrives. A gap is displayed as unavailable visibility—not a safe/empty scene or substituted sample.
6. Use **1 / 4 / 9** layouts and paging. **Fullscreen wall** fits the available tiles into a focused desktop wall; native **View → Toggle fullscreen** is also available. Nine tiles are a layout option, **not nine decoder slots**.
7. Stop cameras explicitly, or leave the view. Navigation, site/layout/page changes, hidden-tab handling and sign-out stop this view's owned leases. Stop delivery is best-effort during page teardown; the backend lease also expires without successful renewal. Returning does not automatically reconnect.

No public/department endpoint is preloaded. A real vendor/VMS may expose an approved private RTSP substream or require a separate vendor-authorized relay. Obtain the approved endpoint, purpose, source owner, network controls and credentials from that operator—not by network scanning or guessing URLs.

## Implemented bounds

| Item                       | Current limit / meaning                                                                                                            |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Active decoders            | **4 per application process**, shared across its workspaces                                                                        |
| Registered network sources | **128 per workspace**                                                                                                              |
| Output target              | Up to **3 frames/second**, aspect-preserving fit within **640×360**                                                                |
| Stored live payload        | Memory-only latest JPEG per lease, maximum **512 KiB** each; no frame backlog or live recording                                    |
| Lease                      | **30 seconds**, renewed every **10 seconds** by the foreground view that started it                                                |
| Freshness                  | JPEG reads denied after **2.5 seconds** without delivery                                                                           |
| Startup                    | **10-second** first-frame budget; input timeout is separately bounded                                                              |
| Stalled input              | Retry after **5 seconds** without delivery                                                                                         |
| Reconnect                  | At most **3** retries, with **1 / 2 / 4-second** backoff                                                                           |
| Stop                       | Owned child termination, force escalation and bounded wait; shutdown failure does not knowingly release an owned installation lock |

These are application bounds, **not hard OS memory/CPU limits or supported production throughput guarantees**. FFmpeg still decodes upstream input; high-resolution/complex/malformed streams can consume substantial resources before output scaling. Use approved low-rate substreams, a trusted patched decoder, host monitoring and OS/network controls. No inference FPS or end-to-end sensor latency is measured.

A decoder error lease remains until explicit stop/expiry and counts against the pool. It does not invisibly consume unlimited replacement slots. Scope/role/session expiry is checked continuously; another viewer can read permitted active frames but cannot renew/stop someone else's lease. Only an administrator can register/start a network source.

## Network, credential and privacy boundaries

- Registration permits `rtsp:` with **private IPv4** (`10/8`, `172.16/12`, `192.168/16`) or exact **127.0.0.1**. DNS names, public/link-local/IPv6 hosts, embedded credentials, query/fragment, invalid/control-character paths and unsupported protocols are refused.
- Full endpoint/path is private installation metadata; registry responses expose only the endpoint host, not the full URL. Backups contain the stored endpoint and purpose and must be protected.
- FFmpeg runs without a shell, with RTSP-over-TCP, restricted protocols, no audio/subtitle/data output, single decoder/encoder/filter threads and bounded application output buffering. Raw codec errors and URL/credential strings are not returned or logged by the service.
- This is **process isolation, not an OS sandbox or enforced outbound-address firewall**. Initial address validation does not guarantee a compromised RTSP server cannot influence subsequent protocol connections/redirects. Restrict outbound traffic to approved camera/relay addresses at the host/network boundary. Do not feed untrusted Internet streams through this adapter.
- RTSP media is **not encrypted by this application**. Use an approved segregated network/VPN where necessary; private addresses alone do not establish confidentiality.
- Per-lease credentials appear in FFmpeg's URL argument. A privileged local process inspector, crash dump or host administrator may see them. Memory-only does not mean invisible to the host or securely erased. A protected credential vault and stronger decoder sandbox/job controls remain release work.
- Decode age is measured **at the local decoder**, not at the camera sensor. Queued upstream video can look newly decoded. It does not authenticate hardware/location, prove liveness at capture time or establish scene safety.
- Live wall frames are not captured evidence. No recording, long-term network retention, tracking, identity recognition, face/plate matching, intent scores or automatic enforcement is added. The existing separately authorized PNG sampler concerns browser-local sources only.

## Local API contract

All routes retain ordinary authenticated browser session, exact Origin/Host checks, CSRF on writes and live workspace/site authority. Foreign/unknown source IDs are indistinguishable 404s. Machine report-feed credentials do not authorize video routes.

- `GET /api/sites/:siteId/network-sources` — scoped source metadata.
- `POST /api/sites/:siteId/network-sources` — `{name, endpoint, purpose, authorized:true}`; administrator only.
- `GET /api/sites/:siteId/streams` — measured status plus limits and decoder configuration state.
- `POST /api/network-sources/:id/start` — `{authorized:true, username?, password?}`; administrator creates a lease owned by that session.
- `POST /api/network-sources/:id/renew` and `/stop` — `{}`; only the lease's session owner.
- `GET /api/network-sources/:id/frame` — fresh authorized JPEG with `X-Frame-Sequence` and `X-Decoded-At`, `Cache-Control: no-store`; unavailable/stale is 503, not an old image.

Schema **v5** introduced the network registry transactionally; **v6** added saved-PNG analysis metadata; **v7** adds network-source identity/provenance for bounded PNG sampling; **v8** adds normalized observation/event/evidence references for incident inspection; **v9** adds persisted bounded semantic detection/tracking records; **v10** adds bounded live-run, source-video-segment and live-situation metadata; and **v11** adds site/run retention snapshots, segment expiry and purge/unavailable tombstones. Existing accounts/sites/browser sources/captures/reports remain. Network credentials, decoders, lease authority and live frames are not database records and do not resume after restart or restore. Current offline maintenance requires exact schema v11; see [recovery](RECOVERY.md).

## Verification and commissioning

Tests use isolated databases/ports and generated test-pattern video. A checksum-verified **MediaMTX v1.21.1** is a loopback **test-only** broker; it is not shipped with SURAKSHA. Four synthetic MJPEG publishers exercise actual RTSP/TCP, actual FFmpeg decoding, distinct JPEG output, fresh/stale denial and child shutdown. Other camera codecs/vendor endpoints still require independent commissioning; this test is not H.264/H.265 compatibility certification. Browser tests exercise registration/explicit start, four frames in the focused viewport, navigation/hidden-tab stop, API interruption and mobile overflow. A packaged-executable test exercises the same four-stream path through desktop's own static host/API proxy.

To enable browser fixture tests in a Windows checkout with those approved runtimes:

```powershell
$env:SURAKSHA_TEST_RTSP_FIXTURE = "1"
$env:SURAKSHA_TEST_BROWSER_EXECUTABLE = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
npm run test:browser
```

`SURAKSHA_TEST_FFMPEG` and `SURAKSHA_TEST_RTSP` can point to separately approved test executables. Test broker/publishers bind loopback ephemeral ports and use only `lavfi` patterns. Browser teardown terminates only its marked isolated API process tree. Never substitute a real department camera into these tests.

Before operational use, separately commission source authority, privacy/retention, credentials, source clock/substream latency, codec compatibility, network restrictions, loss/reconnect behavior, workstation capacity, endurance, fallback operating procedures and restoration. Synthetic success is not vendor certification, government approval or an acceptable safety case.
