# Local storage health, backup and recovery

**Status:** development-stage **Windows Node 24.x** maintenance tooling, not an enterprise disaster-recovery service. Publishing a new directory without overwriting a racing destination is currently Windows-only; the maintenance commands refuse other platforms rather than weaken that guarantee. The commands are deliberately offline and do not overwrite an existing installation. There is no HTTP backup/restore endpoint or automatic backup schedule.

## Storage health

An administrator can open **Administration → Storage & recovery**.

**System** shows the selected site's service and source-visibility state alongside administrator-only
workspace storage diagnostics. Failed probes hide old values. A browser source is `not_measured`
for server-side live freshness, and stopped/revoked RTSP leases are `unavailable`; neither implies a
quiet or safe scene. Incident evidence references survive media deletion/expiry, retaining hashes
and receipt-clock metadata while the image is removed. Schema-v7 reviews survive upgrading to v8
without creating synthetic normalized events; inspect their original analysis.

The view reports:

- Workspace-scoped retained capture count, committed PNG bytes/frames and open captures.
- Reserved bytes for in-flight or uncommitted payload, and remaining workspace payload budget.
- Expired/deleted payload still awaiting disk cleanup; failed cleanup remains charged.
- Whether the storage worker responds, a coarse host-volume free-space warning, and the current process's retention-sweep status.

The API is `GET /api/storage`. It requires live administrator membership before **and after** asynchronous measurement, rejects client-supplied tenant/path/query overrides, is non-cacheable and does not initiate cleanup or mutate audit/session rows. It never returns another workspace's counters, names, file paths or host-volume size. Shared installation pressure and shared sweep status may be reported without identifying another workspace.

The UI refreshes every 15 seconds while visible and on return to the tab. Storage probes coalesce and are cached for up to 5 seconds; a probe delayed beyond 2 seconds is disclosed as busy/unmeasured rather than blocking indefinitely. Metadata and probe timestamps are distinct. An API error removes old displayed measurements rather than presenting them as current.

**Interpretation limits:**

- This is accounting for application-owned PNG payload, not a full disk inventory. SQLite, WAL/SHM, audit/tombstone history, filesystem overhead, copies and backups consume additional space.
- A 16 MiB host-volume warning is advisory, not a reservation or guarantee that a write will succeed. Only a coarse threshold result is exposed.
- A responding worker/owned-directory probe does not establish write permissions, media integrity, camera freshness, disk reliability or original-camera provenance. Individual frame reads still verify their stored hashes.
- Sweep timestamps/results describe the running process and reset on restart; “none reported” is not proof of a failure-free history.
- Expired frames are unavailable independently of disk cleanup. Files can remain while the service is stopped or cleanup fails. Host administrators must investigate persistent errors; do not delete arbitrary files to clear a dashboard warning.

## Before using maintenance commands

1. Use **Windows Node 24.x/npm** for `C:\Suraksha`. Do not reinstall Linux dependencies into this shared checkout.
2. Finish/stop sampled captures and live views, then close desktop normally (**Installation → Exit SURAKSHA**) or stop the browser API with **Ctrl+C** and wait for shutdown. Keep it stopped until the backup command finishes.
3. Protect the source and backup locations with appropriate Windows permissions and disk protection. A backup contains **password hashes, workspace/user records, full network endpoints/purposes and sensitive imagery**. It is not encrypted by this application. Anyone able to read it can access that material.
4. Choose a **new, nonexistent destination directory outside the live installation data directory**. Its protected parent directory must already exist; for the examples below, create and secure `C:\SurakshaBackups` and `C:\SurakshaRecovery` first. Do not reuse a previous backup or recovery directory. Do not place bundles in public/static/source-control folders.
5. Allow enough physical disk space for the database, media and staging copies. The sampled-media quota is not a backup disk quota.

Backup/restore operate on the **whole installation, including every workspace**, not just the workspace visible in the browser. They require local filesystem authority. Being a workspace administrator does not grant an HTTP export capability.

The updated API, setup and backup CLIs use `.suraksha-installation.lock` in the database directory as a shared installation lock. They refuse overlapping access rather than silently stealing a lock. This protects cooperating updated CLI processes, **not an older running API, external SQLite tools or arbitrary `createApp()` callers**. The backup command's explicit stopped-service confirmation remains mandatory.

## Upgrading an older installation

