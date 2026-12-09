# Existing-system event bridge and operational console

## Scope

This increment implements a **real, local software event bridge** plus an operator Command workspace. The bridge is not a ready-made police/VMS/traffic connector, media decoder, intelligence-agency deployment, detector or actuator controller. A separate bounded [RTSP camera wall](CAMERA_WALL.md) now previews authorized streams in the [Windows desktop](DESKTOP.md) and browser; issuing a report-feed credential does not connect video.

An authorized adapter running on the workstation can translate reports from an approved upstream interface and submit them to SURAKSHA. The operator sees their provenance and records a local disposition. No real agency/camera credentials, infrastructure endpoints or footage were accessed during implementation.

```text
Existing customer VMS / traffic / access-control / operational system
    → authorized read-only interface and customer-controlled adapter
    → local Bearer-authenticated SURAKSHA report intake
    → external/unverified report + service receipt timestamp
    → operator Command queue and provenance review
    → local acknowledge/dismiss + audit
```

The adapter is responsible for actual upstream connectivity, legal authority, vendor mapping, clock provenance, privacy minimization and stable event IDs. Issuing a credential does **not** connect any upstream system. “Last accepted report” means exactly that, not a heartbeat, live camera health or connectivity certification.

## Operator flow

1. Select an authorized site and open **Integrations**.
2. As an administrator, register an event feed with a name, existing-system kind, authorized purpose, and optional source binding. Explicit authorization is required.
3. Store the **one-time credential** in the adapter's protected secret store. It is masked in the UI; copy only through authorized secret handling. Never log it, screenshot it, place it in a URL, commit it, or send it in report text. The issuance dialog provides a non-secret endpoint and JSON body template to reduce handoff errors.
4. Configure the approved local adapter to publish supported operational reports.
5. Open **Command** (or bookmark `http://127.0.0.1:5173/#command`). Incoming reports remain marked **EXTERNAL / UNVERIFIED**.
6. Inspect the upstream event time, service receipt, external reference, source binding and location descriptor. Upstream clocks/descriptions are not independently verified.
7. An administrator may acknowledge or dismiss with a bounded operational note. A viewer may read but cannot manage credentials or review reports. Fine-grained operator/site roles remain future work.
8. Revoke an unused or compromised feed. Existing reports/reviews remain; pending/new intake loses authority.

Losing the one-time credential requires revoking that registration and creating another; there is no secret redisplay endpoint. If issuance succeeded but its response was lost, inspect the feed registry and revoke the unused registration before trying again.

## API contract

Paths below start with `/api`. Browser management/read routes use the existing session authorization. All mutations require exact allowed Origin plus CSRF. Workspace/site authorization is derived on the server; caller-supplied tenant, file paths or query overrides are rejected.

| Method | Path                          | Input/result                                                                                                     |
| ------ | ----------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| GET    | `/sites/:siteId/integrations` | `{integrations}`                                                                                                 |
| POST   | `/sites/:siteId/integrations` | `{authorized:true,name,kind,purpose,sourceId:null                                                                | string}`→`201 {integration,token}`                                   |
| POST   | `/integrations/:id/revoke`    | `{}` → `{integration}`                                                                                           |
| GET    | `/sites/:siteId/reports`      | `{reports,counts:{new,acknowledged,dismissed,total}}`; latest 100 reports by service receipt, actual site totals |
| GET    | `/reports/:id`                | `{report}`                                                                                                       |
| POST   | `/reports/:id/review`         | `{state:"acknowledged"                                                                                           | "dismissed",note:string,expectedReview?:{state,note,at}}`→`{report}` |
| POST   | `/integrations/:id/reports`   | Machine-only scoped Bearer credential and bounded JSON → `201 {report}`; identical retry → `200 {report}`        |

Feed kinds: `vms`, `traffic`, `access_control`, `operations`.

An integration serializes `id, siteId, sourceId, name, kind, purpose, state, createdAt, createdBy, revokedAt, lastReceivedAt`. `createdBy` is a current display name. `active`/`revoked` describe credential state only. Source binding is descriptive context to an existing source at that site, not proof of hardware identity.

