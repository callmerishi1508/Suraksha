# SURAKSHA

**Physical-world intelligence, grounded in evidence.**

SURAKSHA is being developed as a **customer-controlled operational intelligence and investigation layer for authorized physical-world control rooms**. It integrates with existing camera/VMS, traffic, access-control and operational infrastructure rather than initially replacing it. The running build now includes an actual **Windows desktop executable**, a bounded **live RTSP camera wall**, a cinematic operator Command workspace and real local external-report intake—not a commissioned government, surveillance or safety system.

Read [the product definition and control-room direction](docs/PRODUCT.md). The experience is an operational instrument, not a brochure; its appearance does not imply live detection, agency approval or production readiness.

## What works now

- Portable Windows desktop with embedded runtime, explicit new/existing installation selection, native setup, sandboxed renderer and owned local services.
- Authorized private-IPv4 RTSP/TCP wall: real external FFmpeg decoding, 1/4/9 layouts, focused viewing, four concurrent decoder leases, reduced-rate fresh JPEGs and foreground cleanup. No live recording or inference.
- Local administrator provisioning and password authentication.
- Operator Command desk with actual source context, labelled saved samples, externally reported conditions, provenance and human disposition.
- Site-scoped, purpose-limited event-feed credentials; local machine intake, idempotent upstream IDs, revoke controls and persistent acknowledge/dismiss review. No automatic identity matching, dispatch or enforcement.
- Site-scoped browser-camera source registration and an explicit, browser-local preview workflow.
- Server-stored sessions, logout, mutation CSRF protection and server-side workspace/role checks.
- Workspace-scoped site registration with validation and duplicate rejection.
- Site-scoped browser-camera source registration, duplicate rejection and actual registration audit events.
- Explicitly authorized local camera preview with measured browser frame delivery, stale-frame warnings and automatic resource cleanup. Preview alone saves nothing.
- Separately authorized **bounded PNG sampling**: local worker storage, timestamps, integrity-checked read-back, capture history, deletion and 24-hour expiry. No audio, continuous video recording or inference.
- **End-to-end zone-change prototype**: browser or separately authorized RTSP-derived PNG captures, CPU comparisons, explainable situations, supporting-frame timeline, human review revisions, actual worker timings and metadata provenance. Generated positive/negative/ambiguity controls and a real synthetic RTSP feed use the real APIs/decoders.
- Administrator storage-health view with real workspace payload accounting, reserved bytes, cleanup status and coarse host-space warnings.
- Offline Windows CLI backup verification and non-overwriting restore into a new directory; restored sessions are revoked. Plaintext local bundles, not cloud backup or signed evidence.
- Durable SQLite storage: records survive browser refresh and API restart.
- Actual audit events committed with site changes; latest-event review and browser JSON download. Browser-style audit downloads remain blocked in desktop; incident metadata uses a separate native picker.
- Administrator-only native **incident provenance JSON** export with live session/CSRF/scope/revision
  checks, safe new-file selection, persisted human review and audited byte hash. Metadata/references
  only; no media backup or certified chain of custody.
- Read-only offline release verifier and measured runtime/build-lock component inventory. Staging
  is verified before replacing an owned portable artifact; publisher signing remains a release gate.
- Responsive workspace UI with keyboard focus, native modal dialogs, loading/error states and local fonts.
- Persistent measured site-status strip, `Ctrl/Cmd+K` scoped workspace command palette, and adapter
  connection-kit handoff for non-secret report endpoint/body setup.
- Honest disconnected views: no fabricated camera feeds, incident counts, CV scores or subscription usage.

The former synthetic command-center design is preserved under `src/demo/` and is **not imported by the running app**.

## Requirements

- Desktop: **Windows x64** and the complete portable folder; no installed Node/npm or dev server needed. RTSP and sample analysis additionally need a separately approved local FFmpeg runtime.
- Browser/development/build/maintenance CLI: Node.js **24.x** and npm.
- A local, customer-controlled workstation. Do not expose these servers to the Internet.
- Browser tests additionally need Playwright Chromium and its OS libraries.

