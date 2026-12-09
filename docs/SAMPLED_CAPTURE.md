# Local sampled capture — development increment

## Purpose and limits

This is a controlled ingestion/storage experiment attached to an explicitly authorized browser preview. It is **not** a continuous CCTV recorder, RTSP/phone gateway, detector, investigation engine, original camera recording, or certified evidence system.

Preview still saves nothing by default. An administrator must separately authorize and click **Begin sampled capture**. The browser renders small PNG snapshots and sends them to the authenticated local API. No audio, device IDs, cloud video transfer, automatic start, background resumption, or inference is included.

A closed retained capture may now be separately authorized for the [bounded visual-change prototype](PROTOTYPE.md). Browser sampling itself does not analyze frames or extend retention. Authorized RTSP wall sampling uses the same bounded PNG storage but a separate server decoder and decoder-receipt provenance; it cannot be started without a live owned stream lease.

| Boundary                                      | Default                                                                     |
| --------------------------------------------- | --------------------------------------------------------------------------- |
| Server acceptance window                      | 30 seconds from server start                                                |
| Maximum accepted frames                       | 30 per capture                                                              |
| Maximum uploaded PNG                          | 512 KiB                                                                     |
| Maximum payload per capture                   | 12 MiB                                                                      |
| Minimum interval between committed new frames | 800 ms                                                                      |
| Browser sampling                              | One in-flight sample; at least 1 second after the previous upload completes |
| Browser sample resolution                     | Aspect-preserving, no larger than 640 × 360                                 |
| Retention                                     | 24 hours from server start                                                  |
| Retained capture records                      | Up to 100 non-purged captures per workspace                                 |
| Retained payload budgets                      | 128 MiB/workspace; 256 MiB/installation                                     |
| Worker queue                                  | Up to 8 waiting tasks plus one active task                                  |

These are bounds, not a promised frame rate or capacity certification. Fewer frames are normal. Bytes refer to PNG payload, not total disk use: SQLite/WAL, audit/tombstone history, directory metadata, and copies outside the application also use storage. Tombstone/audit history does not have a general lifecycle policy yet. Disk-full and I/O errors stop accepting affected writes; this is not a guarantee against exhaustion of host disk space.

## Try it safely

1. **Upgrade first:** stop the API with Ctrl+C; protect a backup of `server/data/` while stopped, including the database, any sidecars, and previously saved media. Restart using `npm run dev:api`. Do not rerun setup or remove the database.
2. Sampled captures were introduced in schema v3; current migration advances older versions through **v7** transactionally. Existing accounts, sites, sources, captures, sessions and audit records remain. Downgrades are unsupported.
3. Open `http://127.0.0.1:5173`, select a site, and open **Cameras**. A site alone has no camera source: use **Register your first source** if needed.
4. Confirm scene authorization, start local preview, and grant the browser permission. Physical hardware behavior must be checked by an authorized operator; automated tests use only synthetic media.
5. In **Local sampled capture**, give the separate saving authorization, then click **Begin sampled capture**. Current, measurable frame delivery is required. An administrator account is required for saving.
6. Stop the sample, or allow its server deadline to close it. Open **Captures** / **Open capture history** to read back committed PNGs, timestamps, dimensions and hashes.
7. Refresh/reload to verify persistence. **Delete saved frames** requires confirmation and removes retained payload while leaving a minimal capture record and audit events.

If capture history returns an unavailable/restart notice while source registration works, the API may still be running the previous code. Restart deliberately rather than provisioning a second workspace.

## Architecture

```text
BrowserCameraPreview (authorized, no saving by default)
   → separate user authorization + POST capture start
   → browser canvas sample, untrusted browser timestamp
   → same-origin POST image/png + session + CSRF + sequence
Local API
   → workspace/site/source scope, creator/admin checks
   → bounded body / interval / capture / storage admission
Storage worker thread
   → PNG header/dimension inspection (not full decoding)
   → SHA-256 + temporary file + rename
Local API
   → authorization/deadline recheck after asynchronous work
   → atomic frame metadata + audit commit
Review endpoint
   → live workspace authorization
   → bounded worker read + length/hash comparison
   → authenticated, non-cacheable image/png response
```

The worker owns filesystem tasks; it has no database or network authority and is **not an OS sandbox or separate edge appliance**. Authentication belongs to the API. Browser encoding remains on the browser side. A future always-on decoder/gateway must not run inside API handlers.