Before the first v7 API restart or deliberate existing-installation desktop open, protect a stopped-service filesystem copy of the older installation directory, including SQLite sidecars and media. The current backup/restore tooling refuses older schemas rather than silently changing them. Do not edit an older manifest/schema version to force acceptance. Keep compatible software with protected older backups for deliberate recovery; after the transactional v7 migration, create a verified current-version backup.

## Create an offline backup

Read help first; it does not access the installation database:

```powershell
cd C:\Suraksha
npm run backup -- --help
```

After stopping the API, use protected paths appropriate to your workstation. These are examples, not directories created automatically:

```powershell
npm run backup -- `
  --database "C:\Suraksha\server\data\suraksha.sqlite" `
  --output "C:\SurakshaBackups\backup-001" `
  --confirm-service-stopped
```

For a desktop installation, use its explicitly selected SQLite path, not the checkout example. Desktop backup/restore is still an offline CLI operation from an approved Windows Node 24 tool checkout; a native maintenance workflow is not yet included. Omitting `--database` uses the configured/default database. The explicit path above avoids ambiguity with `SURAKSHA_DATABASE_PATH`.

The backup creates a consistent standalone SQLite snapshot and copies known retained PNG payload plus database-linked retained/purge-pending `live-recordings/` payload, with a versioned manifest of byte counts and SHA-256 digests. Startup reconciliation preserves unindexed live-recording files with a bounded `.orphan.json` sidecar containing the observed hash, bytes and receipt timestamps; backup validation includes those files and sidecars so an interrupted recording publication is not silently omitted. Such files remain unresolved until an operator reviews them. Checkpointed databases are opened as immutable read-only input; a present WAL is copied with the database into private scratch storage before SQLite snapshots it. The source database, WAL and SHM are not modified. A present rollback journal causes refusal: recover through the normal API, stop cleanly, and retry. It validates database/media consistency before reporting completion, including strict UTC segment/sidecar timestamps and cross-run event, situation and evidence relationships that SQLite foreign keys alone cannot express. It does not migrate or repair the source, export plaintext passwords, copy arbitrary unrelated files, or mark an unverified partial result successful.

**Integrity is not authenticity:** SHA-256 detects changed bytes relative to the manifest. An attacker controlling the whole bundle can rewrite both payload and manifest. This is not a signed or independently anchored backup.

Maintenance rejects inputs beyond its bounded format limits: 512 MiB database, 512 MiB total PNG payload, 512 KiB per PNG, 10,000 capture records (including tombstones), 10,000 frames, 20,002 manifest file entries and a 4 MiB manifest. These are validation bounds, not supported production capacity promises. Exact current **schema v11** and conventional `sampled-frames/` plus database-linked `live-recordings/` are required; older v1/v2/v3/v4/v5/v6/v7/v8/v9/v10 bundles are not automatically migrated by maintenance. Custom embedded media roots are unsupported. Analysis provenance/results, review revisions, normalized observation/event/evidence references, semantic detection/track/event records, bounded live-run/live-situation metadata, retention tombstones and network decoder provenance are preserved; unfinished analyses and live runs become interrupted/failed on application open and never resume automatically. Active network leases/samplers never resume.

A failed command must be investigated before restarting normal saving. Do not assume a directory name alone proves that a valid backup exists. Keep the original installation intact.

## Restore into a separate directory

Restore is deliberately **non-destructive**: it refuses any existing output directory. It does not replace the current database, change service configuration, launch the API or switch your account automatically.

```powershell
npm run restore -- --help
npm run restore -- `
  --backup "C:\SurakshaBackups\backup-001" `
  --output "C:\SurakshaRecovery\drill-001"