The SQLite API is supplied by Node and may print an experimental warning. No database daemon or mandatory cloud account is required.

## Launch the Windows software

Double-click **`C:\Suraksha\release\Suraksha-win32-x64\Suraksha.exe`**. Keep every adjacent runtime file in that folder. This is an unsigned portable application, not a signed installer or deployment certification.

Choose **Create NEW** for an empty installation, or **Open existing** only after stopping that installation's API and protecting a complete filesystem copy. Existing accounts are not automatically adopted, reset or overwritten. New administrators are provisioned inside the desktop; the app owns separate ephemeral loopback services and opens **Camera wall** after sign-in.

Use **Site registry** to register/select a site. Use **Installation → Select approved decoder…** to select a local `ffmpeg.exe`, then restart deliberately. Register approved private-network RTSP sources in **Camera wall**, and explicitly authorize each connection. Registration alone never connects. **Fullscreen wall** fits four available previews into the focused viewport; nine tiles do not increase the four-decoder limit. In a current schema-11 source build, an owned live lease also exposes explicitly authorized bounded semantic tracking, original source-video packet-copy recording, site-scoped recording retention and software virtual follow; the historical packaged artifact is not a live-tracking acceptance receipt.

Read [desktop launch, installation and licensing details](docs/DESKTOP.md), [camera-wall limits and commissioning](docs/CAMERA_WALL.md) and the [live tracking contract](docs/LIVE_TRACKING.md). Your existing development services/database have not been restarted or opened by these development checks.

Verify the portable artifact from the Windows Node 24 checkout using
`npm run verify:release -- --directory "C:\Suraksha\release\Suraksha-win32-x64"`.
Before rebuilding that artifact, run `npm run release:preflight` from the Windows Node 24 checkout;
it verifies the project lockfile, actual Electron runtime report and schema boundary before the
build starts.
See [market and investor readiness](docs/MARKET_READINESS.md) for the distinction between a verified
demo, operational pilot, production sales and a complete funding package.

## Browser / development run

For a genuinely new browser installation, from the project folder:

```sh
npm ci
npm run setup
```

Setup asks for your organization, administrator email and a password of at least 12 characters (entered without echo). It provisions one workspace and no sample sites. Keep credentials private; do not put passwords into source files, command-line arguments or documentation. Setup refuses to overwrite an existing installation.

Start the service and frontend in two terminals:

```sh
# Terminal 1
npm run dev:api

# Terminal 2
npm run dev
```

Open **http://127.0.0.1:5173** and sign in. Register a site, refresh the browser, then open **Administration → Audit history**. Selecting a site opens a Command surface that distinguishes configuration from persistent monitoring. Open **Cameras** to register and verify a browser-local camera; an always-on ingestion gateway is not implemented.

If the API is stopped, the UI shows a connection failure rather than sample data. If the session expires, sign in again. Changing between `localhost` and `127.0.0.1` changes the browser origin; use one consistently.

### Use a local camera

1. Select a site, then open **Cameras**.
2. As an administrator, choose **Register source**, enter a label, and save. This does not open the camera.
3. Select the source, confirm that you are authorized to use the camera and view the scene, then click **Start local preview**.
4. Allow the browser's camera permission. A built-in camera, USB camera, or a phone already exposed to Windows as a webcam can be used. Network RTSP sources use the separate **Camera wall** adapter; this browser-local workflow does not open them.
5. Inspect delivered-frame count, callback rate, frame dimensions and time since the latest browser frame. These are not capture latency, inference FPS or security conclusions.
6. **Stop preview** releases the camera. Changing source/site, leaving Cameras, hiding the tab, signing out, disconnecting the device or losing periodic workspace authorization also stops it.

Use `http://127.0.0.1:5173` on the workstation. Ordinary HTTP LAN addresses are not secure contexts for browser camera access; do not expose the dev server as a phone-stream workaround. Denied access may require changing browser permissions and Windows **Privacy & security → Camera** settings. A busy/missing camera produces an explicit error rather than sample video.

