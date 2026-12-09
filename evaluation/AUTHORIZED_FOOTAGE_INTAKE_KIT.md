# Authorized footage intake kit

This kit is for the first `authorized_local` representative dataset. It does
not create footage, annotations or consent. A dataset is not registered until
the owner supplies the authorization/license records and the original files.

## Recording protocol

- Use a phone or authorized local camera owned/controlled by the recording team.
- Obtain written consent from every recognizable participant, or use a licensed
  source whose license permits evaluation and derivative annotations.
- Do not record faces, names, plates, screens or private areas unless necessary
  for the approved evaluation; crop/mask only in a documented derivative, never
  overwrite the original.
- Record the camera/source identifier, date/time with timezone, location class
  (indoor/outdoor only unless finer location is authorized), operator, consent
  basis, permitted use, retention deadline and deletion contact.
- Keep the original media immutable. Store it outside the repository in a
  controlled evaluation directory. Calculate SHA-256 before any derivative.
- Use staged consenting participants and verbal/visual markers when possible.
  Do not simulate criminality or make participants act as suspected offenders.
- Capture each scenario as a sequence long enough to cover entry, movement,
  occlusion/reappearance, exit and dwell where applicable. Record the intended
  zone geometry separately from the visual footage.

## Minimum first meaningful evaluation

This is a coverage minimum, not a promotion threshold or arbitrary frame count:

1. **At least 12 sequences**, split across four scenario blocks: 3 indoor,
   3 outdoor, 3 low-light/lighting variation and 3 motion/occlusion/camera-angle
   variation.
2. **At least 4 single-person sequences**, **4 multi-person sequences with 2–3
   visible people**, and **2 denser sequences** where every visible person can
   be safely and consistently annotated. A 10-person run is desirable only when
   the scene and consent make it measurable; do not fabricate it.
3. **At least 2 object-scene sequences** containing visibly present supported
   classes other than person, with no claim for classes that are not actually
   present.
4. Every block must include at least one zone-entry/exit sequence and one dwell
   sequence. Include an authorized, ambiguous and no-authorization control as
   metadata controls, not as visual identity labels.
5. Review all sampled frames in each selected sequence, not only endpoints.
   Increase sampling until entry/exit, occlusion spans, false positives and
   track continuity are measurable. A sequence is incomplete if its important
   error mode cannot be adjudicated.

This is adequate for an initial **descriptive engineering evaluation** because
it spans the principal planned conditions and separates single/multi-person,
object, lighting and temporal event behavior. It is not sufficient by itself
for broad production or promotion claims; those require more sites, sources,
independent review and supported operational capacity evidence.

## Scenario checklist

For each sequence record one canonical scenario status (`fixture_only`, `passed`,
`failed`, `not_run`, or `blocked_by_environment`); never silently omit a row:

- indoor / outdoor
- single person / multiple people / denser scene if safely measurable
- partial occlusion / reappearance / truncation
- bright / normal / low light / backlight
- distant or small subjects
- motion blur and camera motion
- supported objects actually visible: vehicle, backpack, book, bottle, laptop, phone
- zone entry, zone exit and dwell
- fixed and varied camera angle
- authorized-access suppression control
- ambiguous-access review control
- no-authorization review control

## Manifest and versioning

Start from `evaluation/datasets/authorized-representative-v1-manifest.template.json`,
which uses authorized-evaluation schema 2 and the 16 canonical scenario IDs from
`authorized-representative-v1-plan.json`. Statuses are only `fixture_only`,
`passed`, `failed`, `not_run`, or `blocked_by_environment`; missing or duplicate
scenario rows fail closed.
Do not fill an annotation field from memory. For each asset record:

- dataset ID/version and immutable original media SHA-256;
- source path outside the repository, media dimensions, duration, frame rate;
- capture owner/operator, date/timezone, source/camera ID and authorization basis;
- permitted evaluation use, retention/deletion date and privacy handling;
- derivative transform, tool version, input/output dimensions and derivative hashes;
- scenario statuses and exact annotation manifest hash.

