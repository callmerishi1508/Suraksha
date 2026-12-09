# SURAKSHA delivery, company, and maturity roadmap

Status: local foundation plus bounded visual-change and closed-sample semantic prototypes (2026-10-14). This document separates **what is built**, **what must be built**, **what can be demonstrated**, **what can be funded**, **what can be piloted**, and **what can be sold**. See [the prototype gate and readiness decision](PROTOTYPE_READINESS.md) and the [capability audit](CAPABILITY_AUDIT_PERSON_TRACKING_IDENTITY_2026-10-14.md).

SURAKSHA is not one giant dashboard project. It is a product company with a control plane, a local intelligence data plane, an evidence/investigation workflow, deployment engineering, governance, and a repeatable enterprise business.

## 1. North-star product and commercial strategy

### Product thesis

> SURAKSHA turns authorized physical-world observations into explainable, evidence-linked situations so people can understand what changed and decide what to do next.

The first commercial wedge remains:

- India-first industrial, logistics, warehouse, manufacturing, and controlled-campus sites.
- Existing-camera intelligence overlay rather than an immediate VMS replacement.
- Local-first or on-premise deployment, with no mandatory cloud video upload.
- Primary users: control-room operator, investigator, and security supervisor.
- First workflows: visibility gaps, restricted-zone activity, possible unattended objects, activity deviation, and investigation reconstruction.

### Authorized control-room expansion and interface direction

The requested product direction includes traffic, public-protection, police/government and security/intelligence control rooms operating under lawful authority. This is an expansion domain, not an earned agency certification or readiness claim. Begin with approved read-only system/event interfaces, then separately commissioned media adapters; do not assume public CCTV access is authorized.

The interface should be a restrained cinematic operator instrument—not a company brochure and not movie fiction presented as real capability. Source context, provenance, report queues and human review take priority over invented maps, targets or threat scores. See [the product definition](PRODUCT.md) and [integration contract](INTEGRATIONS.md). Identification and action remain purpose-limited, uncertainty-aware and human-controlled; no arbitrary stranger identification or automatic enforcement is introduced.

### Commercial model recommendation

The recommended business is **enterprise software licensing/subscription with customer-controlled deployment**, plus implementation, support, training, and optional managed services.

Possible packaging later:

- Site/platform subscription.
- Edge processing or capacity tier.
- Investigation and evidence module.
- Integrations module.
- Fleet/multi-site administration.
- Premium support and deployment services.
- Research or specialized modules only after validation.

SaaS does not mean raw video must be in a public cloud. A local edge installation can still be licensed and renewed as software.

### What will create the moat

Not “AI” alone. The durable advantage should combine:

- Site-specific operational memory.
- Evidence-linked situation reconstruction.
- Visibility-gap awareness.
- Explainable decision paths and why-not-alert records.
- Operator feedback with controlled learning.
- Local/air-gapped deployment expertise.
- Measured Indian-context evaluation and deployment data.
- Deep integrations and repeatable workflows.

## 2. Current state: what exists today

### Built and verified

- Actual unsigned portable Windows desktop with embedded Electron/Node runtime, native installation/decoder selection, explicit local setup, sandboxed renderer, owned ephemeral services and packaged-executable tests. See [desktop operation](DESKTOP.md).
- Real authorized RTSP/TCP preview wall: four concurrent decoder leases, up to 3 FPS within 640×360, 1/4/9 layout/paging, viewport-fitting focused mode, fresh/stale gating and foreground lease cleanup. Four real synthetic feeds are tested; no operational commissioning is implied. See [camera-wall limits](CAMERA_WALL.md).
- React/Vite application shell with reusable UI components.
- Local administrator setup and password authentication.
- Server-side sessions, logout, CSRF, Origin/Host checks, rate limiting, and role checks.
- SQLite organization/workspace/site records.
- Site registration and actual append-only audit history.
- Transactional schema v1→v2→v3→v4→v5→v6→v7→v8→v9→v10 migrations for sources, captures, event bridge, network registry, analysis provenance/revisioned situations, RTSP capture provenance, bounded semantic records and live-run/source-video incident records.
- Schema v8 adds scoped normalized observations/events/evidence and incident reads, with honest legacy
  situations preserved without fabricated event chains.
