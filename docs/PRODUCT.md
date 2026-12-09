# SURAKSHA — product identity and operational direction

## Definition

**SURAKSHA is a customer-controlled operational intelligence and investigation layer for authorized physical-world control rooms.** It brings camera/source context, upstream system reports, provenance and human review into one operator workspace, while integrating with—rather than initially replacing—existing video-management, traffic-control, access-control and operational systems.

Its long-term outcome is persistent operational memory: what was observed or reported, where visibility was unavailable, what was derived, what remains uncertain, and which authorized human decision followed. A report being unusual does not establish danger, intent or wrongdoing.

## The experience should be an instrument, not a brochure

The user's requested visual direction is a restrained, cinematic operations console, inspired by intelligence/control-room interfaces in thrillers. The useful attributes are:

- Dense but legible source, report and provenance context.
- A primary scene workspace, incoming-report queue and explicit review surface.
- Dark, quiet materials, precise panel boundaries, restrained status colours and consistent typography.
- Fast navigation between scope, camera controls, retained samples and upstream feeds.
- Clear operational states rather than decorative KPIs or marketing cards.

The movie fiction is **not** part of the product promise. No invented live CCTV mosaics, arbitrary targets, animated tracking dots, fake geography, threat percentages, agency seals, claimed classification/clearance or fabricated telemetry. A disconnected scene must look disconnected. A saved PNG must look saved, not live.

## Intended settings

The initial commercial wedge remains India-first industrial/logistics and controlled sites, where authorization, scene calibration, evaluation and repeatable pilots can be established.

The architecture can later support properly authorized control rooms in:

- Traffic operations and transport infrastructure.
- Public protection and emergency coordination.
- Police/public-safety infrastructure operating under lawful authority.
- Critical facilities and government-controlled campuses.

Requests involving security/intelligence or counter-terrorism organizations are a **potential deployment domain**, not a claim that this development build is certified, classified, agency-approved or suitable for national-security decisions. These settings add significant privacy, proportionality, cybersecurity, procurement, evidence, interoperability and independent-review requirements.

## What the current increment actually does

- Ships an actual unsigned portable Windows executable with embedded runtime, explicit installation selection and local administrator setup; no Node installation or dev server needed for core operation.
- Displays approved private-network RTSP/TCP streams through a separately selected local FFmpeg runtime: four concurrent leases, reduced-rate fresh frames, 1/4/9 layouts and a focused wall. Registration/connection require separate explicit authorization; no network recording or CV.
- Provides an operational Command workspace scoped to a registered site.
- Shows registered source context and integrity-checked retained samples, explicitly marked as derivatives rather than live video.
- Issues purpose-limited, site-scoped credentials for a local existing-system event adapter.
- Receives bounded external reports with their upstream reference/time and separate service receipt time.
- Supports local acknowledgement/dismissal with an authorized reviewer and note.
- Retains the distinction **external report ≠ verified fact** even after review.
- Separately analyzes closed retained PNGs for configured-zone pixel change, with measured CPU-worker timings, explainable derived leads, supporting-frame timeline, revisioned human disposition and metadata provenance. See [the bounded prototype](PROTOTYPE.md).

The event bridge receives unverified reports from another authorized system/adapter; it does not connect cameras. The RTSP wall previews streams. The bounded prototypes measure saved-image pixel changes and, when explicitly selected, closed-sample YOLOX-S semantic detections with temporary same-source tracks. A separate explicitly authorized live route now performs bounded continuous PNG inference, anonymous same-camera tracking, live overlays, software virtual follow, review-lead integration and original source-video packet-copy recording. It is not a full-rate VMS, production capacity claim or identity system. ONVIF discovery/PTZ, face detection, faces/plates, authorized gallery matching, public-camera people correlation, cross-camera Re-ID, original-video investigation reconstruction, police instructions, signal control and dispatch remain unimplemented.

## Identification and action boundary

“Identify” initially means identify the source, operational report, rule/model version when available, observation quality, and supporting artifacts—not silently identify an arbitrary person.

Any future identity capability requires a separate, purpose-limited authorized design, a closed permitted gallery where applicable, bounded access/retention, measured errors and human review. No open-world stranger identification, social-media matching, private address/phone enrichment or profiling based on political/religious activity is part of this product direction.

Operational alerts must describe observable conditions and uncertainty. No inference of criminality, intent, affiliation or confirmed weapon/theft from an unverified report. Human acknowledgement is not validation of the allegation. Automatic enforcement or coercive action is not implemented or implied.

## Integration principle

Start with the lowest-authority useful interface:

```text
Existing customer infrastructure
  → approved read-only vendor/event interface
  → customer-controlled local adapter
  → scoped SURAKSHA report intake
  → operator context and provenance
  → explicit human disposition
```

Video integration is a separate later data-plane adapter. Commissioning each real system requires its authorized vendor interface, supported version, authentication scheme, camera/source mapping, clocks, retention, security review and acceptance tests. Never discover credentials, bypass access controls or assume a public camera URL is an authorized feed.

See [the integration contract](INTEGRATIONS.md), [architecture](ARCHITECTURE.md) and [delivery roadmap](ROADMAP.md). The console's appearance must never be used as evidence of deployment readiness.
