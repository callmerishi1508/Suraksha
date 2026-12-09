# Bounded visual-change prototype

## What works

**Authorized saved PNG samples → configured-zone pixel comparisons → derived review lead → supporting-frame inspection and timeline → persisted human disposition → metadata provenance.**

Use **Analysis lab**, **Situations**, **Investigate** and **Evidence**. **Command → Open full incident review** and **Incidents** provide selected-incident frame inspection, explanation and human review; **System** provides measured diagnostics. Input must be a closed, unexpired browser or RTSP-derived capture with 3–30 same-dimension samples. An administrator separately authorizes analysis and records its purpose. Camera registration, preview and either capture type do not start analysis.

This is a bounded visual-change signature demonstration. The separate Analysis lab semantic route can
run registered YOLOX-S detection and temporary same-source tracking on explicitly selected closed PNG
samples. The Camera wall also has a separately authorized bounded live route with source-video
packet-copy recording and software virtual follow; neither route is full-rate production monitoring,
face/identity matching, physical PTZ, cross-camera continuity or the broader MVP. A visual-change lead describes image change, not a person, intrusion,
wrongdoing, intent or scene safety.

## Run with your authorized samples

1. Open the current source/API build or a packaged release explicitly marked as containing schema 11 and live tracking. Deliberately select the installation. Before opening an existing installation with the schema-v11 build, stop its service and protect a complete filesystem copy. Preserve the account; do not rerun setup.
2. Select approved local `ffmpeg.exe` using **Installation → Select approved decoder…**, then restart deliberately. Browser development instead uses absolute `SURAKSHA_FFMPEG_PATH` service configuration.
3. Select a site. In **Cameras**, authorize preview and separately authorize sampled saving. Retain at least three delivered samples, then **Stop sampled capture**.
4. Open **Captures → Analyze saved samples** or **Analysis lab → Analyze saved capture**. Choose capture, name, purpose and image rectangle; authorize local analysis.
5. Inspect the actual comparisons and lead explanation. **Inspect frame** opens a supporting derivative with service receipt time, browser-reported time and SHA-256 reference.
6. Choose human disposition and note. Reload to verify persistence. A conflicting review preserves the draft until **Load latest situation review** is chosen.
7. Open **Investigate** for the timeline and **Evidence → View provenance bundle** for JSON metadata/references. Viewing JSON does not create a media backup. In the Windows desktop, administrators can save one selected incident through **Incidents → Save incident provenance JSON**, using the audited [native metadata export](WORKSTATION.md). Browser-style desktop downloads remain blocked.

The RTSP wall is a separate authorized foreground preview. **Save network samples** can create a bounded server-decoded PNG capture after a second authorization. The same analysis workflow accepts browser and RTSP-derived captures, not live RTSP directly or arbitrary video files.

## Repeatable generated-pattern demo

The generator uses real authenticated capture/analysis APIs and the selected decoder. It creates a **new installation only**, with conspicuous `[SYNTHETIC]` labels and your own credentials. It never reads the default installation. The parent directory must exist; existing destinations are refused.

From PowerShell in `C:\Suraksha`:

```powershell
npm run demo:prototype -- --help
npm run demo:prototype -- --output "C:\Suraksha\.local\prototype-demo-2026-10-05" --decoder "C:\Suraksha\.local\media-tools\ffmpeg\ffmpeg-n9.0-latest-win64-lgpl-shared-9.0\bin\ffmpeg.exe" --confirm-synthetic-fixtures
```

Enter the demonstration administrator email and a new password at the prompts; password entry is hidden. Automation may use protected `SURAKSHA_ADMIN_EMAIL` / `SURAKSHA_ADMIN_PASSWORD` injection. No default credentials or passwords are written into notes. The command closes its service before reporting completion. Deliberately open the printed `suraksha.sqlite` in the desktop and sign in with those credentials.

| Scenario                | Input                                     | Expected output                            |
| ----------------------- | ----------------------------------------- | ------------------------------------------ |
| Zone-change positive    | Eight PNGs with alternating local patches | Seven comparisons; one explainable lead    |
| Static negative         | Eight identical PNGs                      | Seven comparisons; no lead                 |
| Global-change ambiguity | Eight alternating full-image intensities  | Seven `global_change` comparisons; no lead |

Images are generated, not public/customer footage. Samples expire 24 hours after capture start. Regenerate into a different new directory when needed. A failed new destination may contain partial data; inspect before retrying. Existing installations are never adopted/reset by this command.

## Detector and measured timing