Preview alone stays in the current browser. No frames are saved unless an administrator separately authorizes and starts **sampled capture**. Sampling sends small PNG derivatives to the local API; audio and device IDs are never sent. The registered source label does not authenticate camera hardware or establish its physical location. Preview state is not centrally persisted, is not evidence, and does not imply continuous site monitoring. The browser's native permission prompt cannot be forcibly closed by the app; cancellation invalidates pending requests and stops any camera stream returned later.

### Save and review a bounded sample

From a running preview, separately authorize **Local sampled capture**, then select **Begin sampled capture**. It accepts at most 30 frames / 30 seconds / 12 MiB; each PNG is limited to 512 KiB. No automatic recording starts when a site or source is registered. Open **Captures** to read back saved frames and provenance, or delete them with confirmation. Payload expires 24 hours after capture start; the API must be running for disk cleanup. Browser timestamps and source labels do not prove sensor timing, physical identity or location.

See [sampled capture limits, API, storage and failure behavior](docs/SAMPLED_CAPTURE.md). This is not continuous video, verified evidence, or CV analysis.

### Analyze saved samples and demonstrate the prototype

Select approved local FFmpeg, then close an authorized browser or network sample capture with at least three samples. For RTSP, start the authorized wall lease, choose **Save network samples**, separately record the purpose and stop it when enough samples arrive. Open **Analysis lab → Analyze saved capture**, enter purpose/image rectangle and separately authorize processing. Inspect comparisons/supporting frames, review a situation, reload to verify persistence and view metadata provenance in **Evidence**. **Command → Open full incident review** opens the selected lead in **Incidents**, preserving its selection on reload, linking qualifying comparisons to supporting frames and protecting concurrent human drafts. **System** separates measured service condition from source visibility and shows explicit unmeasured/degraded states.

`npm run demo:prototype -- --help` explains how to create a new generated-pattern installation with your own credentials. Existing destinations are refused; positive/static/global-change controls use real APIs. See [the prototype runbook](docs/PROTOTYPE.md) and [readiness assessment](docs/PROTOTYPE_READINESS.md). This is pixel change, not person/object detection or intrusion/intent classification.

### Command and existing-system reports

Select a site → **Command**, or bookmark `http://127.0.0.1:5173/#command`. Source registrations, measured network leases, normalized incident counts, active feed credentials and report counts are actual records, not monitored-camera or suspicious-person statistics. Incoming reports are explicitly external/unverified. Acknowledgement is handling, not proof; neither acknowledgement nor dismissal changes another system or dispatches a response. See the [north-star workflow](docs/NORTH_STAR.md), [workstation contract](docs/WORKSTATION.md), [domain model](docs/DOMAIN_MODEL.md) and [security boundary](docs/SECURITY.md).

Open **Integrations** to authorize a local adapter feed and obtain a one-time credential. The included `npm run feed:publish -- --help` helper publishes a bounded JSON report from standard input using protected environment secret injection. It does not connect to RTSP/ONVIF cameras or a vendor platform automatically. See [the event-bridge contract and commissioning checklist](docs/INTEGRATIONS.md).

### Apply the schema and interface updates

Existing installations need an **API restart**. Stop it with Ctrl+C and protect a stopped-service filesystem copy of `server/data/` (including any SQLite sidecars and saved media) before the first upgrade. Then run `npm run dev:api` again. Transactional migrations advance v1/v2/v3/v4/v5/v6/v7/v8/v9/v10 to **schema v11**, preserving accounts, sites, sources, captures, sessions, audit history and analysis records. v7 adds RTSP source identity/provenance; v8 adds normalized observation/event/evidence references and scoped incident reads; v9 adds persisted semantic detections, temporary tracks, semantic events and semantic evidence references; v10 adds bounded live runs, original source-video segment metadata and live review situations; v11 adds site/run retention snapshots and live-segment lifecycle metadata. Neither migration reconnects sources. Do not rerun setup or delete the database. Downgrade is unsupported; development tests used temporary databases, not your installation.

