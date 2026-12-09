import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  CameraOff,
  Pause,
  Play,
  RotateCcw,
  Square,
  Target,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { Modal, Notice } from '../components/ui.jsx'
import { request } from '../lib/api.js'
import {
  clamp,
  clampBox,
  clampCrop,
  createFollowState,
  manuallyAdjust,
  resetFollow,
  selectTarget,
  setFollowPaused,
  stepFollow,
} from '../lib/virtual-follow.js'
import './live-tracking.css'

export const LIVE_TRACKING_CADENCE_MIN = 250
export const LIVE_TRACKING_CADENCE_MAX = 5000
export const DEFAULT_LIVE_ZONE = Object.freeze([
  Object.freeze({ x: 0, y: 0 }),
  Object.freeze({ x: 1, y: 0 }),
  Object.freeze({ x: 1, y: 1 }),
  Object.freeze({ x: 0, y: 1 }),
])

const ACTIVE_ANALYSIS_STATES = new Set(['active', 'running', 'live', 'starting', 'processing'])

function normalizeAnalysis(data) {
  if (!data || typeof data !== 'object') return null
  return {
    ...data,
    config: data.config && typeof data.config === 'object' ? data.config : {},
    metrics: data.metrics && typeof data.metrics === 'object' ? data.metrics : {},
    tracks: Array.isArray(data.tracks) ? data.tracks : [],
    detections: Array.isArray(data.detections) ? data.detections : [],
    limitations: Array.isArray(data.limitations) ? data.limitations : [],
  }
}

function timestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string') return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function isPerson(track) {
  return String(track?.category || '').toLowerCase() === 'person'
}

function formatMetric(value, unit = '', digits = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Unmeasured'
  return `${value.toFixed(digits)}${unit}`
}

function formatBytes(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Unmeasured'
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MiB`
  return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GiB`
}

function formatSegments(value) {
  if (Array.isArray(value)) return String(value.length)
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return 'Unmeasured'
}

function metricLabel(value, unit = '', digits = 0) {
  return formatMetric(value, unit, digits)
}

function boxStyle(box) {
  const bounded = clampBox(box)
  return {
    left: `${bounded.x * 100}%`,
    top: `${bounded.y * 100}%`,
    width: `${bounded.width * 100}%`,
    height: `${bounded.height * 100}%`,
  }
}

function decodePngBlobUrl(base64) {
  const encoded = String(base64).replace(/^data:[^;]+;base64,/u, '')
  const binary = globalThis.atob(encoded)
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
  return URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
}

