import React, { useEffect, useState } from 'react'
import { ArrowDownToLine, RefreshCw, ShieldCheck } from 'lucide-react'
import { EmptyState, Loading, Notice, PageHeading, Panel } from '../components/ui.jsx'
import { formatTime, request } from '../lib/api.js'
import { Storage } from './Storage.jsx'

const capabilities = [
  [
    'Windows desktop',
    'Implemented locally',
    'Unsigned portable executable with embedded runtime, explicit installation selection, local setup and owned services. Not a signed installer or deployment certification.',
  ],
  [
    'Network camera wall',
    'Implemented locally',
    'Private-network RTSP/TCP preview through approved FFmpeg; 1/4/9 layouts, four preview leases and fresh-frame gating. Separate purpose-authorized PNG sampling and bounded live semantic tracking use additional decoders, provenance and explicit authorization. No ONVIF/PTZ or production capacity claim.',
  ],
  [
    'Workspace & site registry',
    'Implemented locally',
    'Authenticated, persisted records; server-derived ownership and validation.',
  ],
  [
    'Audit history',
    'Implemented locally',
    'Actual setup, registration, capture, feed/report review and offline restore events. Database append-only protections; not tamper-proof against a host administrator.',
  ],
  [
    'Operator Command & event bridge',
    'Implemented locally',
    'Real site/source context, purpose-scoped local feed credentials, external unverified reports, revoke controls and persistent human acknowledgement/dismissal. Not a live VMS/ONVIF connector, detector or dispatch system.',
  ],
  [
    'Incident workstation & diagnostics',
    'Implemented locally',
    'Selected-incident navigation, linked sampled-frame provenance, measured comparison timeline, revision-protected human review and separate service/source visibility diagnostics. Browser freshness stays unmeasured here; stored references are not authenticity certification.',
  ],
  [
    'Browser-camera verification',
    'Implemented locally',
    'Site-scoped records and authorized local preview. Measured browser frame delivery; preview itself saves nothing and establishes no hardware identity.',
  ],
  [
    'Bounded sampled captures',
    'Implemented locally',
    'Separately authorized PNG snapshots, local worker storage, receipt timestamps, SHA-256 read-back, bounded retention, review and deletion. Not continuous video, camera-authenticated footage or certified evidence.',
  ],
  [
    'Zone-change prototype',
    'Implemented locally',
    'Separately authorized closed PNG captures → bounded CPU pixel comparisons → explainable derived leads, supporting references, human review revisions and metadata provenance. Not person/object detection, intrusion classification or continuous monitoring.',
  ],
  [
    'Provider-neutral intelligence contracts',
    'Implemented locally',
    'Versioned fact/inference/interpretation records, uncertainty metadata, model licensing fields, deterministic simulator output and detection evaluation primitives. No semantic model is loaded by default.',
  ],
  [
    'Semantic detector slice',
    'Bounded closed-sample slice',
    'Registered YOLOX-S can analyze an explicitly authorized closed PNG capture or bounded live run, emit supported person/object detections, temporary same-source tracks, trajectories and zone review leads. Representative promotion, full-rate capacity and identity are not implemented.',
  ],
  [
    'Storage health & offline recovery',
    'Implemented locally',
    'Workspace payload accounting and storage warnings. Windows CLI backup verification and restore into a new directory with session revocation. Plaintext local bundles; no online restore, signed authenticity or recovery SLA.',
  ],
  [
    'Persistent camera ingestion',
    'Bounded live route',
    'An explicitly authorized owned RTSP lease can run bounded PNG inference and packet-copy original source-video segments with queue/drop/reconnect telemetry. Full-rate production ingestion, source clocks, multi-stream capacity and endurance remain open.',
  ],
  [
    'Detection, tracking & gestures',
    'Detection/tracking bounded; gestures not built',
    'Closed-sample and bounded live semantic detection plus deterministic temporary tracking are implemented and tested. Representative multi-person evaluation, sustained capacity, pose, gestures and action understanding remain future gates.',
  ],
  [
    'Cross-camera continuity',
    'Research / not deployed',
    'Reversible hypotheses with topology, quality, uncertainty, and human review.',
  ],
  [
    'Identity matching',
    'Disabled / not built',
    'Only purpose-limited, explicitly authorized closed galleries may be considered. No stranger identification or enrichment.',
  ],
  [
    'Enterprise identity & access',
    'Incomplete',
    'Local sessions and workspace roles exist. MFA, SSO, invitations, access review, and account recovery remain required.',
  ],
  [
    'Production evidence & policy engine',
    'Incomplete',
    'Sample hashes and analysis references exist. Original-video clips, authenticity signing, calibrated policies and legally certified case exports remain unimplemented.',
  ],
]

