# Accessibility and keyboard operator acceptance

Run this checklist against the newest isolated validation database after the
browser prerequisite is closed. Record each item as `passed`, `failed` or
`not_run`; `not_run` is not a pass.

## Keyboard path

1. Login: focus reaches email, password, sign-in and error/retry controls.
2. Site: active-site selector, site registry, source/camera navigation.
3. Analysis: open analysis lab, select run, open the analysis dialog, complete
   its fields and checkbox without a pointer.
4. Detections/tracks/events: focus reaches overlays/semantic receipt without
   trapping the user in a canvas or image.
5. Incident: open the same incident, reach WHY, review disposition, note and
   save controls.
6. Investigation/evidence: navigate to each supporting reference, return to the
   selected run, and confirm expired/unavailable media is stated truthfully.
7. Audit: open audit history and export/inspection controls where available.
8. Every modal: Escape closes it, focus returns to the opener, and the primary
   action is reachable.

## Observable criteria

- Visible focus indicator at every step.
- Logical tab order matches visual/operational order.
- Every icon-only control has an accessible name.
- Current navigation, selected run, pressed tabs and expanded dialogs expose
  state to assistive technology.
- No horizontal overflow at the supported mobile viewport.
- Error, loading, expired-media and no-result states are announced and do not
  substitute demo data.
- No page errors or console errors during the path.

## Artifact

Write `evaluation/reports/keyboard-walkthrough-v1.json` with runtime/browser,
viewport, step results, issue severity, screenshots/trace references and
operator/reviewer sign-off. A visual browser receipt without the keyboard path
does not close accessibility acceptance.
