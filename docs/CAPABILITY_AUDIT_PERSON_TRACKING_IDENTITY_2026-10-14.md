# SURAKSHA capability audit: tracking, framing, faces, identity and cross-camera continuity

**Audit date:** 2026-10-14  
**Audit scope:** filesystem snapshot at `/mnt/c/Suraksha`  
**Model state:** `REGISTERED`  
**Related alignment report:** [SURAKSHA End-State Alignment Report](SURAKSHA_END_STATE_ALIGNMENT_REPORT.md)

## Decision summary

This audit separates five capabilities that are often incorrectly collapsed into one
claim. The current implementation has a bounded semantic detection/tracking slice for
closed retained PNG samples. It does **not** perform live semantic inference on the
RTSP preview wall and it does not identify people.

| Requested capability                                                    | Status                    | Current meaning                                                                                                                                                                                                            |
| ----------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anonymous temporary person tracking                                     | **PARTIALLY IMPLEMENTED** | Implemented in both the retained-PNG run and a bounded continuous live route with one-slot backpressure, metrics, temporary IDs, trajectories and explicit loss/reset behavior; not representative live accuracy evidence. |
| Automatic subject framing / digital following                           | **PARTIALLY IMPLEMENTED** | Implemented as an explicit software virtual-follow crop over atomic sampled live snapshots; no physical PTZ/ONVIF movement, automatic target switching, or real-camera acceptance evidence.                                |
| Face detection                                                          | **NOT IMPLEMENTED**       | The only registered model is YOLOX-S COCO object detection. Its supported canonical classes contain `person` but no `face` or facial landmarks.                                                                            |
| Permission-controlled face identification / authorized gallery matching | **NOT IMPLEMENTED**       | There are no face embeddings, gallery records, matching API, biometric permission contract, review workflow, or identity output. The product documents only describe governance requirements for a possible future module. |
| Probabilistic cross-camera Re-ID / continuity                           | **NOT IMPLEMENTED**       | There is no cross-camera feature representation, hypothesis/link store, camera transition model, or human-confirmed link workflow. Temporary IDs are run-scoped and source-scoped.                                         |

The implementation now has two separate tested semantic workflows: the original
**bounded closed-sample workflow** and a new **bounded continuous live workflow**:

```text
owned RTSP lease → separate PNG inference decoder → bounded queue/cadence gate
→ YOLOX-S detections → LiveTracker → temporary IDs/trajectory/loss
→ atomic sampled snapshot + overlays → live review event/incident
→ separately recorded original source-video segments
```

The live workflow is real continuous application behavior, but it is not yet
representative camera performance evidence or a claim of full-rate sensor inference.
Neither workflow provides identity, Re-ID, or a legal/person-level conclusion.

## Status vocabulary

- **IMPLEMENTED AND TESTED:** the behavior exists in the active path and has a
  meaningful test or receipt for the stated scope.
- **PARTIALLY IMPLEMENTED:** a bounded portion exists, but the requested operational
  capability or evidence is incomplete.
- **NOT IMPLEMENTED:** no active implementation was found; documentation or an
  architecture seam does not count as implementation.
- **BLOCKED:** a proposed or bounded path cannot be responsibly promoted because a
  required dependency, authorization, dataset, or evidence gate is missing.

## Evidence and architecture boundary

### Input and execution path

1. `server/streams.mjs:271-292, 355-449` implements an authorized, leased RTSP/TCP
   decoder and exposes a latest decoded JPEG. The service records no video and its
   audit text explicitly says that starting a lease does not start recording or
   inference (`server/streams.mjs:376-382`).
2. `server/rtsp-decoder.mjs:34-82` limits preview output to up to 3 FPS and a
   640×360 fit. `server/rtsp-decoder.mjs:77-82` changes the separate sampling path
   to 1 FPS PNG output.
3. `server/network-captures.mjs:13-18, 102-168, 193-239` implements one separately
   authorized foreground PNG sampler. It is bounded, stores sampled derivatives, and
   has no queued/background continuous capture.
4. `server/analyses.mjs:361-402` admits semantic analysis only after a capture is
   closed and contains 3–30 retained samples of consistent dimensions.
5. `server/analyses.mjs:1073-1109` loads those retained bytes and calls
   `runSemanticPipeline()` only for an explicitly selected `mode: "semantic"` run.
   It is not called by the live stream lease or latest-frame route.
6. `server/analyses.mjs:1298-1427` persists semantic detections, tracks, events and
   supporting-frame hashes. The database schema in `server/database.mjs:406-491`
   contains no face, embedding, gallery, identity-link, camera-transition, crop, or
   PTZ tables.