Default media location is `sampled-frames/` beside the database, normally **`server/data/sampled-frames/`**. Files are not served as public static assets and are not application-encrypted. Directory ownership markers and generated filenames limit cleanup to application-owned media; the worker rejects linked/unsafe paths. This does not protect against a hostile administrator who controls the host and database. Windows ACLs and protected disks are operational prerequisites.

## API additions

All paths below start with `/api`. Reads require a current workspace membership. Mutations additionally require administrator membership, exact Origin and CSRF; only the creator may upload or stop a capture. Another administrator in the workspace may delete it. There are no fine-grained per-site membership grants yet.

| Method | Path                                        | Input/result                                                                    |
| ------ | ------------------------------------------- | ------------------------------------------------------------------------------- |
| POST   | `/sites/:siteId/sources/:sourceId/captures` | `{authorized:true}` → `{capture,limits}`                                        |
| GET    | `/sites/:siteId/captures`                   | `{captures}`; latest 100                                                        |
| GET    | `/sites/:siteId/sources/:sourceId/captures` | `{captures}`; latest 100 for source                                             |
| GET    | `/captures/:id`                             | `{capture,frames}`                                                              |
| POST   | `/captures/:id/frames`                      | Raw `image/png`; `X-Frame-Sequence`, `X-Client-Captured-At` → `{frame,capture}` |
| GET    | `/captures/:id/frames/:frameId`             | Integrity-checked PNG bytes, or explicit unavailable/error                      |
| POST   | `/captures/:id/stop`                        | `{}` → `{capture}`                                                              |
| POST   | `/captures/:id/delete`                      | `{}` → `{capture}`                                                              |

`capture`: `id, siteId, sourceId, sourceName, state, frameCount, totalBytes, startedAt, deadlineAt, expiresAt, finishedAt, createdBy, closeReason`. Here `createdBy` is the account ID (unlike the source registry's display-name field).

`frame`: `id, sequence, sha256, bytes, width, height, clientCapturedAt, receivedAt`.

Sequence is ordered within a capture. Identical frame retries while the capture is accepting are idempotent; changing a committed sequence's content or timestamp is a conflict. The browser does not retry failed uploads automatically because their commit status may be unknown; review the server record instead. Rejections never invent a frame.

## Lifecycle, failures and provenance

- Starting a capture is not proof that a frame was saved. Only committed frame rows count.
- Preview stop, stale/unmeasurable delivery, source/site change, navigation, hidden tab, sign-out or disposal stops sampling. A frame already submitted may finish; the browser waits for its bounded request before attempting close.
- Late registration or canvas results after cancellation cannot start sampling. Tracks and preview ownership remain in the preview adapter. No queued image backlog is built.
- Page/browser termination can prevent the close request. The **server deadline** is authoritative and closes abandoned captures without relying on the browser. API restart marks open captures interrupted; it never silently resumes sampling.
- Expiry blocks reads even if physical cleanup is pending. A periodic sweep removes expired frames while the service is running and again on startup; deletion/expiry cleanup errors remain charged to budgets and retry. Nothing executes while the machine/service is off, so expired files can remain on disk until restart. This is deletion, not forensic secure erasure.
- Missing, altered, oversized or hash-mismatched stored payload is not returned as a valid image. PNG inspection validates header/dimension constraints, **not all chunks or decoder safety**. The browser can still reject a structurally invalid PNG and shows an explicit decode error.
- Crash recovery removes uncommitted owned files. Filesystem storage and SQLite are not one atomic transaction: rejected/failed commits clean staged files, and startup recovery handles leftovers. OS/power-loss durability and backup restoration are not certified.
- `clientCapturedAt` is an untrusted browser clock at sampling, not the sensor exposure timestamp. `receivedAt` is service receipt time, not original source time or measured latency. Clock calibration is not included.
- Frames are resized browser-rendered derivatives. SHA-256 establishes stored-byte consistency, not authenticity, identity, location, motion continuity, intent, or legal admissibility. No clip manifests, signed exports, chain-of-custody certification or CV conclusions exist.
- Delete/expiry cannot retract screenshots, loaded browser pixels, backups or independently saved copies. Capture detail refreshes periodically, but this is not remote erasure.

## Verification and remaining gates

Automated checks use temporary databases/media roots and synthetic browser video. They cover access, quotas, migration/persistence, corruption, replay, retention/recovery, sampling cancellation and review/deletion. See `README.md` for the latest actually completed check results.

Before real deployment: manually validate an authorized device; establish storage/backup/access policy; test restore and endurance; review threat model and codec dependencies; design an independently supervised continuous ingestion gateway. Introduce CV only after licensing and authorized-data evaluation. This increment does not make SURAKSHA production-ready.