Authorization records are separate controlled JSON files. Each record must be
hash-addressed in `authorizationRecords`, explicitly permit evaluation,
annotation and derivative generation, identify the retention deadline and deletion
contact, and contain a cleared privacy review with hashed evidence. Registration
must receive `--authorization-root`; a path string or placeholder is not evidence.

## Annotation instructions

- Annotate normalized `[0,1]` bounding boxes for every visible supported object
  in the selected frames. Use `ignore: true` for genuinely unresolvable regions;
  do not convert uncertainty into a false negative.
- Use canonical classes only: `person`, `vehicle`, `backpack`, `book`,
  `bottle`, `laptop`, `phone`. Add a source-class note if mapping is needed.
- Assign a stable ground-truth track ID within each sequence. Never carry an ID
  across cameras or sequences without a separately authorized identity protocol.
- Record timestamp, sequence index, source frame, visibility, occluded,
  truncated, ignore, track start/end, occlusion spans and recovery spans.
- Annotate zone entry/exit/dwell only when geometry and timestamps support it.
- Keep authorization events in a separate control file. They are temporal
  correlation inputs, never visual identity labels.
- Store annotations as a JSON document with one `frames` entry per derivative:
  `{"frameId":"...","objects":[{"trackId":"...","category":"person","bbox":{"x":0,"y":0,"width":0,"height":0},"ignore":false}]}`.
  Use `ignore: true` for an unresolved object region, preserve the box, and do
  not assign a track ID to an ignored region. Multiple objects in one frame
  belong in the same `objects` array; do not duplicate a `frameId` entry.

## Quality review and adjudication

1. Annotator completes the sequence and records uncertainty notes.
2. Independent reviewer receives the source/derivatives and protocol, not the
   annotator's conclusion alone.
3. Reviewer checks every frame sampled for box extent, class, visibility,
   stable IDs, occlusion, ignore regions and event boundaries.
4. Store a disagreement list with frame/object/field, both values and reason.
5. A named adjudicator resolves disagreements; preserve both original labels,
   the adjudication decision, timestamp and final manifest hash.
6. No promotion or model-quality conclusion uses a sequence with unresolved
   material disagreement.

## Registration and evaluation commands

After media and annotations exist, validate/register without modifying originals:

```text
node scripts/register-authorized-dataset.mjs --manifest <manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root>
```

Registration writes both a receipt and a normalized registered manifest under
`.local/evaluation/authorized/<dataset-id>/<version>/`. Use the printed
`registeredManifestPath` for the evaluation command; do not hand-edit the
registration receipt into a manifest. If annotation review is completed after
media intake, rerun registration with the final annotation manifest so its
hash is included in the registered manifest.

Then run the unchanged current detector against the versioned sequence manifest:

```text
node scripts/run-authorized-sequence-evaluation.mjs --manifest <registered-manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root> --output <report.json>
```

Repeat the same manifest twice before drawing output-repeatability conclusions:

```text
node scripts/run-authorized-sequence-evaluation.mjs --manifest <registered-manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root> --output <repeat-1.json>
node scripts/run-authorized-sequence-evaluation.mjs --manifest <registered-manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root> --output <repeat-2.json>
node scripts/compare-sequence-repeats.mjs <repeat-1.json> <repeat-2.json> <repeatability.json>
```

Commands must fail closed on missing hashes, missing authorization/review records,
unsupported classes, mismatched scenario IDs, duplicate frames, invalid boxes,
missing track IDs, unresolved disagreements or missing authorization metadata.
Registration may complete before annotation adjudication, but sequence evaluation
requires `annotationReview.status: "adjudicated"`, reviewer/adjudicator evidence,
zero unresolved material disagreements, the final annotation-manifest hash and one
annotation for every evaluated derivative. It emits frame-level and raw-prediction
receipts. Do not replace predictions with ground truth.