The current maintenance tools require exact **schema v11** and do not export/restore older schemas. Protect the filesystem copy before upgrading, then create a current-version offline backup after migration. Do not edit old manifests/schema numbers to force restore. Restart the frontend too so the updated console and restricted asset-serving configuration are loaded.

### Storage health and offline recovery

Open **Administration → Storage & recovery** as an administrator. The view shows actual workspace payload accounting and storage/cleanup warnings, not central camera health or a full disk inventory. Failed checks hide stale values. The current update advances to **schema v11**; restart the API deliberately without rerunning setup. **Restart the frontend too** to apply restricted Vite asset serving: private database/media/server/local-storage paths are explicitly denied. Older running frontend processes retain their previous configuration.

Offline maintenance is available through `npm run backup -- --help` and `npm run restore -- --help`. Backups cover the **entire installation** and contain sensitive, unencrypted data. Backup requires stopping the service and explicit confirmation; restore only creates a new directory and never switches the active installation automatically. The API/setup/backup CLIs refuse a shared installation lock rather than taking over another process. Older running services and external SQLite writers are not covered by that lock.

Follow the [storage health and protected recovery drill](docs/RECOVERY.md), including protected destinations, checksum limitations, stale-lock handling and separate backup retention. No actual user backup or restore is performed by development tests.

### Windows / PowerShell startup and native-binding recovery

`C:\Suraksha` and `/mnt/c/Suraksha` are the **same folder**. npm installs platform-specific native packages; installing in WSL can remove the Windows Rolldown binding, and installing in Windows can remove the Linux binding. Node 24.x itself is not the cause of that error.

If you run the app in Windows, repair dependencies **from PowerShell**, not WSL:

```powershell
cd C:\Suraksha
npm install --include=optional --bin-links=false
npm run dev
```

Keep the API running in a separate PowerShell terminal with `npm run dev:api`. Open **http://127.0.0.1:5173** for the interface. A `NOT_FOUND` JSON response at **http://127.0.0.1:3001/** is expected: that is the API server and `/` is not an API endpoint.

Do not rerun setup if it already succeeded. Do not delete `package-lock.json` or the database to fix a native-binding error. The project lockfile includes both platforms; the repair installs the matching optional package without changing account data.

For this shared checkout, use Windows npm for dependency installation, builds and app launch when handing back to a PowerShell user. Do not run a WSL install afterward and inadvertently switch dependencies back. For regular development on both operating systems, use separate checkouts with separate `node_modules` directories.

### WSL-only dependency note

For an intentionally WSL-run checkout, install and run from WSL. This session encountered DrvFS `chmod` restrictions; the local workaround was:

```sh
npm ci --bin-links=false
```

Scripts invoke Node entry points directly, so they do not depend on npm-generated binary symlinks. Do not use `--force` to bypass peer dependency checks. Linux/Windows dependency installs in the same folder may need reinstalling when switching OSes.

## Storage and configuration

Default database: `server/data/suraksha.sqlite`, with SQLite WAL/SHM sidecars. These files are ignored by Git. They contain account hashes, sessions, workspace records and audit records; protect them as sensitive data. They are **not application-encrypted**. Do not delete them as a troubleshooting shortcut.

Sampled media is stored in `sampled-frames/` beside the database, normally `server/data/sampled-frames/`. Protect it as sensitive imagery; it is not application-encrypted or publicly served. Capture metadata, hashes, account IDs and audit/tombstone records also remain sensitive. The 128 MiB/workspace and 256 MiB/global budgets cover retained PNG payload, **not** total disk use, database history or backups. Expired payload is unavailable immediately; disk removal runs while the service is up and on restart. Deletion is not secure erasure and cannot retract external copies.

Supported service configuration:

