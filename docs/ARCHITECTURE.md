# SURAKSHA engineering architecture

Status: **local development foundation, not production commissioned**.

## Product position

SURAKSHA is a customer-controlled operational intelligence and investigation overlay, not initially a replacement VMS. The first market remains India-first industrial/logistics and controlled sites; authorized traffic/public-protection/government control rooms are expansion domains requiring separate authority, commissioning and review. Primary users are operators, investigators and supervisors. See [the product definition](PRODUCT.md) for the cinematic operator-console direction and identification/action boundary.

Recommended commercial model: recurring enterprise software licensing (site/platform plus measured processing capacity and support), with customer-controlled edge/on-premise deployment. An optional hosted management plane may come later. SaaS economics do not require cloud video storage. Avoid bespoke implementations that cannot become repeatable software. Do not publish unvalidated prices, camera capacities, detection claims or uptime guarantees.

The product signature is an evidence trail: observation → derivation → inference → human interpretation → decision. Confidence is not proof; unusual is not dangerous. Raw integrity hashes do not establish the correctness or legal admissibility of an inference.

SURAKSHA's name and visual mark still require formal trademark/domain clearance. No claim of registration or exclusivity is made.

## Implemented boundary

```text
Browser (React / Vite, local fonts)
  ├─ Session restoration / login / logout
  ├─ Workspace-scoped site registry
  ├─ Site-scoped source registry + opt-in browser-camera preview
  ├─ Separately authorized PNG sampling + saved capture review/deletion
   ├─ Operator Command: measured health + incident queue + source context + reports
   ├─ Incident workspace: observations → events → evidence references → human review
  ├─ Integration credential registry (no network connection implied)
  ├─ Site-specific disconnected operational views
  ├─ Recorded audit events and JSON export of visible events
  └─ Capability disclosure + admin storage-health / offline recovery guide
        │ same-origin /api via development proxy
        ▼
Loopback API (Node 24 / node:http)
  ├─ Host / Origin / JSON / body-size validation
  ├─ Password verification, bounded login attempts, server sessions
  ├─ CSRF protection for authenticated mutations
  ├─ Membership / role-derived workspace context
  ├─ Atomic site/source registration + audit write
  ├─ Purpose-limited local machine report intake + provenance
  ├─ Integration issue/revoke and report review + audit
  └─ Capture authorization / quotas / metadata + audit commit
        ├──── Storage worker thread: PNG header inspection, SHA-256, filesystem I/O
        │       └─ Private local sampled-frames/ directory
        ▼
SQLite (local persistent file)
  organizations → workspaces → memberships ← users
                       │          │
                     sites      sessions
                        ├──── sources → captures → capture_frames
                        │                    └─ analysis_runs → observations → events → situations → evidence references
                       ├──── integrations → external_reports (unverified)
                       └──── audit
```

No authentication token is placed in browser localStorage or sessionStorage. Only a selected site identifier is remembered in sessionStorage, under a workspace-specific key. Browser-selected site context is a presentation preference, **not authorization**.

`src/demo/` contains the earlier synthetic design study, preserved for reference. The application does not import or bundle it. Real accounts start with no sites, cameras, incidents, storage-usage claims or audit fixtures. API failures never fall back to synthetic records.

## Code ownership

- `src/app/App.jsx`: session lifecycle, application shell, navigation, server-backed workspace state.
- `src/features/Access.jsx`: setup boundary and login.
- `src/features/Sites.jsx`: registration, search, site context and disconnected operations.
- `src/features/Administration.jsx`: persisted audit, account metadata and capability status.
- `src/features/Cameras.jsx`, `src/features/cameras.css`: source registry, authorization UI, preview states and scoped source attribution.
- `src/lib/camera-preview.js`: resource-owning browser preview adapter, frame callbacks, freshness and access checks; this adapter does not upload.
- `src/features/SampledCapture.jsx`, `src/lib/sampled-capture.js`: opt-in bounded sampler, single in-flight upload, cancellation and close lifecycle.
- `src/features/Captures.jsx`: site-scoped persistent review, provenance and confirmed deletion.
- `server/captures.mjs`, `server/capture-worker.mjs`: authenticated capture service and bounded filesystem worker.
- `tests/captures.test.mjs`, `tests/sampled-capture.test.mjs`: ingestion/access/storage/recovery and sampling lifecycle checks.
- `src/components/ui.jsx`: shared composition, accessible native modal, failure boundary.
- `src/lib/api.js`: same-origin requests, errors and session-expiry signaling.
- `src/features/Command.jsx`, `src/features/operations.css`: cinematic operator desk, visible-tab record polling, source/sample boundaries, report provenance and human review.
- `src/features/Incidents.jsx`, `src/features/workstation.css`: selected-incident investigation,
  linked retained-frame inspection, deterministic explanation, reference retention state and
  concurrent-draft review controls. Hash selection is presentation context, never API authority.