The active UI confirms the same boundary. `src/features/CameraWall.jsx:531-615`
fetches one latest JPEG every 333 ms and labels it `DECODED PREVIEW / SAVING IS
SEPARATE`; it has no semantic overlay or target-follow command. The semantic UI in
`src/features/Prototype.jsx:622-679, 724-756` renders persisted sampled-frame boxes
and temporary trajectories after analysis.

## A. Anonymous temporary person tracking

**Overall status: PARTIALLY IMPLEMENTED.**

### What exists

- **Semantic person detection in the bounded path — IMPLEMENTED AND TESTED.**
  `server/semantic-detector.mjs:24-120, 201-253` decodes the YOLOX-S COCO output,
  applies the 0.35 confidence threshold and 0.5 NMS threshold, and maps the raw
  `person` class to the canonical `person` category. The model descriptor is
  `models/opencv-yolox-s.json:1-33`.
- **Per-run temporary IDs — IMPLEMENTED AND TESTED.**
  `server/semantic-pipeline.mjs:398-480` creates IDs such as `P-001` within one
  analysis run and attaches them to detections. `makeTrack()` in
  `server/intelligence-contracts.mjs:181-211` stores a source-scoped track contract.
  These IDs are not names, biometric identities, or cross-camera entities.
- **Association — IMPLEMENTED AND TESTED for the bounded algorithm.**
  `server/semantic-pipeline.mjs:49-106, 144-168` associates only equal categories
  using last-box IoU and normalized centroid distance, then resolves candidates with
  greedy score ordering. There is no appearance embedding, pose feature, Kalman
  prediction, global assignment, or occlusion reasoning.
- **Trajectory and motion receipt — IMPLEMENTED AND TESTED.**
  `server/semantic-pipeline.mjs:109-141, 496-537` stores center points and a simple
  pixels-per-second velocity between observed samples. The UI draws those points as
  polylines in `src/features/Prototype.jsx:644-659`. This is a sampled trajectory,
  not camera control or a forecast.
- **Zone and dwell events — IMPLEMENTED AND TESTED.**
  `server/semantic-pipeline.mjs:171-395, 513-520` derives polygon entry, exit, dwell,
  access-correlation and human-review situation records from temporary tracks.
- **Gap handling — IMPLEMENTED AND TESTED as an explicit reset.**
  A gap greater than 2,500 ms is recorded in `server/semantic-pipeline.mjs:10-12,
421-435`; a later detection receives a new temporary ID. The result reports
  `trackLosses`, while `trackRecoveries` remains zero because this slice does not
  claim re-identification recovery.
- **Multi-detection handling — PARTIALLY IMPLEMENTED.**
  The synthetic test covers three persons plus an object and checks isolated IDs and
  conservative same-frame object association (`tests/semantic-pipeline.test.mjs:85-161`).
  That does not establish accuracy through occlusion, crossing subjects, missed
  detections, dense scenes, camera cuts, or identity-switch rates on representative
  footage.

### What does not exist

- The live loop is implemented in `server/live-analysis.mjs:140-1000` and is started
  only through an owned, explicitly authorized stream lease. The retained-PNG
  `runSemanticPipeline()` remains separate.
- No camera-time tracking; the semantic run uses decoder/service receipt timestamps
  for RTSP-derived samples. `server/network-captures.mjs:287-292` explicitly records
  that sensor timing is unavailable.
- Live target selection, quality/loss state and virtual follow are implemented in
  `src/features/LiveTracking.jsx` and `src/lib/virtual-follow.js`; there is no
  automatic handoff to another camera.
- No representative authorized dataset: `evaluation/reports/authorized-representative-status.json:8-22`
  reports zero registered assets and no authorized media.
- No operational promotion: the model remains `registered` in
  `models/opencv-yolox-s.json:5`.

### Evidence and limitations

The focused semantic tests passed under Node 24.16.0:

```text
node --test --test-concurrency=1 tests/semantic-pipeline.test.mjs tests/semantic-failure.test.mjs
8 passed, 0 failed, 0 skipped
```

The supported Windows receipt also records the complete sequential repository suite
as 318/318 passed (`evaluation/reports/full-regression-v4.json:3-21`). That receipt
does not turn synthetic or public controls into representative tracking accuracy.
The current algorithm itself states its limitation in
`server/semantic-pipeline.mjs:596-605`: it can fragment under occlusion or missed
frames and does not establish identity.

## B. Automatic subject framing / digital following

**Status: PARTIALLY IMPLEMENTED.**

### What exists instead

- The ordinary wall still fetches and displays the latest decoded JPEG
  (`src/features/CameraWall.jsx:547-615`). The separate `LiveTracking` surface
  renders atomic sampled PNG snapshots with detection boxes, confidence, IDs and
  trajectories.
