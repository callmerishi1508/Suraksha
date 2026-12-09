# Operational workstation increment

The workstation shell is organized around the north-star loop rather than a generic analytics
dashboard.

## Surface contract

- **Startup:** the native selector owns installation and decoder selection. The renderer displays
  actual API/session and workspace-authorization stages before showing records. Decoder admission
  checks occur when work is explicitly authorized; the startup animation does not claim to run them.
- **Command:** one selected site, measured source registry, active network lease state, retained
  capture context, normalized incident queue, external report intake and system-health projection.
- **Workstation shell:** the top bar exposes the selected scope, a measured local status summary and
  a keyboard-accessible command palette. The status summary links to System and reports only the
  current service/storage/source projection; it is not a coverage, safety or semantic-model score.
- **Incident workspace:** situation state, event kind, observation timeline, detector configuration,
  supporting frame references, retention state, limitations and human review controls.
- **System:** storage and worker health for administrators, source/lease health, analysis worker state,
  installation/recovery guidance and explicit unavailable measurements.

## Operator navigation and review

From Command, select a derived lead and choose **Open full incident review**. The `Incidents` route
uses `#incidents?incident=<id>` to preserve the selected record on reload. The currently selected
authorized site remains explicit; a different-site incident produces a scope message. URL selection
never supplies API authorization. **Open complete analysis and suppressed comparisons** selects
the exact originating run using `#analysis?run=<id>`.

The incident workspace has open/all filters over the latest 100 site leads, supporting-frame
inspection, a configured image rectangle, receipt-clock/hash provenance, qualifying comparisons and
revision-protected review. A changed review preserves the local draft and requires **Load latest
incident review**. Saved media is removed at its retention deadline or on a subsequent deletion/error
check. Retained metadata is not displayed as an integrity certification; each frame read verifies bytes.

The `System` route polls serially every five seconds while visible. Service condition is separate
from source visibility: browser-only sources produce `not_measured`, stopped/revoked RTSP leases
produce `unavailable`, and storage warnings degrade the service. Active analysis is normal work,
not itself a failure. Probe errors clear previous values; role/session/site authority is rechecked
after the asynchronous storage measurement. Storage details remain administrator-only and are
explicitly labelled workspace-scoped.

## Native incident provenance export

In the Windows desktop, administrators can choose **Save incident provenance JSON** in `Incidents`.
The native Save picker selects a **new** `.json` file outside the installation directory. Browser
downloads remain blocked; the renderer supplies no path or file contents through the narrow IPC.

The file uses `suraksha-incident-provenance-v1`: one selected incident, its configured detector,
qualifying observations, supporting-frame manifests/availability, persisted human disposition,
export time/actor and limitations. It does not include images, video, credentials, installation paths,
signatures or legal certification. A legacy situation retains `event: null`.

The main process checks its owned main-frame sender, session-bound CSRF, live administrator and
workspace/site scope. It checks the expected review revision before and after the picker, again
before writing and after file synchronization. Changed metadata/authority or failed audit prevents
success and attempts removal of only its own newly created file. Existing files, links/junction
ancestors, reserved Windows device names and installation subdirectories are refused. One picker
runs at a time; shutdown waits for owned export work before closing storage.

Successful export appends `incident.provenance_exported` with incident ID, review revision, byte
count and SHA-256, without recording the destination path. Inspect this event in Audit history.
The file is plaintext sensitive metadata. Availability is a snapshot, not a media disk/integrity scan;
retention continues, later review changes do not update the copy, and deletion cannot retract copies.
File output and SQLite audit are not a distributed atomic transaction or crash-recovery guarantee.

## State vocabulary

| State          | Meaning                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `operational`  | The measured local services returned current data and no known bounded degradation was found.                                   |
| `degraded`     | A service, lease, cleanup task or analysis condition needs operator attention.                                                  |
| `unavailable`  | Storage cannot be reached, no source is registered, or measured network sources have no fresh authorized live lease.            |
| `not_measured` | The product cannot observe that condition from the current boundary, such as browser preview health or semantic model accuracy. |

These states are operational conditions. They are not safety, threat, confidence or coverage scores.

A configured decoder path is not a successful decode. The System page reports separate preview and
analysis configuration. Actual decoding and freshness are measured only during an authorized lease
or analysis job. `live` source visibility describes current decoder delivery, not camera sensor age.

## Workstation data flow

```text
selected site
  ├─ /health ─────────────── measured system/source/storage/analysis state
  ├─ /incidents ──────────── scoped situation/event queue
  └─ /incidents/:id ──────── observations → evidence refs → human review
        └─ /analyses/:id ─── full detector result and retained-frame inspection
```

The current real vertical slice is:

```text
authorized browser/RTSP-derived frames
  → bounded grayscale comparison
  → immutable observation rows
  → deterministic zone-change event
  → derived situation / incident
  → hash-linked supporting-frame references
  → revision-protected human review and audit
```

The command palette is a navigation aid only. It opens the same scoped routes as the primary
navigation and never broadens site, workspace or API authority. The Integrations credential dialog
also provides a non-secret endpoint and JSON body template for a customer-controlled adapter; the
one-time Bearer token remains separately displayed and is never embedded in that template or URL.