- Source registry API and source registration UI.
- Browser-local camera preview with explicit authorization.
- Browser frame delivery measurements and stale-frame state.
- Separately authorized bounded PNG sampling: authenticated API, local filesystem worker, size/time/storage limits, receipt timestamps, SHA-256 read-back, retention, restart recovery, review and deletion. See [the sampled-capture boundary](SAMPLED_CAPTURE.md); this is not the continuous video pipeline.
- Automatic release on stop, navigation, hidden tab, site/source changes, disconnect, sign-out, and authorization failure.
- Responsive, composed UI with local fonts, accessible forms, native modal behavior, loading/error/empty states, and reduced-motion support.
- Synthetic browser tests that never open a physical camera.
- Cinematic operator Command desk with actual source/sample context, externally reported conditions and persistent human disposition.
- Real local adapter-facing event bridge with purpose/site-scoped one-time credentials, hash-only storage, idempotent references, rate/admission bounds and revocation. This is not a vendor/video connector or independent CV detection.
- Administrator storage health with scoped payload accounting and explicit cleanup/host-space warnings.
- Offline Windows backup validation and non-overwriting restore into a new directory, session revocation and a [protected recovery drill](RECOVERY.md). Automated checks use isolated data; no operational recovery certification or scheduled backups are implied.
- Windows and WSL-aware dependency/build documentation.
- Administrator-only native incident metadata/review export with live CSRF/scope/revision checks,
  safe new-file selection and audited byte hash; no media backup or certified case package.
- Offline exact release-inventory verifier and automatically generated runtime/build-lock component
  inventory. Staging is verified before replacing an owned artifact; signing/full SBOM review remain work.
- Actual closed-sample zone-change analysis from browser and separately authorized RTSP-derived PNGs: bounded external PNG decode and deterministic CPU comparisons, receipt-gap/global-change suppression, supporting-frame references, review revisions and metadata provenance. Real generated positive/static/ambiguity controls, synthetic RTSP sampling, worker timings, browser/packaged-desktop workflow and offline recovery are tested. See [the prototype runbook](PROTOTYPE.md).
- Bounded closed-sample semantic analysis from separately authorized retained PNGs: the registered YOLOX-S model emits supported person/object detections, deterministic same-source temporary tracks, sampled trajectories, polygon entry/exit/dwell events, conservative same-frame object associations, review situations and persisted supporting-frame provenance. This is not live semantic inference, original-video recording, face detection, identity matching or cross-camera continuity. See the [semantic slice](SEMANTIC_SLICE.md) and [capability audit](CAPABILITY_AUDIT_PERSON_TRACKING_IDENTITY_2026-10-14.md).
- Bounded continuous live semantic analysis: an explicitly authorized owned RTSP lease can run a separate PNG inference decoder with configurable cadence, one-slot backpressure, stale/drop/latency/resource metrics, YOLOX-S detection, anonymous `LiveTracker` IDs, trajectories, loss/reset handling, atomic live overlays, persisted review leads and original source-video packet-copy segments. This is not representative real-camera performance, full-rate sensor inference, face/identity matching or cross-camera continuity. See [live tracking](LIVE_TRACKING.md).

### Not built and not claimed

- Unbounded always-on camera ingestion or production continuous monitoring. A bounded explicitly authorized live semantic route exists, but deployment commissioning, real-source validation, multi-stream capacity and endurance remain open.
- Full-rate VMS replacement, ONVIF discovery/PTZ or an automatically discovered phone gateway.
- Continuous video recording or a governed evidence media store.
- Face detection, pose, gestures, actions, Re-ID, or identity matching. Bounded live person/object detection, same-camera anonymous tracking and software virtual follow now exist; they are not a personal identity system or a production capacity claim.
- Sensor capture-time/identity guarantees, fleet health certification or cross-site continuous telemetry. Browser/local-decoder delivery measurements do exist.
- Calibrated physical zones, line crossing, multi-event event-graph runtime, physical PTZ/ONVIF control, or cross-camera continuity. Live and closed-sample routes use bounded image-coordinate review polygons; virtual follow is renderer-side software cropping only.
- Original-video/multi-camera investigation reconstruction. Sample-based inspection/timeline and derived human review exist.
- Full evidence provenance, signed manifests, chain of custody or certified exports. Basic sampled PNG hashes do not establish these.
- SSO, MFA, invitations, account recovery, fine-grained permissions, billing, or license enforcement.
- High availability, scheduled/protected off-host backup operations, production recovery guarantees, production TLS, security certification, or customer SLA.
- Any claim of threat, weapon, criminality, intent, or autonomous safety decision.