- `src/features/System.jsx`: serial diagnostics with separate service/source-visibility states,
  administrator-only workspace storage probes and failure-driven removal of stale values.
- `server/health.mjs`, `server/health-error.mjs`: site-scoped measured source, storage, analysis and incident health projection; no semantic accuracy or coverage claims.
- `docs/NORTH_STAR.md`, `docs/WORKSTATION.md`, `docs/DOMAIN_MODEL.md`: visual-reference mapping, operator loop and production domain contracts.
- `src/features/Integrations.jsx`, `src/lib/reports.js`: feed registration/revocation, masked one-time secret handling and report/system labels.
- `server/integrations.mjs`, `tests/integrations.test.mjs`: scoped software-only event bridge, idempotency, revocation, rate/retained limits and atomic review/audit.
- `scripts/publish-report.mjs`, `scripts/lib/local-feed-client.mjs`: bounded loopback publisher helper; no arbitrary hosts, redirects, browser credentials or automatic retry.
- `src/features/Storage.jsx`: administrator-only workspace storage health and non-destructive recovery guidance.
- `server/`: configuration, credential handling, schema/provisioning, API and setup CLI.
- `server/installation-lock.mjs`: cooperating API/setup/backup CLI installation lock.
- `server/maintenance.mjs`, `scripts/backup.mjs`, `scripts/restore.mjs`: offline Windows backup verification and restore into a new directory. Startup reconciliation preserves unindexed live-recording files with hash/timestamp sidecars; maintenance verifies and carries those unresolved files rather than silently deleting or omitting them.
- `tests/storage.test.mjs`, `tests/maintenance.test.mjs`: health isolation/failure handling and protected local recovery checks.
- `tests/api.test.mjs`: backend contract, persistence and authorization checks.
- `tests/sources.test.mjs`: v1→v2 migration, source ownership, payload rejection, transactions and live authorization rechecks.
- `tests/camera-preview.test.mjs`: stale delivery, denial/disconnect, late permission resolutions, cancellation and resource ownership.
- `tests/browser/`: real browser/API workflow tests with isolated storage.

## API contract

Payloads are JSON except successful logout (204) and sampled frame upload/read-back (`image/png`). Errors are `{ "error": { "code": "…", "message": "…" } }`. Private responses are not cacheable.

| Method | Path                         | Purpose                                                          |
| ------ | ---------------------------- | ---------------------------------------------------------------- |
| GET    | `/health/live`               | Loopback liveness without authentication                         |
| GET    | `/health/ready`              | Loopback readiness: schema/integrity and worker state            |
| GET    | `/api/session`               | Setup/authenticated state; CSRF token only for a valid session   |
| POST   | `/api/login`                 | Authenticate local account; issue opaque HttpOnly session cookie |
| POST   | `/api/logout`                | Revoke session; clear cookie; CSRF required                      |
| GET    | `/api/workspace`             | Organization, workspace, current account and scoped sites        |
| POST   | `/api/sites`                 | Register `{name, region}` as workspace admin; CSRF required      |
| GET    | `/api/audit`                 | Latest 100 events from the authenticated workspace               |
| GET    | `/api/sites/:siteId/health`  | Measured site pipeline state and explicit limitations            |
| GET    | `/api/sites/:siteId/sources` | Site-scoped source registrations; read-only                      |
| POST   | `/api/sites/:siteId/sources` | Register `{name, kind: "browser_camera"}` as workspace admin     |

Clients cannot submit tenant/workspace identifiers during registration. Site names are normalized for duplicate detection within the workspace. Query scoping and authorization are server responsibilities. The local installation currently selects one membership at sign-in; an organization/workspace switch API and fine-grained site permissions are **not** implemented.

### Source registry (schema v2)

