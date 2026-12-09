# SURAKSHA Windows desktop

SURAKSHA now has a real portable Windows desktop application. It embeds Electron, Chromium and Node, serves its compiled frontend, and owns its local API/database workers. It does **not** launch an ordinary browser or require Node, npm or a development server on the operator workstation.

## Open the application

From this checkout, double-click:

```text
C:\Suraksha\release\Suraksha-win32-x64\Suraksha.exe
```

**Keep the entire `Suraksha-win32-x64` folder together.** Copying just the executable will not work. The build is unsigned; it is not a signed installer, auto-updater or agency-certified release. Do not disable Windows security globally to run it. An organization's administrator should approve and verify the artifact before deployment.

The package must include Electron **44.5.1**, Chromium **152.0.7977.130**, embedded Node **24.21.0**, application version **0.1.0**, schema version **11**, and its runtime/license files. `build-manifest.json` records the schema version, file sizes and SHA-256 values. Checksums detect changes relative to the manifest; they are not a publisher signature or protection against replacement of both manifest and files.

`component-inventory.json` records actual embedded runtime versions and **306** build-lock package
declarations (including build-only and platform-optional packages), declared licenses and lockfile
integrities. Lockfile presence does not establish shipping or license clearance. It is an inspection
starting point, not a complete Electron/Chromium upstream SBOM or vulnerability assessment.

From a development/maintenance checkout with Windows Node 24, verify the portable folder offline:

```powershell
npm run verify:release -- --directory "C:\Suraksha\release\Suraksha-win32-x64"
```

The verifier reads only the selected release folder, checks every listed file's size/SHA-256 and
rejects missing/unlisted files, extra directories, links, unsafe paths and inconsistent totals. It
does not run the executable or open an installation. Add `--manifest-sha256 <trusted digest>` to pin
an independently trusted manifest digest; obtaining that digest from the same untrusted folder does
not authenticate a publisher. The build also verifies staging before replacing its owned release.

## First launch and existing accounts

1. Choose **Create NEW** or **Open existing** in the native installation selector. No project database is silently adopted.
2. A new installation is empty. Use the desktop setup form to create your own organization and administrator, then sign in. Passwords are masked; there are no default credentials.
3. The desktop opens the **Camera wall** after sign-in. For a new installation, open **Site registry**, register a site, select it, and return to **Camera wall**.
4. To reuse an existing account, first **stop its API service and protect a complete stopped-service filesystem copy**, including SQLite sidecars and saved media. Then deliberately select its SQLite file using **Open existing**. Opening current software may migrate that selected database to schema v11. Do not rerun setup or delete storage.
5. A busy installation is refused before SQLite is opened. The desktop does not steal a lock, kill the existing service, reset a password or attach to someone else's API.

New installations live beneath `%APPDATA%\SURAKSHA\installations\<id>\`. `%APPDATA%\SURAKSHA\desktop-settings.json` remembers only the deliberately selected installation path and optional approved decoder path—not passwords, session tokens or camera credentials. Changing installation requires a deliberate restart. Sign-in sessions do not persist into a new desktop process.

Desktop uses its own **ephemeral loopback ports**, not the checkout's 3001/5173 services. You may leave a browser development installation running if the desktop uses a **different** installation. Never run both against the same database.

## Enable network video

RTSP decoding uses an **external, locally selected `ffmpeg.exe`**. It is not redistributed in the portable application. Chromium's included `ffmpeg.dll` is part of Electron's browser runtime, not this external RTSP decoder.

A project-local, pinned LGPL/shared runtime can be obtained from a Windows PowerShell development checkout using:

```powershell
npm run media:install
```

The helper verifies a pinned archive hash and unexpected GPL/nonfree configuration flags. This is not complete commercial license, source-offer, patent or security clearance. Review the runtime notice and upstream/dependency terms; retain the required materials. No global runtime or service is installed.

On this development workstation the downloaded runtime is:

```text
C:\Suraksha\.local\media-tools\ffmpeg\ffmpeg-n9.0-latest-win64-lgpl-shared-9.0\bin\ffmpeg.exe
```

In SURAKSHA use **Installation → Select approved decoder…**, choose the approved executable, and restart deliberately to apply it. Keep the complete approved runtime folder, including its adjacent shared DLLs and notices; copying only `ffmpeg.exe` may make it unusable. Selecting a decoder does not open a camera. On a different workstation select its separately provisioned approved runtime; the package does not depend on this checkout's path.

Follow [the camera-wall guide](CAMERA_WALL.md) to register and explicitly authorize actual streams. Do not point tests at physical cameras or an agency network.

## Controls and ownership

- **Camera wall → Fullscreen wall** fits the tiles into a focused wall. If browser fullscreen is denied, the focused local layout still works. **View → Toggle fullscreen** controls the native window. Exit focused mode with its button or Escape.
- **Installation → Choose installation…** selects a different installation with explicit confirmation and restart.
- **Installation → Exit SURAKSHA** or normal window close stops owned services, decoders and workers before releasing the installation lock. Forced termination or a host crash is not graceful shutdown; investigate any surviving process/lock before recovery. Never delete an unknown lock blindly.
- Permission requests are denied by default. Only an explicit native video-only approval can allow browser-local camera preview; microphone, geolocation, screen capture and arbitrary filesystem access stay denied.
- External navigation, windows, protocols and downloads are blocked. The renderer is sandboxed/context-isolated with Node integration disabled. Setup is a narrow, validated main-frame IPC operation, not an HTTP provisioning endpoint.
- Browser-style **audit downloads are currently blocked in desktop**. Use the existing browser application's bounded audit export when appropriate, or the offline backup CLI for the whole installation. A native audit-export workflow remains work; do not treat a blocked download as completed export.
- **Incidents → Save incident provenance JSON** is a narrow native, administrator-only export of one
  incident's metadata/references and persisted review. It uses the owned main-frame sender, live
  session/CSRF/scope/revision checks and a native destination picker; it cannot overwrite existing
  files or write inside the installation. Successful byte hash/revision is recorded in Audit history.
  It contains no media or certified chain of custody. See [the export contract](WORKSTATION.md).

A local HTTP asset/API host remains accessible on loopback while the app runs; authentication, Host/Origin checks, CSRF and workspace scope still apply. Proxy requests cannot nominate authorization/browser-context headers through `Connection` to erase them before backend validation. This is not an Internet-facing or centrally shared government deployment. An administrator of the host can inspect process arguments, memory and files.

## Build and verification

Use **Windows Node/npm**, not Linux npm in the shared checkout:

```powershell
npm run build:desktop
npm run test:desktop
```

The build uses an allowlist: Electron runtime/notices, desktop runtime modules, direct server modules and compiled frontend assets. It excludes the project database, media, `.local`, private notes, source/demo, tests, snapshots, external FFmpeg and application `node_modules`. The whole release tree is ignored by source formatting/linting/version-control patterns.

Desktop tests use isolated installations and actual unpacked/packaged Electron processes. Their setup/login, existing-account preservation, IPC/navigation/permission boundary, private-asset/proxy checks and lock/port teardown are real software checks. Native selector decisions are automated through test doubles; this is not manual commissioning. The packaged-wall test uses four synthetic RTSP/TCP publishers. A separate packaged test uploads generated PNGs, authorizes actual analysis, inspects supporting frames/provenance, persists a human review and removes deleted media. Neither uses physical cameras or real surveillance footage. See [the prototype runbook](PROTOTYPE.md).

See [architecture](ARCHITECTURE.md), [recovery](RECOVERY.md) and [the maturity roadmap](ROADMAP.md) for remaining production gates.