- Layout selection, paging and fullscreen/focused-wall behavior are presentation
  controls, not subject framing (`src/features/CameraWall.jsx:204-243` and
  `src/features/CameraWall.jsx:438-529`).
- `src/features/LiveTracking.jsx:425-636` provides explicit target selection, overlay
  rendering, follow state, manual controls, stale hiding and telemetry. The virtual
  crop is pure renderer state in `src/lib/virtual-follow.js:1-189`.

### Missing implementation contract

Still not implemented:

- physical target framing or PTZ movement;
- source-video crop/overlay mutation;
- silent target switching or automatic cross-camera handoff;
- PTZ pan/tilt/zoom commands, ONVIF, vendor camera control, or permission/audit
  controls for camera movement.

The current claim is limited to software virtual follow over the live sampled display.
It does not imply physical camera movement or original-video mutation.

## C. Face detection

**Status: NOT IMPLEMENTED.**

The only registered model is OpenCV Zoo YOLOX-S COCO:

- `models/opencv-yolox-s.json:17` lists canonical classes `person`, `vehicle`,
  `backpack`, `bottle`, `laptop`, `phone`, and `book`.
- `server/semantic-detector.mjs:24-120` contains the supported COCO mapping; it has
  no face class, facial landmarks, face quality score, pose estimate, or face crop
  contract.
- The model is explicitly `registered`, CPU-only, and documents that small-object and
  local-scene performance remain unmeasured (`models/opencv-yolox-s.json:28-33`).

The current `person` bounding box is not a face box. A person detection may contain a
face visually, but SURAKSHA does not emit face detections, face quality, liveness,
landmarks, or face-specific confidence. No active server or test implementation for
face detection was found.

## D. Permission-controlled face identification and authorized gallery matching

**Status: NOT IMPLEMENTED.**

### Evidence of absence

The active database has semantic detection/track/event/evidence tables only
(`server/database.mjs:406-491`). There are no gallery subjects, templates or
embeddings, biometric consent/purpose records, matcher versions, match thresholds,
false-match review records, identity-link audit events, or revocation/deletion paths.
The active server and tests contain no face, facial, embedding, gallery, biometric,
or identity-matching API. The UI has no gallery management or match-review surface.

The documentation is a boundary, not an implementation. `src/features/Administration.jsx:79-86`
marks identity matching disabled/not built, and `docs/PRODUCT.md:48-54` requires a
future purpose-limited closed gallery, bounded retention, measured errors and human
review. Those requirements have not been converted into a feature.

The existing access correlation in `server/semantic-pipeline.mjs:263-379` is not
identity matching. It compares a track entry time with a local simulated access event
and explicitly describes the result as temporal correlation, not identity or breach.
Likewise, a model score is not a person identity or an authoritative/legal match.

### Required future work before any controlled identity module

This is intentionally a future, optional controlled module rather than part of the
core semantic slice. It would need, at minimum, written purpose/authority, gallery
ownership and consent records, template protection, access control, retention and
deletion, matcher/version provenance, representative false-match/false-non-match
evaluation, threshold policy, audit and human confirmation. It must remain closed-
gallery only; no open-world stranger search or public-person enrichment is authorized.

## E. Probabilistic cross-camera Re-ID and continuity

**Status: NOT IMPLEMENTED.**

### What is present

- A temporary track includes `sourceId`, run-scoped ID, detection references and
  trajectory (`server/intelligence-contracts.mjs:181-211` and
  `server/semantic-pipeline.mjs:496-537`).
- The database keys semantic tracks to a single `source_id` and `run_id`
  (`server/database.mjs:429-445`).
- `docs/ROADMAP.md`, `docs/ARCHITECTURE.md`, and `docs/INTELLIGENCE_ARCHITECTURE.md`
  correctly describe cross-camera continuity as a future reversible hypothesis.

### What is absent

There is no cross-camera feature vector, gallery-independent appearance model,
camera topology/transition graph, time-window hypothesis record, candidate ranking,
human-confirmed link, link reversal, or UI/API for a cross-camera journey. No
authoritative identity is produced by the current same-camera track ID. The roadmap
item for future “human-approved cross-camera continuity” must not be read as current
behavior.

If later pursued, Re-ID belongs in a research/advanced controlled module. It must
first produce an uncertainty-labelled hypothesis and preserve the ability to reject
or reverse a link. It must never silently convert a similarity score into identity.

## Media and evidence boundary

The ordinary preview and retained-PNG paths do **not** preserve an original uncropped
video stream. The new explicitly authorized live run does preserve bounded original
source-video segments separately:

- Live RTSP output is an in-memory latest JPEG, bounded to 512 KiB, with no backlog or
  recording (`docs/CAMERA_WALL.md:19-34`).