function Metric({ label, value }) {
  return (
    <div className="live-tracking-metric">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

export function LiveTracking({ source, stream, csrfToken, canOperate }) {
  const token = useRef(csrfToken)
  token.current = csrfToken
  const alive = useRef(true)
  const modeRef = useRef('idle')
  const runRef = useRef(false)
  const generation = useRef(0)
  const pollingController = useRef(null)
  const cadenceRef = useRef(1000)
  const snapshotUrl = useRef({ key: '', url: '' })
  const lastFollowKey = useRef('')
  const [mode, setMode] = useState('idle')
  const [analysis, setAnalysis] = useState(null)
  const [cadenceMs, setCadenceMs] = useState(1000)
  const [startOpen, setStartOpen] = useState(false)
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [snapshotError, setSnapshotError] = useState('')
  const [snapshotUrlState, setSnapshotUrlState] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [follow, setFollow] = useState(() => createFollowState())

  const ownedLiveLease = Boolean(stream?.owned && stream?.phase === 'live')
  const effectiveCadence = Math.min(
    LIVE_TRACKING_CADENCE_MAX,
    Math.max(LIVE_TRACKING_CADENCE_MIN, Number(analysis?.config?.cadenceMs) || cadenceMs || 1000),
  )
  const staleAfterMs = Math.max(2500, effectiveCadence * 3)
  const snapshot = analysis?.snapshot
  const receivedAt = timestampMs(snapshot?.receivedAt)
  const snapshotAgeMs = receivedAt === null ? null : Math.max(0, now - receivedAt)
  const analysisActive = ACTIVE_ANALYSIS_STATES.has(String(analysis?.state || '').toLowerCase())
  const snapshotFresh = Boolean(
    mode === 'running' &&
    analysisActive &&
    snapshot?.pngBase64 &&
    snapshotAgeMs !== null &&
    snapshotAgeMs <= staleAfterMs,
  )
  const snapshotData = snapshotFresh ? snapshot.pngBase64 : ''
  const snapshotIdentity = snapshotFresh
    ? `${snapshot.sequence ?? 'unknown'}:${snapshot.receivedAt ?? 'unknown'}`
    : ''
  const personTracks = useMemo(
    () =>
      snapshotFresh
        ? analysis?.tracks.filter((track) => isPerson(track) && track.state !== 'lost') || []
        : [],
    [analysis, snapshotFresh],
  )
  const selectedTrack = personTracks.find(
    (track) => String(track.id) === String(follow.selectedTrackId),
  )
  const boundedFollowCrop = clampCrop(follow.crop, follow.options.minCrop)
  const followStatus = snapshotFresh ? follow.status : follow.status === 'lost' ? 'lost' : 'paused'

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    modeRef.current = mode
    runRef.current = ['starting', 'running', 'stopping'].includes(mode)
  }, [mode])

  const stopLive = useCallback(
    async ({ quiet = false } = {}) => {
      if (!runRef.current && !['starting', 'running'].includes(modeRef.current)) return
      generation.current += 1
      runRef.current = false
      modeRef.current = 'stopping'
      pollingController.current?.abort()
      setMode('stopping')
      try {
        await request(`/network-sources/${source.id}/live-stop`, {
          method: 'POST',
          csrfToken: token.current,
          body: {},
        })
      } catch (failure) {
        if (!quiet && alive.current) setError(failure.message)
      } finally {
        if (alive.current) {
          setMode('idle')
          setAnalysis(null)
          setPollError('')
          setSnapshotError('')
          setFollow(createFollowState())
        }
      }
    },
    [source.id],
  )

  useEffect(() => {
    if (!canOperate && runRef.current) void stopLive({ quiet: true })
  }, [canOperate, stopLive])

  useEffect(() => {
    if (!ownedLiveLease && runRef.current) void stopLive({ quiet: true })
  }, [ownedLiveLease, stopLive])

  useEffect(() => {
    return () => {
      pollingController.current?.abort()
      if (runRef.current) void stopLive({ quiet: true })
      const current = snapshotUrl.current
      if (current.url) URL.revokeObjectURL(current.url)
      snapshotUrl.current = { key: '', url: '' }
    }
  }, [stopLive])

  async function startLive({ purpose, cadence }) {
    const boundedCadence = Math.min(
      LIVE_TRACKING_CADENCE_MAX,
      Math.max(LIVE_TRACKING_CADENCE_MIN, Number(cadence)),
    )
    if (!ownedLiveLease || !canOperate) throw new Error('An owned live camera lease is required.')
    const startGeneration = ++generation.current
    setMode('starting')
    modeRef.current = 'starting'
    setError('')
    setPollError('')
    setAnalysis(null)
    setFollow(createFollowState())
    cadenceRef.current = boundedCadence
    setCadenceMs(boundedCadence)
    try {
      const result = await request(`/network-sources/${source.id}/live-start`, {
        method: 'POST',
        csrfToken: token.current,
        body: {
          authorized: true,
          purpose,
          cadenceMs: boundedCadence,
          recordingAuthorized: true,
          polygon: DEFAULT_LIVE_ZONE.map((point) => ({ ...point })),
        },
      })
      if (!alive.current || generation.current !== startGeneration) {
        await request(`/network-sources/${source.id}/live-stop`, {
          method: 'POST',
          csrfToken: token.current,
          body: {},
        }).catch(() => {})
        return
      }
      runRef.current = true
      modeRef.current = 'running'
      setMode('running')
      setStartOpen(false)
      const normalized = normalizeAnalysis(result)
      if (normalized?.sourceId || normalized?.runId || normalized?.state) setAnalysis(normalized)
    } catch (failure) {
      if (alive.current && generation.current === startGeneration) {
        setMode('idle')
        modeRef.current = 'idle'
        setError(failure.message)
      }
      throw failure
    }
  }

  useEffect(() => {
    if (mode !== 'running') return undefined
    let disposed = false
    let timer = null
    let inFlight = false
    const poll = async () => {
      if (disposed || inFlight || document.visibilityState === 'hidden' || !runRef.current) return
      inFlight = true
      const controller = new AbortController()
      let timedOut = false
      pollingController.current = controller
      const timeout = window.setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 5000)
      try {
        const result = await request(`/network-sources/${source.id}/live-analysis`, {
          signal: controller.signal,
        })
        if (!disposed && alive.current) {
          const normalized = normalizeAnalysis(result)
          setAnalysis(normalized)
          const returnedCadence = Number(normalized?.config?.cadenceMs)
          if (Number.isFinite(returnedCadence)) cadenceRef.current = returnedCadence
          setPollError('')
        }
      } catch (failure) {
        if (!disposed && alive.current)
          setPollError(
            timedOut
              ? 'Live analysis request timed out; retrying without overlapping requests.'
              : failure.message,
          )
      } finally {
        window.clearTimeout(timeout)
        if (pollingController.current === controller) pollingController.current = null
        inFlight = false
        if (!disposed && runRef.current && document.visibilityState !== 'hidden') {
          timer = window.setTimeout(poll, Math.max(250, Math.min(1000, cadenceRef.current)))
        }
      }
    }
    const visible = () => {
      if (document.visibilityState === 'visible') void poll()
    }
    document.addEventListener('visibilitychange', visible)
    void poll()
    return () => {
      disposed = true
      if (timer !== null) window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', visible)
      pollingController.current?.abort()
    }
  }, [mode, source.id])

  useEffect(() => {
    if (mode !== 'running') return undefined
    const timer = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [mode])

  useEffect(() => {
    const current = snapshotUrl.current
    if (!snapshotIdentity || !snapshotData) {
      if (current.url) URL.revokeObjectURL(current.url)
      snapshotUrl.current = { key: '', url: '' }
      setSnapshotUrlState('')
      return
    }
    const key = `${snapshotIdentity}:${snapshotData}`
    if (current.key === key) return
    try {
      const url = decodePngBlobUrl(snapshotData)
      if (current.url) URL.revokeObjectURL(current.url)
      snapshotUrl.current = { key, url }
      setSnapshotError('')
      setSnapshotUrlState(url)
    } catch {
      if (current.url) URL.revokeObjectURL(current.url)
      snapshotUrl.current = { key: '', url: '' }
      setSnapshotUrlState('')
      setSnapshotError('The atomic PNG snapshot could not be decoded; follow is paused.')
    }
  }, [snapshotData, snapshotIdentity])

  useEffect(() => {
    const followKey = snapshotFresh
      ? `${snapshotIdentity}:${snapshotData.length}`
      : `stale:${mode}:${analysis?.state || 'none'}`
    setFollow((previous) => {
      if (snapshotFresh && lastFollowKey.current === followKey) return previous
      if (snapshotFresh) lastFollowKey.current = followKey
      return stepFollow(previous, {
        tracks: snapshotFresh ? personTracks : [],
        now,
      })
    })
  }, [analysis, mode, now, personTracks, snapshotData.length, snapshotFresh, snapshotIdentity])

  function adjustFollow(change) {
    setFollow((previous) => manuallyAdjust(previous, change))
  }

  function selectPerson(id) {
    setFollow((previous) => selectTarget(previous, id))
  }

  const canStart = Boolean(canOperate && ownedLiveLease && mode === 'idle')
  const recording = analysis?.recording
  const metrics = analysis?.metrics || {}
  const trackingMessage = !ownedLiveLease
    ? 'Start live tracking requires an owned live camera lease.'
    : !canOperate
      ? 'Operator controls are unavailable for this session.'
      : mode === 'idle'
        ? 'Explicit action · one selected PERSON ID · sampled PNG derivatives only'
        : 'This review lead is not an intrusion determination.'

  return (
    <section className="live-tracking" aria-label={`Live tracking ${source.name}`}>
      <header className="live-tracking-header">
        <div>
          <div className="live-tracking-kicker">
            <Activity size={13} aria-hidden="true" /> CONTINUOUS LIVE TRACKING
          </div>
          <strong>Virtual follow</strong>
          <p>{trackingMessage}</p>
        </div>
        {mode === 'idle' ? (
          <button className="button" disabled={!canStart} onClick={() => setStartOpen(true)}>
            <Target size={14} aria-hidden="true" /> Start live tracking
          </button>
        ) : (
          <button className="button" disabled={mode === 'stopping'} onClick={() => void stopLive()}>
            <Square size={13} aria-hidden="true" />
            {mode === 'stopping' ? 'Stopping live tracking…' : 'Stop live tracking'}
          </button>
        )}
      </header>

      {error && <Notice>{error}</Notice>}
      {mode !== 'idle' && (
        <div className="live-tracking-run-status" role="status">
          <span className={`live-tracking-state ${analysisActive ? 'active' : ''}`}>
            RUN {analysis?.state || mode.toUpperCase()}
          </span>
          <span>FOLLOW {followStatus.toUpperCase()}</span>
          <span>{analysis?.reason || 'Waiting for the first atomic inferred snapshot.'}</span>
        </div>
      )}

      {mode === 'running' && (
        <>
          <div className="live-tracking-disclosure">
            <span>
              Atomic inferred snapshot · {snapshotFresh ? 'fresh' : 'stale or unavailable'} ·{' '}
              {snapshotAgeMs === null
                ? 'age unmeasured'
                : `received ${Math.round(snapshotAgeMs)} ms ago`}
            </span>
            <span>Sampled live PNG derivative · not full-rate sensor video</span>
          </div>
          {(pollError || snapshotError) && <Notice>{pollError || snapshotError}</Notice>}
          <div className="live-tracking-stage" aria-label="Live tracking frame">
            {snapshotFresh && snapshotUrlState ? (
              <div
                className="live-tracking-frame"
                style={{
                  width: `${100 / boundedFollowCrop.width}%`,
                  height: `${100 / boundedFollowCrop.height}%`,
                  left: `${(-boundedFollowCrop.x / boundedFollowCrop.width) * 100}%`,
                  top: `${(-boundedFollowCrop.y / boundedFollowCrop.height) * 100}%`,
                }}
              >
                <img
                  src={snapshotUrlState}
                  alt={`Atomic live inferred snapshot ${source.name}`}
                  onError={() => {
                    const current = snapshotUrl.current
                    if (current.url) URL.revokeObjectURL(current.url)
                    snapshotUrl.current = { key: '', url: '' }
                    setSnapshotUrlState('')
                    setSnapshotError('The atomic PNG snapshot could not be displayed.')
                  }}
                />
                {selectedTrack?.trajectory?.length > 1 && (
                  <svg
                    className="live-tracking-trajectory"
                    viewBox="0 0 1 1"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <polyline
                      points={selectedTrack.trajectory
                        .map((entry) => `${clamp(entry.point?.x)} ${clamp(entry.point?.y)}`)
                        .join(',')}
                    />
                  </svg>
                )}
                {personTracks.map((track) => (
                  <button
                    className={`live-tracking-box ${
                      String(track.id) === String(follow.selectedTrackId) ? 'selected' : ''
                    }`}
                    key={track.id}
                    style={boxStyle(track.bbox)}
                    aria-label={`Follow person ${track.id}`}
                    aria-pressed={String(track.id) === String(follow.selectedTrackId)}
                    onClick={() => selectPerson(track.id)}
                  >
                    <span>
                      PERSON {track.id} · {formatMetric(track.confidence, '', 2)} ·{' '}
                      {track.state || 'unmeasured'} / {track.quality?.status || 'unmeasured'}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="live-tracking-empty">
                <CameraOff size={28} aria-hidden="true" />
                <strong>
                  {analysisActive
                    ? 'Awaiting a fresh atomic inferred snapshot…'
                    : 'FOLLOW paused: the live analysis run is inactive.'}
                </strong>
                <span>Old images and boxes are hidden until a current snapshot arrives.</span>
              </div>
            )}
            <span className="live-tracking-watermark">ATOMIC INFERRED PNG / NO SENSOR VIDEO</span>
          </div>

          <div className="live-tracking-controls" aria-label="Virtual follow controls">
            <div className="live-tracking-control-group">
              <span>Manual view</span>
              <button
                className="button"
                aria-label="Pan follow view left"
                onClick={() => adjustFollow({ panX: -0.06 })}
              >
                ←
              </button>
              <button
                className="button"
                aria-label="Pan follow view right"
                onClick={() => adjustFollow({ panX: 0.06 })}
              >
                →
              </button>
              <button
                className="button"
                aria-label="Pan follow view up"
                onClick={() => adjustFollow({ panY: -0.06 })}
              >
                ↑
              </button>
              <button
                className="button"
                aria-label="Pan follow view down"
                onClick={() => adjustFollow({ panY: 0.06 })}
              >
                ↓
              </button>
              <button
                className="button"
                aria-label="Zoom out"
                onClick={() => adjustFollow({ zoom: 0.8 })}
              >
                <ZoomOut size={13} aria-hidden="true" />
              </button>
              <button
                className="button"
                aria-label="Zoom in"
                onClick={() => adjustFollow({ zoom: 1.2 })}
              >
                <ZoomIn size={13} aria-hidden="true" />
              </button>
            </div>
            <div className="live-tracking-control-group">
              <button
                className="button"
                disabled={!follow.selectedTrackId || follow.status === 'lost'}
                onClick={() => setFollow((previous) => setFollowPaused(previous, !previous.paused))}
              >
                {follow.paused ? (
                  <Play size={13} aria-hidden="true" />
                ) : (
                  <Pause size={13} aria-hidden="true" />
                )}
                {follow.paused ? 'Resume FOLLOW' : 'Pause FOLLOW'}
              </button>
              <button
                className="button"
                onClick={() => setFollow((previous) => resetFollow(previous))}
              >
                <RotateCcw size={13} aria-hidden="true" /> Full-frame reset
              </button>
              {follow.selectedTrackId && (
                <button
                  className="button"
                  onClick={() => setFollow((previous) => selectTarget(previous, null))}
                >
                  Clear target
                </button>
              )}
            </div>
          </div>

          <section className="live-tracking-targets" aria-labelledby={`live-targets-${source.id}`}>
            <div>
              <h3 id={`live-targets-${source.id}`}>Explicit PERSON targets</h3>
              <p>Selecting a target is required. The follow never switches IDs automatically.</p>
            </div>
            <div className="live-tracking-target-list">
              {personTracks.length ? (
                personTracks.map((track) => (
                  <button
                    className="button"
                    key={track.id}
                    aria-pressed={String(track.id) === String(follow.selectedTrackId)}
                    onClick={() => selectPerson(track.id)}
                  >
                    <Target size={13} aria-hidden="true" /> Follow PERSON {track.id}
                  </button>
                ))
              ) : (
                <span className="live-tracking-muted">No current PERSON boxes available.</span>
              )}
            </div>
          </section>

          <dl className="live-tracking-metrics">
            <Metric label="Processed frames" value={metricLabel(metrics.processedFrames)} />
            <Metric label="Inference FPS" value={metricLabel(metrics.inferenceFps, ' fps', 2)} />
            <Metric
              label="Average inference"
              value={metricLabel(metrics.averageInferenceMs, ' ms', 1)}
            />
            <Metric label="P95 inference" value={metricLabel(metrics.p95InferenceMs, ' ms', 1)} />
            <Metric
              label="Average tracking"
              value={metricLabel(metrics.averageTrackingMs, ' ms', 1)}
            />
            <Metric label="Queue depth" value={metricLabel(metrics.queueDepth)} />
            <Metric label="Dropped frames" value={metricLabel(metrics.droppedFrames)} />
            <Metric label="Stale frames" value={metricLabel(metrics.staleFrames)} />
            <Metric label="Tracking losses" value={metricLabel(metrics.trackingLosses)} />
            <Metric label="RSS memory" value={formatBytes(metrics.rssBytes)} />
            <Metric label="CPU utilization" value={metricLabel(metrics.cpuPercent, '%', 1)} />
            <Metric label="Decode age" value={metricLabel(metrics.decodeAgeMs, ' ms', 1)} />
            <Metric
              label="Average end-to-end"
              value={metricLabel(metrics.averageEndToEndMs, ' ms', 1)}
            />
          </dl>

          <div className="live-tracking-recording">
            <strong>Original source-video recording</strong>
            <span>
              {recording?.state || 'Unmeasured'} · {formatSegments(recording?.segments)} segments ·{' '}
              {formatBytes(recording?.bytes)}
            </span>
            <small>
              The packet-copy Matroska segments preserve the source video stream without crop or
              inference overlays. Hashes and receipt times do not certify legal authenticity.
            </small>
            <strong>Inference view</strong>
            <span>
              Bounded sampled PNG snapshot · overlays are derived and never written to source video
            </span>
          </div>

          {analysis?.limitations?.length > 0 && (
            <ul className="live-tracking-limitations">
              {analysis.limitations.map((limitation, index) => (
                <li key={`${limitation}-${index}`}>{limitation}</li>
              ))}
            </ul>
          )}
        </>
      )}

      {startOpen && (
        <StartLiveTracking
          source={source}
          cadenceMs={cadenceMs}
          onClose={() => setStartOpen(false)}
          onStart={startLive}
        />
      )}
    </section>
  )
}

function StartLiveTracking({ source, cadenceMs, onClose, onStart }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [cadenceInput, setCadenceInput] = useState(cadenceMs)

  async function submit(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const cadence = Number(form.get('cadenceMs'))
    if (
      !Number.isFinite(cadence) ||
      cadence < LIVE_TRACKING_CADENCE_MIN ||
      cadence > LIVE_TRACKING_CADENCE_MAX
    ) {
      setError(
        `Inference cadence must be between ${LIVE_TRACKING_CADENCE_MIN} and ${LIVE_TRACKING_CADENCE_MAX} ms.`,
      )
      return
    }
    setBusy(true)
    setError('')
    try {
      await onStart({ purpose: form.get('purpose'), cadence })
    } catch (failure) {
      setError(failure.message)
      setBusy(false)
    }
  }

  return (
    <Modal title={`Authorize live tracking · ${source.name}`} onClose={onClose} busy={busy}>
      <form className="form-stack live-tracking-form" onSubmit={submit}>
        <p className="modal-description">
          This starts a continuous, owner-scoped review run on the already-owned live camera lease.
          It follows only a PERSON ID that you explicitly select; it is a review lead, not an
          intrusion determination. No PTZ, face recognition or source/evidence changes are used.
        </p>
        <label>
          Live tracking purpose
          <textarea
            name="purpose"
            required
            minLength={10}
            maxLength={300}
            disabled={busy}
            data-initial-focus
            placeholder="Describe the authorized operator review purpose."
          />
        </label>
        <label>
          Inference cadence (milliseconds)
          <input
            name="cadenceMs"
            type="number"
            min={LIVE_TRACKING_CADENCE_MIN}
            max={LIVE_TRACKING_CADENCE_MAX}
            step="50"
            value={cadenceInput}
            onChange={(event) => setCadenceInput(event.target.value)}
            required
            disabled={busy}
          />
          <span className="live-tracking-field-note">
            Allowed range: 250–5000 ms. This is inference scheduling, not sensor capture rate.
          </span>
        </label>
        <div className="live-tracking-zone-review">
          <span>Default four-point review zone</span>
          <strong>Full frame</strong>
          <code>(0,0) · (1,0) · (1,1) · (0,1)</code>
        </div>
        <label className="consent-label">
          <input type="checkbox" name="authorized" required disabled={busy} />
          <span>
            I authorize local live inference for this camera and the stated review purpose.
          </span>
        </label>
        <label className="consent-label">
          <input type="checkbox" name="recordingAuthorized" required disabled={busy} />
          <span>
            I authorize sampled PNG derivatives for this run; this is not full-rate sensor video.
          </span>
        </label>
        {error && <Notice>{error}</Notice>}
        <div className="modal-actions">
          <button type="button" className="button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? 'Starting live tracking…' : 'Authorize and start live tracking'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