A report serializes `id, siteId, sourceId, integrationId, integrationName, integrationKind, externalId, type, occurredAt, receivedAt, summary, location, classification, state, reviewedAt, reviewedBy, reviewNote`. Classification remains `external_report` after acknowledgement or dismissal.

### Machine intake

The **only** Origin/CSRF exception is the exact machine report POST route. It is deliberately not callable as a browser session mutation:

- `Authorization: Bearer <one-time feed credential>` is required and bound to that integration.
- No Cookie, Origin or `Sec-Fetch-*` headers are accepted. Browser preflight/CORS is not offered.
- Literal Host validation and loopback binding remain in force. Forwarded headers cannot widen access.
- The credential issuer must retain live administrator membership for that site's workspace. Revocation/role/scope are rechecked after asynchronous body reception.
- Tokens are random; only hashes are stored. Missing/wrong/revoked credentials receive generic authentication failure rather than revealing another workspace.
- UTF-8 JSON is limited to 16 KiB. No uploads, compression, arbitrary fields, attachments or remote media URLs.

Report body:

```json
{
  "externalId": "upstream-stable-reference-001",
  "type": "traffic_queue",
  "occurredAt": "2026-10-02T00:00:00.000Z",
  "summary": "Synthetic example: queue condition reported by an authorized test adapter.",
  "location": "Synthetic test zone"
}
```

This example is synthetic, not a real observation. Supported types are `camera_offline`, `zone_entry`, `line_crossing`, `traffic_queue`, `equipment_alarm`. Names describe the report supplied by upstream software, not a detector conclusion made by SURAKSHA.

`externalId` is a conservative printable reference (1–100 characters); `summary` is 5–500 characters; optional `location` is at most 120 characters. `occurredAt` is a valid UTC ISO timestamp claimed by upstream, not verified sensor exposure time. Neither summary nor location should contain personal identifiers, secrets, accusations or private notes. Unknown identity, person, plate, confidence/intent/action and attachment fields are rejected; free text still requires upstream minimization and human governance.

The same integration plus external ID and identical normalized payload is idempotent. A changed payload using that ID conflicts; it cannot rewrite an accepted report. Use the same stable ID on a retry, and inspect the saved record when commit status is uncertain. There is no automatic retry/dispatch in the included helper.

### Admission, retention and audit

- Up to 20 active credentials and 1,000 retained feed registrations (including revoked ones) per workspace.
- Up to 5,000 retained external reports per workspace; admission stops at the cap.
- Authenticated feed attempts, including duplicates/invalid bodies, are limited to 60 per feed per 60-second window. Unauthenticated attempts share a 120-attempt/60-second installation budget, with a bounded limiter map. Overload is rejected rather than accumulating an unbounded backlog; these process-local rate counters reset on restart.
- Reports/credentials do not yet have a general archive/deletion/retention-policy UI. Sampled PNG expiry does **not** expire report metadata, descriptions, review notes or audit history. Do not use this limited build for unrestricted public monitoring.
- Issue/revoke/intake/review writes and corresponding audit are atomic. Rejected reports do not invent counts or change sampled media.
- Audit records operation/provenance, not the private report summary, review note or secret. Intake actor is explicitly an external feed; the issuer account FK does not mean that human witnessed or authored the report.

These are engineering bounds, not production camera/event-capacity or latency guarantees. Independent deployment/threat review and endurance tests remain required.

## Local publisher helper

The included Node helper is for a local adapter, not a browser or remote infrastructure connector:

```powershell
npm run feed:publish -- --help
```

Inject `SURAKSHA_FEED_TOKEN` through your approved protected secret mechanism; no default or command-line token is accepted. Feed one operational JSON object through standard input:

```powershell
# Credential must already be securely injected into SURAKSHA_FEED_TOKEN.
# Replace the placeholder feed ID with your own authorized registration ID.
$report = @{
  externalId = "authorized-test-001"
  type = "traffic_queue"
  occurredAt = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
  summary = "Synthetic queue condition for an explicitly authorized commissioning test."
  location = "Synthetic test zone"
} | ConvertTo-Json -Compress
$report | npm run feed:publish -- --integration "<registered-feed-id>"
```

Remove the temporary secret from that terminal when finished, following your secret-management procedure. Environment injection is a local development mechanism, not an enterprise secret vault; never commit `.env` credentials or paste them into shared shell transcripts.