## 3. Maturity levels and exit gates

A level is complete only when its exit evidence exists. A polished screen without the underlying behavior does not advance the level.

## Level 0 — Product definition and company foundation

**Purpose:** confirm that SURAKSHA solves a valuable, narrow problem before building broad capability.

### Product work

- Lock the first wedge: industrial/logistics/controlled sites.
- Define the first three user roles and their daily tasks.
- Define one signature workflow: observation → situation → explanation → investigation → evidence.
- Define what SURAKSHA does not do.
- Write product requirements for the first two workflows, not 80 speculative features.
- Define production, research, and demonstration tracks separately.
- Establish terminology: FACT, DERIVED, INFERENCE, INTERPRETATION, UNCERTAINTY, VISIBILITY GAP, SITUATION, EVIDENCE.
- Establish measurable outcomes: investigation time, relevant footage found, nuisance-alert load, operator trust, system availability.

### Company and legal work

- Trademark clearance for the SURAKSHA word mark and logo in India and intended markets.
- Domain and social-handle clearance.
- Decide legal entity and founder ownership structure with professional advice.
- Founder IP assignment and invention ownership agreements.
- Contractor/employee confidentiality and IP assignment templates.
- Open-source policy and dependency/license register.
- Dataset/model-weight license register.
- Privacy and data-processing position reviewed by qualified Indian counsel.
- Decide whether customer data is ever used for training; default should be no without written agreement.

### Exit evidence

- Written PRD for the first wedge.
- Product principles and prohibited-use policy.
- At least 15–25 structured customer/operator conversations or equivalent discovery evidence.
- A prioritized problem map with buyer, user, pain, current workaround, and willingness-to-pilot.
- Trademark/domain search record, not a claim of registration.

## Level 1 — Technical prototype / signature demonstration

**Purpose:** prove the thesis end-to-end in a controlled, consented, local scenario.

**Implemented bounded signature gates:** authorized closed PNG samples → measured configured-zone change or registered semantic detection/tracking → derived lead → supporting frames/timeline → human review → metadata provenance. These are the present technical demonstrations and collaboration sandbox. They do not mark live semantic ingestion, representative tracking, identity, framing or operational pilot items below complete. [Readiness evidence](PROTOTYPE_READINESS.md) records the distinction and next domain-validation gate.

### Hardware and deployment

- One CPU workstation.
- One authorized USB/laptop camera or controlled phone/webcam path.
- Local-only runtime.
- Repeatable install/reset script.
- Versioned demo scenario and test data.
- No customer or public footage without rights.

### Data plane

- A local source adapter with one clear input contract.
- Capture timestamps and ingestion timestamps.
- Frame freshness and dropped-frame measurement.
- Bounded in-memory or short-disk recording buffer.
- Explicit reconnect and disconnect states.
- Source health is distinct from world quietness.
- No fake FPS, camera count, confidence, or inference latency.

### Initial CV capability

Choose only what can be measured on the actual CPU:

- Person/object detection using a license-cleared model.
- Temporary single-camera tracking.
- Track lifecycle, quality, expiry, and ID-switch measurement.
- One or two configured zones.
- Deterministic line crossing, dwell, or object persistence.
- No open-world face recognition.
- No intent, threat, weapon, criminal, or theft confirmation.

### Evidence and UI

- Real frame/key-frame references.
- Source timestamp and ingestion timestamp.
- Model and rule version.
- FACT/DERIVED/INFERENCE separation.
- One explanation panel: why the lead exists, supporting observations, uncertainty, and what it does not establish.
- One basic event timeline.
- One real investigation flow from situation to source frames.
- Clear DEMONSTRATION or LOCAL TEST labeling.

### Prototype exit gate

A reviewer can watch a controlled scenario and answer:

