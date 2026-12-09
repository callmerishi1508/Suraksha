import React, { useEffect, useState } from 'react'
import { Activity, FileSearch, FlaskConical, Images, RefreshCw, Trash2 } from 'lucide-react'
import { EmptyState, Loading, Modal, Notice, PageHeading, Panel } from '../components/ui.jsx'
import { request, formatTime } from '../lib/api.js'
import { SavedFrame } from './Captures.jsx'
import './prototype.css'

const TITLES = {
  Analysis: 'Analysis lab',
  Situations: 'Derived situations',
  Investigate: 'Investigation timeline',
  Evidence: 'Evidence references',
}
const percentage = (value) =>
  typeof value === 'number' ? `${(value * 100).toFixed(1)}%` : 'Unmeasured'
const FAILURE_EXPLANATIONS = Object.freeze({
  SEMANTIC_FRAME_DIMENSIONS:
    'One or more decoded frames exceed the bounded 1280×1280 semantic input contract. No resize or substitute inference was applied.',
  SEMANTIC_FRAME_INVALID:
    'A retained frame is not a valid supported PNG input. No substitute inference was applied.',
  SEMANTIC_MODEL_UNAVAILABLE:
    'The verified semantic model artifact is unavailable to this local API. No inference was committed.',
  SEMANTIC_MODEL_LOAD_FAILED:
    'The verified model was found, but its runtime session could not be created. No inference was committed; retry after resolving the provider or runtime failure.',
  SEMANTIC_INFERENCE_TIMEOUT:
    'Semantic inference exceeded the configured time boundary. No partial inference was committed.',
})
export function Prototype({ site, user, csrfToken, onNavigate, mode = 'Analysis', runId = '' }) {
  const [state, setState] = useState({ loading: !!site, runs: [], captures: [], error: '' })
  const [selected, setSelected] = useState(runId),
    [revision, setRevision] = useState(0),
    [starting, setStarting] = useState(false)
  const key = `suraksha:analysis:${site?.id}`
  useEffect(() => {
    if (!site) return
    const controller = new AbortController()
    let timer
    async function load() {
      if (controller.signal.aborted) return
      if (document.hidden) {
        timer = setTimeout(load, 1500)
        return
      }
      try {
        const [runs, captures] = await Promise.all([
          request(`/sites/${site.id}/analyses`, { signal: controller.signal }),
          request(`/sites/${site.id}/captures`, { signal: controller.signal }),
        ])
        if (runId && !runs.runs.some((run) => run.id === runId))
          throw new Error(
            'The selected analysis is unavailable in this site. No other run has been substituted.',
          )
        if (!controller.signal.aborted) {
          setState({ ...runs, captures: captures.captures, loading: false, error: '' })
          setSelected((id) => {
            let remembered = ''
            try {
              remembered = sessionStorage.getItem(key) || ''
            } catch {
              /* optional UI selection */
            }
            return runs.runs.some((run) => run.id === (id || runId || remembered))
              ? id || runId || remembered
              : runs.runs[0]?.id || ''
          })
        }
      } catch (error) {
        if (!controller.signal.aborted)
          setState({ loading: false, runs: [], captures: [], error: error.message })
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 1500)
      }
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [site, key, revision, runId])
  function choose(id) {
    setSelected(id)
    try {
      sessionStorage.setItem(key, id)
    } catch {
      /* optional UI selection */
    }
  }
  const runs = mode === 'Situations' ? state.runs.filter((run) => run.episodeCount > 0) : state.runs
  const current = runs.find((run) => run.id === selected) || runs[0]
  const captures = state.captures.filter(
    (capture) =>
      capture.state === 'closed' &&
      capture.frameCount >= 3 &&
      Date.parse(capture.expiresAt) > Date.now(),
  )
  return (
    <div className="page-stack prototype-workspace">
      <PageHeading
        eyebrow={`LOCAL PROTOTYPE / ${site?.name || 'SELECT A SITE'}`}
        title={TITLES[mode]}
        description="Retained samples → measured zone change → explainable review lead → supporting frames. No semantic identity, intent or safety determination."
      >
        <button
          className="button"
          onClick={() => setRevision((value) => value + 1)}
          disabled={!site || state.loading}
        >
          <RefreshCw size={15} />
          Refresh
        </button>
        {site && user.role === 'admin' && (
          <button
            className="button primary"
            onClick={() => setStarting(true)}
            disabled={!!state.error || state.loading}
          >
            <FlaskConical size={15} />
            Analyze saved capture
          </button>
        )}
      </PageHeading>
      <nav className="section-tabs" aria-label="Prototype workflow">
        {['Analysis', 'Situations', 'Investigate', 'Evidence'].map((item) => (
          <button
            key={item}
            aria-current={mode === item ? 'page' : undefined}
            onClick={() => onNavigate(item)}
          >
            {TITLES[item]}
          </button>
        ))}
      </nav>
      <Notice kind="info">
        PROTOTYPE: visual-change mode measures pixels; semantic mode derives detections and
        temporary tracks. Neither establishes identity, intent or danger. Sampling can miss
        activity; no lead does not mean a safe or empty scene. Evidence expiry is not extended by
        analysis.
      </Notice>
      {!site ? (
        <Panel title="Select a site">
          <EmptyState
            icon={FlaskConical}
            title="Choose the authorized operational context"
            action={
              <button className="button" onClick={() => onNavigate('Sites')}>
                Open site registry
              </button>
            }
          />
        </Panel>
      ) : state.loading ? (
        <Loading label="Loading actual analysis records…" />
      ) : state.error ? (
        <Notice>{state.error}</Notice>
      ) : (
        <>
          {!state.decoderConfigured && (
            <Notice>
              Visual-change analysis requires an approved local FFmpeg runtime. Semantic analysis
              uses the verified local ONNX model and decodes retained PNGs directly.
            </Notice>
          )}
          {!runs.length ? (
            <Panel title="No analysis records in this view">
              <EmptyState
                icon={Activity}
                title={
                  mode === 'Situations' ? 'No derived review leads' : 'No analyses have been run'
                }
                action={
                  <button
                    className="button"
                    onClick={() => onNavigate(mode === 'Situations' ? 'Analysis' : 'Cameras')}
                  >
                    {mode === 'Situations' ? 'Open analysis lab' : 'Capture authorized samples'}
                  </button>
                }
              >
                <p>
                  {mode === 'Situations'
                    ? 'This is not a declaration of scene safety. Inspect the actual runs and visibility limits.'
                    : 'Close a 3–30-frame sampled capture, then separately authorize zone analysis. No samples or situations are invented.'}
                </p>
              </EmptyState>
            </Panel>
          ) : (
            <div className="prototype-grid">
              <aside>
                <Panel
                  title={mode === 'Situations' ? 'Review leads' : 'Run history'}
                  kicker="LATEST 100 SITE RUNS"
                >
                  <div className="source-list">
                    {runs.map((run) => (
                      <button
                        className="source-choice"
                        key={run.id}
                        aria-pressed={run.id === current?.id}
                        onClick={() => choose(run.id)}
                      >
                        <Activity size={16} />
                        <span>
                          <strong>{run.name}</strong>
                          <small>
                            {run.state} · {run.episodeCount} derived leads
                          </small>
                          <small>{formatTime(run.createdAt)} IST</small>
                        </span>
                      </button>
                    ))}
                  </div>
                </Panel>
              </aside>
              {current && (
                <RunDetail
                  key={current.id}
                  id={current.id}
                  mode={mode}
                  user={user}
                  csrfToken={csrfToken}
                  onChanged={() => setRevision((value) => value + 1)}
                />
              )}
            </div>
          )}
        </>
      )}
      {starting && (
        <StartAnalysis
          captures={captures}
          csrfToken={csrfToken}
          site={site}
          onClose={() => setStarting(false)}
          onStarted={(run) => {
            choose(run.id)
            setStarting(false)
            setRevision((value) => value + 1)
            onNavigate('Analysis')
          }}
        />
      )}
    </div>
  )
}
function StartAnalysis({ captures, site, csrfToken, onClose, onStarted }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const form = new FormData(event.currentTarget)
    try {
      const { run } = await request(`/sites/${site.id}/analyses`, {
        method: 'POST',
        csrfToken,
        body: {
          captureId: form.get('captureId'),
          name: form.get('name'),
          purpose: form.get('purpose'),
          mode: form.get('mode'),
          zone: {
            x: Number(form.get('x')) / 100,
            y: Number(form.get('y')) / 100,
            width: Number(form.get('width')) / 100,
            height: Number(form.get('height')) / 100,
          },
          authorized: form.get('authorized') === 'on',
        },
      })
      onStarted(run)
    } catch (failure) {
      setError(failure.message)
      setBusy(false)
    }
  }
  return (
    <Modal title="Authorize local frame analysis" busy={busy} onClose={onClose}>
      <form className="form-stack" onSubmit={submit}>
        {error && <Notice>{error}</Notice>}
        {!captures.length && (
          <Notice>
            No closed, unexpired capture with at least three samples is available. Stop a sampled
            capture first.
          </Notice>
        )}
        <label>
          Analysis mode
          <select name="mode" required disabled={busy} defaultValue="semantic">
            <option value="semantic">Semantic CV · detections, tracks and zone events</option>
            <option value="visual_change">Visual change · bounded pixel comparison</option>
          </select>
        </label>
        <label>
          Saved capture
          <select name="captureId" required disabled={busy || !captures.length}>
            {captures.map((capture) => (
              <option key={capture.id} value={capture.id}>
                {capture.sourceName} · {capture.frameCount} frames · {formatTime(capture.startedAt)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Analysis name
          <input
            name="name"
            required
            minLength={2}
            maxLength={80}
            disabled={busy}
            placeholder="Loading-bay zone visual-change review"
          />
        </label>
        <label>
          Authorized analysis purpose
          <textarea name="purpose" required minLength={10} maxLength={300} disabled={busy} />
        </label>
        <fieldset className="analysis-zone-fields">
          <legend>Zone in image coordinates (%)</legend>
          {[
            ['x', 'Left', 10],
            ['y', 'Top', 10],
            ['width', 'Width', 80],
            ['height', 'Height', 80],
          ].map(([name, label, value]) => (
            <label key={name}>
              {label}
              <input
                type="number"
                name={name}
                min={name === 'x' || name === 'y' ? 0 : 5}
                max={100}
                step={1}
                defaultValue={value}
                required
                disabled={busy}
              />
            </label>
          ))}
        </fieldset>
        <p className="field-help">
          Left + width and top + height must fit within 100%. This rectangle is image geometry, not
          calibrated physical coverage. Semantic mode maps its four corners to a polygon, detects
          supported COCO classes, persists temporary tracks and correlates entries against a local
          simulated access stream. Visual-change mode applies the bounded pixel rule.
        </p>
        <label className="check-field">
          <input type="checkbox" name="authorized" required disabled={busy} />I authorize local
          analysis of these retained derivatives for this purpose and understand the
          sampling/interpretation limits.
        </label>
        <div className="modal-actions">
          <button type="button" className="button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={busy || !captures.length}>
            {busy ? 'Admitting bounded job…' : 'Authorize and analyze'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
function RunDetail({ id, mode, user, csrfToken, onChanged }) {
  const [state, setState] = useState({ loading: true, run: null, error: '' }),
    [revision, setRevision] = useState(0),
    [selectedFrame, setSelectedFrame] = useState(''),
    [bundle, setBundle] = useState(null),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState(''),
    [deleting, setDeleting] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let timer
    async function load() {
      if (controller.signal.aborted) return
      if (document.hidden) {
        timer = setTimeout(load, 1500)
        return
      }
      try {
        const { run } = await request(`/analyses/${id}`, { signal: controller.signal })
        if (!controller.signal.aborted) {
          setState({ loading: false, run, error: '' })
          setSelectedFrame((value) =>
            run.frames.some((frame) => frame.id === value) ? value : run.frames[0]?.id || '',
          )
        }
      } catch (error) {
        if (!controller.signal.aborted)
          setState({ loading: false, run: null, error: error.message })
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 1500)
      }
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [id, revision])
  async function operate(action) {
    setBusy(true)
    setFailure('')
    try {
      if (action === 'bundle') {
        const result = await request(`/analyses/${id}/bundle`)
        setBundle(result.bundle)
      } else {
        await request(`/analyses/${id}/${action}`, {
          method: 'POST',
          csrfToken,
          body: action === 'delete' ? { confirmed: true } : {},
        })
        onChanged()
        setRevision((value) => value + 1)
      }
    } catch (error) {
      setFailure(error.message)
    } finally {
      setBusy(false)
      setDeleting(false)
    }
  }
  if (state.loading) return <Loading label="Loading persisted analysis and provenance…" />
  if (state.error) return <Notice>{state.error}</Notice>
  const run = state.run,
    result = run.result,
    frame = run.frames.find((item) => item.id === selectedFrame),
    semantic = run.detectorVersion?.startsWith('semantic-')
  return (
    <div className="page-stack">
      {failure && <Notice>{failure}</Notice>}
      <Panel
        title={run.name}
        kicker={`${semantic ? 'DERIVED SEMANTIC INTELLIGENCE' : 'DERIVED VISUAL CHANGE'} / ${run.state.toUpperCase()}`}
        action={
          <div className="heading-actions">
            <button className="button" disabled={busy} onClick={() => operate('bundle')}>
              <FileSearch size={14} />
              View provenance bundle
            </button>
            {user.role === 'admin' &&
              (run.state === 'processing' ? (
                run.creatorId === user.id && (
                  <button className="button" disabled={busy} onClick={() => operate('cancel')}>
                    Cancel analysis
                  </button>
                )
              ) : (
                <button className="button" disabled={busy} onClick={() => setDeleting(true)}>
                  <Trash2 size={14} />
                  Delete run
                </button>
              ))}
          </div>
        }
      >
        <div className="panel-body">
          <dl className="analysis-facts">
            <div>
              <dt>Source / input</dt>
              <dd>
                {run.sourceName} · {run.frames.length} sampled PNG derivatives
              </dd>
            </div>
            <div>
              <dt>Purpose</dt>
              <dd>{run.purpose}</dd>
            </div>
            <div>
              <dt>Detector</dt>
              <dd>
                <code>{run.detectorVersion}</code> ·{' '}
                {semantic
                  ? '640×640 ONNX detections with runtime receipt'
                  : '160×90 grayscale comparisons'}
              </dd>
            </div>
            <div>
              <dt>Measured result</dt>
              <dd>
                {run.observationCount} comparisons · {run.episodeCount} derived review leads
              </dd>
            </div>
            {result?.metrics && !semantic && (
              <div>
                <dt>Worker elapsed time</dt>
                <dd>
                  {result.metrics.workerMs.toFixed(1)} ms total ·{' '}
                  {result.metrics.decodeMs.toFixed(1)} ms decode ·{' '}
                  {result.metrics.comparisonMs.toFixed(1)} ms comparisons. Excludes
                  admission/storage and is not an inference FPS or hardware capacity guarantee.
                </dd>
              </div>
            )}
            {result?.metrics && semantic && (
              <div>
                <dt>Inference receipt</dt>
                <dd>
                  {result.metrics.frames} frames · {result.metrics.detections} detections ·{' '}
                  {result.metrics.tracks} tracks · {Number(result.metrics.fps || 0).toFixed(2)} FPS
                  · {Number(result.metrics.averageInferenceMs || 0).toFixed(1)} ms/frame · p95{' '}
                  {Number(result.metrics.latency?.p95Ms || 0).toFixed(1)} ms ·{' '}
                  {result.metrics.runtime?.toUpperCase()} · CPU{' '}
                  {Number(result.metrics.cpu?.utilizationPercent || 0).toFixed(1)}% · RSS{' '}
                  {Math.round(Number(result.metrics.rssBytes || 0) / 1024 / 1024)} MB · dropped{' '}
                  {result.metrics.framesDropped ?? 0} · queue {result.metrics.queueDepth ?? 0} ·
                  track losses {result.metrics.trackLosses ?? 'unmeasured'} · identity recoveries{' '}
                  {result.metrics.trackRecoveries ?? 'unmeasured'}
                </dd>
              </div>
            )}
            <div>
              <dt>Evidence retention</dt>
              <dd>
                {run.evidenceAvailable
                  ? `Up to ${formatTime(run.evidenceExpiresAt)} IST; individual reads verify integrity`
                  : 'Unavailable / expired / deleted; metadata is not a replacement image'}
              </dd>
            </div>
          </dl>
          {run.state === 'processing' && (
            <Loading
              label={
                semantic
                  ? 'Reading verified samples and running local semantic inference…'
                  : 'Reading verified samples and running isolated CPU analysis…'
              }
            />
          )}
          {['failed', 'interrupted', 'canceled'].includes(run.state) && (
            <Notice>
              <strong>{FAILURE_EXPLANATIONS[run.errorCode] || 'Analysis did not complete.'}</strong>{' '}
              Failure code: <code>{run.errorCode}</code>. No observations or situations are
              substituted. Explicitly authorize a new run after resolving the cause.
            </Notice>
          )}
          {result && run.episodeCount === 0 && (
            <Notice>
              {semantic
                ? 'No supported track crossed the configured polygon in these samples. This does not establish an empty or safe scene.'
                : 'No qualifying visual-change episode was derived. This means only that this rule did not qualify these samples; it does not establish an empty or safe scene.'}
            </Notice>
          )}
          {semantic &&
            result?.suppressed?.map((suppression) => (
              <Notice key={`${suppression.trackId}:${suppression.occurredAt}`} kind="info">
                No incident created for track <code>{suppression.trackId}</code> at{' '}
                {formatTime(suppression.occurredAt)} IST: {suppression.explanation}
              </Notice>
            ))}
        </div>
      </Panel>
      {result && (
        <>
          {(mode === 'Situations' || mode === 'Analysis') &&
            run.situations.map((situation) => (
              <SituationReview
                key={situation.id}
                run={run}
                situation={situation}
                episode={result.episodes[situation.episodeIndex]}
                semantic={semantic}
                user={user}
                csrfToken={csrfToken}
                onSaved={(updated) => {
                  setState({ loading: false, run: updated, error: '' })
                  setRevision((value) => value + 1)
                  onChanged()
                }}
                onFrame={(frameId) => {
                  setSelectedFrame(frameId)
                  document
                    .getElementById('analysis-frame-inspection')
                    ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
                }}
              />
            ))}
          <Panel
            title={mode === 'Evidence' ? 'Supporting frame references' : 'Source-frame inspection'}
            kicker="STORED DERIVATIVE / NOT ORIGINAL SENSOR EVIDENCE"
          >
            <div className="panel-body" id="analysis-frame-inspection">
              <div className="analysis-frame-choices">
                {run.frames.map((item) => (
                  <button
                    className="button"
                    key={item.id}
                    aria-pressed={item.id === selectedFrame}
                    onClick={() => setSelectedFrame(item.id)}
                  >
                    Frame {item.sequence}
                  </button>
                ))}
              </div>
              {frame && (
                <>
                  <div className="analysis-frame">
                    {run.evidenceAvailable ? (
                      <SavedFrame
                        key={`${run.captureId}:${frame.id}`}
                        captureId={run.captureId}
                        frame={frame}
                      />
                    ) : (
                      <Notice>
                        The referenced sample is no longer retained. No replacement image is shown.
                      </Notice>
                    )}
                    <div
                      className="analysis-zone"
                      aria-label="Configured image zone"
                      style={{
                        left: `${run.config.zone.x * 100}%`,
                        top: `${run.config.zone.y * 100}%`,
                        width: `${run.config.zone.width * 100}%`,
                        height: `${run.config.zone.height * 100}%`,
                      }}
                    />
                    {semantic &&
                      run.semanticDetections
                        ?.filter((detection) => detection.frameId === frame.id)
                        .map((detection) => (
                          <div
                            className="semantic-detection"
                            key={detection.id}
                            style={{
                              left: `${detection.bbox.x * 100}%`,
                              top: `${detection.bbox.y * 100}%`,
                              width: `${detection.bbox.width * 100}%`,
                              height: `${detection.bbox.height * 100}%`,
                            }}
                          >
                            <span>
                              {detection.category} · {detection.trackId || 'untracked'} ·{' '}
                              {typeof detection.uncertainty?.confidence === 'number'
                                ? `${(detection.uncertainty.confidence * 100).toFixed(0)}%`
                                : 'unmeasured'}
                            </span>
                          </div>
                        ))}
                    {semantic && (
                      <svg
                        className="semantic-trajectory"
                        viewBox="0 0 100 100"
                        aria-label="Temporary track trajectories"
                      >
                        {run.semanticTracks?.map((track) => (
                          <polyline
                            key={track.id}
                            points={track.trajectory
                              ?.map((point) => `${point.point.x * 100},${point.point.y * 100}`)
                              .join(' ')}
                            data-track-id={track.id}
                          />
                        ))}
                      </svg>
                    )}
                  </div>
                  <div className="analysis-hash">
                    <strong>
                      Frame {frame.sequence} · service receipt {formatTime(frame.receivedAt)} IST
                    </strong>
                    <code>SHA-256 {frame.sha256}</code>
                    <span>
                      {frame.decoderReceivedAt
                        ? `Decoder receipt ${formatTime(frame.decoderReceivedAt)} IST · source sequence ${frame.decoderSequence} · camera capture time unavailable`
                        : `Browser-reported time ${formatTime(frame.clientCapturedAt)} IST · not an authenticated sensor clock`}
                    </span>
                  </div>
                </>
              )}
              <p className="field-help">
                {semantic
                  ? 'The zone is image geometry; boxes and temporary trajectories are detector-derived. Semantic inference uses a 640×640 letterbox.'
                  : 'The rectangle shows normalized image geometry. Comparisons downscale/stretch the derivative to 160×90.'}{' '}
                The source label and timestamps do not authenticate the camera or physical location.
              </p>
            </div>
          </Panel>
          {!semantic && (mode === 'Investigate' || mode === 'Analysis' || mode === 'Evidence') && (
            <Panel
              title="Measured comparison timeline"
              kicker="DERIVATION / NOT SEMANTIC CLASSIFICATION"
            >
              <div className="table-scroll">
                <table className="analysis-table">
                  <thead>
                    <tr>
                      <th>Frame comparison</th>
                      <th>Receipt gap</th>
                      <th>Zone change</th>
                      <th>Global change</th>
                      <th>Rule outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.observations.map((observation, index) => (
                      <tr key={observation.frameId || index}>
                        <td>
                          <button
                            className="text-link"
                            onClick={() => setSelectedFrame(observation.frameId)}
                          >
                            To frame {observation.sequence}
                          </button>
                        </td>
                        <td>{observation.gapMs} ms</td>
                        <td>{percentage(observation.zoneChangedFraction)}</td>
                        <td>{percentage(observation.globalChangedFraction)}</td>
                        <td>
                          {observation.reason}{' '}
                          {observation.qualified ? '· QUALIFIED COMPARISON' : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
          {semantic && (
            <Panel title="Semantic observation receipt" kicker="FACT → INFERENCE → INTERPRETATION">
              <div className="panel-body">
                <div className="table-scroll">
                  <table className="analysis-table">
                    <thead>
                      <tr>
                        <th>Frame</th>
                        <th>Detections</th>
                        <th>Inference time</th>
                        <th>Runtime</th>
                        <th>Track references</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.observations.map((observation) => (
                        <tr key={observation.frameId}>
                          <td>
                            {run.frames.find((item) => item.id === observation.frameId)?.sequence}
                          </td>
                          <td>{observation.detectionCount}</td>
                          <td>{Number(observation.inferenceMs).toFixed(1)} ms</td>
                          <td>{observation.runtime}</td>
                          <td>{observation.detectionIds.length}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="field-help">
                  Model confidence is detector output, not calibrated site uncertainty. Track IDs
                  are temporary category/IoU/centroid associations, not identity claims.
                </p>
              </div>
            </Panel>
          )}
          <Panel title="What this result does not establish">
            <div className="panel-body">
              <ul className="analysis-limitations">
                {result.limitations.map((limitation, index) => (
                  <li key={index}>{limitation}</li>
                ))}
              </ul>
            </div>
          </Panel>
        </>
      )}
      {bundle && (
        <Modal title="Prototype provenance bundle" onClose={() => setBundle(null)}>
          <Notice>
            Metadata/references only. This is not a media backup, signed authenticity proof or
            legally certified case export. Protect any copy; it contains site context and review
            notes.
          </Notice>
          <textarea
            className="analysis-bundle"
            readOnly
            aria-label="Prototype provenance JSON"
            value={JSON.stringify(bundle, null, 2)}
          />
          <div className="modal-actions">
            <button className="button" onClick={() => setBundle(null)}>
              Close bundle
            </button>
          </div>
        </Modal>
      )}
      {deleting && (
        <Modal title="Delete analysis metadata?" busy={busy} onClose={() => setDeleting(false)}>
          <p>
            The run, derived leads and review notes will be removed. Capture frames keep their
            existing lifecycle. Audit remains; external copies cannot be retracted.
          </p>
          <div className="modal-actions">
            <button className="button" disabled={busy} onClick={() => setDeleting(false)}>
              Cancel
            </button>
            <button className="button primary" disabled={busy} onClick={() => operate('delete')}>
              Confirm delete analysis
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
function SituationReview({
  run,
  situation,
  episode,
  semantic = false,
  user,
  csrfToken,
  onSaved,
  onFrame,
}) {
  const [state, setState] = useState(situation.state === 'new' ? 'acknowledged' : situation.state),
    [note, setNote] = useState(situation.reviewNote || ''),
    [revision, setRevision] = useState(situation.revision),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const conflict = revision !== situation.revision
  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const updated = await request(`/situations/${situation.id}/review`, {
        method: 'POST',
        csrfToken,
        body: { state, note, expectedRevision: revision },
      })
      setRevision(revision + 1)
      onSaved(updated.run)
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel
      title={
        semantic ? 'Semantic restricted-zone review lead' : 'Configured-zone visual-change lead'
      }
      kicker={`DERIVED / HUMAN STATE: ${situation.state.toUpperCase()}`}
    >
      <div className="panel-body">
        {semantic ? (
          <>
            <p className="analysis-explanation">
              <strong>WHY:</strong>{' '}
              {episode.why?.interpretation || 'A detector-derived review lead was recorded.'} Track{' '}
              <code>{episode.trackId}</code> · category <strong>{episode.category}</strong> · risk
              state <strong>{episode.risk?.level || 'review_required'}</strong>.
            </p>
            <p>
              {formatTime(episode.firstObservedAt)} → {formatTime(episode.lastObservedAt)} IST ·{' '}
              {episode.supportingFrameIds.length} supporting derivatives · temporal access
              correlation
            </p>
            <ul className="analysis-limitations">
              {episode.why?.facts?.map((fact) => (
                <li key={fact}>{fact}</li>
              ))}
              {episode.why?.inferences?.map((inference) => (
                <li key={inference}>{inference}</li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <p className="analysis-explanation">
              Why this lead exists: at least two adjacent comparisons exceeded the configured
              zone-change threshold without a suppressed sampling gap or global-change condition.
              Peak changed-zone fraction:{' '}
              <strong>{percentage(episode.peakZoneChangedFraction)}</strong>. This is not a
              confidence or danger score.
            </p>
            <p>
              {formatTime(episode.startAt)} → {formatTime(episode.endAt)} IST · receipt-time
              interval · {episode.supportingFrameIds.length} supporting derivatives
            </p>
          </>
        )}
        <div className="analysis-frame-choices">
          {episode.supportingFrameIds.map((id) => {
            const frame = run.frames.find((item) => item.id === id)
            return (
              <button key={id} className="button" onClick={() => onFrame(id)}>
                <Images size={13} />
                Inspect frame {frame?.sequence ?? 'unavailable'}
              </button>
            )
          })}
        </div>
        {situation.reviewedAt && (
          <p className="field-help">
            Latest human handling: {situation.reviewedBy} · {formatTime(situation.reviewedAt)} IST.
            Acknowledgement/resolution is not verification of wrongdoing.
          </p>
        )}
        {user.role === 'admin' ? (
          <form className="form-stack" onSubmit={submit}>
            {error && <Notice>{error}</Notice>}
            {conflict && (
              <Notice>
                Review changed elsewhere. Your draft is preserved.{' '}
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    setRevision(situation.revision)
                    setState(situation.state === 'new' ? 'acknowledged' : situation.state)
                    setNote(situation.reviewNote || '')
                    setError('')
                  }}
                >
                  Load latest situation review
                </button>
              </Notice>
            )}
            <label>
              Human disposition
              <select
                value={state}
                onChange={(event) => setState(event.target.value)}
                disabled={busy}
              >
                <option value="acknowledged">Acknowledged</option>
                <option value="investigating">Investigating</option>
                <option value="dismissed">Dismissed</option>
                <option value="resolved">Resolved</option>
              </select>
            </label>
            <label>
              Human review note
              <textarea
                value={note}
                onChange={(event) => setNote(event.target.value)}
                maxLength={500}
                disabled={busy}
              />
            </label>
            <button className="button primary" disabled={busy || conflict}>
              {busy ? 'Saving review…' : 'Save situation review'}
            </button>
          </form>
        ) : (
          <p>{situation.reviewNote || 'No human review note.'}</p>
        )}
      </div>
    </Panel>
  )
}
