# Continuous live tracking and virtual follow

## Current implementation

SURAKSHA now has a bounded continuous live semantic path that reuses the registered
YOLOX-S detector and the anonymous association rules without changing the retained-PNG
`runSemanticPipeline()` contract.

```text
owned RTSP lease
  → separate bounded PNG inference decoder
  → one-slot queue / cadence gate / stale rejection
  → YOLOX-S detection
  → source-local LiveTracker
  → temporary IDs / trajectory / quality / loss
  → atomic inferred PNG snapshot + UI overlays
  → persisted live event / review situation
  → original source-video packet-copy segments
```

The live route is deliberately separate from the preview route and from retained-PNG
analysis. It does not silently turn the preview JPEG into an inference result.

## Operator workflow

1. Register an authorized private RTSP source and start an owned camera lease.
2. Select **Start live tracking** on that camera tile.
3. Authorize the live purpose, inference cadence (250–5000 ms), and original
   source-video recording.
4. Inspect the atomic sampled PNG snapshot, detector boxes, confidence, temporary
   IDs, trajectories, track quality, loss state, queue/drop/latency/resource metrics,
   and original source-video recording status.
5. Select an explicit `PERSON <temporary-id>` target to enable **FOLLOW**. The view
   smooths a software crop and never changes the source video or camera PTZ.
6. Pause, manually pan/zoom, reset to full frame, or clear the target. A lost target
   is shown as paused/lost; another person is never selected automatically.
7. Stop the run. Zone-entry review leads appear in the existing incident queue and
   review workspace. They remain detector/track review leads, not identity, intrusion,
   intent, danger, or enforcement decisions.

## API

The endpoints are scoped to the authenticated workspace and registered RTSP source:

- `POST /api/network-sources/:id/live-start`
  - `{authorized:true,purpose,cadenceMs,recordingAuthorized:true,polygon}`
  - Requires an administrator who owns a fresh live camera lease.
- `GET /api/network-sources/:id/live-analysis`
  - Returns the current run, metrics, temporary tracks, detections, atomic sampled
    PNG snapshot, original source-video segment status, and limitations.
- `POST /api/network-sources/:id/live-stop`
  - Stops inference and the owned original-video recorder. It does not delete the
    retained source-video segments.
- `GET /api/live-recordings/:segmentId`
  - Returns a segment only after workspace-scoped database lookup and bounded
    symlink/hard-link/size/hash read-back verification. It returns `410` when the
    recorded file is missing or no longer matches its receipt.
- `POST /api/live-recordings/:segmentId/delete`
  - An administrator may explicitly delete one verified stopped-run segment with
    `{confirmed:true}`. The database reference remains, the deletion is audited,
    and later inspection reports the media as unavailable.

Live runs and review leads are persisted in schema 11 tables: `live_runs`,
`live_segments`, `live_events`, and `live_situations`. Live incidents are included in
the existing `/api/sites/:siteId/incidents`, `/api/incidents/:id`, and
`/api/situations/:id/review` contracts using additive records.

Site administrators may read and update the nullable recording-retention policy at
`/api/sites/:siteId/live-recording-retention`. A null policy disables expiry. When a
run starts, the policy is copied into `live_runs.recording_retention_ms`; changing
the site policy therefore does not change an existing run. Segment metadata stores
`expires_at`, `media_state` (`retained`, `purge_pending`, `purged`, or
`unavailable`) and `purged_at`.

## Bounded behavior

- One inference queue slot; a frame arriving while inference is busy is dropped and
  counted rather than queued without limit.
- Cadence is bounded to 250–5000 ms. The PNG inference decoder is capped at 3 FPS;
  cadence below the decoder capability is observable rather than silently fabricated.
- Inference, tracking, end-to-end, decode-age, queue/drop/stale, RSS and CPU metrics
  are returned in the live analysis response.
- Inference snapshots are PNG derivatives used for display and overlays. They are not
  full-rate sensor video.
- Original source-video segments are recorded separately with FFmpeg `-c:v copy`
  into bounded Matroska segments. No crop, overlay, filter, or transcoding is applied
  to those files. Segment hashes verify stored bytes; they do not certify camera
  authenticity, capture clock, legal admissibility, or chain of custody.