- What happened?
- Which source saw it?
- When did it happen?
- What is directly observed?
- What is inferred?
- What is uncertain?
- Can I inspect the supporting frames?
- Did the system measure the actual workload?

The prototype must be repeatable on a clean workstation and must fail honestly when the source is missing.

## Level 2 — MVP / design-partner pilot product

**Purpose:** deliver a narrow, useful, local-first product to one or more controlled design partners.

### MVP scope

- 1–4 authorized sources initially; do not publish a camera capacity before measurement.
- Local source adapter and controlled recorded-file import.
- Bounded local recording and retention configuration.
- Camera/source freshness and reconnect state.
- Person detection and temporary tracking.
- Simple object detection only where useful and license-cleared.
- Zones, line crossing, dwell, object persistence.
- Restricted-zone review lead.
- Possible unattended-object review lead.
- Visibility-gap lead.
- One activity-deviation lead only if a baseline can be measured.
- Event correlation to reduce duplicate alerts.
- Situation lifecycle: detected, acknowledged, investigating, dismissed/false-positive, resolved, closed.
- Operator disposition and reason.
- Real evidence chain from raw segment/frame to derived track/event to situation explanation.
- Timeline reconstruction across the small number of sources.
- Case/package export with provenance and audit history.
- Site-scoped retention and access policy.
- Local backup and restore procedure.
- Operator handoff/shift notes.

### MVP security

- MFA or enterprise identity integration plan; local password alone is not enough for launch.
- RBAC beyond one admin/viewer role.
- Site-level scopes and least privilege.
- Session revocation and access review.
- Secrets stored outside source files.
- TLS for any non-loopback use.
- Encrypted or protected storage decision.
- Audit of evidence access, exports, policy changes, and operator decisions.
- Redaction/privacy-zone plan where people or plates are visible.

### MVP quality

- Unit, API, browser, and end-to-end tests.
- Model evaluation set separated from training/tuning data.
- Night, occlusion, blur, low-light, and camera-failure test cases.
- CPU performance baseline: P50/P95 latency, queue age, memory, storage, temperature, recovery time.
- Failure-mode register and regression tests.
- Upgrade/rollback script.
- Structured logs with no credentials or raw sensitive payloads.

### MVP exit gate

At least one design partner can use the system on authorized footage for a defined pilot and produce measurable evidence of:

- Lower investigation time or less irrelevant footage reviewed.
- Acceptable alert volume.
- Understandable explanations.
- Recoverable failures.
- No unsupported safety or identity claims.
- No data leaving the agreed deployment boundary.

## Level 3 — Prototype-to-funding readiness

Funding can happen earlier, but this is the minimum credible **technical and commercial funding package**.

### Investor/product package

- Clear one-sentence thesis.
- Narrow wedge and expansion path.
- Buyer/user/problem evidence.
- Signature demo that runs reliably.
- Product roadmap with gates, not feature theatre.
- Pilot results with baseline and comparison.
- Alert volume and investigation-time measurements.
- Architecture diagram: control plane/data plane/evidence plane.
- Security and privacy posture with known gaps.
- Competitive map based on workflow and deployment, not exaggerated “no competitor” claims.
- Pricing hypothesis and unit economics.
- Sales-cycle assumptions.
- Deployment cost and support burden.
- Hiring plan and founder capability gaps.
- Capital allocation plan for 12–18 months.
- Data room: incorporation, cap table, IP assignments, contracts, pilot letters, license register, risk register, financial model.

### Funding evidence

Strong evidence:

- Design-partner letters or LOIs.
- Paid or strongly committed pilots.
- Repeatable demo.
- Operator testimonials tied to measured outcomes.
- One narrow workflow that works better than the current manual process.
- Technical founder/team plan for CV, systems, security, and enterprise deployment.

Weak evidence to avoid:

- Large market-size slides without a wedge.
- Fake model metrics.
- A dashboard with no real media pipeline.
- Claims of “real-time” without measured latency.
- Claims of “AI-powered safety” without documented limitations.
- A long feature list without customer pull.

## Level 4 — Collaboration readiness

**Purpose:** make collaboration safe, scoped, and valuable for universities, integrators, facilities, research labs, and early customers.

### Collaboration targets