- `SURAKSHA_DATABASE_PATH`: alternate database file; use the same value for setup and API.
- `SURAKSHA_ALLOWED_ORIGINS`: exact comma-separated browser origins. Defaults cover local development (5173), preview (4173), and API (3001) addresses; no wildcard.
- `SURAKSHA_FFMPEG_PATH`: absolute independently approved FFmpeg executable for network preview and saved-PNG analysis; unset means decoding/analysis is unavailable. Desktop uses its explicitly selected path instead of ambient service configuration.
- `SURAKSHA_TLS=1`: Secure cookies only for a deliberately configured TLS-terminating local proxy. It does not add TLS or change the loopback bind.

For automation, setup also accepts `SURAKSHA_ORGANIZATION`, `SURAKSHA_ADMIN_EMAIL`, `SURAKSHA_ADMIN_PASSWORD`, `SURAKSHA_ADMIN_NAME` and `SURAKSHA_WORKSPACE`. Supply secret values through an appropriate secret-injection mechanism, not committed `.env` files. There is no default password.

**Production deployment is not included.** Local offline backup/restore tooling and a drill runbook exist; scheduled protected backups, operator recovery drills, encryption/key management, SSO/MFA, account recovery, reviewed remote hosting, TLS, release signing and security review remain required. Filesystem modes on `/mnt/c` do not guarantee Linux-style isolation.

## Checks

```sh
npm run format:check
npm run lint
npm test
npm run build
# Combined static/backend/build gate:
npm run check

# Browser installation and readiness (within .local/browsers):
npm run test:browser:install
npm run test:browser
```

The installer uses the same `PLAYWRIGHT_BROWSERS_PATH` and
`SURAKSHA_TEST_BROWSER_EXECUTABLE` configuration as Playwright. It verifies the
resolved executable path exists and launches before reporting success; a stale
cross-platform cache is force-repaired instead of being accepted from its
installation marker. Its JSON receipt keeps installer status, installed path,
launchability, test status and skips separate.

Browser tests start their own API on **3101** and Vite on **5174**, leaving the normal application ports untouched. Set `SURAKSHA_TEST_PREVIEW=1` to test built assets on **4174** after `npm run build`. Test-only `SURAKSHA_DEV_API_PORT` points the Vite proxy at the isolated API; normal dev defaults stay 3001/5173. Tests provision a temporary database under `.local/` with random credentials and clean up their own API process before removing SQLite files on Windows. Browser traces are disabled to avoid recording login payloads. Screenshots are under `test-results/`.

Camera browser tests use Chromium's **synthetic test device**; they must never open the workstation's physical camera. Permission denial, interruptions and disconnects are simulated at the browser boundary. Hardware behavior still needs manual validation. On Windows, an installed compatible Edge can be selected without installing another browser:

```powershell
$env:SURAKSHA_TEST_BROWSER_EXECUTABLE = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
npm run test:browser
```

This remains a JavaScript project; there is no TypeScript typecheck. ESLint is pinned to the version supported by the current React lint plugin; review the lint-tool support lifecycle before release.

### WSL browser verification

This Windows-mounted folder rejects directory timestamp updates (`EPERM`), which Playwright needs for its installer lock. The installer now fails promptly with a useful message on that filesystem. This workstation also lacks several Chromium shared libraries. No system packages or mount settings were changed.

For verification here, the official Playwright-pinned Chrome Headless Shell 153.0.8010.12 was downloaded into `.local/manual-browser/`. Ubuntu's `libnspr4`, `libnss3`, and `libasound2t64` packages were downloaded and extracted under `.local/browser-libs/`, not installed globally. With those local verification resources present:

```sh
SURAKSHA_TEST_BROWSER_EXECUTABLE="$PWD/.local/manual-browser/chrome-headless-shell-linux64/chrome-headless-shell" \
LD_LIBRARY_PATH="$PWD/.local/browser-libs/usr/lib/x86_64-linux-gnu" \
npm run test:browser
```

These are ignored, machine-specific verification resources, not application dependencies or production assets. On a normal development filesystem, use the standard installer and install the documented Playwright OS prerequisites through your environment's normal provisioning process. `PLAYWRIGHT_BROWSERS_PATH` and `SURAKSHA_TEST_BROWSER_EXECUTABLE` select the same browser configuration used by readiness checks and Playwright launches; an exit-0 installer command without a launchable configured executable is not browser readiness.

