# SURAKSHA north-star workflow

The supplied visual references describe a dark, dense operations workstation with a simple
operator loop: establish the scope, see what is actually available, inspect a lead, understand why
it exists, inspect the supporting material, and record a human decision. They are a product
direction, not evidence that the illustrated semantic capabilities exist.

## Reference-to-product mapping

| Reference idea          | Current product surface                                                                                                | Truth boundary                                                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Launch / local security | Native Electron installation selector, setup, login and loopback API                                                   | Local installation and authentication are implemented; encryption, signing and deployment certification are release gates.                  |
| Command center          | `Command` route, selected site, source desk, retained sample context and incoming report review                        | Counts come from scoped records. No camera fleet, coverage, risk or AI-health count is invented.                                            |
| Camera wall             | `CameraWall` with authorized RTSP leases and browser preview                                                           | A live RTSP image is fresh only while the lease and authorization remain valid. Browser preview health is client-local.                     |
| Incidents               | Schema-v8 `derived_situations`, normalized events, incident list/detail APIs and `Situations` review route             | Current incident means a configured-zone pixel-change review lead, never a person, threat, crime, intent or identity claim.                 |
| Why this exists         | Observation timeline, detector version, thresholds, receipt gaps, global-change suppression and supporting-frame links | FACT is measured input/provenance; DERIVED is deterministic rule output; HUMAN REVIEW is a disposition; no confidence score is substituted. |
| Evidence viewer         | Hash-addressed retained PNG references, provenance bundle and expiry/deletion state                                    | A stored derivative is not original sensor evidence, authenticity proof or legal chain of custody.                                          |
| Map / entity / tracking | Reserved contracts only                                                                                                | No digital twin, geospatial coverage, cross-camera identity, public-data enrichment or response unit is fabricated.                         |
| System health           | Site-scoped `/api/sites/:siteId/health` projection                                                                     | Health reports process, storage, source lease and analysis state. It does not report semantic accuracy or physical safety.                  |

## North-star operator loop

1. **Select an authorized site.** The scope is explicit and workspace-isolated.
2. **Read system status.** Startup and command surfaces show service, storage, decoder, source and analysis state, including gaps.
3. **Inspect actual source context.** Use the camera wall or retained sampled derivative; no silent recording begins.
4. **Open the incident queue.** Select a normalized situation created by an actual bounded analysis run; **Open full incident review** carries the chosen ID into the dedicated workspace.
5. **Explain the lead.** Show the event, observations, thresholds, timestamps, limitations and source/capture provenance.
6. **Inspect evidence references.** Show retained frames when available and an honest unavailable state after expiry/deletion.
7. **Record human review.** Acknowledge, investigate, dismiss or resolve with revision protection and audit.
8. **Preserve the record.** The analysis, event, evidence references and human disposition remain scoped and recoverable through the offline backup contract.

## Explicitly deferred reference capabilities

Person/object labels, age/gender/attributes, tracking, re-identification, face matching, public-data
search, autonomous risk scoring, dispatch, mobile field response, live map coverage and continuous
recording require separately authorized inputs, production contracts, evaluation data, governance and
failure handling. The workstation may reserve their navigation and data contracts, but it must render
them as unavailable until they are backed by real measured records.
