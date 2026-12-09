# Browser validation prerequisite

## Current finding

The preserved v1 real-video browser receipt completed the requested navigation
sequence. The strengthened v2 repeat now passes on the supported Windows browser
host against a newly isolated validation database. The earlier WSL attempt was
blocked before page launch because the image lacked:

```text
libnspr4.so
```

Earlier attempts also reported missing Chromium runtime libraries. This was an
environment prerequisite, not evidence of a UI defect.

## Supported setup options

### Preferred: supported Windows or CI browser host

Use the Windows release environment from
`docs/WINDOWS_RELEASE_RTSP_ACCEPTANCE.md`, install Playwright Chromium, and run:

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = ".local\browsers"
$env:SURAKSHA_VALIDATION_PASSWORD = "<local-only-validation-password>"
node scripts/run-real-video-browser-walkthrough.mjs
```

### Linux/WSL with administrator access

Do not use an unapproved random library download. Use the distribution package
manager or Playwright's documented dependency installer, then verify the
library is provided by the OS package database:

```bash
sudo apt-get update
sudo apt-get install -y \
  libnspr4 libnss3 libglib2.0-0 libatk1.0-0 libatk-bridge2.0-0 \
  libcups2 libdrm2 libgbm1 libgtk-3-0 libx11-xcb1 libxcomposite1 \
  libxdamage1 libxfixes3 libxrandr2 libxshmfence1 libasound2
PLAYWRIGHT_BROWSERS_PATH=.local/browsers \
SURAKSHA_VALIDATION_PASSWORD='<local-only-validation-password>' \
node scripts/run-real-video-browser-walkthrough.mjs
```

If `sudo` is unavailable, use a supported Windows/CI host. Do not claim a Linux
walkthrough from an unlaunched browser.

## Acceptance

The strengthened walkthrough must use the newest isolated validation database
and verify:

- all requested surfaces from LOGIN through AUDIT;
- persisted detector overlays, tracks and events;
- the same incident ID through WHY and REVIEW;
- evidence bytes hash to their persisted references;
- a revision-checked review persists after reload;
- machine evidence is unchanged by review;
- the review audit event is present;
- no page errors;
- keyboard-only navigation is separately recorded; the v2 visual receipt does
  not close the separate accessibility gate.

Receipts:

- v1 successful receipt: `evaluation/reports/operator-walkthrough-real-video-v1.json`;
- v2 full successful receipt: `evaluation/reports/operator-walkthrough-real-video-v2.json`;
- v2 status receipt: `evaluation/reports/operator-walkthrough-real-video-v2-status.json`.
