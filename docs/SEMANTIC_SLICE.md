# Semantic CV vertical slice

The first real semantic workflow is intentionally bounded to retained PNG frame
captures. It does not add continuous recording or an always-on detector to the
live camera wall.

## Local setup

```text
npm install
npm run semantic:model:install
npm run setup
npm run dev:api
npm run dev
```

`semantic:model:install` downloads the OpenCV Zoo YOLOX-S ONNX artifact through
its Git LFS media URL and refuses to install a byte count or SHA-256 that does
not match `models/opencv-yolox-s.json`. Set
`SURAKSHA_SEMANTIC_MODEL_PATH` to use a separately managed verified artifact.

## Workflow

1. Register a site and browser/RTSP source.
2. Capture and close at least three retained PNG samples.
3. Open **Analysis lab** and choose **Semantic CV**.
4. Authorize the purpose and configured image polygon. The current UI uses a
   rectangle and maps its four corners to a polygon; the API accepts a bounded
   polygon directly.
5. Inspect the resulting detections, temporary track trajectory, zone events,
   simulated access temporal correlation, WHY record and review lead.
6. Confirm, investigate, dismiss or resolve the lead through the existing human
   review route. The decision is revision-checked and audited.

The semantic route is `POST /api/sites/:siteId/analyses` with `mode: "semantic"`.
Its output is scoped to the authenticated workspace/site and records model
descriptor, artifact hash, license evidence, detector confidence, frame
provenance, runtime, latency, track continuity limitations and retained-frame
hashes.

## Supported categories

The detector emits only these canonical categories from its COCO head:

```text
person, vehicle, backpack, book, bottle, laptop, phone
```

No identity matching, face recognition, intent, criminality, threat score,
autonomous dispatch or enforcement action is emitted. Access correlation in
this slice is a local simulated stream and means only that a temporal event was
or was not supplied; it is not an identity or breach determination.

Person/object relationships are limited to same-frame normalized-box proximity
records such as `spatially_associated`. The slice does not infer carrying,
ownership, placement, abandonment or intent from those records.

## Promotion gate

The artifact is license-cleared for this local development and controlled pilot
slice under Apache-2.0 terms, but its model descriptor remains `registered`.
Site-specific representative evaluation, calibration, crowded/occluded/low
light testing, tracking metrics and human-factors review are still required
before operational promotion.

The checked-in baseline report at
`evaluation/reports/semantic-baseline.json` is a synthetic control report. It
proves that the harness can calculate per-class detection metrics, 11-point mAP,
confidence calibration, IDF1/MOTA/MOTP, repeatability and lifecycle metadata;
it does not represent camera accuracy. The realistic scenario rows in the
dataset manifest remain `not_run` until authorized local videos are registered.

Current provider telemetry is explicit: the development runtime selects CPU;
CUDA is unavailable in the installed Node ONNX Runtime package; CPU is the
selected fallback. Provider changes must not change the semantic output
contract.