- Industrial/logistics design partners.
- CCTV/VMS and systems integrators.
- Camera/gateway vendors.
- Universities and CV research labs.
- Security operations consultants.
- Startup/incubation and public innovation programs.
- Government/critical-infrastructure partners only when data, procurement, and governance are realistic.

### Collaboration package

- One-page product brief.
- Technical architecture and deployment requirements.
- Pilot scope and success metrics.
- Data-flow diagram.
- Privacy and prohibited-use statement.
- Model/data license register.
- MOU/NDA template.
- Data-processing agreement template.
- Consent and signage approach where required.
- Data retention/deletion plan.
- Roles and responsibilities matrix.
- Incident/escalation process.
- Sandbox build with synthetic or consented data.
- API/source adapter contract.
- Evaluation plan and report template.
- Clear statement of what is prototype, research, or production.

### Collaboration exit gate

A partner can safely answer:

- What data is collected?
- Who controls it?
- Where is it stored?
- What is the purpose?
- What is the retention period?
- What does the system not infer?
- Who can access it?
- What happens if the system fails?
- How will success be measured?
- Who owns resulting IP and labels?

## Level 5 — Pilot-ready commercial MVP

**Purpose:** convert a controlled pilot into a repeatable paid deployment.

### Product

- Multi-site/workspace context.
- Customer administrator, operator, investigator, supervisor roles.
- Invitations, account recovery, MFA/SSO plan.
- Camera/source onboarding wizard.
- Site topology, zones, policies, and shadow mode.
- Real ingestion worker.
- Recording and retention controls.
- Situation queue with deduplication/merge/split.
- Evidence provenance and export.
- Investigation timeline and source synchronization.
- Shift handoff.
- Operator feedback.
- Why-alert and why-not-alert path.
- Visibility-gap impact area.
- System health based on measured values only.
- Safe degraded mode when recording continues but inference stops.

### Deployment

- One-command or documented installer.
- Environment validation.
- Hardware compatibility matrix.
- Local service supervisor.
- Configuration backup.
- Database/media backup.
- Restore test.
- Versioned migrations.
- Signed release artifacts.
- Upgrade and rollback path.
- Offline/air-gapped update bundle design.
- Log collection and redaction.
- Secure camera credential handling.
- Health endpoint and local diagnostics.

### Commercial pilot package

- Fixed pilot scope and duration.
- Installation checklist.
- Customer responsibilities.
- Authorized data/consent confirmation.
- Success metrics.
- Training session.
- Weekly review cadence.
- Support contact and response target.
- Exit/renewal criteria.
- Pilot report and case study permission.

## Level 6 — Launch and sell

This is when SURAKSHA can responsibly accept recurring commercial revenue for a defined product scope.

### Product readiness

- Reliable installation and upgrade.
- Customer data isolation.
- Production identity lifecycle.
- MFA/SSO or documented enterprise access option.
- Fine-grained RBAC/site permissions.
- Evidence access audit.
- Billing/entitlements/licensing.
- Usage metering that is real, not decorative.
- Customer-visible service health.
- Customer-visible limitations and release notes.
- Support diagnostics.
- Data export and deletion.
- Backup/restore runbook.
- Security incident response.
- Model/rule release process.
- Customer acceptance test.

### Security and compliance readiness

- Threat model.
- Secure architecture review.
- Dependency/SBOM generation.
- Vulnerability scanning.
- Secret scanning.
- Penetration test or independent security review.
- TLS and certificate handling.
- Encryption-at-rest decision.
- Key management.
- Admin separation.
- Access review process.
- Audit retention and export.
- Privacy impact assessment.
- Data-processing agreements.
- Legal review for Indian privacy/data protection obligations.
- Customer-specific requirements for government/critical infrastructure.
- Documented subprocessor/cloud policy.

### Selling readiness

- Product website with honest capability language.
- Enterprise one-pager.
- Security one-pager.
- Technical deployment guide.
- Pilot proposal template.
- Pricing and packaging.
- Master service agreement.
- Order form.
- Support/SLA terms.
- DPA/privacy terms.
- Procurement/security questionnaire responses.
- Demo environment with reset capability.
- Reference architecture.
- Customer onboarding playbook.
- Renewal and expansion playbook.
- Support escalation matrix.

### Launch exit gate