- `GET /api/sites/:siteId/sources` → `{sources: [...]}`. Requires authenticated membership of the site's workspace; read-only, including session cleanup.
- `POST /api/sites/:siteId/sources` accepts exactly `{name, kind: "browser_camera"}` → `201 {source}`. Requires admin membership, exact Origin and session CSRF. Permission and site scope are rechecked after awaiting the body.
- Each source is `{id, siteId, name, kind, createdAt, createdBy}`; `createdBy` is the creator's current display name, not an email or user ID. Audit actor display names remain historical snapshots.
- Foreign and unknown sites produce the same 404. Duplicate names are NFKC-normalized, lowercased and whitespace-collapsed, unique within a site.
- A source registration and `source.registered` audit event are atomic. A registration event never asserts that camera frames were received.
- The v1→v2 migration adds constrained `sources` records within a transaction without replacing existing records. It applies on API restart; no migration was run against the user's installation during implementation. Downgrades are not supported.

### Browser-camera preview boundary

The preview is a local verification tool, not the persistent ingestion data plane:

```text
User's explicit scene authorization
 → authenticated source membership check
 → browser getUserMedia({audio:false, video:...})
 → membership recheck after the permission prompt resolves
 → local <video> with requestVideoFrameCallback measurements
 → stop / disconnect / scope change / hidden tab / sign-out
```

- Preview alone keeps pixels in the browser; no MediaRecorder, audio or device identifiers are uploaded. A separately authorized sampled-capture component can send small PNG derivatives to the local service. Starting preview is not consent to save.
- Native permission prompts cannot be programmatically cancelled. A generation token invalidates a cancelled request and any late-acquired tracks are stopped without display.
- Resource cleanup owns tracks, video srcObject, timers, callbacks and event listeners. Source/site navigation remounts the preview; it never starts automatically or resumes on reload.
- No frame within 2.5 seconds or a muted video track produces an explicit stale/visibility-interrupted overlay. Track ending releases resources. New frames can clear a stale warning; ended tracks require an explicit restart.
- Metrics describe browser callback delivery, not camera capture age, sensor health, detector FPS or latency. Browsers lacking frame callback support disclose unmeasured freshness rather than inventing values.
- Membership is revalidated every 15 seconds. Service failure stops the preview after the request fails/times out (up to another 15 seconds). Browser-local pixels are not a server-enforced protected media endpoint. Do not use this as a production authorization boundary for remote cameras.
- This does not prove hardware identity or physical location. Users can register the same physical camera under multiple descriptive labels. Browser camera permissions control the selected/default device.
- Tests use a synthetic Chromium device and simulated permission/disconnect boundaries. Manual physical-device/Windows privacy validation remains necessary.

### Bounded sampled ingestion (schema v3)

[Sampled capture design and operator guide](SAMPLED_CAPTURE.md) defines the API, limits, states, retention and failure semantics. Schema v3 adds capture/frame metadata without replacing source records. `app.listen()` awaits worker initialization, orphan cleanup and restart recovery. Open captures become interrupted on restart; sampling never resumes silently.

The authenticated API admits one frame upload per capture, rechecks live access/deadline after asynchronous work, and commits frame metadata with audit. A worker thread performs bounded filesystem I/O, PNG **header-only** validation and SHA-256; it is not an OS isolation boundary or a full PNG decoder. No camera decoding or inference is added to request handlers.

Filesystem and database operations are not one atomic transaction. Rejected commits clean staged frames; owned orphan files are recovered on startup. **Deletion removes files before its metadata/audit commit**: if that commit fails, the request returns an error, not success, and charged metadata remains until retry/expiry/repair. No certified power-loss durability or restoration guarantee exists.

Retention makes expired media unreadable before physical purge. Sweeps run while the API is up and on startup; cleanup failures remain charged and retry. Host disk, database/audit growth, secure erasure and backup lifecycle still need operational controls. Browser samples are resized derivatives with untrusted browser timestamps, not sensor-authenticated footage. Hash read-back proves byte consistency only.

### Storage health and offline maintenance (no schema change)

`GET /api/storage` requires live administrator membership before and after the worker probe. It returns only current-workspace payload counters/reservations and coarse shared-service warnings. Reads are non-cacheable, reject caller-selected scope, and do not trigger cleanup. A coalesced worker probe checks the owned directory and a 16 MiB free-space warning threshold, caching at most 5 seconds and disclosing a busy/unmeasured result after 2 seconds. It is not a write test, full media scan or availability guarantee. Sweep status is process-local, not persistent historical telemetry. The site-scoped `/api/sites/:siteId/health` route composes this storage projection for administrators with source lease, capture, analysis and incident counters; viewers receive an explicit administrator-only storage state. Health rechecks session/role/site after the asynchronous probe, rejects scope/path/query overrides and leaves session/audit rows untouched. Service and visibility are separate: storage warnings affect the former, while stale/revoked RTSP and unmeasured browser freshness affect the latter. Active analysis is not itself degradation.

