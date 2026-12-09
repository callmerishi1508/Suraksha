import React, { useEffect, useState } from 'react'
import { ArrowUpRight, FileSearch, Images, RefreshCw, Siren } from 'lucide-react'
import { EmptyState, Loading, Modal, Notice, PageHeading, Panel } from '../components/ui.jsx'
import { formatTime, request } from '../lib/api.js'
import { SavedFrame } from './Captures.jsx'
import './workstation.css'

const fraction = (value) =>
  typeof value === 'number' ? `${(value * 100).toFixed(1)}%` : 'Unmeasured'

export function Incidents({ site, user, csrfToken, incidentId, onNavigate }) {
  const [state, setState] = useState({ loading: !!site, incidents: [], incident: null, error: '' })
  const [revision, setRevision] = useState(0)
  const [filter, setFilter] = useState('open')
  useEffect(() => {
    if (!site) return
    const controller = new AbortController()
    let timer
    async function load() {
      if (controller.signal.aborted) return
      if (document.hidden) {
        timer = setTimeout(load, 2500)
        return
      }
      try {
        const { incidents } = await request(`/sites/${site.id}/incidents`, {
          signal: controller.signal,
        })
        const id = incidentId || incidents[0]?.id
        const detail = id ? await request(`/incidents/${id}`, { signal: controller.signal }) : null
        if (detail && detail.incident.siteId !== site.id)
          throw new Error(
            'This incident belongs to a different site. Select its authorized site before opening it.',
          )
        if (!controller.signal.aborted)
          setState({ loading: false, incidents, incident: detail?.incident ?? null, error: '' })
      } catch (error) {
        if (!controller.signal.aborted)
          setState({ loading: false, incidents: [], incident: null, error: error.message })
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 2500)
      }
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [site, incidentId, revision])
  // Drop displayed media at its retention deadline even if a subsequent probe is
  // stalled. Reads remain enforced by the server; the timer is presentation only.
  useEffect(() => {
    const expiresAt = Date.parse(state.incident?.evidenceExpiresAt)
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return
    const timer = setTimeout(() => setRevision((value) => value + 1), expiresAt - Date.now())
    return () => clearTimeout(timer)
  }, [state.incident?.evidenceExpiresAt])
  const visible = state.incidents.filter(
    (item) =>
      item.id === state.incident?.id ||
      filter === 'all' ||
      ['new', 'acknowledged', 'investigating'].includes(item.state),
  )
  return (
    <div className="page-stack incident-workspace">
      <PageHeading
        eyebrow={`INCIDENT WORKSPACE / ${site?.name || 'SELECT A SITE'}`}
        title="Incident review"
        description="Measured comparisons → derived event → supporting references → human disposition."
      >
        <button
          className="button"
          disabled={!site}
          onClick={() => setRevision((value) => value + 1)}
        >
          <RefreshCw size={14} /> Refresh incidents
        </button>
      </PageHeading>
      {!site ? (
        <Panel title="Select an authorized site">
          <EmptyState
            icon={Siren}
            title="Establish incident scope"
            action={
              <button className="button" onClick={() => onNavigate('Sites')}>
                Open site registry
              </button>
            }
          />
        </Panel>
      ) : state.loading ? (
        <Loading label="Loading scoped incident records…" />
      ) : state.error ? (
        <Notice>{state.error}</Notice>
      ) : (
        <div className="incident-workspace-grid">
          <Panel title="Derived review leads" kicker="LATEST 100 / SERVICE RECEIPT">
            <nav className="incident-filters" aria-label="Incident filter">
              {['open', 'all'].map((value) => (
                <button
                  className="button"
                  key={value}
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {value === 'open' ? 'Open leads' : 'All leads'}
                </button>
              ))}
            </nav>
            <div className="incident-workspace-list">
              {visible.map((item) => (
                <button
                  key={item.id}
                  aria-pressed={item.id === state.incident?.id}
                  onClick={() => onNavigate('Incidents', { incidentId: item.id })}
                >
                  <strong>{item.name}</strong>
                  <span>{item.sourceName}</span>
                  <small>
                    {item.state} ·{' '}
                    {item.event
                      ? formatTime(item.event.lastObservedAt)
                      : 'Legacy event not normalized'}
                  </small>
                </button>
              ))}
              {!visible.length && (
                <p className="field-help">
                  No matching review leads in this window. This does not establish scene safety.
                </p>
              )}
            </div>
          </Panel>
          {state.incident ? (
            <IncidentDetail
              key={state.incident.id}
              incident={state.incident}
              user={user}
              csrfToken={csrfToken}
              onRefresh={() => setRevision((value) => value + 1)}
              onNavigate={onNavigate}
            />
          ) : (
            <Panel title="No incident record">
              <EmptyState icon={Siren} title="No derived review leads">
                <p>
                  Run a separately authorized saved-frame analysis to create measured observations.
                  No semantic incidents are invented.
                </p>
                <button className="button" onClick={() => onNavigate('Analysis')}>
                  Open analysis lab
                </button>
              </EmptyState>
            </Panel>
          )}
        </div>
      )}
    </div>
  )
}

function IncidentDetail({ incident, user, csrfToken, onRefresh, onNavigate }) {
  const [frameId, setFrameId] = useState('')
  const [selectedEvidenceId, setSelectedEvidenceId] = useState('')
  const [bundle, setBundle] = useState(null)
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportResult, setExportResult] = useState(null)
  const evidence = incident.event?.evidence ?? []
  const livePayload =
    incident.event?.payload?.recordType === 'live_event' ? incident.event.payload : null
  const liveIncident = Boolean(livePayload)
  const semantic = incident.detectorVersion?.startsWith('semantic-') && !liveIncident
  const selected =
    evidence.find((item) => item.id === selectedEvidenceId) ||
    evidence.find((item) => item.frameId === frameId) ||
    evidence[0]
  const liveSegment = selected?.kind === 'source_video_segment'
  const retained =
    selected?.mediaStatus === 'retained' &&
    (liveSegment || Date.parse(selected.expiresAt) > Date.now())
  async function provenance() {
    setError('')
    try {
      if (liveIncident) {
        setBundle({
          type: 'live_incident_provenance',
          incident,
          note: 'Metadata only; source-video bytes remain available only through the verified scoped playback route.',
        })
      } else setBundle((await request(`/analyses/${incident.runId}/bundle`)).bundle)
    } catch (error) {
      setError(error.message)
    }
  }
  async function exportProvenance() {
    if (exporting) return
    setExporting(true)
    setError('')
    setExportResult(null)
    try {
      const result = await window.surakshaDesktop.exportIncidentProvenance({
        incidentId: incident.id,
        expectedRevision: incident.revision,
        csrfToken,
      })
      if (!result.ok && !result.canceled) throw new Error(result.message)
      if (result.ok) setExportResult(result)
    } catch (error) {
      setError(error.message)
    } finally {
      setExporting(false)
    }
  }
  return (
    <div className="page-stack">
      <Panel
        title={incident.name}
        kicker={`DERIVED / HUMAN STATE: ${incident.state.toUpperCase()}`}
        action={
          <button className="button" onClick={provenance}>
            <FileSearch size={14} /> View incident provenance
          </button>
        }
      >
        <div className="panel-body incident-summary">
          <span className="fact-label">INCIDENT REFERENCE</span>
          <code>{incident.id}</code>
          <p>
            {incident.sourceName} · {incident.sourceKind} · {incident.detectorVersion}
          </p>
          <p>Authorized purpose: {incident.purpose}</p>
          {!liveIncident && (
            <button
              className="text-link"
              onClick={() => onNavigate('Analysis', { runId: incident.runId })}
            >
              Open complete analysis and suppressed comparisons <ArrowUpRight size={13} />
            </button>
          )}
        </div>
      </Panel>
      {error && <Notice>{error}</Notice>}
      {user.role === 'admin' && window.surakshaDesktop?.exportIncidentProvenance && (
        <Panel title="Portable incident provenance" kicker="METADATA ONLY / AUDITED NATIVE EXPORT">
          <div className="panel-body">
            <p>
              Save this incident’s recorded comparisons, supporting-frame references and human
              review to a new JSON file. No images, video, signature or legal certification are
              included.
            </p>
            <p className="field-help">
              External copies persist after deletion or later review changes. The native picker
              chooses the destination; existing files and the installation directory are protected.
            </p>
            <button className="button" disabled={exporting} onClick={exportProvenance}>
              <FileSearch size={14} />{' '}
              {exporting ? 'Exporting incident metadata…' : 'Save incident provenance JSON'}
            </button>
            {exportResult && (
              <Notice kind="success">
                Saved {exportResult.filename} · {exportResult.bytes} bytes. Export recorded in
                audit. SHA-256: <code>{exportResult.sha256}</code>
              </Notice>
            )}
          </div>
        </Panel>
      )}
      {!incident.event ? (
        <Notice>
          This preserved legacy situation has no normalized event chain. Inspect its original
          analysis; no observations or evidence links are invented.
        </Notice>
      ) : (
        <>
          <Panel
            title="Supporting frame inspection"
            kicker={
              liveSegment
                ? 'FACT / SOURCE VIDEO SEGMENT · INTEGRITY CHECKED ON READ'
                : 'FACT / STORED DERIVATIVE · INTEGRITY CHECKED ON READ'
            }
          >
            <div className="panel-body">
              <div className="incident-frame-choices">
                {evidence.map((item) => (
                  <button
                    className="button"
                    key={item.id}
                    aria-pressed={item.id === selected?.id}
                    onClick={() => {
                      setSelectedEvidenceId(item.id)
                      setFrameId(item.frameId || '')
                    }}
                  >
                    <Images size={13} />{' '}
                    {item.kind === 'source_video_segment'
                      ? `Segment ${item.fileName}`
                      : `Frame ${item.frame?.sequence ?? 'unavailable'}`}
                  </button>
                ))}
              </div>
              {selected ? (
                <>
                  {retained && (selected.frame || liveSegment) ? (
                    <div
                      className="incident-frame"
                      style={{
                        aspectRatio: liveSegment
                          ? '16 / 9'
                          : `${selected.frame.width} / ${selected.frame.height}`,
                      }}
                    >
                      {liveSegment ? (
                        <video
                          controls
                          playsInline
                          preload="metadata"
                          src={`/api/live-recordings/${selected.id}`}
                          aria-label={`Source video segment ${selected.fileName}`}
                        />
                      ) : (
                        <SavedFrame
                          key={`${selected.captureId}:${selected.frameId}`}
                          captureId={selected.captureId}
                          frame={selected.frame}
                        />
                      )}
                      {!semantic && incident.config.zone && (
                        <div
                          className="incident-zone"
                          aria-label="Configured image rectangle, not an object detection"
                          style={{
                            left: `${incident.config.zone.x * 100}%`,
                            top: `${incident.config.zone.y * 100}%`,
                            width: `${incident.config.zone.width * 100}%`,
                            height: `${incident.config.zone.height * 100}%`,
                          }}
                        />
                      )}
                    </div>
                  ) : (
                    <Notice>
                      The supporting media is{' '}
                      {selected.mediaStatus === 'retained'
                        ? 'expired'
                        : selected.mediaStatus === 'unavailable'
                          ? 'unavailable or failed its integrity check'
                          : selected.mediaStatus}{' '}
                      Its reference remains; no replacement media is shown.
                    </Notice>
                  )}
                  <dl className="incident-provenance">
                    <div>
                      <dt>Frame reference</dt>
                      <dd>
                        <code>{liveSegment ? selected.fileName : selected.frameId}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>SHA-256</dt>
                      <dd>
                        <code>{selected.sha256}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>Service receipt</dt>
                      <dd>{formatTime(selected.receivedAt)} IST</dd>
                    </div>
                    <div>
                      <dt>Clock provenance</dt>
                      <dd>
                        {selected.frame?.decoderReceivedAt
                          ? `Decoder receipt ${formatTime(selected.frame.decoderReceivedAt)} IST · decoder sequence ${selected.frame.decoderSequence}`
                          : 'Browser-reported time is untrusted; camera sensor time is unavailable.'}
                      </dd>
                    </div>
                    <div>
                      <dt>Retention deadline</dt>
                      <dd>
                        {selected.expiresAt
                          ? `${formatTime(selected.expiresAt)} IST · analysis does not extend retention`
                          : 'Installation-managed live recording retention'}
                      </dd>
                    </div>
                  </dl>
                  <p className="field-help">
                    {semantic
                      ? 'This panel shows the stored derivative. Inspect detector boxes and temporary track trajectories in the complete analysis; no identity or calibrated physical location is established.'
                      : 'The rectangle is configured image geometry. No bounding box, tracked object, calibrated location or identity is inferred.'}
                  </p>
                </>
              ) : (
                <Notice>No supporting frame references are linked.</Notice>
              )}
            </div>
          </Panel>
          {liveIncident ? (
            <Panel title="Why this live review lead exists" kicker="DERIVED / LIVE EVENT">
              <div className="panel-body">
                <p>
                  {livePayload.payload?.explanation ||
                    'A bounded live detector and anonymous same-source track produced a review lead.'}
                </p>
                <dl className="incident-provenance">
                  <div>
                    <dt>Temporary track</dt>
                    <dd>
                      <code>{livePayload.trackId || 'unassigned'}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Detected category</dt>
                    <dd>{livePayload.payload?.category || 'unmeasured'}</dd>
                  </div>
                  <div>
                    <dt>Event kind</dt>
                    <dd>{livePayload.kind}</dd>
                  </div>
                </dl>
                <p className="field-help">
                  This is a human review lead from sampled live inference. It is not an identity,
                  intrusion, safety or intent determination.
                </p>
              </div>
            </Panel>
          ) : semantic ? (
            <Panel
              title="Why this incident exists"
              kicker="DERIVED / FACT → INFERENCE → INTERPRETATION"
            >
              <div className="panel-body">
                <p>
                  {incident.event.payload.why?.interpretation ||
                    'A detector and track-derived situation was recorded for human review.'}
                </p>
                <dl className="incident-provenance">
                  <div>
                    <dt>Track</dt>
                    <dd>
                      <code>{incident.event.payload.trackId}</code> ·{' '}
                      {incident.event.payload.category}
                    </dd>
                  </div>
                  <div>
                    <dt>Access correlation</dt>
                    <dd>
                      {incident.event.payload.accessCorrelation?.state || 'unmeasured'} ·{' '}
                      {incident.event.payload.accessCorrelation?.explanation ||
                        'No explanation recorded.'}
                    </dd>
                  </div>
                  <div>
                    <dt>Detections</dt>
                    <dd>
                      {incident.event.detections?.length || 0} linked detector outputs · confidence
                      remains model output
                    </dd>
                  </div>
                </dl>
                <ul className="incident-limits">
                  {incident.event.payload.why?.facts?.map((fact) => (
                    <li key={`fact-${fact}`}>FACT · {fact}</li>
                  ))}
                  {incident.event.payload.why?.inferences?.map((inference) => (
                    <li key={`inference-${inference}`}>INFERENCE · {inference}</li>
                  ))}
                </ul>
              </div>
            </Panel>
          ) : (
            <Panel
              title="Why this incident exists"
              kicker="DERIVED / DETERMINISTIC RULE · NOT CONFIDENCE"
            >
              <div className="panel-body">
                <p>
                  At least {incident.config.minConsecutive} adjacent comparisons met a ≥
                  {fraction(incident.config.changedFraction)} changed-zone rule at ≥
                  {incident.config.deltaThreshold}/255 grayscale delta. Gaps above{' '}
                  {incident.config.maximumGapMs} ms and global changes ≥65% suppress continuity.
                </p>
                <p className="field-help">
                  Receipt interval: {formatTime(incident.event.firstObservedAt)} →{' '}
                  {formatTime(incident.event.lastObservedAt)} IST. Peak changed-zone fraction{' '}
                  {fraction(incident.event.payload.peakZoneChangedFraction)} is a pixel measurement.
                </p>
              </div>
              <div className="table-scroll">
                <table className="analysis-table incident-comparisons">
                  <thead>
                    <tr>
                      <th>Comparison</th>
                      <th>Receipt gap</th>
                      <th>Zone change</th>
                      <th>Global change</th>
                      <th>Outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    {incident.event.observations.map((item) => (
                      <tr key={item.id}>
                        <td>
                          <button
                            className="text-link"
                            onClick={() => {
                              setSelectedEvidenceId('')
                              setFrameId(item.payload.frameId)
                            }}
                          >
                            Inspect comparison to frame {item.payload.sequence}
                          </button>
                        </td>
                        <td>{item.payload.gapMs} ms</td>
                        <td>{fraction(item.payload.zoneChangedFraction)}</td>
                        <td>{fraction(item.payload.globalChangedFraction)}</td>
                        <td>
                          {item.payload.reason} · {item.quality}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
        </>
      )}
      <Panel title="Human disposition" kicker="HUMAN REVIEW / REVISION-PROTECTED">
        <div className="panel-body">
          <IncidentReview
            incident={incident}
            user={user}
            csrfToken={csrfToken}
            onRefresh={onRefresh}
          />
        </div>
      </Panel>
      <Panel title="Interpretation and visibility limits" kicker="LIMITATION">
        <ul className="incident-limits">
          {incident.limitations.map((item) => (
            <li key={item}>{item}</li>
          ))}
          <li>
            Review records handling; it does not verify wrongdoing, authenticate camera origin or
            dispatch a response.
          </li>
          <li>
            Hashes check derivative byte consistency. They do not certify authenticity or legal
            chain of custody.
          </li>
        </ul>
      </Panel>
      {bundle && (
        <Modal title="Incident provenance references" onClose={() => setBundle(null)}>
          <Notice kind="info">
            One analysis run, including its other situations. Metadata only; no media backup,
            signature or certified case export.
          </Notice>
          <textarea
            className="analysis-bundle"
            aria-label="Incident provenance JSON"
            readOnly
            value={JSON.stringify(bundle, null, 2)}
          />
          <div className="modal-actions">
            <button className="button" onClick={() => setBundle(null)}>
              Close incident provenance
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

function IncidentReview({ incident, user, csrfToken, onRefresh }) {
  const [draft, setDraft] = useState({
    state: incident.state === 'new' ? 'acknowledged' : incident.state,
    note: incident.reviewNote || '',
    revision: incident.revision,
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const conflict = draft.revision < incident.revision
  const pending = draft.revision > incident.revision
  async function submit(event) {
    event.preventDefault()
    if (busy || conflict || pending) return
    setBusy(true)
    setError('')
    try {
      const result = await request(`/situations/${incident.id}/review`, {
        method: 'POST',
        csrfToken,
        body: { state: draft.state, note: draft.note, expectedRevision: draft.revision },
      })
      const saved =
        result.incident || result.run?.situations?.find((item) => item.id === incident.id)
      if (!saved) throw new Error('The review response did not include the saved incident.')
      setDraft({ state: saved.state, note: saved.reviewNote || '', revision: saved.revision })
      onRefresh()
    } catch (failure) {
      setError(failure.message)
      if (failure.code === 'REVIEW_CONFLICT') onRefresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="form-stack">
      <p>
        Saved state: <strong>{incident.state}</strong> · revision {incident.revision}
      </p>
      {incident.reviewedAt && (
        <p className="field-help">
          Reviewed by {incident.reviewedBy || 'Reviewer unavailable'} ·{' '}
          {formatTime(incident.reviewedAt)} IST
        </p>
      )}
      {user.role === 'admin' ? (
        <form className="form-stack" onSubmit={submit}>
          {conflict && (
            <Notice>
              Review changed elsewhere. Your draft is preserved.
              <button
                type="button"
                className="text-link"
                onClick={() => {
                  setDraft({
                    state: incident.state === 'new' ? 'acknowledged' : incident.state,
                    note: incident.reviewNote || '',
                    revision: incident.revision,
                  })
                  setError('')
                }}
              >
                Load latest incident review
              </button>
            </Notice>
          )}
          {pending && <p role="status">Review saved. Waiting for current incident state…</p>}
          <label>
            Incident disposition
            <select
              value={draft.state}
              disabled={busy || pending || conflict}
              onChange={(event) => setDraft({ ...draft, state: event.target.value })}
            >
              {['acknowledged', 'investigating', 'dismissed', 'resolved'].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <label>
            Incident review note
            <textarea
              maxLength={500}
              value={draft.note}
              disabled={busy || pending || conflict}
              onChange={(event) => setDraft({ ...draft, note: event.target.value })}
            />
          </label>
          <button className="button primary" disabled={busy || pending || conflict}>
            {busy ? 'Saving review…' : 'Save incident review'}
          </button>
        </form>
      ) : (
        <p>
          {incident.reviewNote || 'No human note recorded.'} Administrator permission is required to
          change disposition.
        </p>
      )}
      {error && <Notice>{error}</Notice>}
    </div>
  )
}
