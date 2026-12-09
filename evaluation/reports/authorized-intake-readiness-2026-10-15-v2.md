# Authorized intake readiness — schema-2 tooling gate

**Date:** 2026-10-15  
**Status:** READY FOR USER-SUPPLIED EVIDENCE; NO REPRESENTATIVE DATA REGISTERED  
**Model:** YOLOX-S `REGISTERED`  
**Promotion:** blocked

## Resolved locally

- Canonical scenario vocabulary is now the 16-ID plan vocabulary and is shared by
  the plan, schema-2 template, registration validation and evaluation validation.
- Scenario statuses are constrained to `fixture_only`, `passed`, `failed`,
  `not_run`, and `blocked_by_environment`; missing, duplicate and unknown rows
  fail closed.
- Registration now requires schema 2, hash-addressed authorization records,
  controlled evidence files, explicit permitted uses, retention/deletion metadata,
  and cleared privacy-review evidence.
- Registration validates asset authorization references, original media hashes,
  derivative hashes, duplicate derivative IDs/paths and emits an explicit coverage
  report in the registration receipt.
- Evaluation requires registered authorized-local input and complete adjudication
  evidence: annotator, independent reviewer, adjudicator, disagreement report,
  zero unresolved material disagreements and final annotation-manifest hash.
- Annotation validation rejects duplicate frames, missing derivatives, unsupported
  classes, invalid or zero-area normalized boxes, non-string/missing track IDs and
  duplicate per-frame track IDs.
- Access-control events are validated as temporal controls and reject visual
  identity claims. Zone/event metadata is validated when present.
- Evaluation emits frame-level receipts and raw-prediction JSONL artifacts with
  content hashes and stable prediction digests.
- Repeat comparison no longer hardcodes a public report ID and checks dataset,
  source, model, annotation, derivative, frame-receipt and ordered prediction
  identity separately from runtime latency.

## Checks run

```text
node --test --test-concurrency=1 tests/authorized-evaluation.test.mjs tests/evaluation.test.mjs
11 passed, 0 failed, 0 skipped

node --check server/authorized-evaluation.mjs
node --check scripts/register-authorized-dataset.mjs
node --check scripts/run-authorized-sequence-evaluation.mjs
node --check scripts/compare-sequence-repeats.mjs
all passed

targeted ESLint: passed
targeted Prettier: passed
```

The complete control fixture test creates temporary synthetic bytes and explicit
control metadata only. It is not representative footage, model-accuracy evidence,
or promotion evidence. No `.local/evaluation/authorized` artifact was retained by
the test and no real authorization record was invented.

## Still unresolved

- No actual media, authorization/license record, participant consent, annotation,
  reviewer identity or adjudicator identity is available in this checkout.
- No representative dataset is registered; current status remains
  `registeredAssets: 0` and `authorizedMediaAvailable: false`.
- The evaluator validates zone/access metadata but does not yet calculate a full
  event-correlation quality metric; those controls remain evidence inputs and
  limitations, not production claims.
- The canonical schema is file-based and does not alter SQLite schema 11. Persisted
  API parity is intentionally deferred; no schema 12 work was started.
- Scenario coverage cannot become `passed` until actual sequence IDs and receipts
  exist. `fixture_only` is never promotion evidence.

## Required user inputs

1. Original permitted footage outside the repository.
2. Hash-addressed consent/license records with explicit evaluation, annotation and
   derivative permissions, retention deadline, deletion contact and privacy review.
3. Derivative frames/manifests with source timing, dimensions and hashes.
4. Annotated sequences covering the documented people, object, lighting, motion,
   angle, occlusion and zone/access-control variations.
5. Independent reviewer and adjudicator evidence, disagreement decisions and final
   annotation-manifest hash.

## Recording-to-evaluation procedure and ownership

| Step       | Procedure                                                                                                                                                                                     | Independent repository work                                                                | Required owner/reviewer input                                |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Authorize  | Create hash-addressed consent/license and privacy-review records; include permitted evaluation, annotation, derivative, inference and tracking uses, retention deadline and deletion contact. | Validate record paths/hashes when supplied.                                                | Data owner, privacy reviewer and source owner.               |
| Record     | Capture permitted local footage with staged consenting participants; preserve the original outside the repository and record source/timezone/operator/zone metadata.                          | Provide manifest structure and validation.                                                 | Recording operator and consenting participants/source owner. |
| Hash       | Compute SHA-256 for each original before derivatives; never overwrite originals.                                                                                                              | Registration recomputes and compares hashes.                                               | Recording operator supplies actual files and values.         |
| Derive     | Create bounded derivative frames and a manifest with source frame/timestamp, dimensions, transform/tool version and SHA-256.                                                                  | Registration validates every derivative ID/path/hash.                                      | Data owner or authorized media operator.                     |
| Annotate   | Label every evaluated derivative with canonical classes, normalized boxes, visibility/occlusion/ignore fields and stable within-sequence track IDs; keep access events separate.              | Evaluator validates schema and frame coverage.                                             | Annotator.                                                   |
| Review     | Independent reviewer checks every sampled frame, track continuity, boxes, events and uncertainty; preserve disagreements.                                                                     | Evaluator requires reviewer evidence/hash.                                                 | Independent reviewer.                                        |
| Adjudicate | Named adjudicator resolves material disagreements and records decisions, timestamp and final annotation-manifest SHA-256.                                                                     | Evaluator requires `status: adjudicated`, zero open material disagreements and final hash. | Named adjudicator.                                           |
| Register   | Run registration with both controlled roots; keep the printed registered manifest path.                                                                                                       | Produce registration receipt and explicit coverage report.                                 | Repository operator after inputs exist.                      |
| Evaluate   | Run the unchanged evaluator; retain report, frame receipts and raw predictions.                                                                                                               | Produce metrics and frame-level evidence.                                                  | Repository operator; no promotion conclusion.                |
| Repeat     | Run the same registered manifest twice and compare ordered frame prediction digests.                                                                                                          | Produce repeatability report.                                                              | Repository operator; runtime latency remains separate.       |

Minimum coverage remains the documented 12-sequence target spanning indoor,
outdoor, lighting, motion/occlusion/angle, single/multi-person, denser and
supported-object conditions, plus zone and authorization-control cases. Missing
scenarios remain `not_run` or `blocked_by_environment`; they are never silently
counted as passes.

Use the unchanged workflow only after those files exist:

```text
node scripts/register-authorized-dataset.mjs --manifest <manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root>
node scripts/run-authorized-sequence-evaluation.mjs --manifest <registered-manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root> --output <report.json>
node scripts/run-authorized-sequence-evaluation.mjs --manifest <registered-manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root> --output <repeat-1.json>
node scripts/run-authorized-sequence-evaluation.mjs --manifest <registered-manifest.json> --media-root <media-root> --authorization-root <controlled-evidence-root> --output <repeat-2.json>
node scripts/compare-sequence-repeats.mjs <repeat-1.json> <repeat-2.json> <repeatability.json>
```