The API, setup and offline backup CLI acquire `.suraksha-installation.lock` in the database directory before opening it. The lock is never auto-stolen; owner-token/file checks protect normal release. This covers cooperating updated CLIs only, not older services or embedded `createApp()` callers. Shared-directory installation locking also avoids two database filenames using the same media root concurrently through these CLIs.

Offline backup uses a read-only SQLite connection and built-in snapshot, bounded media copying and a SHA-256 manifest. Restore validates the exact schema, database and media, stages a new installation, invalidates sessions and records an explicitly unauthenticated offline restore audit. It refuses an existing destination. New-directory publication is Windows-only to preserve no-overwrite behavior even when a destination races the final check. Unindexed live-recording files discovered after an interrupted publication are preserved beside a bounded `.orphan.json` hash/timestamp sidecar and are included in maintenance verification/restore; they remain unresolved evidence requiring operator disposition. No application-encrypted backup, signed authenticity, online restore API or automated active-database switch exists.

[The recovery runbook](RECOVERY.md) covers supported limits, all-workspace scope, plaintext sensitivity, offline confirmation, unknown/stale locks, retention of external copies and deliberate recovery drills. Tests use isolated fixtures; development did not read or back up the user's installation.

### Existing-system event bridge (schema v4)

[The integration contract](INTEGRATIONS.md) defines site-scoped feed credentials and external reports. Schema v4 adds constrained integration/report records transactionally and preserves earlier account/media data. Only token hashes are stored; issuance reveals a secret once. Issuer membership and site/source scope are enforced again after asynchronous intake. Input remains an unverified external report after review.

The exact machine POST route is the sole Origin/CSRF exception. It requires a route-bound Bearer token and rejects Cookie, Origin and browser fetch metadata; no CORS/preflight is offered. Loopback Host validation remains active. Other browser mutations retain their original Origin/session/CSRF rules. Admission, retries and retained metadata are bounded; rejected reports cannot mutate camera artifacts.

Reports retain a stable external reference, untrusted upstream clock, separate service receipt and local human disposition. Identical retries are idempotent; changed same-reference content conflicts. Audit never copies report summaries, review notes or tokens. Intake actor is explicitly the external feed; its issuer FK is not proof that a person authenticated, observed or authored the report.

Restore into a new installation preserves reports/review records but revokes all restored feed credentials and browser sessions. Exact current-schema maintenance is required; older bundles are not silently upgraded. This integration is an adapter-facing local software seam, not an ONVIF/RTSP/VMS client, remote deployment or actuator command system.

## Security posture and limits

Implemented local controls:

- Explicit setup, no default password and no remote provisioning endpoint.
- Salted scrypt password hashes; random expiring sessions with hashed cookie tokens in storage.
- HttpOnly, SameSite=Strict session cookie; Origin checks and CSRF token for mutations.
- Database constraints, membership checks, role checks, parameterized SQL, bounded bodies and server errors without stack traces.
- Site and audit changes committed together; audit update/delete blocked by database triggers.
- Fixed loopback bind, no broad CORS, no external fonts or telemetry in the active frontend.

These controls do **not** establish full enterprise security:

- A local host/database administrator can change files and remove triggers. Audit is not independently tamper-proof or cryptographically anchored.
- SQLite/media/backups are not encrypted by this application. Local offline recovery tests do not replace protected backup storage, key management, operational retention and installation-specific restoration drills.
- Filesystem permissions on Windows-mounted WSL paths may not match Linux modes. Use a native protected filesystem for real deployments.
- Loopback HTTP is restricted to the local workstation, including the owned desktop host. Remote users require a reviewed deployment with TLS, Secure cookies, trusted proxy rules, exact Origin configuration, MFA/SSO and managed secrets.
- No account recovery, invitation lifecycle, SSO, MFA, fine-grained site roles, automated access reviews or production member administration.
- No high availability, automated/off-host backup operations, production disaster-recovery guarantee, intrusion detection or commissioned monitoring.
- Vite development asset serving is restricted to frontend source/dependencies and `index.html`; private server/storage/session-export paths are denied, including raw/direct-filesystem access checked with synthetic markers. Private/media trees are excluded from the watcher to avoid unnecessary Windows handles. Restart existing frontend processes to apply it. Vite is still not a production host. The desktop's compiled-asset host has a restrictive CSP; reviewed remote hosting/TLS, deployment signing and supply-chain checks remain release work.
- Node's built-in SQLite API is used to avoid a native third-party driver in this increment; it emits an experimental warning in this runtime. Reassess support and migration requirements before commercial release.