- A decoder loss resets the anonymous tracker and creates new IDs after reconnect.
  A gap, ambiguity, out-of-order timestamp, or apparent crossing never silently
  reuses a prior identity.
  Reconnect is single-flight: old decoder termination completes before the bounded
  backoff starts, duplicate failure/close notifications coalesce, and shutdown waits
  for retiring decoders. `delivery_interrupted` clears the current overlay;
  `frames_received` appears after a committed replacement frame. Failed cleanup
  stops the run with `decoder_shutdown_failed` instead of launching another decoder.
  Unconfirmed decoder termination keeps the source and capacity slot reserved;
  further starts are rejected. An operator must verify/terminate the owned decoder
  process before restarting the application. A failed stop is not proof of OS process exit.
- Canceling during recorder startup cannot restart the run after an awaited operation.
  Each processed frame commits events, review leads, creation audit and run snapshot
  in one synchronous transaction before publishing its overlay. Persistence failure
  stops the run without publishing partial frame results. Exact duplicate segment
  receipts are idempotent; conflicting receipts stop recording metadata processing
  while preserving the original reference and file.
- Live runs stop when the source lease or authorization ends. Runs left active across
  application restart are marked failed with `server_restart`; they do not resume.
- Offline maintenance now includes the database-linked `live-recordings/` tree in its
  exact manifest, hash verification and restore mapping. This is byte-integrity and
  path-safety protection, not a backup authenticity or legal chain-of-custody claim.
- On startup, unindexed segment files are preserved and recorded beside a bounded
  `.orphan.json` sidecar containing observed bytes, hash and receipt timestamps. The
  site health projection reports reconciliation attention, and maintenance carries
  these unresolved files rather than deleting or omitting them.
  Sidecar I/O is capped at 16 KiB and uses verified regular single-link file handles,
  no-follow opens where supported and exclusive creation. Linked or oversized
  sidecars remain untouched and surface `orphan_metadata_unsafe` for reconciliation.
- Live recording retention is bounded by the recorder's maximum duration and byte
  limit, the site-scoped expiry snapshot and the coalesced retention sweep. Expired
  reads attempt the same locked purge path as the background sweep. Purges are
  audited and preserve a metadata tombstone; missing or hash-mismatched media is
  marked `unavailable` rather than replaced or silently treated as retained.
- Retention uses bounded owned-path/hash checks and per-segment locks. The live
  service treats open review situations (`new`, `acknowledged`, or `investigating`)
  as incident-retention holds: expiry and explicit deletion preserve their media
  until the situation is dismissed or resolved. Each hold decision is audited.
  A failed hold lookup preserves the file and metadata, emits a bounded failure audit,
  and leaves the item pending for a later sweep or explicit retry.
  The standalone retention class still defaults to no preservation hook, and a
  separate operator-configurable hold table/API and global runtime quota remain
  outside this contract.

## Virtual-follow boundary

Virtual follow is a renderer-side crop over the current atomic sampled snapshot. It
supports explicit target selection, normalized crop clamping, minimum crop dimensions,
time-based smoothing, manual pan/zoom, pause, loss status and full-frame reset.

It does not:

- move a physical camera;
- use ONVIF, PTZ, vendor SDKs, or camera-control credentials;
- modify the original source-video segments;
- switch to a different person or camera automatically;
- perform face detection, identity matching, or Re-ID.

## Acceptance status

The current source snapshot has focused unit/API fixture coverage for one live source,
temporary IDs, bounded recording, zone review integration, review revision handling,
virtual crop smoothing and explicit loss/no-switch behavior. The synthetic test uses
injected local decoders and a synthetic detector; it is not real-camera performance
evidence.

Still open before claiming the definition of done:

- authorized real RTSP source acceptance;
- multi-stream capacity and sustained endurance;
- representative one/three-person, crossing, occlusion, blur and low-light sequences;
- independent HOTA/IDF1 and identity-switch adjudication;
- Windows packaged/browser walkthrough of the new live surface;
- real resource receipts and deployment-specific recovery validation.
- site-configurable live-recording expiry and global retained-storage accounting;
- backup/restore publication on supported Windows, including a live segment round trip;
- original-video inspection and review navigation in the packaged operator workflow.

For the current gate and exact evidence boundaries, see
[the acceptance report](LIVE_TRACKING_ACCEPTANCE_REPORT.md).