A paying customer can install, operate, obtain support, export their data, recover from a failure, and end the relationship without depending on the founders manually editing a database.

## Level 7 — Product V1: industrial intelligence platform

After the narrow MVP works:

- 4–16 measured camera/source deployments.
- RTSP/ONVIF/local gateway adapters.
- Edge worker management.
- Better source health and camera topology.
- Site calibration tools.
- Configurable zones and policies.
- Shadow mode → review mode → active mode.
- Normality baselines by site/time/shift.
- Evidence-linked situation correlation.
- Investigation search by time/camera/entity/event.
- Multi-camera continuity as an unconfirmed hypothesis.
- Access-control or gate-event integration.
- Mobile field response surface.
- Organization/multi-site administration.
- Model/rule evaluation dashboard.
- Controlled operator feedback pipeline.
- Versioned site adaptation.

## Level 8 — Platform expansion

### Product modules

- SURAKSHA Command.
- SURAKSHA Live.
- SURAKSHA Investigate.
- SURAKSHA Evidence.
- SURAKSHA Edge.
- SURAKSHA Site Memory.
- SURAKSHA Fleet.
- SURAKSHA Governance.
- SURAKSHA Research.

### Integrations

- Existing VMS.
- RTSP/ONVIF.
- Access-control and badge events.
- Vehicle gates.
- Alarms.
- GIS/site maps.
- Dispatch/response units.
- Authorized mobile sensors.
- Environmental sensors.
- Specialized screening systems where the camera is not misrepresented as the screening sensor.

### Advanced intelligence

- Site-adaptive normality.
- Event graphs.
- Calibrated uncertainty propagation.
- Human-approved cross-camera continuity.
- Object history and persistence.
- Crowd/flow deviation.
- Short-horizon geometry-based projection.
- Research-only behavioral interaction signals.
- Closed, authorized identity galleries only where legally and operationally justified.
- No open-world stranger identification or private-data enrichment.

## 4. Complete development workstreams

Every workstream needs an owner, acceptance criteria, tests, and a definition of “not ready.”

### A. Product management

- PRD and user stories.
- Role/task maps.
- Domain vocabulary.
- Feature prioritization.
- Problem interviews.
- Design-partner pipeline.
- Pilot scope.
- Outcome metrics.
- Release notes.
- Customer feedback system.
- Product analytics with privacy controls.
- Research/product separation.
- Deprecation policy.

### B. UX and visual system

- Navigation architecture.
- Workspace/site context.
- Situation queue.
- Source onboarding.
- Live/preview states.
- Visibility-gap language.
- Fact/derived/inference/uncertainty visual grammar.
- Investigation timeline.
- Evidence rail.
- Search and filtering.
- Empty/loading/error/offline/degraded states.
- Operator shift handoff.
- Keyboard accessibility.
- Screen-reader labeling.
- Responsive control-room and field layouts.
- Reduced-motion behavior.
- Usability sessions with operators.
- 3 a.m. stress/low-attention review.
- No decorative telemetry or fake intelligence.

### C. Frontend engineering

- Route/deep-link strategy.
- Query/cache invalidation.
- Form validation.
- Request cancellation.
- Session expiry recovery.
- Resource lifecycle ownership.
- Browser permission handling.
- Error boundaries.
- Component tests.
- Browser tests.
- Performance budgets.
- Accessibility checks.
- CSP and secure headers.
- Production asset hosting.
- Bundle analysis.
- Cross-browser support policy.

### D. Backend/control plane

- Schema migrations.
- Tenant/workspace/site isolation.
- Account lifecycle.
- Membership and RBAC.
- SSO/MFA.
- Invitations and recovery.
- Audit events.
- Policy/configuration versioning.
- API versioning.
- Idempotency for mutations.
- Rate limiting.
- Background jobs.
- Notifications.
- Usage/entitlement service.
- Billing/license service.
- Backup/restore.
- Admin diagnostics.

### E. Data plane

- Source adapters.
- Ingestion worker.
- Timestamp normalization.
- Frame freshness.
- Reconnect behavior.
- Backpressure.
- Queue age.
- Bounded buffer.
- Recording segmentation.
- Retention/deletion.
- Local object/evidence storage.
- Source credential handling.
- Camera topology.
- Site calibration.
- Offline operation.
- Worker health.
- Recovery after restart.

