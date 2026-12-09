# Authorized representative dataset plan

This plan defines the next evidence phase. It is an intake and annotation plan,
not a claim that an authorized dataset currently exists.

Machine-readable requirements are in
`evaluation/datasets/authorized-representative-v1-plan.json`.

## Collection order

1. Obtain authorized self-recorded footage or an appropriately licensed dataset.
2. Record the permission/license basis before importing media.
3. Hash and register each original asset without changing its bytes.
4. Derive bounded evaluation frames while recording the transform and derived
   hashes.
5. Annotate objects and reliable ground-truth track IDs.
6. Independently review or adjudicate ambiguous labels and occlusion spans.
7. Run the unchanged registered model and preserve raw predictions.
8. Produce detection, tracking, calibration, resource and failure reports.
9. Classify errors before changing thresholds, preprocessing or tracking.
10. Re-run the same versioned set after any evidence-backed change.

## Annotation rules

- Use normalized boxes and explicit `ignore` labels for genuinely unresolvable
  regions; do not turn uncertainty into a false negative.
- Assign stable ground-truth IDs for each visible entity within a sequence.
- Mark occlusion, truncation, visibility and recovery spans.
- Label every supported object class that is visibly present in the selected
  scenario, including `backpack`, `book`, `bottle`, `laptop` and `phone`.
- Annotate zone entry, exit and dwell only when the zone geometry and temporal
  evidence are available.
- Keep authorized access metadata separate from visual identity. A matching
  access event is a correlation control, not a visual identity claim.
- Record annotator, reviewer, timestamp and adjudication notes.

## Coverage decision rule

The target is scenario and statistical usefulness, not an arbitrary frame count.
Continue collecting a scenario until its important error modes, annotation
uncertainty and sequence behavior are measurable. A scenario remains
`not_run`, `failed` or `blocked_by_environment` until that state is evidenced.

## Separation of claims

The authorized set will produce separate outputs for:

- model detection quality;
- model confidence calibration;
- sequence tracking quality;
- system/event behavior;
- resource capacity;
- RTSP operation;
- long-run stability;
- human/operator acceptance.

No single combined score will be used to hide a weak layer.
