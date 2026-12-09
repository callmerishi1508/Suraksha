# Prototype verification and readiness

Assessment date: **2026-10-05**. Scope: bounded `zone-pixel-change-v1` signature workflow plus separately authorized RTSP-derived PNG sampling, not the entire long-term product roadmap.

## Decision

| Gate                                              | Assessment           | Evidence / next requirement                                                                                                               |
| ------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Local end-to-end signature prototype              | Demonstrable         | Browser and RTSP-derived PNGs → actual decode/comparisons → explainable leads → supporting references → persisted human review/provenance |
| Sandbox technical collaboration                   | Ready to demonstrate | Generated fixture, documented API/limits, portable desktop, failure/recovery tests                                                        |
| Exploratory investor/design-partner conversations | Demo available       | Honest technical artifact, architecture and gated roadmap; no customer outcome claims                                                     |
| Full funding package                              | Incomplete           | Buyer discovery, committed partner/pilot evidence, team/IP/company work, pricing/economics and capital/runway plan                        |
| Operational partner pilot                         | Incomplete           | Written rights/responsibilities/metrics, authorized footage, vendor/hardware/security validation and measured usefulness                  |
| Production deployment/sales                       | Incomplete           | Continuous ingestion, evaluated semantic CV as needed, security/retention hardening, signing, support and commissioning                   |

The bounded closed-sample semantic route now includes licensed person/object detection and temporary
same-source tracking, and a separately tested bounded live route includes temporary tracking, software
virtual follow, review integration and packet-copy source-video recording. This gate does not mark real
camera acceptance, representative accuracy, production capacity, physical PTZ, identity or cross-camera
continuity complete. No LOI, paid pilot,
testimonial, incorporation/IP assignment or customer validation is asserted by this build.

## Controlled evaluation

Windows verification on 2026-10-05: `npm run check` passed **287 backend/unit tests**, formatting, lint and production build; rebuilt historical schema-v8 `Suraksha.exe` passed **17 desktop checks**; Edge passed **25 browser checks against dev and 25 against compiled assets**. No tests were skipped in these successful fixture-enabled runs. Desktop unit checks overlap the backend count; counts are not additive. Fixture data is isolated and generated; physical cameras/customer footage were not used. The increment includes selected-incident investigation, concurrent draft protection, retention/diagnostics, audited native metadata export and offline release verification/component inventory. Those historical controls remain bounded pixel-change operations; the current source has since advanced to schema 11 and adds focused live-tracking/recording/retention/virtual-follow coverage, but no packaged Windows live-surface receipt or authorized source receipt exists yet. See the [candidate record](RELEASE_CANDIDATE.md), [live tracking contract](LIVE_TRACKING.md) and [market/investor evidence record](MARKET_READINESS.md).

The generator creates three eight-frame controls using normal APIs and actual receipt intervals: **one zone-change lead, zero static leads, zero global-change leads**. A real synthetic RTSP fixture also creates PNG samples through the server decoder, retains decoder receipt/sequence provenance and completes the same analysis path. Tests cover outside-zone change, thresholds, isolated comparisons, missing intervals, stale delivery, changed dimensions, authority loss and sampler failure. Hash/CRC/truncation/trailing-data failures cannot become successful results.

During the 2026-10-05 Windows regression run, actual worker measurements were:

| Generated input | PNG bytes | Decode elapsed | Comparison elapsed | Worker elapsed |
| --------------- | --------: | -------------: | -----------------: | -------------: |
| Zone-change     |     1,336 |       191.2 ms |            19.4 ms |       220.3 ms |
| Static          |     1,336 |       130.1 ms |            22.5 ms |       159.1 ms |
| Global-change   |     1,336 |       107.6 ms |            22.3 ms |       135.3 ms |

These are three tiny generated inputs on this workstation during concurrent regression tests. They are **not** P50/P95, real-camera/semantic accuracy, end-to-end latency, supported capacity or customer benefit. The generator/test prints fresh actual timing; product metrics are not hardcoded.

Authority/scope/CSRF/Origin, audit rollback, review conflicts, expiry/deletion/corruption, worker timeout/cancellation, restart interruption and offline recovery are independently exercised. Browser and packaged desktop test the actual decode/operator workflow rather than a mocked successful result.

## Collaboration foundation

- [Portable desktop and launch instructions](DESKTOP.md).
- [Generated inputs, detector limits and API contract](PROTOTYPE.md).
- [Control/data/evidence architecture](ARCHITECTURE.md) and [gated roadmap](ROADMAP.md).
- Versioned why-lead/why-not-lead outcomes, supporting references and known gaps.
- First evaluation hypothesis: **does evidence-linked review reduce the time to explain relevant image changes compared with manually browsing saved samples?** This has not been established as an outcome.

For real-footage work, agree on narrow scenario, rights/consent, deployment owner, retention/deletion, responsibilities, IP/publication, confidentiality and measurable pilot exit. Begin with shadow/review-only operation and pre-agreed manual annotations. No automatic enforcement or silent partner-data training.

## Evidence-building sequence

1. Interview industrial/logistics operators and buyers. Record current process, pain, pilot willingness and purchase authority; prioritize one paid-value workflow.
2. Secure a credible partner commitment and written staged-evaluation terms. Separate tuning from evaluation examples.
3. Measure against a manual baseline: relevant-frame retrieval/review time, nuisance leads/hour, missed scenarios, operator disagreement and recovery. Report denominators/uncertainty, not just favorable clips.
4. Commission authorized vendor substreams on representative CPU hardware. Measure timing distributions, resources, clock limitations, sustained/outage behavior. Select license-cleared semantic models only where the chosen workflow needs them.
5. Build supervised ingestion/retention, useful zone semantics, operator handoff and privacy/access controls; pass the pilot exit before expanding domains.
6. Assemble funding records: discovery, LOI/pilot results, team/hiring, founder/company/IP, dependency/data-license register, deployment costs, pricing, 12–18-month use of funds and runway.

The signature workflow provides a technical basis for conversations. A complete funding package still needs customer, team and commercial evidence beyond software execution.