- RTSP semantic analysis uses separately authorized PNG samples at up to 30 frames /
  30 seconds, not a video segment (`src/features/CameraWall.jsx:490-515` and
  `server/network-captures.mjs:13-18`).
- Browser sampling renders a video frame to a bounded canvas and stores a PNG
  derivative (`src/lib/sampled-capture.js:155-166`).
- SHA-256 protects stored bytes from unnoticed change; it does not prove camera
  authenticity, sensor time, physical location, or original uncropped source media.

- `server/live-recorder.mjs:100-144` uses FFmpeg `-c:v copy` and segmented Matroska
  output with no crop/filter/overlay. `server/live-analysis.mjs` records segment
  metadata in `live_segments`. These packet-copy files are source-video evidence
  artifacts, not legal authenticity or chain-of-custody certification.

The product must therefore describe current semantic evidence as **retained sampled
PNG derivatives with provenance**, not original video evidence.

## Core platform versus optional controlled modules

| Area                                                                                        | Placement now                              | Safe product statement                                                                                                                                                 |
| ------------------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source authorization, preview, bounded capture and provenance                               | Core platform                              | Implemented with explicit local authorization and bounded limits.                                                                                                      |
| Closed-sample YOLOX-S detection, temporary same-source tracks, trajectories and zone review | Core semantic slice                        | Implemented in a bounded analysis workflow; representative and operational gates remain open.                                                                          |
| Live semantic inference / continuous recording                                              | Core platform bounded live slice           | Implemented with a separate PNG inference decoder, bounded queue, temporary tracking and packet-copy recording; real-source, capacity and endurance gates remain open. |
| Automatic framing / PTZ / digital following                                                 | Core UI virtual-follow slice; PTZ optional | Software virtual follow is implemented over sampled live snapshots; physical PTZ/ONVIF remains unimplemented and separately authorized.                                |
| Face detection                                                                              | Optional controlled perception module      | Not implemented; requires a face-specific model, quality/uncertainty and authorized data.                                                                              |
| Face identification / permitted gallery matching                                            | Optional controlled identity module        | Not implemented; requires governance, protected templates, measured error and human review.                                                                            |
| Cross-camera Re-ID / continuity                                                             | Research and advanced controlled module    | Not implemented; begin as reversible uncertain hypotheses, never authoritative identity.                                                                               |

## Recommended next steps

1. Keep YOLOX-S `REGISTERED`; do not promote it or add face/Re-ID models in this
   phase.
2. Obtain authorized representative sequences with immutable provenance and
   independent annotations, including multiple people, crossings, occlusion, blur,
   low light and gaps. The current intake status is zero assets.
3. Evaluate the unchanged bounded pipeline for detection, ID switches, fragmentation,
   HOTA/IDF1, missed-frame behavior and resource use. Separate public controls from
   site evidence.
4. Exercise the new live route on authorized real RTSP, then measure sustained
   one/multi-stream capacity, source-video segment retention and reconnect behavior.
5. Treat face detection, authorized identity, and Re-ID as independent
   product decisions with separate authority, privacy, evaluation and acceptance
   gates. Do not use roadmap presence, demo components, generic audit fields, or
   access-event correlation as evidence that any of them exists.

## Checks performed

- Source/model/API/UI/database/documentation inspection across the active server,
  product UI, model registry, tests and roadmap.
- Narrow active-code search confirmed no face/facial/embedding/biometric/gallery/
  Re-ID/PTZ/ONVIF implementation. The live tracking and software virtual-follow
  additions were then inspected and covered by focused tests.
- `node --test --test-concurrency=1 tests/live-tracker.test.mjs tests/live-recorder.test.mjs tests/live-analysis.test.mjs tests/virtual-follow.test.mjs`
  — **24 passed, 1 skipped, 0 failed** in this Linux container; the skipped case is
  the real Windows FFmpeg/MediaMTX fixture.
- `npm exec --yes --cache /tmp/omnirush-npm-cache --package=node@24.16.0 -- node --test --test-concurrency=1 tests/semantic-pipeline.test.mjs tests/semantic-failure.test.mjs`
  — **8 passed, 0 failed, 0 skipped**.
- `tests/rtsp-live.test.mjs` — **skipped** in this Linux container because the
  approved local Windows FFmpeg/MediaMTX fixture is unavailable. The supported
  Windows full-suite receipt remains 318/318 passed, but it proves the bounded
  fixture path, not authorized continuous semantic inference or identity.
- A broader Linux Node 24 run of `tests/analyses.test.mjs tests/evaluation.test.mjs`
  produced 35 passes and 9 analysis-fixture failures; the evaluation tests passed,
  while the analysis failures prevented treating that container run as a clean
  end-to-end receipt. The existing supported Windows receipt is the authoritative
  full-suite result for this workspace snapshot.
