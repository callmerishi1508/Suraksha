# Provider-neutral intelligence architecture

SURAKSHA does not wait for a government connector to become an intelligence product. The local
runtime can build and evaluate perception, tracking, spatial rules, events, situations, evidence and
human review using authorized RTSP/browser/video inputs and controlled simulation. External systems
are adapters at the boundary, not the core domain model.

## Contract layers

```text
media frame / external event
  → source-scoped fact
  → model inference with uncertainty
  → temporary anonymous track
  → spatial / temporal event
  → correlated situation
  → incident and explanation
  → evidence references
  → human decision and audit
```

### Fact

What was received or measured: frame identity, service receipt, source, dimensions, pixels, upstream
report fields and quality. Facts carry provenance and must not be rewritten by a model.

### Inference

What a configured detector, tracker or adapter estimates: category, bounding box, track continuity,
zone transition or activity candidate. Inferences carry model descriptor, output version,
uncertainty and operating limitations.

### Interpretation

What a deterministic rule or correlation layer may mean: possible restricted-zone entry, unusual
dwell, or a candidate situation. Interpretations remain reviewable and reversible; they are not
identity, intent, guilt, threat or safety conclusions.

### Human decision

An authorized person acknowledges, rejects, corrects, merges, splits, escalates or closes a lead.
The decision and revision are audited independently from the model output.

## Model provider contract

Each model adapter must declare:

- provider/model/version and artifact SHA-256;
- license name, source, review state and permitted use;
- input requirements and runtime (`cpu`, `gpu`, or external service adapter);
- capabilities and output schema version;
- uncertainty semantics and known failure modes;
- evaluation dataset/version, operating conditions and measured metrics;
- loading, timeout, resource and shutdown behavior.

An absent or unreviewed license is `not_configured`, not `cleared`. A simulator is always labelled
`simulated`; it is useful for workflow, schema, failure and UI testing but is never model-accuracy
evidence.

## Phase-gated intelligence

1. **Now:** contracts, bounded simulator, one license-cleared local YOLOX-S detector, deterministic
   polygon-zone/temporal correlation chain, evaluation receipts, evidence and human review.
2. **Next:** representative site evaluation and calibration of the local detector; temporary
   camera-local tracks remain the only supported continuity mechanism.
3. **Then:** pose/action/crowd/anomaly modules behind the same contract and resource scheduler.
4. **Later:** cross-camera continuity, controlled re-identification, prediction, graph/world model
   and risk prioritization after data, privacy, evaluation and human-factors gates.

No uncontrolled self-retraining or autonomous field enforcement is part of the core runtime.