```

The restore validates the bundle and creates a new installation containing `suraksha.sqlite` and the associated `sampled-frames/` storage. Invalid manifests, missing/corrupt files, unsafe paths or linked input are rejected rather than trusted.

An `installation.restored` audit event is added for each workspace with a member, explicitly attributed to **offline maintenance, not an authenticated operator**. Its required user foreign-key reference uses an existing member solely for referential integrity; it does not assert that that person performed the restore.

Restored browser sessions are invalidated and **all restored integration credentials are revoked**. **Sign in again using the backed-up account credentials.** Preserved report/review records do not reauthorize the old adapter secret; issue newly authorized feeds after recovery. The restored database is intentionally changed during recovery, so its final digest is not expected to equal the original backup database digest. Existing workspace/account/source identifiers are preserved.

Network-source configuration remains, but credentials, live JPEG buffers and stream leases are not persisted and never resume on restore/startup. Reauthorize live viewing separately. In desktop use **Choose installation…** to deliberately select the new restored SQLite file and restart; restoration itself does not switch settings.

Capture expiry timestamps remain unchanged. Recovery is not a way to extend retention: expired restored media is unavailable and the service purges it on startup. An open capture in the saved snapshot must not silently resume; normal startup recovery marks it interrupted.

### Deliberately validate the restored installation

Keep the ordinary API stopped; this example uses its normal port and must not run alongside it:

```powershell
$env:SURAKSHA_DATABASE_PATH = "C:\SurakshaRecovery\drill-001\suraksha.sqlite"
npm run dev:api
```

Use the existing local frontend at `http://127.0.0.1:5173`. Sign in again and verify:

- Expected organization/workspace and site/source registrations.
- Expected capture records and still-unexpired frame read-back.
- Captures that were open did not resume saving.
- Existing-system report/review records are preserved, but restored feeds are revoked and old adapter credentials cannot submit reports.
- Media already deleted/expired **in the saved snapshot** is not substituted. Review any deletion decisions made after the snapshot before adopting it.
- Administration storage accounting and audit history are sensible.

This is a recovery **drill**, not proof of full incident recovery. Record the tested version, backup identifier, checks and elapsed restoration time in your protected operational records—never credentials or footage in project documentation.

To return to the original installation, stop the drill API first. If the original database used the default path, clear the temporary override in that terminal:

```powershell
Remove-Item Env:SURAKSHA_DATABASE_PATH
npm run dev:api
```

If you originally used a custom database path, restore that exact setting instead of clearing it. A backed-up password may differ from a password changed after the backup. Keep the original directory until the recovery result and rollback plan have been reviewed.

## Lock and failure handling

- A busy installation lock is not permission to terminate another process. Stop the known API/setup/maintenance process normally and retry.
- A crash can leave a stale lock. The tooling never silently takes ownership. Follow the exact lock diagnostic and verify that no service, setup, backup or SQLite writer remains before any manual lock recovery. Do not remove a lock from an active or unfamiliar process.
- No tool in this increment promises atomicity across SQLite and media during arbitrary external writes. Do not bypass offline confirmation or use a live legacy service.
- Missing/altered media or inconsistent database metadata causes backup/restore failure. Preserve the original data for investigation; do not “repair” it by editing checksums.
- Disk-full, permissions and interruption can leave incomplete maintenance work. Caught failures clean owned staging files, but hard termination/power loss can leave a private `.suraksha-maintenance-*` directory and lock. Protect and inspect these leftovers through local operating procedures; do not treat them as completed bundles. Only a completed, verified bundle should be used. No automatic deletion of pre-existing destinations or unrelated content is performed. Startup also fails closed if persisted incident/evidence rows cross their originating run or scope; repair requires a separately preserved database copy and reviewed migration procedure.

## Backups have their own lifecycle

An older snapshot can reintroduce still-unexpired records/media that were deleted **after that backup**. Restore cannot infer subsequent deletion decisions from the current installation. Review purpose, access and deletion obligations before adopting an older snapshot; do not treat backup integrity as authorization to restore everything.

The application's 24-hour media expiry **does not erase backup copies**, external screenshots or downloaded files. Define a purpose-limited backup retention/access/deletion policy before real use. Deleting a bundle is not forensic secure erasure. Encryption, off-host copies, key management, ransomware-resistant storage, scheduled backup monitoring and recovery exercises remain operational work.

The development frontend now serves only frontend source/dependency assets and explicitly denies private installation/local-storage paths. **Restart the frontend as well as the API when applying this update**, so an older Vite process does not retain broad file-serving rules. Synthetic-marker tests cover ordinary, case-varied, raw/import and direct-filesystem URLs; no actual private database/footage is inspected. This remains a development server, not a reviewed production host.

Not included: online hot backups, cloud transfer, signed manifests, schema downgrade/upgrade during restore, automatic failover, high availability, point-in-time recovery, third-party backup certification or a production RPO/RTO guarantee. Tests use temporary databases and synthetic PNGs; an authorized operator must perform a separate recovery drill for their installation.