## Verification snapshot

Checked using **Windows Node 24.16.0** on 2026-10-05 (commands launched from the shared WSL checkout):

- `npm run check`: passed formatting, ESLint, **287 backend/unit tests**, and the Vite production build. Formatting/lint were also checked after final UI/test/documentation adjustments.
- `npm run build:desktop`: rebuilt the actual unsigned portable executable and schema-versioned hash manifest. `npm run test:desktop`: **17 passed**, including actual unpacked/packaged launches, new/existing accounts, sandbox/IPC/assets/permissions, lock/port teardown, four real synthetic RTSP feeds, actual PNG analysis/human review and the native selected-incident export/audit/no-overwrite workflow. Desktop unit tests also occur in the **287-test** gate; these counts are not additive.
- Offline `npm run verify:release`: **129 files / 386,046,575 bytes verified**, with actual embedded runtime versions and 306 build-lock declarations in the hashed component inventory. See [the candidate receipt](docs/RELEASE_CANDIDATE.md).
- Edge with `SURAKSHA_TEST_RTSP_FIXTURE=1`: **25 passed against dev** (3101/5174) and **25 passed against compiled assets** (`SURAKSHA_TEST_PREVIEW=1`, 3101/4174). Includes real synthetic RTSP publishers, separate network PNG sampling, generated PNGs through actual analysis, selected-incident reload/conflicts/deletion and diagnostics outage recovery.
- Browser coverage: sign-in, site registration, reload/read-back, source registration, duplicate rejection, synthetic browser camera frames, explicit permission denial, stale delivery, disconnect cleanup, hidden-tab cleanup, source/site/navigation cleanup, session revocation, audit display/export, mobile overflow and API-outage recovery.
- Browser tests use a synthetic camera device and do not open a physical workstation camera. Manual hardware permission testing remains separate.
- Backend coverage includes v1/v2/v3/v4/v5→v6→v7→v8 migration, database/media reopen persistence, source/capture scope isolation, atomic audit rollback, workspace isolation, live permission changes, CSRF/Origin/Host restrictions, expiry/revocation, throttling, input/body limits, normalized incident/evidence reads, measured site health and hidden setup password entry.
- Prototype coverage: actual decode and measured positive/static/global-change controls, outside-zone/subthreshold/gap suppression, malformed/truncated/trailing/corrupt PNG denial, immutable provenance, retained/active bounds, cancellation/watchdog, audit rollback, review conflicts, deleted-image removal, restart interruption and analysis/review backup preservation. The new-installation demo generator is exercised end to end. See [actual measurements and readiness](docs/PROTOTYPE_READINESS.md).
- Capture coverage adds PNG bounds, ordered/idempotent upload, concurrent reservations, worker failure/backpressure, corrupt/missing media, real deletion/expiry cleanup, restart/orphan recovery, late sampling cancellation, persistent browser read-back and confirmed deletion.
- Recovery coverage adds real offline round-trip, credential login after restore, preserved expiry/source/report data, revoked restored sessions and feed credentials, unchanged original DB/WAL/SHM, strict manifest/media/schema checks, no-overwrite races, symlink/hard-link rejection, lock ownership and startup/shutdown failure handling.
- Storage coverage checks workspace isolation, live-role rechecks, reserved bytes, cleanup failures, probe caching/timeouts, failure-state UI and mobile overflow.
- Incident/diagnostics coverage checks qualifying observation links, immutable manifest/hash references after expiry/deletion/restart, explicit legacy v7 situation preservation, viewer/foreign scope, asynchronous role/session/site races, low-space/worker warnings and revoked/stale source visibility. Browser and packaged workflows inspect the exact incident selected from Command; desktop/mobile screenshots were reviewed.
- Native export checks include metadata-only contents, audit SHA-256, revoked/viewer/foreign/changed
  authority and reviews, canceled/concurrent pickers, existing-file/link/device/installation protection,
  failed-audit output cleanup and the actual packaged UI. Release verification denies tampered,
  missing/unlisted files, traversal, alternate streams, case collisions, links and misleading totals.