export function Administration({ data, onNavigate }) {
  const [tab, setTab] = useState('Overview')
  return (
    <div className="page-stack">
      <PageHeading
        eyebrow="ORGANIZATION / ADMINISTRATION"
        title="Control with accountability"
        description="Know what is configured, what is recorded, and what still requires validation."
      />
      <nav className="section-tabs" aria-label="Administration sections">
        {[
          'Overview',
          'Audit history',
          ...(data.user.role === 'admin' ? ['Storage & recovery'] : []),
          'Capability status',
        ].map((item) => (
          <button
            key={item}
            aria-current={tab === item ? 'page' : undefined}
            onClick={() => setTab(item)}
          >
            {item}
          </button>
        ))}
      </nav>
      {tab === 'Overview' && (
        <div className="registry-layout">
          <div className="page-stack">
            <Panel kicker="WORKSPACE OWNERSHIP" title={data.organization.name}>
              <dl className="detail-list">
                <div>
                  <dt>Workspace</dt>
                  <dd>{data.workspace.name}</dd>
                </div>
                <div>
                  <dt>Organization identifier</dt>
                  <dd className="mono">{data.organization.id}</dd>
                </div>
                <div>
                  <dt>Registered sites</dt>
                  <dd>{data.sites.length}</dd>
                </div>
                <div>
                  <dt>Billing / entitlements</dt>
                  <dd>Not connected · no invented plan or quotas</dd>
                </div>
              </dl>
            </Panel>
            <Panel kicker="CURRENT SESSION" title="Account access">
              <dl className="detail-list">
                <div>
                  <dt>Account</dt>
                  <dd>{data.user.name}</dd>
                </div>
                <div>
                  <dt>Email</dt>
                  <dd>{data.user.email}</dd>
                </div>
                <div>
                  <dt>Workspace role</dt>
                  <dd>{data.user.role}</dd>
                </div>
                <div>
                  <dt>Authentication</dt>
                  <dd>Local password + server-side session</dd>
                </div>
              </dl>
              <div className="panel-foot">
                This is the signed-in account, not a complete member directory. Invitation and
                role-management interfaces are not implemented.
              </div>
            </Panel>
          </div>
          <aside className="side-note">
            <ShieldCheck size={24} strokeWidth={1.4} />
            <div className="eyebrow">DEPLOYMENT POSTURE</div>
            <h2>
              Local foundation.
              <br />
              Not yet a production release.
            </h2>
            <p>
              The service binds to loopback. Customer deployment requires TLS, MFA or SSO, backup
              and recovery testing, independent security review, and operational acceptance.
            </p>
            <p>
              Do not expose the development server or API to a public network or use this build to
              make safety-critical decisions.
            </p>
            <button className="text-link" onClick={() => setTab('Capability status')}>
              Inspect capability status →
            </button>
          </aside>
        </div>
      )}
      {tab === 'Audit history' && <AuditHistory />}
      {tab === 'Storage & recovery' && data.user.role === 'admin' && (
        <Storage onNavigate={onNavigate} />
      )}
      {tab === 'Capability status' && (
        <div className="page-stack">
          <Panel kicker="ENGINEERING ACCEPTANCE" title="No capability without evidence">
            <div className="capability-list">
              {capabilities.map(([name, state, detail]) => (
                <div key={name} className="capability-row">
                  <div>
                    <h3>{name}</h3>
                    <p>{detail}</p>
                  </div>
                  <span
                    className={state === 'Implemented locally' ? 'verified-label' : 'subtle-label'}
                  >
                    {state}
                  </span>
                </div>
              ))}
            </div>
          </Panel>
          <CommissioningBoundaries />
        </div>
      )}
    </div>
  )
}

