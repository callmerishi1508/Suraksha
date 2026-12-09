# SURAKSHA master module register

The complete numbered module register supplied for SURAKSHA is the product capability map. It is
deliberately broader than the current release. A module may exist in the architecture without being
enabled in the operator UI; unfinished capabilities must be labelled `PREVIEW`, `EXPERIMENTAL`,
`SIMULATED`, `NOT CONFIGURED`, or `INTEGRATION REQUIRED`.

This index preserves the register's sections and implementation phases. It is not permission to
claim that every item is implemented, and it must not be used to remove future capabilities from the
product scope.

## Phase gates

<!-- prettier-ignore -->
| Phase | Product purpose | Typical register sections |
| --- | --- | --- |
| Foundation | Secure local workstation, scoped data, media, provenance, audit, recovery and extension seams | A–E, AA, AL, AU, AV, AW, AX, AY, BK–BN |
| Core intelligence | Provider-neutral perception contracts, deterministic rules, zones, events, situations, review and evaluation | F–P, R, V–X, BB–BC, BE, BG–BH |
| Operational intelligence | Local models, anonymous tracks, anomaly/normality, investigation, search, replay, analytics and controlled response workflows | G–M, Q, S–U, Y–Z, AC, AH, AI, AJ–AK |
| Enterprise | Multi-site administration, identity providers, fleet/configuration management, notifications, mobile/tablet and centralized operations | B–C, AE–AG, AN, AZ–BA, BF |
| Authorized integrations | Vendor, agency, government, GIS, access-control, dispatch, specialized sensors and actuation adapters | D, AO, AP, AQ, BI, BJ |
| Research frontier | Advanced re-identification, prediction, world models, digital twins, adaptive learning and specialized intelligence | J, K, R–U, S, BD |

## Register index

The following sections and numeric ranges remain in scope exactly as supplied in the master register:

<!-- prettier-ignore -->
| Section | Range | Section | Range |
| --- | ---: | --- | ---: |
| A. Platform foundation | 1–20 | B. Identity, access & organization | 21–43 |
| C. Tenant/site/physical hierarchy | 44–67 | D. Camera & source management | 68–109 |
| E. Video processing/media pipeline | 110–130 | F. Computer vision core | 131–153 |
| G. Object intelligence | 154–173 | H. Person/entity intelligence | 174–197 |
| I. Multi-object tracking | 198–214 | J. Cross-camera intelligence | 215–231 |
| K. Pose/motion/activity | 232–250 | L. Human-object/human-human interactions | 251–264 |
| M. Crowd/flow intelligence | 265–275 | N. Spatial intelligence | 276–295 |
| O. Event engine | 296–316 | P. Rule engine | 317–335 |
| Q. Normality/anomaly intelligence | 336–354 | R. Situation/world model | 355–372 |
| S. Relationship/graph intelligence | 373–386 | T. Risk & prioritization | 387–404 |
| U. Short-horizon prediction | 405–414 | V. Incident management | 415–437 |
| W. Human review | 438–454 | X. Why intelligence | 455–469 |
| Y. Investigation | 470–495 | Z. Video forensics/replay | 496–511 |
| AA. Evidence & provenance | 512–530 | AB. Reporting | 531–545 |
| AC. Response/operations | 546–562 | AD. Dispatch abstraction | 563–570 |
| AE. Mobile/field software | 571–587 | AF. Tablet/on-site mode | 588–596 |
| AG. Command center | 597–609 | AH. Map/geo/digital twin | 610–628 |
| AI. Analytics | 629–644 | AJ. Model management | 645–661 |
| AK. CV/AI orchestration | 662–677 | AL. Data & storage | 678–697 |
| AM. Search | 698–713 | AN. Notifications | 714–724 |
| AO. External integration framework | 725–750 | AP. Access control/authorized identity | 751–765 |
| AQ. OCR/document/plate intelligence | 766–775 | AR. Safety/compliance intelligence | 776–786 |
| AS. Security-specific engines | 787–807 | AT. Privacy | 808–819 |
| AU. Security | 820–838 | AV. Audit/governance | 839–854 |
| AW. System observability | 855–878 | AX. Resilience/recovery | 879–894 |
| AY. Edge/on-prem/offline | 895–909 | AZ. Multi-site/enterprise | 910–924 |
| BA. Government/enterprise readiness | 925–944 | BB. Analysis/dataset/research | 945–965 |
| BC. Site adaptation/commissioning | 966–978 | BD. Learning/continuous improvement | 979–990 |
| BE. Simulation/replay/test environment | 991–1002 | BF. Administration | 1003–1015 |
| BG. Operator experience | 1016–1031 | BH. Alert quality | 1032–1043 |
| BI. Multi-sensor fusion | 1044–1055 | BJ. Future specialized integrations | 1056–1064 |
| BK. API/developer platform | 1065–1080 | BL. Deployment/release | 1081–1096 |
| BM. Testing/quality | 1097–1116 | BN. Documentation | 1117–1134 |

## Core user experiences

The register ultimately resolves into these workspaces: Login/Secure Access, Command Center, Live
Camera Wall, Single Camera Intelligence, Object Intelligence, Person/Entity Intelligence,
Cross-Camera Journey, Map/Spatial Intelligence, Incident Queue, Incident Workspace, Investigation,
Evidence, Search, Analytics, Response/Dispatch, Mobile Field, Tablet/On-Site, System Health, Camera
Management, Model Management, Integrations, Administration, Audit, Data/Storage, Commissioning and
Simulation/Replay.

Only validated capabilities are exposed as operational. The current source implements the secure
local foundation, a bounded pixel-change vertical slice, a separately authorized closed-sample
semantic detection/tracking slice, and a bounded live semantic/virtual-follow slice with temporary
same-source IDs and original source-video packet-copy recording. The live slice is not full-rate
production monitoring, face/identity matching, PTZ control, or cross-camera continuity; representative
evaluation and deployment gates remain open.

## Intelligence truth model

Every future intelligence output must preserve this chain:

```text
FACT → INFERENCE → INTERPRETATION → HUMAN DECISION
```

The five dimensions are space, time, entities, relationships and context. A future detector may
produce a person or object hypothesis, but the system must retain model/version/license metadata,
uncertainty, operating conditions, supporting frame references, limitations and human revision
history. It must never collapse an unverified hypothesis into a claim of criminality, intent, threat
or identity.

## External adapter rule

VMS, ONVIF, access-control, traffic, emergency, police, government, GIS, specialized sensor and
dispatch integrations are stable provider-neutral adapter seams. A simulator may exercise the same
contracts locally. Real credentials, agency feeds, proprietary APIs and actuation remain disabled
until their authority, documentation, security review and acceptance tests are supplied.
