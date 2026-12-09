# Model lifecycle status

**Current state: REGISTERED**

YOLOX-S remains registered with verified artifact hash and Apache-2.0
provenance. The Yellow-stage work added measurement and truthful failure paths;
it did not create promotion evidence.

Promotion remains blocked by:

- authorized representative dataset;
- deeper annotation and sequence evaluation;
- representative HOTA/tracking evidence;
- matched input-preprocessing accuracy evidence;
- RTSP validation;
- long-run stability without observed drift;
- remaining failure corpus;
- Windows release verification.

The locally actionable semantic failure tests now pass for provider load failure,
low-confidence filtering and explicit tracking-loss behavior. These additions
improve the evidence base but do not satisfy representative-data or RTSP gates.
