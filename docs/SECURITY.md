# Security and local-exposure boundary

SURAKSHA is currently a local Windows workstation with an API bound to loopback. The product must
describe this as a bounded security posture, not as literal cyber-proof or production certification.

## Trust boundaries

- **Operator boundary:** authenticated local user session, role and workspace membership. Every
  browser mutation requires the session-bound CSRF token and exact allowed Origin/Host.
- **Application boundary:** Electron main process owns installation selection, API proxying, native
  paths and the process lifecycle. The renderer is sandboxed and context-isolated.
- **Media boundary:** stored PNG derivatives are hash-checked and bounded. Network sampling accepts
  only explicitly authorized RTSP/TCP sources, uses a short-lived lease and does not persist
  credentials, reconnect or resume after authority loss.
- **Decoder boundary:** FFmpeg is an explicitly selected local executable. Arguments are constructed
  by the application; decoder workers are bounded and isolated from browser input.
- **Integration boundary:** external reports use purpose-scoped one-time credentials and are labelled
  external/unverified. They do not authorize camera access or dispatch.
- **Recovery boundary:** backup/restore is offline, exact-schema, checksum-validated and non-
  destructive. A restored installation invalidates active sessions and feed credentials.
- **Export boundary:** a narrow owned-main-frame IPC accepts only an incident ID, expected review
  revision and session-bound CSRF. Live administrator/scope is rechecked around asynchronous native
  selection and writes. Main process derives metadata; renderer cannot nominate a path or bytes.
  A new file is created exclusively outside installation storage and its byte hash/revision audited.
  External copies cannot be retracted, and crash-atomic file/audit publication is not guaranteed.
- **Artifact boundary:** offline exact-inventory verification runs before build publication and is
  available through `npm run verify:release`. A separately trusted manifest digest can be pinned.
  The component inventory reports runtime/build-lock facts; publisher authentication, full upstream
  SBOM, legal clearance and vulnerability assessment remain separate release work.

## Local-network policy

- The API listens on `127.0.0.1` only. It does not bind `0.0.0.0`, advertise a LAN service, serve
  arbitrary files or accept client-selected tenant/path/query scope.
- `/health/live` and `/health/ready` are loopback-only operational endpoints. They expose bounded
  liveness/readiness state, schema version and integrity/worker status; they do not expose paths,
  credentials, customer names, media or database contents.
- Electron uses an ephemeral loopback port and an owned API proxy. The portable package is not a
  remote server and must not be placed behind a reverse proxy without a reviewed deployment design.
- Automatic HTTP port allocation rejects Fetch/Chromium restricted service ports and retries at
  most eight times, releasing only the rejected owned socket. Explicit occupied-port failures are
  propagated; the application does not attach to another service or broaden its bind address.
- A deployment that requires remote operators must add explicit TLS, identity, authorization,
  firewall, audit, backup and incident-response controls before changing the bind policy.
- Camera endpoints are private IPv4 RTSP/TCP registrations with bounded validation. Registration is
  not proof of hardware identity, location, reachability or authorization.

## Live-camera backend permissions

Membership is workspace-wide; sites and resources are resolved within that workspace. There is
no separate site-role model. Unknown and foreign-scope resource IDs return `404`.

| Operation                                               | Viewer    | Administrator   | Additional boundary                                     |
| ------------------------------------------------------- | --------- | --------------- | ------------------------------------------------------- |
| Read registered cameras, stream state and fresh preview | Yes       | Yes             | Current authorized source lease for pixels              |
| Register a network source                               | No        | Yes             | Explicit source authorization                           |
| Start, renew or stop preview                            | No        | Yes             | Renew/stop require the owning session                   |
| Start live inference and source recording               | No        | Yes             | Owned fresh preview lease; both authorizations          |
| Stop live inference                                     | No        | Yes             | Run author in the same workspace                        |
| Inspect incidents and verified retained segments        | Yes       | Yes             | Workspace lookup, media integrity and retention         |
| Review live incidents                                   | No        | Yes             | Scoped incident and review revision check               |
| Read / update site recording retention                  | Read only | Read and update | Current membership rechecked at the transaction         |
| Request recording deletion                              | No        | Yes             | Confirmation, stopped run, review holds, verified media |

Retention mutations recheck live authority after request-body reads. Deletion also rechecks after
the per-segment lock and review-hold lookup, before the durable purge decision. The deletion request
records the actual operator; subsequent retention lifecycle events record the service outcome.
An audit failure blocks policy updates and deletion requests. An unavailable review-hold lookup
preserves bytes and returns `PRESERVATION_UNAVAILABLE`; automated sweeps count that item as pending.

Live inference rechecks the camera lease after awaited inference before publishing a result.
Runtime error codes are allowlisted before persistence, audit or diagnostics; raw exception text
and unknown codes are not exposed. Backend regression fixtures cover revoked sessions/roles,
foreign sites, audit rollback and credential-bearing runtime errors.

## Release gates

Before production language is used, complete and record:

1. threat-model review and abuse-case testing;
2. least-privilege Windows installation and service-account review;
3. Electron/IPC/navigation/CSP and dependency/license review;
4. code signing, release manifest authenticity and protected publication;
5. SBOM and vulnerability review for Node, Electron, FFmpeg and native components;
6. penetration testing and local-network exposure testing;
7. backup/restore, rollback, lock-loss and disk-failure drills;
8. deployment-specific semantic-model evaluation and human-factors review.

The current unsigned portable candidate may support technical demonstrations and controlled pilot
evaluation. It is not an agency-certified, cyber-certified or production-certified release.
