import React, { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Activity,
  ArrowUpRight,
  Cable,
  Camera,
  CameraOff,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Crosshair,
  FileCheck2,
  Gauge,
  Radio,
  RefreshCw,
  ServerCog,
  Shield,
  X,
} from 'lucide-react'
import { EmptyState, Loading, Notice } from '../components/ui.jsx'
import { formatTime, request } from '../lib/api.js'
import { REPORT_TYPES, REVIEW_STATES } from '../lib/reports.js'
import { SavedFrame } from './Captures.jsx'
import './operations.css'

function useCommandRecords(site, revision) {
  const [state, setState] = useState({ loading: !!site, data: null, error: '', checkedAt: null })
  useEffect(() => {
    if (!site) return
    const controller = new AbortController()
    let pending = false
    async function load() {
      if (pending || document.visibilityState === 'hidden') return
      pending = true
      setState((current) => ({ ...current, loading: true }))
      try {
        const endpoint = `/sites/${site.id}`
        const [sources, captures, integrations, reports, network, incidents, health] =
          await Promise.all([
            ...['sources', 'captures', 'integrations', 'reports', 'network-sources'].map((part) =>
              request(`${endpoint}/${part}`, { signal: controller.signal }),
            ),
            request(`${endpoint}/incidents`, { signal: controller.signal }),
            request(`${endpoint}/health`, { signal: controller.signal }),
          ])
        if (!controller.signal.aborted)
          setState({
            loading: false,
            data: {
              ...captures,
              ...integrations,
              ...reports,
              ...incidents,
              health,
              sources: [...sources.sources, ...network.sources],
            },
            error: '',
            checkedAt: new Date().toISOString(),
          })
      } catch (error) {
        if (!controller.signal.aborted)
          setState({
            loading: false,
            data: null,
            error:
              error.status === 404
                ? 'The operational event bridge is unavailable. Restart the updated API; no demonstration reports or camera states are substituted.'
                : error.message,
            checkedAt: null,
          })
      } finally {
        pending = false
      }
    }
    void load()
    const timer = window.setInterval(load, 10000)
    const visible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    document.addEventListener('visibilitychange', visible)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [site, revision])
  return state
}

export function Command({ site, user, csrfToken, onNavigate }) {
  const [revision, setRevision] = useState(0)
  const state = useCommandRecords(site, revision)
  const [selectedReport, setSelectedReport] = useState('')
  const [selectedIncident, setSelectedIncident] = useState('')
  const [sourceId, setSourceId] = useState('')
  const [filter, setFilter] = useState('new')
  const data = state.data
  const reports =
    data?.reports.filter((report) => filter === 'all' || report.state === filter) || []
  const report = reports.find((item) => item.id === selectedReport) || reports[0] || null
  const incidents = data?.incidents || []
  const incident = incidents.find((item) => item.id === selectedIncident) || incidents[0] || null
  const sources = data?.sources || []
  const source =
    sources.find((item) => item.id === sourceId) ||
    sources.find((item) => item.id === report?.sourceId) ||
    sources[0] ||
    null
  const captures =
    data?.captures.filter(
      (item) =>
        item.sourceId === source?.id &&
        item.frameCount > 0 &&
        !['deleted', 'expired'].includes(item.state) &&
        Date.parse(item.expiresAt) > Date.now(),
    ) || []
  const capture = captures[0] || null
  return (
    <div className="command-workspace">
      <header className="command-heading">
        <div>
          <div className="eyebrow">SURAKSHA / OPERATIONAL INTELLIGENCE</div>
          <h1>
            Operational command<span>.</span>
          </h1>
          <p>
            {site
              ? `${site.name} · ${site.region}`
              : 'Select a site to establish an operational context.'}
          </p>
        </div>
        <div className="command-heading-actions">
          <div className="command-deployment">
            <Shield size={13} />
            LOCAL / NOT COMMISSIONED
          </div>
          <button
            className="button"
            onClick={() => setRevision((value) => value + 1)}
            disabled={!site || state.loading}
          >
            <RefreshCw size={14} />
            {state.loading ? 'Synchronizing…' : 'Refresh command'}
          </button>
        </div>
      </header>
      {!site ? (
        <section className="ops-panel command-no-site">
          <EmptyState
            icon={Crosshair}
            title="Choose your operational scope"
            action={
              <button className="button primary" onClick={() => onNavigate('Sites')}>
                Select or register a site
              </button>
            }
          >
            <p>
              Authorized sources and external reports appear here only after configuration. No
              cameras, incidents, targets or threat scores are fabricated.
            </p>
          </EmptyState>
        </section>
      ) : state.loading && !data ? (
        <Loading label="Synchronizing site records and external reports…" />
      ) : state.error ? (
        <Notice>{state.error}</Notice>
      ) : (
        data && (
          <>
            <div className="command-brief">
              <div>
                <span className="brief-code">01 / CONTEXT</span>
                <strong>{sources.length}</strong>
                <span>Registered sources</span>
              </div>
              <div>
                <span className="brief-code">02 / INTAKE</span>
                <strong>{data.health?.sources.activeNetworkLeases ?? 0}</strong>
                <span>Active network leases · measured</span>
              </div>
              <div>
                <span className="brief-code">03 / REVIEW</span>
                <strong>{data.health?.incidents.open ?? incidents.length}</strong>
                <span>Open derived incidents</span>
              </div>
              <div>
                <span className="brief-code">04 / RECORD</span>
                <strong data-testid="new-report-count">{data.counts.new}</strong>
                <span>External reports awaiting review</span>
              </div>
            </div>
            <div className="ops-sync-line">
              <span>
                <Radio size={12} />
                RECORD SYNC /{' '}
                {state.checkedAt ? `${formatTime(state.checkedAt)} IST` : 'UNAVAILABLE'}
              </span>
              <span>10 s visible-tab polling · not a live surveillance stream</span>
            </div>
            <div className="command-signal-row">
              <IncidentQueue
                incidents={incidents}
                selectedId={incident?.id || ''}
                onSelect={setSelectedIncident}
              />
              <HealthStatus health={data.health} onNavigate={onNavigate} />
            </div>
            {incident && (
              <IncidentInspector
                key={`${incident.id}:${incident.revision}`}
                id={incident.id}
                onNavigate={onNavigate}
              />
            )}
            <div className="command-grid">
              <aside className="ops-panel source-desk">
                <OpsHeader code="A" title="Source desk" meta="REGISTERED CONTEXT" />
                <div className="source-desk-list">
                  {sources.length ? (
                    sources.map((item, index) => (
                      <button
                        key={item.id}
                        aria-pressed={item.id === source?.id}
                        onClick={() => setSourceId(item.id)}
                      >
                        <span className="source-index">{String(index + 1).padStart(2, '0')}</span>
                        <Camera size={15} />
                        <span>
                          <strong>{item.name}</strong>
                          <small>
                            {item.kind === 'rtsp' ? 'RTSP registration' : 'Browser source'} · health
                            unverified
                          </small>
                        </span>
                        <ChevronRight size={13} />
                      </button>
                    ))
                  ) : (
                    <div className="ops-inset-empty">
                      <CameraOff size={25} />
                      <strong>No sources registered</strong>
                      <p>No scene visibility has been established.</p>
                    </div>
                  )}
                </div>
                <button className="ops-bottom-action" onClick={() => onNavigate('Cameras')}>
                  Open camera sources
                  <ArrowUpRight size={14} />
                </button>
                <div className="source-scope-note">
                  <div className="eyebrow">SITE BOUNDARY</div>
                  <strong>{site.region}</strong>
                  <p>
                    Registration is not hardware identity or geolocation. This list is not a map or
                    a claim of site coverage.
                  </p>
                </div>
              </aside>
              <section className="ops-panel scene-desk">
                <OpsHeader
                  code="B"
                  title={source?.name || 'Scene workspace'}
                  meta="PERSISTED SAMPLE REVIEW"
                />
                <div className="scene-visibility">
                  <span>VISIBILITY NOT ESTABLISHED</span>
                  <span>Continuous ingestion not commissioned</span>
                </div>
                <div className="command-scene">
                  {capture ? (
                    <LatestSample key={capture.id} capture={capture} />
                  ) : (
                    <div className="scene-unavailable">
                      <span className="scene-corner top-left" />
                      <span className="scene-corner top-right" />
                      <span className="scene-corner bottom-left" />
                      <span className="scene-corner bottom-right" />
                      <CameraOff size={44} strokeWidth={1} />
                      <strong>
                        {source
                          ? 'No retained sample for this source'
                          : 'Awaiting an authorized source'}
                      </strong>
                      <p>
                        No live view is opened by this panel. Use the camera wall for authorized
                        RTSP viewing, or Cameras for browser-local preview; saving remains separate.
                      </p>
                      <span className="scene-boundary-label">
                        NO SYNTHETIC VIDEO / NO INFERENCE
                      </span>
                    </div>
                  )}
                </div>
                <div className="scene-action-line">
                  <span>
                    <Clock3 size={13} />
                    {capture
                      ? `Sample started ${formatTime(capture.startedAt)} IST`
                      : 'Source capture time unavailable'}
                  </span>
                  <button
                    className="text-link"
                    onClick={() =>
                      onNavigate(
                        capture ? 'Captures' : source?.kind === 'rtsp' ? 'Wall' : 'Cameras',
                      )
                    }
                  >
                    {capture
                      ? 'Open saved capture review'
                      : source?.kind === 'rtsp'
                        ? 'Open live camera wall'
                        : 'Open preview controls'}
                    <ArrowUpRight size={13} />
                  </button>
                </div>
                <p className="scene-context-warning">
                  Retained scene context only. No evidence link or event-time match to a report is
                  established.
                </p>
                <div className="scene-principles">
                  <div>
                    <FileCheck2 size={17} />
                    <strong>Reports are assertions</strong>
                    <p>External intake is not an independently verified observation.</p>
                  </div>
                  <div>
                    <Shield size={17} />
                    <strong>Human review remains explicit</strong>
                    <p>No automatic dispatch, target identification or enforcement.</p>
                  </div>
                </div>
              </section>
              <section className="ops-panel reports-desk">
                <OpsHeader code="C" title="Incoming reports" meta="EXTERNAL / UNVERIFIED" />
                <nav className="report-filters" aria-label="Report review filter">
                  {[
                    ['new', 'New'],
                    ['acknowledged', 'Acknowledged'],
                    ['dismissed', 'Dismissed'],
                    ['all', 'All'],
                  ].map(([value, label]) => (
                    <button
                      key={value}
                      aria-pressed={filter === value}
                      onClick={() => {
                        setFilter(value)
                        setSelectedReport('')
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </nav>
                <div className="report-queue">
                  {reports.length ? (
                    reports.map((item) => (
                      <button
                        className="report-entry"
                        key={item.id}
                        aria-pressed={report?.id === item.id}
                        aria-controls="report-assessment"
                        onClick={() => {
                          setSelectedReport(item.id)
                          setSourceId(item.sourceId || '')
                          const assessment = document.getElementById('report-assessment')
                          assessment?.focus({ preventScroll: true })
                          assessment?.scrollIntoView({ block: 'start' })
                        }}
                      >
                        <div>
                          <span className={`report-state ${item.state}`}>
                            {REVIEW_STATES[item.state]}
                          </span>
                          <small>{formatTime(item.receivedAt)} IST</small>
                        </div>
                        <strong>{REPORT_TYPES[item.type] || 'External operational report'}</strong>
                        <p>{item.summary}</p>
                        <span className="report-origin">
                          {item.integrationName}
                          <ChevronRight size={12} />
                        </span>
                      </button>
                    ))
                  ) : (
                    <div className="ops-inset-empty">
                      <Activity size={27} strokeWidth={1.3} />
                      <strong>
                        {filter === 'new'
                          ? 'No reports awaiting review'
                          : 'No matching reports in this window'}
                      </strong>
                      <p>
                        This is not a declaration that the scene is safe or empty. Reports require
                        an authorized, publishing upstream adapter.
                      </p>
                      <button className="text-link" onClick={() => onNavigate('Integrations')}>
                        Configure event intake
                        <ArrowUpRight size={13} />
                      </button>
                    </div>
                  )}
                </div>
                <div className="ops-panel-foot">
                  Latest 100 by service receipt. Filters apply to this window; counts above cover
                  all retained site reports.
                </div>
              </section>
            </div>
            <section
              id="report-assessment"
              className="ops-panel report-review"
              tabIndex={-1}
              aria-label="Report assessment"
            >
              <OpsHeader
                code="D"
                title="Report assessment"
                meta="HUMAN DISPOSITION / NOT VERIFICATION"
              />
              {report ? (
                <ReportReview
                  key={report.id}
                  report={report}
                  user={user}
                  csrfToken={csrfToken}
                  onSaved={() => setRevision((value) => value + 1)}
                />
              ) : (
                <div className="report-review-empty">
                  <Crosshair size={23} />
                  <span>
                    Select an incoming report to inspect its origin, timestamps and review state.
                  </span>
                  <button className="text-link" onClick={() => onNavigate('Integrations')}>
                    <Cable size={14} />
                    Open existing-system integrations
                  </button>
                </div>
              )}
            </section>
          </>
        )
      )}
    </div>
  )
}

function OpsHeader({ code, title, meta }) {
  return (
    <header className="ops-panel-header">
      <span className="desk-code">{code}</span>
      <div>
        <h2>{title}</h2>
        <span>{meta}</span>
      </div>
    </header>
  )
}

function IncidentQueue({ incidents, selectedId, onSelect }) {
  return (
    <section className="ops-panel incident-queue-panel">
      <OpsHeader code="E" title="Incident queue" meta="DERIVED / HUMAN REVIEW" />
      {incidents.length ? (
        <div className="incident-queue">
          {incidents.slice(0, 8).map((incident) => (
            <button
              className="incident-entry"
              key={incident.id}
              aria-pressed={incident.id === selectedId}
              onClick={() => onSelect(incident.id)}
            >
              <span className={`incident-marker ${incident.state}`} />
              <span className="incident-entry-copy">
                <strong>{incident.name}</strong>
                <small>
                  {incident.event?.kind || 'Event unavailable'} · {incident.sourceName}
                </small>
                <small>
                  {incident.event?.lastObservedAt
                    ? formatTime(incident.event.lastObservedAt)
                    : 'Receipt time unavailable'}{' '}
                  IST
                </small>
              </span>
              <span className={`incident-state ${incident.state}`}>{incident.state}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="ops-inset-empty incident-empty">
          <CheckCircle2 size={26} />
          <strong>No derived incidents in this site</strong>
          <p>This is not a declaration of scene safety. No qualifying event is recorded.</p>
        </div>
      )}
      <div className="ops-panel-foot">
        Only persisted configured-zone visual-change situations appear here. No semantic alerts are
        substituted.
      </div>
    </section>
  )
}

function HealthStatus({ health, onNavigate }) {
  if (!health)
    return (
      <section className="ops-panel health-status-panel">
        <OpsHeader code="F" title="System status" meta="NOT MEASURED" />
        <div className="health-status-body">
          <Notice>Current site health is unavailable. No status is substituted.</Notice>
        </div>
      </section>
    )
  const statusLabel = health.status.toUpperCase().replace('_', ' ')
  return (
    <section className="ops-panel health-status-panel">
      <OpsHeader code="F" title="System status" meta="MEASURED LOCAL STATE" />
      <div className="health-status-body">
        <div className={`health-status-banner ${health.status}`}>
          {health.status === 'operational' ? (
            <CheckCircle2 size={18} />
          ) : (
            <AlertTriangle size={18} />
          )}
          <strong>{statusLabel}</strong>
          <span>{formatTime(health.checkedAt)} IST</span>
        </div>
        <div className="health-facts">
          <HealthFact label="Registered sources" value={health.sources.registered} />
          <HealthFact label="Network leases" value={health.sources.activeNetworkLeases} />
          <HealthFact label="Open incidents" value={health.incidents.open} />
          <HealthFact label="Stored frames" value={health.captures.frames} />
          <HealthFact
            label="Decoder"
            value={health.decoder.configured ? 'Configured' : 'Unavailable'}
          />
        </div>
        <p className="health-boundary">
          Health is service/storage/lease state. It is not camera coverage, model accuracy, threat
          or safety.
        </p>
        <button className="text-link" onClick={() => onNavigate('System')}>
          <ServerCog size={13} /> Open system and recovery details
        </button>
      </div>
    </section>
  )
}

function HealthFact({ label, value }) {
  return (
    <div>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function IncidentInspector({ id, onNavigate }) {
  const [state, setState] = useState({ loading: true, incident: null, error: '' })
  useEffect(() => {
    const controller = new AbortController()
    request(`/incidents/${id}`, { signal: controller.signal })
      .then((detail) => {
        if (!controller.signal.aborted)
          setState({ loading: false, incident: detail.incident, error: '' })
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setState({ loading: false, incident: null, error: error.message })
      })
    return () => controller.abort()
  }, [id])
  return (
    <section className="ops-panel incident-inspector">
      <OpsHeader code="G" title="Why this incident exists" meta="FACT / DERIVED / LIMITATION" />
      {state.loading ? (
        <Loading label="Loading incident chain…" />
      ) : state.error ? (
        <div className="health-status-body">
          <Notice>{state.error}</Notice>
        </div>
      ) : state.incident ? (
        <div className="incident-inspector-body">
          <div className="incident-explanation-grid">
            <div>
              <span className="fact-label">DERIVED EVENT</span>
              <strong>{state.incident.event?.kind || 'Event unavailable'}</strong>
              <p>
                {state.incident.event?.firstObservedAt && state.incident.event?.lastObservedAt
                  ? `${formatTime(state.incident.event.firstObservedAt)} → ${formatTime(state.incident.event.lastObservedAt)} IST`
                  : 'Observed interval unavailable'}
              </p>
            </div>
            <div>
              <span className="fact-label">SOURCE</span>
              <strong>{state.incident.sourceName}</strong>
              <p>
                {state.incident.sourceKind} · {state.incident.purpose}
              </p>
            </div>
            <div>
              <span className="fact-label">OBSERVATIONS</span>
              <strong>{state.incident.event?.observations?.length ?? 0}</strong>
              <p>Versioned measured comparisons linked to this event.</p>
            </div>
            <div>
              <span className="fact-label">EVIDENCE REFERENCES</span>
              <strong>{state.incident.event?.evidence?.length ?? 0}</strong>
              <p>
                {state.incident.event?.evidence?.length
                  ? 'Retention is checked per frame.'
                  : 'No supporting frame reference is available.'}
              </p>
            </div>
          </div>
          <div className="incident-observation-list">
            {state.incident.event?.observations?.map((observation) => (
              <div key={observation.id}>
                <span className="fact-label">
                  OBSERVATION {String(observation.ordinal + 1).padStart(2, '0')}
                </span>
                <strong>{observation.quality}</strong>
                <small>
                  {formatTime(observation.receivedAt)} IST · {observation.detectorVersion}
                </small>
              </div>
            ))}
          </div>
          <div className="incident-limitations">
            <AlertTriangle size={15} />
            <span>{state.incident.limitations.join(' ')}</span>
          </div>
          <div className="incident-inspector-actions">
            <button
              className="button primary"
              onClick={() => onNavigate('Incidents', { incidentId: id })}
            >
              <Gauge size={14} /> Open full incident review
            </button>
            <span>
              {state.incident.event?.evidence?.length
                ? 'Supporting frame references are available in Evidence while their media is retained.'
                : 'Supporting media may be expired or unavailable; no substitute image is shown.'}
            </span>
          </div>
        </div>
      ) : null}
    </section>
  )
}

function LatestSample({ capture }) {
  const [state, setState] = useState({ loading: true, frame: null, error: '' })
  useEffect(() => {
    const controller = new AbortController()
    request(`/captures/${capture.id}`, { signal: controller.signal })
      .then(({ frames }) => {
        if (!controller.signal.aborted)
          setState({ loading: false, frame: frames.at(-1) || null, error: '' })
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setState({ loading: false, frame: null, error: error.message })
      })
    return () => controller.abort()
  }, [capture.id, capture.frameCount])
  if (state.loading) return <Loading label="Retrieving a saved derivative sample…" />
  if (state.error) return <Notice>{state.error}</Notice>
  if (!state.frame)
    return (
      <div className="ops-inset-empty">
        <CameraOff size={28} />
        <strong>The sample is no longer retained</strong>
        <p>Refresh Command to check current capture state.</p>
      </div>
    )
  return (
    <>
      <SavedFrame key={state.frame.id} captureId={capture.id} frame={state.frame} />
      <div className="sample-context-strip">
        <span>SAVED DERIVATIVE / NOT LIVE</span>
        <span>
          {state.frame.width} × {state.frame.height} · frame {state.frame.sequence}
        </span>
      </div>
    </>
  )
}
function reviewSnapshot(report) {
  return JSON.stringify({ state: report.state, note: report.reviewNote, at: report.reviewedAt })
}
function ReportReview({ report, user, csrfToken, onSaved }) {
  const [note, setNote] = useState(report.reviewNote || '')
  const [basis, setBasis] = useState(() => reviewSnapshot(report))
  const current = reviewSnapshot(report)
  const previous = useRef(current)
  const [pending, setPending] = useState(false)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  useEffect(() => {
    if (previous.current !== current) {
      previous.current = current
      if (pending) setPending(false)
    }
  }, [current, pending])
  const stale = !pending && current !== basis
  async function review(state) {
    if (busy || pending || stale) return
    setBusy(true)
    setError('')
    try {
      const result = await request(`/reports/${report.id}/review`, {
        method: 'POST',
        csrfToken,
        body: { state, note, expectedReview: JSON.parse(basis) },
      })
      const committed = reviewSnapshot(result.report)
      setBasis(committed)
      setPending(committed !== current)
      onSaved()
    } catch (failure) {
      setError(failure.message)
      if (failure.code === 'REVIEW_CONFLICT') onSaved()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="report-review-body">
      <div className="report-assessment">
        <div className="report-classification">EXTERNAL REPORT / UNVERIFIED</div>
        <h3>{REPORT_TYPES[report.type] || report.type}</h3>
        <p className="report-full-summary">{report.summary}</p>
        <dl className="report-provenance">
          <div>
            <dt>Feed</dt>
            <dd>{report.integrationName}</dd>
          </div>
          <div>
            <dt>Reported event time</dt>
            <dd>{formatTime(report.occurredAt)} IST · upstream clock, unverified</dd>
          </div>
          <div>
            <dt>Service receipt</dt>
            <dd>{formatTime(report.receivedAt)} IST</dd>
          </div>
          <div>
            <dt>Location descriptor</dt>
            <dd>{report.location || 'Not supplied'} · not verified geolocation</dd>
          </div>
          <div>
            <dt>External reference</dt>
            <dd className="mono">{report.externalId}</dd>
          </div>
          <div>
            <dt>Source binding</dt>
            <dd className="mono">{report.sourceId || 'Site-level feed; no camera binding'}</dd>
          </div>
        </dl>
      </div>
      <div className="review-controls">
        <div className="eyebrow">OPERATOR DISPOSITION</div>
        <strong className={`review-state-text ${report.state}`}>
          {REVIEW_STATES[report.state]}
        </strong>
        {report.reviewedAt && (
          <p>
            Reviewed by {report.reviewedBy} · {formatTime(report.reviewedAt)} IST
          </p>
        )}
        {user.role === 'admin' ? (
          <>
            {stale && (
              <Notice
                action={
                  <button
                    className="button"
                    onClick={() => {
                      setBasis(current)
                      setNote(report.reviewNote || '')
                      setError('')
                    }}
                  >
                    Load latest review
                  </button>
                }
              >
                The saved review changed while this form was open. Load it before submitting; your
                draft has not been committed.
              </Notice>
            )}
            {pending && <p role="status">Review saved. Synchronizing its latest state…</p>}
            <label>
              Review note
              <textarea
                value={note}
                onChange={(event) => setNote(event.target.value)}
                maxLength={500}
                disabled={busy || pending || stale}
                placeholder="Record the operational assessment without personal identifiers or accusations."
              />
            </label>
            <div className="review-actions">
              <button
                className="button"
                disabled={busy || pending || stale}
                onClick={() => review('acknowledged')}
              >
                <Check size={14} />
                Acknowledge report
              </button>
              <button
                className="button"
                disabled={busy || pending || stale}
                onClick={() => review('dismissed')}
              >
                <X size={14} />
                Dismiss report
              </button>
            </div>
          </>
        ) : (
          <p>
            Administrator review permission is required. Current saved note:{' '}
            {report.reviewNote || 'None'}
          </p>
        )}
        {error && <Notice>{error}</Notice>}
        <p className="review-disclaimer">
          Acknowledgement records human handling, not proof of the report. Dismissal is not a
          finding that nothing occurred. Neither action changes the upstream system or dispatches a
          response.
        </p>
      </div>
    </div>
  )
}