- Version **`zone-pixel-change-v1`**: CPU-only deterministic comparisons; no model weights, training or confidence score.
- Approved external FFmpeg decodes each valid PNG and downscales/stretches it to **160×90 grayscale**.
- Zone is normalized `x`, `y`, `width`, `height`; sides at least 5%, geometry inside the image. It is not calibrated physical coverage.
- Pixel changes when absolute grayscale delta is **≥30/255**.
- Comparison qualifies at **≥12%** changed-zone pixels, with receipt gap **≤2500 ms** and global change **<65%**.
- Episode requires **two adjacent qualifying comparisons**; it includes the preceding baseline and each supporting frame. Nonqualifying comparisons reset continuity.
- Larger gaps are `gap_reset`, fractions unmeasured. Broad changes are `global_change`, suppressed ambiguity rather than a lighting/movement classification.
- Episode times are **server receipt times**. Browser time is untrusted context, not an authenticated sensor clock.
- Actual decode/comparison/worker elapsed milliseconds and input bytes are recorded by the worker and shown in the UI. Worker elapsed excludes thread launch, admission and storage reads. It is not CPU utilization, inference FPS, end-to-end latency or supported camera capacity.

Small/subtle changes, motionless activity, occlusion and between-sample events may be missed. Shadows, exposure and camera movement may change pixels. No qualifying lead is not proof of an empty/safe scene.

## Bounds, provenance and recovery

One active job/installation, no queue or automatic retry. Input bounds: 30 PNGs, 512 KiB/frame, 12 MiB/job. An isolated worker owns one external decoder child, bounded raw output and a 20-second default deadline. No input URLs, arbitrary input filesystem paths or shell invocation are admitted.

Retained capacity: 100 runs/workspace, 1000 installation-wide; latest 100 site runs returned. Delete unneeded metadata deliberately. Only the creator may cancel a running job. Administrators may review leads/delete nonprocessing runs; viewers inspect scoped records.

Before processing/commit, live session/admin membership, site/capture scope, retention and input manifest are rechecked. Reads verify stored hashes. Revocation, expiry, deletion, corrupt media, decoder failure and cancellation cannot substitute successful output. Unfinished processing becomes **interrupted** on restart/restore and never resumes automatically.

Schema **v6** adds immutable run provenance/completed output and revisioned situations. Schema **v7** adds the RTSP source identity bridge and network decoder provenance (receipt timestamps, decoder sequence and decoded/skipped counts). Migrations preserve existing accounts/captures/runs atomically. Result/leads/audit commit atomically. Expected review revision prevents silent lost updates. Host administrators can still modify files; hashes/audit are not authenticity certification.

Schema **v8** adds normalized observations, events and supporting evidence references for new runs.
The incident API preserves legacy situations without synthesizing an event chain. The dedicated
incident workspace displays receipt provenance and retained/deleted/expired media states and opens
the exact original run when full comparison context is needed.

Analysis preserves references, not media. Capture expiry is unchanged; deleted/expired images leave the analysis display. Metadata/review notes remain sensitive until run deletion. Deleting a run removes derived situations, retains audit and leaves capture lifecycle unchanged. External copies cannot be retracted. Current offline recovery preserves runs/reviews/retained PNGs and RTSP decoder provenance, revokes sessions/feed credentials and interrupts unfinished analysis; network sources never reconnect automatically.

## Local API

Authenticated server-derived workspace scope, exact Origin/Host, no-store responses and mutation CSRF apply. Client-selected scope/path headers and query fields are rejected.

| Method | Route                           | Purpose                                                       |
| ------ | ------------------------------- | ------------------------------------------------------------- |
| GET    | `/api/sites/:siteId/analyses`   | Scoped runs, decoder configuration and limits                 |
| GET    | `/api/sites/:siteId/situations` | Same bounded run aggregate with situation states              |
| POST   | `/api/sites/:siteId/analyses`   | Authorize bounded job; 202 `{run}`                            |
| GET    | `/api/analyses/:id`             | Manifest, configuration, results/reviews                      |
| GET    | `/api/analyses/:id/bundle`      | `suraksha-prototype-provenance-v1` metadata/references        |
| POST   | `/api/analyses/:id/cancel`      | Creator cancellation, `{}`                                    |
| POST   | `/api/analyses/:id/delete`      | Delete nonprocessing run, `{"confirmed":true}`                |
| POST   | `/api/situations/:id/review`    | `{"state":"investigating","note":"...","expectedRevision":0}` |

Start accepts only `captureId`, `name` (2–80 characters), `purpose` (10–300), normalized `zone`, `authorized:true`. Review states: `acknowledged`, `investigating`, `dismissed`, `resolved`; note ≤500 characters. Disposition records human handling, not verified wrongdoing.

Network sampling uses `POST /api/network-sources/:id/capture` with `{ "authorized": true, "purpose": "..." }` and `POST /api/network-sources/:id/capture-stop` with `{}`. The same administrator must own a fresh live lease. One sampler runs globally, up to 30 seconds/30 frames/12 MiB, with 24-hour retention and no reconnect/resume. Decoder receipt time is retained; camera sensor capture time is unavailable. Stopping the live preview ends saving.

See [verification/readiness](PROTOTYPE_READINESS.md). Regression controls cover positive/static/outside-zone/subthreshold/global-change/missing-gap/malformed-input and authority/media failures. They are not real-world accuracy measurements. Next domain evaluation requires authorized staged footage, independent annotations, a manual-review baseline, nuisance/missed-activity analysis, review-time measurement and representative CPU/endurance results.