`scripts/lib/local-feed-client.mjs` exports `publishLocalReport({integrationId,token,report,port})` for a customer-controlled Node adapter. It sends only to `127.0.0.1`, refuses redirects, bounds requests/responses and uses `node:http` so browser Origin/Cookie/fetch-metadata headers are absent. An arbitrary HTTP client's fetch metadata may be rejected even if its Bearer token is correct. It does not fetch upstream events, load a vendor SDK, send video, retry automatically or print report content. Success output confirms acceptance, not the truth of the report.

## Console interpretation

Command displays actual source registrations, active credential count and retained report counts. These are operational records—not monitored camera counts or suspicious-person statistics.

The main scene can display a retained, hash-checked PNG derivative, explicitly labelled **SAVED / NOT LIVE**. This is source context only: no evidence linkage or event-time match between that sample and an external report is established. Selecting a source never opens its camera automatically. Live browser preview requires separate explicit permission in Cameras; network sources use the separately authorized Camera wall. Report source references still concern browser-source registrations; network-frame/report evidence linkage is not implemented. No geometry/map is shown without calibrated/georeferenced input; source lists are not physical coverage claims.

Records refresh every 10 seconds while the tab is visible; this is bounded polling, not a live surveillance/event stream. An API failure removes the last displayed values rather than presenting stale records as verified current state. Reports in the queue are the latest 100 by receipt; filters apply to that window. Counts cover all retained reports at the current site.

Review stores the latest disposition/note; audit records the operation, not a complete versioned case-note history. The browser sends `expectedReview` from its loaded record: `{state:report.state,note:report.reviewNote,at:report.reviewedAt}`. The server compares it transactionally and returns `409 REVIEW_CONFLICT` rather than overwriting a changed review. The interface preserves the draft but requires **Load latest review** before resubmission when a newer saved state is observed. Direct API clients omitting this optional guard retain last-committed-write semantics; integration clients should include it for concurrent human-review workflows. This is not a multi-agency case-management or case-note history system.

Acknowledgement means a human handled a report. Dismissal means a local disposition was recorded. Neither establishes innocence/guilt, source correctness, scene safety, an upstream acknowledgement, a dispatched response or a traffic-signal change.

## Schema and recovery

Schema **v4** introduced integrations/reports, **v5** added network sources, **v6** added saved-PNG analyses/derived situations and **v7** adds network capture provenance while preserving earlier accounts, sites, sources, captures, sessions, reports and audit. External reports remain independently unverified; analysis does not establish report/media linkage. Restart/open deliberately after protecting existing data; do not rerun setup or delete storage. Current maintenance requires exact v7; downgrades are unsupported.

Maintenance bundles use the exact current schema; older v3 bundles are not automatically migrated by restore. Keep the compatible software and your protected original backups for controlled recovery; do not edit manifests/schema numbers to force acceptance. Use current-version backups after upgrading.

Restore preserves report records and human dispositions but **revokes restored feed credentials and browser sessions**. Configure newly authorized credentials after recovery; an old adapter secret must not silently regain authority. Stored hashes remain sensitive records, even when revoked.

## Commissioning a real control-room system

Before connecting an actual VMS/traffic/police/public-protection interface, obtain:

1. Written authority, purpose, data scope, responsible operator and permitted retention.
2. Vendor/API documentation, supported version and license/SDK permission.
3. A read-only integration account and protected credential-management process.
4. Precise source mapping, upstream event definitions, timestamp/clock policy and quality/error states.
5. Threat review, secure deployment/TLS, enterprise identity, least privilege and network controls. This local HTTP development build must not be exposed remotely.
6. Controlled test events and acceptance criteria: duplicates, gaps, revoked access, overload, recovery, misleading reports and human workflow.
7. Privacy, proportionality, procurement/legal and evidence-governance review for the jurisdiction/use case.

A real foreground RTSP/TCP preview adapter now exists with explicit stream authorization, external decoding, bounded latest-frame output and reconnect/lease handling. It is not always-on recording, ONVIF, a vendor VMS SDK, evaluated CV or event-time evidence linkage. Future vendor/continuous adapters must independently address authority, credentials, isolation, provenance, commissioning and licensing. This contract remains the separate report-intake seam.
