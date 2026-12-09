# SURAKSHA operational domain model

This document is the bridge between the visual workstation direction and the real local implementation. The UI may become richer than the current detector, but it must keep these boundaries visible.

## Evidence chain

```text
authorized source
  → frame / decoded derivative
  → observation
  → event
  → situation / incident review
  → investigation
  → evidence references
  → human decision / response record
```

Each edge is persisted or explicitly marked unavailable. A missing edge is a visibility limitation, not a reason to invent a value.

## Production contract rules

Every record carries workspace/site scope, immutable origin where applicable, service receipt time,
versioned producer metadata and a bounded payload. The API never accepts client-selected tenant,
organization, filesystem or media paths. Records that cannot be measured are omitted or marked
unavailable; they are not filled with placeholder telemetry.

## Current contracts

### Frame

A stored PNG derivative with capture ID, frame ID, sequence, SHA-256, dimensions, service receipt time and retention state. Browser samples retain an untrusted browser timestamp. RTSP-derived samples retain decoder receipt time and decoder sequence; camera sensor capture time is unavailable.

### Observation

An immutable measured comparison produced by a versioned detector. Current kind: `visual_change_comparison`. It has source/site/capture/run/frame scope, ordinal, receipt time, detector version, quality (`measured`, `gap_reset`, `ambiguous_global_change`) and bounded payload. It is not a person, object or threat claim.

### Event

An immutable temporal grouping of observations. Current kind: `zone_pixel_change_episode`. It has first/last observed receipt times, detector version, episode payload and links to the observations that support it. Event state is not a human disposition.

### Track

No track rows are currently emitted. The reserved production contract is a camera-local, temporary
association of observations with `track_id`, source/camera scope, model version, start/end receipt
times, quality and expiry. A track cannot imply identity, cross-camera continuity, intent or a person
record. Re-identification requires a separate authorization and evaluation contract.

### Situation / incident

`derived_situations` is the current persisted human-review record. It links to an immutable event, has a revisioned state (`new`, `acknowledged`, `investigating`, `dismissed`, `resolved`) and an optional human note. The present title remains configured-zone visual change. It is not labelled unauthorized person, intrusion, criminality or intent.

### Evidence reference

An immutable reference to a retained frame: capture/frame ID, SHA-256, receipt time, event and situation linkage. It points to media; it does not freeze retention, certify camera authenticity or create a legal chain of custody. Expired/deleted media remains an unavailable reference.

Incident detail includes immutable manifest metadata (sequence, dimensions, clock provenance),
`expiresAt`, `mediaStatus` (`retained`, `expired`, `deleted`, `unavailable`) and
`integrity: checked_on_read`. `retained` means eligible according to stored metadata and retention,
not a disk scan or authenticity verdict. Hash-verified image reads remain the integrity boundary.
Deletion/expiry retains the references until the analysis itself is deliberately deleted.

### Health

Health is a read-only projection, not a persisted historical safety score. It separates `service.status`
from `visibility.status`, records `checkedAt`, scoped counters, active source phases and explicit
reasons. Storage probe timestamps may be earlier than the projection because probes coalesce/cache.
Viewer storage details are `not_exposed`; browser freshness is `not_measured`. Missing measurements
cannot produce a green overall status. Session, role and site scope are rechecked after asynchronous
probes before returning data.

### Track / entity / response

These are reserved domain contracts, not fabricated records. A future semantic detector may create temporary camera-local tracks with model version, quality, expiry and evaluation metrics. Cross-camera continuity must remain a reversible hypothesis. Entity identity, public-data enrichment, dispatch and autonomous response require separate authorization, governance and evaluation.

## API surfaces

- `GET /api/sites/:siteId/incidents` returns the latest scoped normalized situations/events without fabricated counts.
- `GET /api/incidents/:id` returns one situation, its event, normalized observations and evidence references.
- Incident detail carries the originating source/capture/run IDs, configuration, current reviewer
  display name and evidence retention state. Only the event's qualifying observations are linked;
  the complete run remains available to inspect below-threshold, global-change and gap-reset comparisons.
- Existing analysis/situation review routes remain compatible and update the same revisioned record.
- `GET /api/sites/:siteId/health` returns measured local pipeline status, source lease state,
  retention/analysis counters and explicit limitations. It never returns semantic accuracy,
  confidence, risk, safety or physical coverage claims.

The next semantic slice must populate these contracts from an actual licensed model and authorized evaluation frames. It must not replace the current pixel-change records with labels that the model has not produced.

Schema-v7 analyses and human reviews are preserved when upgraded. Previously completed runs do not
gain invented normalized IDs: legacy incident detail reports `event: null` and the workstation links
to the preserved original analysis. New authorized analyses produce the normalized chain.