- Automatic HTTP allocation is bounded and excludes Fetch/Chromium restricted ports. One combined backend/browser run had two synthetic RTSP fixture failures; isolated backend verification passed those paths. Run decoder-heavy release gates sequentially on this workstation. A separate randomized `bad port` failure exposed an OS-allocation edge case; API/desktop automatic loopback allocation now retries safely with focused regression coverage.
- Bridge/Command coverage includes one-time hash-only credentials, issuer role/revocation races, strict machine-only headers, browser CSRF isolation, report dedupe/conflicts, rate/retained caps, atomic audit, stale human-review conflict protection, persistent UI disposition/revocation, labelled saved-scene context and outage recovery.
- Synthetic private-marker tests reproduced broad dev-file exposure, then verified the restricted asset-serving fix across ordinary, case-varied, raw/import and direct-filesystem URLs. No actual private database, footage or notes were read.
- Early Edge runs intermittently ended the synthetic camera track during startup. Browser test launches now use software rendering (`--disable-gpu`) to remove workstation GPU/driver dependence. This affects only automated browser launches; no user browser/system settings were changed.
- Actual packaged-desktop four-camera focused-wall screenshot, browser desktop/mobile Command, access/registry, synthetic sample review and storage-health screenshots were inspected. All four decoded images fit the focused viewport. This is not yet a full accessibility or operator endurance audit.
- RTSP coverage includes no connect-on-registration, no persisted credentials, scope/owner/role/lease checks, partial-body reauthorization, concurrent capacity, audit rollback, changed-purpose denial, late/retry frame rejection, interrupted live delivery and decoder termination. Recovery preserves network configuration but never active leases/credentials.
- Runtime library/font license metadata was checked; `public/NOTICE.txt` and full notices are emitted into `dist/` without relying on DrvFS metadata-copy operations.
- No TypeScript typecheck, semantic-model/real-footage accuracy evaluation, production penetration test or deployment certification has been run. Controlled pixel-change regression tests are not domain accuracy or pilot outcomes.

Windows startup recovery was also verified on Node 24.16.0: the missing Windows Rolldown binding was reproduced, then restored using Windows npm with `install --include=optional --bin-links=false`. At that earlier repair, the lockfile remained unchanged and all then-existing 50 backend/unit tests plus the production build passed. The present desktop increment deliberately adds pinned Electron and has the newer verification counts above. Windows `npm run dev` started successfully, and `/`, `/src/main.jsx`, and the proxied `/api/session` returned HTTP 200. The temporary verification frontend was stopped; the existing user API process and account database were left intact.

**Next gate:** demonstrate the bounded workflow, conduct narrow customer discovery and secure a design-partner evaluation with a manual baseline, authorized staged data and measured review-time/nuisance/missed-activity outcomes. Commission vendor RTSP and representative hardware/endurance/recovery. Supervised continuous ingestion and license-cleared semantic detection/tracking remain further engineering. See [prototype/funding/collaboration readiness](docs/PROTOTYPE_READINESS.md).

## Not implemented / not claimed

- Always-on network ingestion, full-rate VMS replacement, ONVIF discovery/PTZ, continuous recording, semantic person/object detection, persistent tracking, pose or gestures.
- Sensor capture-age/identity guarantees, fleet health certification, incident correlation, certified evidence storage, case packaging or policy execution.
- Multi-camera continuity, identity matching, threat or intent determination.
- SaaS billing, license enforcement, real invitations, SSO/MFA, member management or fine-grained site permissions.
- Production scaling, high availability, operator commissioning or certified/legal evidence guarantees.

No arbitrary stranger identification, public identity enrichment or autonomous adjudication is planned. Advanced CV work requires license review, authorized data, measured evaluation and a human-review boundary.

Read the [architecture and security boundaries](docs/ARCHITECTURE.md) and the [complete delivery/company roadmap](docs/ROADMAP.md) for the implemented design, maturity gates, commercial direction, and future work.
# Suraksha