function CommissioningBoundaries() {
  return (
    <Panel
      kicker="REQUIRES EXTERNAL AUTHORITY / CONTRACT"
      title="Inputs still needed for deployment"
    >
      <div className="boundary-grid">
        <Boundary
          title="Customer infrastructure"
          detail="Approved VMS/RTSP substreams, access-control or traffic event schemas, source mapping, clock policy and a read-only integration account."
          status="Vendor and customer commissioning"
        />
        <Boundary
          title="Government or agency systems"
          detail="A named agency, written authority, supported interface and security review are required before connecting police, public-protection, emergency or traffic-control systems."
          status="Not connected"
        />
        <Boundary
          title="Response and actuation"
          detail="Dispatch, signal changes, access-control commands and field escalation need independently reviewed policies, operator approval and explicit actuator contracts."
          status="Not implemented"
        />
        <Boundary
          title="Semantic intelligence"
          detail="A license-cleared model, authorized representative footage, ground truth, uncertainty reporting, CPU/endurance measurements and human-factors evaluation are required."
          status="Evaluation gate"
        />
        <Boundary
          title="Identity capabilities"
          detail="Face, plate, biometric or cross-camera identity workflows require a separate purpose-limited design, permitted galleries, retention rules, measured error rates and governance."
          status="Disabled"
        />
        <Boundary
          title="Production assurance"
          detail="Signing, full dependency and vulnerability review, TLS/identity, penetration testing, backup drills, support ownership and customer acceptance remain release gates."
          status="Release gate"
        />
      </div>
      <div className="panel-foot">
        SURAKSHA does not infer these inputs from its appearance. The local workstation remains
        useful for authorized source inspection, bounded analysis, evidence references and explicit
        human review while commissioning evidence is assembled.
      </div>
    </Panel>
  )
}

function Boundary({ title, detail, status }) {
  return (
    <article className="boundary-card">
      <div className="eyebrow muted">{status}</div>
      <h3>{title}</h3>
      <p>{detail}</p>
    </article>
  )
}

function AuditHistory() {
  const desktopDownloadsBlocked = typeof window.surakshaDesktop?.desktopInfo === 'function'
  const [state, setState] = useState({ loading: true, events: [], error: '' })
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setState({ loading: true, events: [], error: '' })
    request('/audit', { signal: controller.signal })
      .then(({ events }) => {
        if (!controller.signal.aborted) setState({ loading: false, events, error: '' })
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setState({ loading: false, events: [], error: error.message })
      })
    return () => controller.abort()
  }, [version])
  function download() {
    // Export exactly what was fetched; no fabricated integrity or legal-admissibility claims.
    const blob = new Blob(
      [
        JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            scope: 'Latest 100 workspace events; not a full backup',
            events: state.events,
          },
          null,
          2,
        ),
      ],
      { type: 'application/json' },
    )
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'suraksha-workspace-audit.json'
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <Panel
      kicker="ACTUAL WORKSPACE EVENTS"
      title="Audit history"
      action={
        <div className="heading-actions">
          <button
            className="button"
            onClick={() => setVersion((v) => v + 1)}
            disabled={state.loading}
          >
            <RefreshCw size={14} />
            Refresh
          </button>
          <button
            className="button"
            disabled={
              desktopDownloadsBlocked || state.loading || !!state.error || !state.events.length
            }
            onClick={download}
          >
            <ArrowDownToLine size={14} />
            Export visible events
          </button>
        </div>
      }
    >
      {desktopDownloadsBlocked && (
        <div className="panel-body">
          <Notice>
            Desktop downloads are blocked. Native audit export is not yet available; the browser
            application supports this bounded export.
          </Notice>
        </div>
      )}
      {state.loading ? (
        <Loading label="Retrieving recorded actions…" />
      ) : state.error ? (
        <div className="panel-body">
          <Notice>{state.error}</Notice>
        </div>
      ) : state.events.length ? (
        <ol className="audit-list">
          {state.events.map((event) => (
            <li key={event.id}>
              <span className="audit-node" />
              <div>
                <div className="audit-event-title">
                  <strong>{event.action.replaceAll(/[._]/g, ' ')}</strong>
                  <time dateTime={event.occurredAt}>{formatTime(event.occurredAt)} IST</time>
                </div>
                <p>
                  {event.actor} ·{' '}
                  {typeof event.target === 'string' ? event.target : JSON.stringify(event.target)}
                </p>
                {event.details && (
                  <code className="audit-details">
                    {typeof event.details === 'string'
                      ? event.details
                      : JSON.stringify(event.details)}
                  </code>
                )}
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <EmptyState icon={ShieldCheck} title="No recorded events">
          <p>No audit events are available in this workspace.</p>
        </EmptyState>
      )}
      <div className="panel-foot">
        Latest 100 events · IST display, UTC storage. A JSON export is not a signed evidence
        package.
      </div>
    </Panel>
  )
}