## Implemented Windows desktop

`desktop/main.cjs` owns a sandboxed/context-isolated Electron window, a compiled-asset frontend host and an independently owned backend on ephemeral loopback ports. `desktop/preload.cjs` exposes only validated installation-info and local-setup capabilities; no arbitrary filesystem, shell, navigation or upstream HTTP IPC. Main-frame/owner/origin checks precede setup, and existing accounts cannot be overwritten. Explicit native new/existing selection and installation locking prevent silent adoption of the checkout database. Native decoder selection saves a path, not credentials, and requires restart.

`desktop/frontend.mjs` allowlists compiled assets, validates Host/path/file identity, denies symlink/junction traversal, applies restrictive CSP and proxies only to its owned backend with bounded requests. External renderer requests/windows/navigation/downloads are denied. Permission defaults remain deny; browser-local video alone can receive explicit native approval. Normal shutdown waits for backend workers/decoders before releasing its owned lock. Forced termination is not a graceful recovery mechanism.

`scripts/build-desktop.mjs` publishes an owned unsigned portable folder containing Electron/runtime notices, desktop modules, direct server modules and compiled frontend. It excludes user data, private notes, demo, tests, local runtimes and external FFmpeg. Embedded Node supplies SQLite, so an operator does not need a Node installation or development server. See [desktop operation and verification](DESKTOP.md).

## Implemented network preview data plane (schema v5)

`server/streams.mjs` stores purpose-scoped network registrations in `network_sources`, validates private IPv4/loopback RTSP input and creates explicit session-owned leases. Credentials, live images and decoder state remain process-local. `server/rtsp-decoder.mjs` launches an independently approved external FFmpeg process without a shell: RTSP/TCP, restricted protocols, no audio/subtitle/data output, single decoder/encoder/filter threads, output target 3 FPS within 640×360 and bounded latest-JPEG buffering. Decoding does not run in an HTTP handler.

Four active leases are shared across the process; a source cannot acquire another simultaneous lease. Authority is rechecked after asynchronous admission and during delivery/renewal. Stale frames are denied, stopped/retrying buffers cleared, retries bounded, and normal shutdown awaits owned child termination. This is process isolation, **not an OS sandbox, hard host memory/CPU quota or outbound-address firewall**; a trusted source/runtime and network allowlisting are required. Private registration address checks do not prove capture-time freshness or confine a compromised server's redirects. Per-lease credentials can appear in privileged local process-argument inspection.

`src/features/CameraWall.jsx` offers 1/4/9 tiles, paging and a viewport-fitting focused wall. Four is decoder capacity, not nine. It fetches one frame at a time per tile, revokes blob URLs, hides failed/stale pixels and stops/ceases renewal of its owned leases on navigation/hiding/sign-out/layout/page changes. Viewer reads do not extend another session's lease. Command lists both source types, and schema-v11 normalized analysis/live records preserve RTSP-derived source, decoder receipt, evidence-reference and recording-retention provenance without implying sensor time or camera identity. The separate bounded live route analyzes PNG samples continuously and records original source-video segments; it is not full-rate VMS inference or identity matching.

Schema v5 is additive through v4; v6 adds analysis, v7 adds the network source/provenance identity bridge and v8 adds normalized observation/event/evidence records plus incident reads. Backup/restore preserves network configuration and completed RTSP sample provenance/media, not camera credentials or active authority; no source/sampler resumes on startup. Actual synthetic RTSP tests exercise four live decoders, stale delivery, child shutdown and separately authorized PNG sampling into analysis. Browser and packaged-executable tests exercise the wall through real asset/API hosts. See [the camera-wall contract and limits](CAMERA_WALL.md), [domain model](DOMAIN_MODEL.md) and [prototype contract](PROTOTYPE.md).

## Implemented bounded sample-analysis seam (schema v6)

