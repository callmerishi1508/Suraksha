# Authorized representative intake readiness

**Date:** 2026-10-15  
**Status:** READY FOR USER-SUPPLIED INPUT; NO DATA REGISTERED  
**Model state:** YOLOX-S `REGISTERED`

## Checks performed

- Node 24 syntax checks passed for:
  - `scripts/register-authorized-dataset.mjs`
  - `scripts/run-authorized-sequence-evaluation.mjs`
  - `scripts/compare-sequence-repeats.mjs`
- `tests/evaluation.test.mjs`: **5 passed, 0 failed, 0 skipped**.
- Missing-argument checks for registration, evaluation and repeat comparison failed
  closed with usage errors.
- Untouched manifest registration failed closed on the placeholder `mediaPath`.
- No footage, annotations, registration receipt, registered manifest or evaluation
  report was created.

## Inputs required from the data owner

1. Original authorized footage stored outside the repository.
2. Consent/license record, owner, operator, source ID, capture timestamp/timezone,
   permitted use, retention deadline and deletion contact.
3. Original SHA-256 and an immutable derivative manifest with dimensions, timestamps,
   frame hashes, transform and tool version.
4. At least 12 sequences covering the documented indoor/outdoor, lighting,
   motion/occlusion, single/multi-person, object and zone-event cases. Every
   scenario must have an explicit `run`, `blocked`, `failed` or `not_run` status.
5. Frame annotations for every evaluated derivative using canonical classes,
   normalized boxes, stable within-sequence track IDs, visibility/occlusion data and
   separate authorization-control metadata.
6. Independent reviewer and adjudicator identities, disagreement report, decisions,
   timestamp and final annotation-manifest SHA-256.

## Procedure findings requiring attention

- The manifest template, scenario plan and status report do not currently share one
  canonical scenario list. The plan contains 16 IDs while the template contains 10
  differently named rows.
- Registration validates hashes and selected provenance fields, but does not prove
  that the authorization record exists or enforce the full scenario-coverage fields.
- Sequence evaluation requires `annotationReview.status: "adjudicated"`, but does
  not independently validate reviewer/adjudicator evidence or require an external
  annotation manifest in every case.
- Zone entry/exit/dwell and authorization-control metadata are documented but are
  not evaluated by `run-authorized-sequence-evaluation.mjs`.
- Raw frame-level predictions and ranked failure taxonomy are not currently emitted
  by the authorized evaluator.
- These are procedure/schema gaps, not evidence of model quality. No registration or
  accuracy claim is made until the inputs and adjudication artifacts exist.

## Safe next commands after inputs exist

```text
node scripts/register-authorized-dataset.mjs --manifest <manifest.json> --media-root <media-root>
node scripts/run-authorized-sequence-evaluation.mjs --manifest <registered-manifest.json> --media-root <media-root> --output <report.json>
node scripts/run-authorized-sequence-evaluation.mjs --manifest <registered-manifest.json> --media-root <media-root> --output <repeat-1.json>
node scripts/run-authorized-sequence-evaluation.mjs --manifest <registered-manifest.json> --media-root <media-root> --output <repeat-2.json>
node scripts/compare-sequence-repeats.mjs <repeat-1.json> <repeat-2.json> <repeatability.json>
```

Do not fill placeholders, create synthetic footage, fabricate annotations or invoke
promotion. Authorized evaluation remains separate from synthetic RTSP and direct PNG
controls.
