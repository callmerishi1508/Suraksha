# Windows workstation release candidate

Historical candidate build: **2026-10-05T17:19:13.842Z**, application **0.1.0**, schema **8**.

This receipt predates the current source schema 11 live-tracking route. It remains valid for the
packaged artifact named below, but it is not evidence that the packaged artifact contains continuous
live tracking or virtual follow. See [the live tracking contract](LIVE_TRACKING.md) for current source
behavior and open acceptance gates.

```text
C:\Suraksha\release\Suraksha-win32-x64\Suraksha.exe
```

Keep the complete portable folder together. The adjacent `build-manifest.json` is the artifact
inventory: **129 hashed files**, **386,046,575 bytes** excluding the manifest. Runtime: Electron
**44.5.1**, Chromium **152.0.7977.130**, embedded Node **24.21.0**. External FFmpeg is separately
approved/selected. The candidate is unsigned and has no installer or automatic update mechanism.

## Increment

- Command → selected `Incidents` workspace with reload-preserved selection and exact originating-run navigation.
- Supporting-frame inspection, configured image rectangle, SHA-256/receipt-clock provenance and qualifying comparison timeline.
- Revision-protected human disposition with preserved conflicting drafts.
- Evidence references expose retained/deleted/expired/unavailable media state; reads remain hash-verified.
- `System` separates service condition, source visibility and administrator workspace storage diagnostics.
- Health rechecks asynchronous session/role/site scope, rejects query/path/tenant overrides and never reports browser freshness as measured.
- Automatic API/desktop loopback allocation avoids Fetch/Chromium restricted ports with bounded retries.
- Genuine v6 source-rebuild and v7 legacy-review migration coverage; existing reviews are preserved without invented normalized events.
- Native administrator incident-provenance JSON export: one selected incident, persisted review and
  supporting metadata, live main-frame/session/CSRF/scope/revision checks, exclusive new-file write
  and audited byte hash. No media payload or legal certification.
- Read-only offline exact artifact verifier, including separately trusted manifest-digest pinning.
  Build staging is verified before replacing the previous owned artifact.
- Hashed component inventory with actual runtime versions and 306 build-lock dependency/license
  declarations; not a complete upstream SBOM, shipping assertion or license/vulnerability clearance.

## Verification receipts

Using Windows Node **24.16.0** and the isolated generated/synthetic fixtures:

The release workflow now has a separate `npm run release:preflight` gate. It checks the Windows Node
major, project-local Electron version, actual embedded runtime report, package/lockfile version match
and current schema before building. The offline verifier also rejects manifests that omit or alter the
unsigned portable-release mode flags.

| Gate                                 | Result                                                                                               |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `npm run check`                      | Formatting, ESLint, **287/287 backend/unit tests**, production build passed                          |
| Fixture-enabled Edge dev assets      | **25/25 passed**                                                                                     |
| Fixture-enabled Edge compiled assets | **25/25 passed**                                                                                     |
| `npm run build:desktop`              | Passed; manifest generated for the candidate above                                                   |
| `npm run test:desktop`               | **17/17 passed**, including packaged RTSP/sample analysis, native export/audit hash and no-overwrite |
| `npm run verify:release`             | **129 files / 386,046,575 bytes verified**, no publisher authentication claimed                      |
| Visual review                        | Incident/System desktop/mobile and native export screenshots inspected; hashes wrap within panels    |

Desktop unit tests overlap the backend gate; counts are not additive. No physical cameras or real
installation data were used. Test databases, media, credentials and ports were isolated.

An earlier simultaneous browser/backend run had two RTSP fixture failures; those paths passed in
the isolated backend gate. A separate random Fetch `bad port` allocation was fixed at the shared
loopback-listener boundary. Decoder-heavy gates should run sequentially on this workstation.

For this increment, the first browser shell wrapper reached its time limit; fresh complete dev and
compiled runs passed with sufficient command time. Desktop assertions were updated for the new
narrow IPC and existing `events` audit response. A hidden-window wall click timed out while sampling;
the actual foreground native-window workflow and native screenshot capture passed in the complete
17-check gate. No force-click, extended sampler bounds or skipped tests were used.

The verified manifest SHA-256 is:

```text
b2539cfba8f092cf62111af892fb7763c45f17a8292a81b346f97abf2ae6b25d
```

This is a development receipt, not a publisher signature. The CLI supports `--manifest-sha256` for an
independently trusted digest; trusting a digest supplied with a replaced artifact does not authenticate it.

## Readiness boundary

This is a verified technical demonstration and controlled-evaluation candidate. The bounded visual-change
detector is `zone-pixel-change-v1`; a separate closed-sample semantic route and a new bounded live route
use registered YOLOX-S for temporary same-source person/object tracking. The live route includes software
virtual follow, review-lead integration and original source-video packet-copy recording. Full-rate
production capacity, face or identity matching, physical PTZ/framing, cross-camera continuity and dispatch
are not implemented. Production signing,
dependency/SBOM review, penetration testing and deployment
commissioning remain the gates in [security](SECURITY.md) and [readiness](PROTOTYPE_READINESS.md).
The [market/investor record](MARKET_READINESS.md) states the external evidence still needed and why
no numerical funding probability or expected financing amount is currently supported.

For existing installations, stop the owning application and protect a complete stopped-service copy
before opening upgraded software. Use the schema-v11 [recovery contract](RECOVERY.md); downgrade is
unsupported. A previously completed v7 situation may have no normalized event; inspect its preserved
original analysis rather than substituting a new event chain.