`server/analyses.mjs` admits one separately authorized closed-capture job, snapshots its immutable manifest/configuration, reads hash-verified PNGs through the capture worker and rechecks live authority/retention before commit. `server/analysis-worker.mjs` owns an off-request-thread worker and one approved external FFmpeg child: PNG/pipe-only input, structural/CRC/hash validation, bounded grayscale output, 20-second default deadline, no queue/retry and confirmed normal shutdown. This is resource/process separation, not an OS sandbox or hard host CPU/memory quota.

`server/visual-change.mjs` deterministically compares 160×90 grayscale samples within an image rectangle. Gap/global-change suppression and two adjacent qualifying comparisons form episodes with exact supporting IDs. Actual worker timings are recorded, not inferred FPS. Results/derived leads/audit commit atomically; expected review revisions prevent lost updates. Scope/expiry/revocation/deletion invalidates unfinished results. Restart/restore interrupts processing rather than resuming it.

`src/features/Prototype.jsx` provides Analysis/Situations/Investigate/Evidence, while Command provides the scoped incident queue and why-this-incident inspector. The dedicated `Incidents` route preserves the selected incident in the hash, opens its exact run, inspects supporting derivatives and records revision-protected human handling. Its comparison list contains only qualifying event observations; full analysis retains below-threshold/gap/global-change outcomes. Polls are serial, stop on unmount and pause reads while hidden. Supporting PNG blobs are revoked on removal; expired/deleted media is not replaced by metadata. Provenance JSON is references-only. Runs/reviews preserve their own metadata until deliberate deletion; capture retention remains independent. Schema-v7 situations without normalized events remain explicit legacy records pointing at their original analysis. See [the contract/runbook](PROTOTYPE.md), [workstation contract](WORKSTATION.md) and [readiness evidence](PROTOTYPE_READINESS.md).

## Planned continuous intelligence data plane — not implemented

The bounded browser sampler/storage worker and foreground network-preview adapter are initial ingestion seams, not the always-on intelligence pipeline below. The UI/control plane must never own camera decoding or inference work in the request path.

```text
Authorized source
 → authenticated local ingestion worker
 → timestamps + freshness + quality + bounded recording buffer
 → versioned detector
 → per-camera tracker (temporary IDs, quality, expiry)
 → calibrated zone / line / dwell events
 → site-scoped observation store + provenance
 → situation correlation + policy decision trace
 → human review / evidence / investigation
```

Every observation needs site/camera identity, source and ingestion timestamps, model/rule version, quality state and provenance. Queue age, dropped samples and visibility gaps must survive to the UI. Frame loss must never be converted to “nothing happened.” Raw video should remain customer-local by default.

Cross-camera continuity is a reversible hypothesis, not a person's identity. Gesture/action classification must describe observable movements and uncertainty, not intent. No arbitrary stranger identification, social-media matching or private address/phone enrichment. Identity galleries, if later built, require explicit purpose, authorization, bounded retention and separate governance.

## Engineering gates

1. **Control plane:** persisted records, invalid-input handling, scoped reads/writes, traceable mutations and tested recovery states. This increment establishes part of this gate.
2. **Single authorized source:** actual frames, measured frame age, disconnect/reconnect tests, bounded storage and no invented telemetry.
3. **Detection/tracking:** license and weight review, consented evaluation clips, CPU throughput/latency baseline, ID-switch and occlusion evaluation. No universal camera-capacity claims.
4. **Situations and evidence:** deterministic event provenance, why-alert/why-not-alert, correlation correctness, export completeness and operator decisions.
5. **Commercial commissioning:** security review, identity lifecycle, release/versioning, rollback, backup/restore, endurance/load tests, operator usability, legal/privacy review and written pilot acceptance.

Product and research tracks remain separate. Learning is curated feedback → offline evaluation → regression gates → approval → controlled deployment, never silent retraining from an operator click.

## Interface standard

- Cinematic operator desk with source rail, labelled scene/sample stage, incoming report queue and explicit human assessment; precise dark materials without fabricated tracking/geography or agency/classification claims.
- Quiet navigation and consistent spacing; no decorative telemetry or equal-weight KPI-card wall.
- Clear distinction between persisted configuration, measured observations and unavailable capability.
- Systematic component composition, meaningful empty states, form validation, server-error states and session recovery.
- Keyboard navigation, visible focus, native focus-trapped dialogs and reduced-motion support.
- Local Inter and IBM Plex Mono fonts (Fontsource packages, OFL license files); no runtime font CDN dependency.
- Site and workspace names are rendered as text, not HTML.
- Brand quality depends on reliable workflows and evidence, not on pretending the system has already operated for ten years.