### F. Computer vision and ML

- Model/license review.
- Dataset rights review.
- Data cards/model cards.
- Consent/staged capture.
- Detection baseline.
- Tracking baseline.
- Object persistence.
- Zone/line/dwell events.
- Image-quality assessment.
- Calibration.
- Reproducible evaluation.
- CPU performance profiling.
- P50/P95/P99 latency.
- Precision/recall and false alerts per camera-hour.
- IDF1/HOTA/ID-switch tracking metrics.
- Calibration/uncertainty metrics.
- Drift monitoring.
- Model registry.
- Signed model deployment.
- Rollback.
- Human review boundary.

### G. Situation and evidence engine

- Event schema.
- Correlation windows.
- Deduplication.
- Merge/split.
- Situation lifecycle.
- Priority factors.
- Why-alert.
- Why-not-alert.
- Counterfactual policy explanation.
- Raw/derived/inferred/interpretation separation.
- Provenance graph.
- Hash/integrity metadata.
- Export package.
- Redaction.
- Access audit.
- Chain-of-custody support without overclaiming legal admissibility.

### H. Security and privacy

- Threat modeling.
- Secure defaults.
- TLS.
- MFA/SSO.
- RBAC and least privilege.
- Secrets management.
- Encryption at rest.
- Key rotation.
- Audit access.
- Retention/deletion.
- Privacy zones.
- Redaction.
- Authorized identity governance.
- Customer data isolation.
- Supply-chain security.
- SBOM.
- Vulnerability handling.
- Incident response.
- Security training.
- Independent review.

### I. QA and reliability

- Unit tests.
- API contract tests.
- Migration tests.
- Browser tests.
- Hardware tests.
- Load tests.
- Endurance tests.
- Failure injection.
- Clock drift tests.
- Storage-full tests.
- Camera disconnect tests.
- Model unavailable tests.
- Network loss tests.
- Upgrade/rollback tests.
- Backup/restore tests.
- Accessibility tests.
- Security tests.
- Release regression suite.

### J. Deployment and operations

- Windows/Linux support policy.
- Edge hardware matrix.
- Installer.
- Service supervisor.
- Configuration management.
- Release channels.
- Signed packages.
- Offline update bundle.
- Local logs.
- Health checks.
- Backup schedule.
- Recovery point/recovery time objectives.
- Customer support tooling.
- Fleet monitoring.
- License activation without mandatory cloud dependency.
- Field replacement procedure.

### K. Business and operations

- Buyer/user segmentation.
- Discovery pipeline.
- Design partners.
- Pilot agreements.
- Pricing.
- Sales pipeline.
- Procurement documents.
- Security questionnaire pack.
- Partnerships.
- Customer onboarding.
- Training.
- Support.
- Renewal.
- Case studies.
- Channel/integrator model.
- Hiring plan.
- Financial model.
- Fundraising data room.

## 5. Research tracks kept separate from production

Each track needs problem, baseline, hypothesis, method, data rights, metric, experiment, failure modes, and promotion criteria.

- Site-adaptive normality.
- Uncertainty propagation.
- Explainable multi-camera continuity.
- Event-graph situation reasoning.
- CPU-efficient edge inference.
- Low-false-positive object persistence.
- Operator feedback quality and poisoning resistance.
- Temporal action/interaction modeling.
- Self-supervised site adaptation.
- Privacy-preserving or federated adaptation where justified.

Research output does not become a product promise until it passes evaluation, governance, security, licensing, and operator review.

## 6. Data and licensing checklist

For every dataset, model, weight, code dependency, clip, image, and customer file record:

- Source and owner.
- License.
- Commercial-use permission.
- Redistribution permission.
- Derivative/model-weight terms.
- Privacy/consent status.
- Geographic restrictions.
- Attribution requirement.
- Retention/deletion requirement.
- Training/evaluation separation.
- Data processing agreement if customer-supplied.

Do not assume YouTube footage is downloadable or training-licensed. Use staged consented footage, properly licensed public data, or written rights.

## 7. Funding, collaboration, and launch readiness checklists

### Funding-ready

- Strong narrow problem.
- Working signature demo.
- At least one measurable pilot result or credible design-partner commitment.
- Technical architecture and known gaps.
- Clear wedge and expansion path.
- Founder/team plan.
- IP and data-rights clarity.
- Security/privacy posture.
- Pricing hypothesis.
- Use-of-funds plan.
- Financial runway model.
- Investor data room.

### Collaboration-ready

- Sandbox build.
- Synthetic/consented dataset.
- Source adapter contract.
- MOU/NDA/DPA.
- Data-flow diagram.
- Consent/signage process.
- Success metrics.
- Partner responsibilities.
- IP ownership terms.
- Research publication terms.
- Security and deletion commitments.
- Defined pilot exit.

### Launch/sell-ready

- Stable product scope.
- Installation and upgrade.
- Customer isolation.
- Identity/security controls.
- Backup/restore.
- Support/SLA.
- Pricing/licensing/billing.
- Contracts/DPA/privacy terms.
- Security review.
- Release/rollback.
- Customer training.
- Procurement pack.
- Measured performance.
- Incident response.
- Renewal/expansion process.

## 8. What we should deliberately not build yet

- Open-world face recognition.
- Public identity search.
- Social-media matching.
- Address/phone enrichment.
- Autonomous dispatch or enforcement.
- “Criminal detected,” “weapon confirmed,” “theft confirmed,” or intent claims.
- Broad multi-domain support before the industrial wedge works.
- Full VMS replacement.
- 3D digital twin without an operational decision it improves.
- Large analytics suite before data quality exists.
- Billing/plan theatrics before real entitlements exist.
- Fake telemetry.
- Silent self-training.
- Cloud-first architecture that violates customer deployment needs.
- Feature count as a substitute for measured value.

## 9. Immediate ordered build sequence

1. Protect a stopped-service filesystem copy before the first schema v11 upgrade or explicit existing-installation desktop open, then restart deliberately. Preserve existing data; do not rerun setup. Current maintenance requires exact schema v11. The normalized observation/event/evidence layer, Command incident queue, selected-incident review/evidence workspace, bounded semantic detection/tracking slice, bounded live tracking/virtual-follow surface, recording retention and separate service/visibility diagnostics are implemented. Authorized-source validation and deployment commissioning remain separate gates.
2. Run the [generated-pattern signature demonstration](PROTOTYPE.md), inspect measured changes/supporting frames, save a human review and inspect provenance. Its bounded technical workflow is implemented; the [readiness assessment](PROTOTYPE_READINESS.md) distinguishes outreach from a complete funding package.
3. Conduct customer/operator discovery and secure a narrow design-partner evaluation. Establish rights, independent annotations, manual baseline, nuisance/missed-activity and review-time metrics before claiming utility. Commission one authorized vendor RTSP substream and a deployment-specific recovery/endurance drill. Use the event bridge as the approved read-only integration seam; validate vendor adapters separately.
4. Add genuine source capture timestamps and bounded recording buffers; extend the implemented preview reconnect/lease handling into a separately supervised continuous service and endurance tests. Basic storage-health accounting and isolated offline restore tests are implemented; sustained recording and deployment-specific recovery are not. Browser timestamps/PNG sampling are not a substitute.
5. Obtain authorized representative footage and independently adjudicate detection/tracking labels; measure CPU performance on that controlled footage without changing the registered model first.
6. Complete the bounded temporary-tracking evaluation: ID switches, fragmentation, loss gaps, HOTA/IDF1 and 1/3/10-person workloads, with the existing track-quality UI kept honest.
7. Run the bounded live gate on authorized sources, then measure one/three/multiple-stream capacity, reconnect, source-video retention and sustained stability; do not infer production readiness from synthetic fixtures.
8. Add real evidence references and one event timeline.
9. Add situation correlation and duplicate reduction.
10. Add investigation reconstruction and export.
11. Add operator disposition, why-alert/why-not-alert, and shift handoff.
12. Run a consented design-partner pilot and measure outcomes.
13. Harden identity, deployment, backup, security, support, and contracts.
14. Only then expand to multi-site, integrations, advanced continuity, mobile response, and research capabilities.

The immediate goal is not to make SURAKSHA look like a ten-year-old company. It is to build the engineering and evidence discipline that a ten-year-old high-trust company would have.
