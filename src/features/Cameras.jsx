import React, { useEffect, useRef, useState } from 'react'
import { Camera, CameraOff, Plus, RefreshCw, ShieldCheck, Square, Video } from 'lucide-react'
import { EmptyState, Loading, Modal, Notice, PageHeading, Panel } from '../components/ui.jsx'
import { formatTime, request } from '../lib/api.js'
import { SampledCapturePanel } from './SampledCapture.jsx'
import { CameraPreview } from '../lib/camera-preview.js'
import './cameras.css'

export function Cameras({ site, user, csrfToken, onNavigate, stopRequested = false }) {
  const [registry, setRegistry] = useState({ loading: true, sources: [], error: '' })
  const [selectedId, setSelectedId] = useState('')
  const [revision, setRevision] = useState(0)
  const [creating, setCreating] = useState(false)
  const [notice, setNotice] = useState('')
  const endpoint = site ? `/sites/${encodeURIComponent(site.id)}/sources` : null
  useEffect(() => {
    if (!endpoint) return
    const controller = new AbortController()
    setRegistry({ loading: true, sources: [], error: '' })
    request(endpoint, { signal: controller.signal })
      .then(({ sources }) => {
        if (controller.signal.aborted) return
        setRegistry({ loading: false, sources, error: '' })
        setSelectedId((current) =>
          sources.some((source) => source.id === current) ? current : sources[0]?.id || '',
        )
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setRegistry({
            loading: false,
            sources: [],
            error:
              error.status === 404
                ? 'The camera registry is unavailable. If you just updated SURAKSHA, restart the API with npm run dev:api to apply the source-registry update.'
                : error.message,
          })
      })
    return () => controller.abort()
  }, [endpoint, revision])
  const source = registry.sources.find((item) => item.id === selectedId)
  async function createSource(name) {
    const { source } = await request(endpoint, {
      method: 'POST',
      body: { name, kind: 'browser_camera' },
      csrfToken,
    })
    setRegistry((current) => ({ ...current, sources: [...current.sources, source] }))
    setSelectedId(source.id)
    setNotice(`${source.name} registered. Camera access remains off until you start the preview.`)
  }
  return (
    <div className="page-stack">
      <PageHeading
        eyebrow={`SITE / ${site?.name || 'NO SITE SELECTED'}`}
        title="Camera sources"
        description="Verify a real local view before building conclusions on top of it."
      >
        {site && (
          <button className="button" onClick={() => onNavigate('Wall')}>
            Open network camera wall
          </button>
        )}
        {site && user.role === 'admin' && (
          <button
            className="button primary"
            onClick={() => setCreating(true)}
            disabled={registry.loading || !!registry.error}
          >
            <Plus size={16} />
            Register source
          </button>
        )}
      </PageHeading>
      {!site ? (
        <Panel title="Choose your operational context">
          <EmptyState
            icon={Camera}
            title="Select a site first"
            action={
              <button className="button primary" onClick={() => onNavigate('Sites')}>
                Open site registry
              </button>
            }
          >
            <p>A camera source belongs to one site. There is no cross-site preview.</p>
          </EmptyState>
        </Panel>
      ) : (
        <>
          <div className="source-boundary">
            <ShieldCheck size={18} />
            <p>
              <strong>Preview is browser-local by default.</strong> Saving a short sampled sequence
              requires separate authorization below. Audio and inference stay off. A source label
              does not authenticate a physical camera or prove its location.
            </p>
          </div>
          {notice && <Notice kind="success">{notice}</Notice>}
          {registry.loading ? (
            <Loading label="Retrieving this site's registered sources…" />
          ) : registry.error ? (
            <Notice
              action={
                <button className="button" onClick={() => setRevision((v) => v + 1)}>
                  Retry
                </button>
              }
            >
              {registry.error}
            </Notice>
          ) : (
            <div className="camera-workspace">
              <aside className="source-directory">
                <Panel
                  kicker="SITE-SCOPED RECORDS"
                  title="Sources"
                  action={
                    <button
                      className="icon-button"
                      aria-label="Refresh source registry"
                      onClick={() => setRevision((v) => v + 1)}
                    >
                      <RefreshCw size={15} />
                    </button>
                  }
                >
                  {registry.sources.length ? (
                    <div className="source-list">
                      {registry.sources.map((item) => (
                        <button
                          key={item.id}
                          className="source-choice"
                          aria-pressed={item.id === selectedId}
                          onClick={() => {
                            setSelectedId(item.id)
                            setNotice('')
                          }}
                        >
                          <Camera size={18} />
                          <span>
                            <strong>{item.name}</strong>
                            <small>Browser camera · registered</small>
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="source-list-empty">No sources registered for this site.</div>
                  )}
                  <div className="panel-foot">
                    Registration is persistent. Preview health is transient and specific to this
                    browser.
                  </div>
                </Panel>
              </aside>
              <div className="camera-main">
                {source ? (
                  <BrowserPreview
                    key={source.id}
                    source={source}
                    site={site}
                    endpoint={endpoint}
                    csrfToken={csrfToken}
                    canCreate={user.role === 'admin'}
                    onReview={() => onNavigate('Captures')}
                    stopRequested={stopRequested}
                  />
                ) : (
                  <Panel kicker="LOCAL SOURCE VERIFICATION" title="Establish your first view">
                    <EmptyState
                      icon={CameraOff}
                      title="No camera preview is running"
                      action={
                        user.role === 'admin' ? (
                          <button className="button primary" onClick={() => setCreating(true)}>
                            <Plus size={15} /> Register your first source
                          </button>
                        ) : undefined
                      }
                    >
                      <p>
                        Register a browser-camera source, then authorize the camera on this
                        workstation. On a laptop, this can be a built-in or USB camera. A phone
                        stream requires a separate secure gateway that is not implemented yet.
                      </p>
                    </EmptyState>
                  </Panel>
                )}
              </div>
            </div>
          )}
          {creating && (
            <RegisterSource
              onCreate={createSource}
              onClose={() => setCreating(false)}
              site={site}
            />
          )}
        </>
      )}
    </div>
  )
}

function RegisterSource({ site, onCreate, onClose }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event) {
    event.preventDefault()
    if (busy) return
    if (name.trim().length < 2) {
      setError('Enter a source name with at least two characters.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await onCreate(name.trim())
      onClose()
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="Register a camera source" onClose={onClose} busy={busy}>
      <form className="form-stack" onSubmit={submit}>
        <p className="modal-description">
          This record belongs to <strong>{site.name}</strong>. It describes a browser-camera
          preview, not an always-on gateway or a hardware identity.
        </p>
        {error && <Notice>{error}</Notice>}
        <label>
          Source name
          <input
            data-initial-focus
            value={name}
            onChange={(e) => setName(e.target.value)}
            minLength={2}
            maxLength={100}
            required
            disabled={busy}
            placeholder="e.g. Workstation camera verification"
          />
        </label>
        <div className="form-annotation">
          <ShieldCheck size={16} />
          <span>
            Only the label, source type, site and registration attribution are saved. No camera
            permission is requested by this form.
          </span>
        </div>
        <div className="modal-actions">
          <button className="button" type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? 'Saving source…' : 'Register source'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function BrowserPreview({ source, site, endpoint, csrfToken, canCreate, onReview, stopRequested }) {
  const videoRef = useRef(null)
  const controllerRef = useRef(null)
  const [authorized, setAuthorized] = useState(false)
  const [state, setState] = useState({
    phase: 'idle',
    message: 'Preview is stopped. The browser camera is not in use.',
  })

  useEffect(() => {
    const abort = new AbortController()
    const controller = new CameraPreview({
      video: videoRef.current,
      getMedia: (constraints) => {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
          throw new Error(
            'Camera access requires localhost or trusted HTTPS and a browser with camera support.',
          )
        return navigator.mediaDevices.getUserMedia(constraints)
      },
      authorize: async () => {
        const { sources } = await request(endpoint, { signal: abort.signal })
        if (!sources.some((item) => item.id === source.id))
          throw new Error('This source is no longer available in the active site.')
      },
      onChange: setState,
    })
    controllerRef.current = controller
    const hidden = () => {
      if (document.visibilityState === 'hidden') {
        controller.stop(
          'Preview stopped because the tab was hidden. Start it again explicitly when you return.',
        )
      }
    }
    const leaving = () => controller.stop()
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', leaving)
    return () => {
      abort.abort()
      controller.dispose()
      controllerRef.current = null
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', leaving)
    }
  }, [endpoint, source.id])
  useEffect(() => {
    if (stopRequested) {
      controllerRef.current?.stop('Preview stopped for sign-out.')
    }
  }, [stopRequested])
  const busy = ['requesting', 'starting', 'previewing', 'stale'].includes(state.phase)
  const hasFrames = (state.deliveredFrames || 0) > 0
  const stateLabels = {
    idle: 'STOPPED',
    requesting: 'AWAITING PERMISSION',
    starting: 'AWAITING FRAMES',
    previewing: 'LOCAL PREVIEW',
    stale: 'VISIBILITY INTERRUPTED',
    error: 'PREVIEW UNAVAILABLE',
  }
  return (
    <div className="page-stack">
      <section className="panel preview-panel">
        <header className="panel-heading">
          <div>
            <div className="eyebrow muted">{site.name} / BROWSER VIEW</div>
            <h2>{source.name}</h2>
          </div>
          <span className={`preview-state ${state.phase}`} role="status">
            {stateLabels[state.phase]}
          </span>
        </header>
        <div className={`camera-viewport ${state.phase}`}>
          <video
            ref={videoRef}
            muted
            playsInline
            aria-label={`Local preview of ${source.name}`}
            className={hasFrames || state.phase === 'previewing' ? 'visible' : ''}
          />
          {!hasFrames && state.phase !== 'previewing' && (
            <div className="viewport-placeholder">
              <CameraOff size={35} strokeWidth={1.2} />
              <strong>
                {state.phase === 'requesting'
                  ? 'Waiting for your permission'
                  : state.phase === 'starting'
                    ? 'Waiting for camera frames'
                    : 'Your camera is off'}
              </strong>
              <span>Preview off · Audio off · Inference off</span>
            </div>
          )}
          {state.phase === 'stale' && (
            <div className="stale-frame-cover">
              <CameraOff size={23} />
              <strong>Do not rely on this image</strong>
              <span>Frame delivery is interrupted or older than 2.5 seconds.</span>
            </div>
          )}
          <div className="preview-watermark">LOCAL PREVIEW ONLY / NOT EVIDENCE</div>
        </div>
        <div className="preview-message" role={state.phase === 'error' ? 'alert' : undefined}>
          {state.message}
        </div>
        <div className="preview-controls">
          <label className="consent-label">
            <input
              type="checkbox"
              checked={authorized}
              disabled={busy}
              onChange={(e) => setAuthorized(e.target.checked)}
            />
            <span>I am authorized to use this camera and view this scene for this site.</span>
          </label>
          {busy ? (
            <button className="button" onClick={() => controllerRef.current?.stop()}>
              <Square size={14} />
              {state.phase === 'requesting' ? 'Cancel request' : 'Stop preview'}
            </button>
          ) : (
            <button
              className="button primary"
              disabled={!authorized || stopRequested}
              onClick={() => controllerRef.current?.start()}
            >
              <Video size={16} />
              Start local preview
            </button>
          )}
        </div>
        <dl className="preview-measurements">
          <div>
            <dt>Delivered frames</dt>
            <dd>{state.deliveredFrames ?? '—'}</dd>
          </div>
          <div>
            <dt>Callback rate</dt>
            <dd>{state.callbackFps == null ? '—' : `${state.callbackFps.toFixed(1)} / s`}</dd>
          </div>
          <div>
            <dt>Last frame age</dt>
            <dd>{state.frameAgeMs == null ? '—' : `${Math.round(state.frameAgeMs)} ms`}</dd>
          </div>
          <div>
            <dt>Frame dimensions</dt>
            <dd>{state.width && state.height ? `${state.width} × ${state.height}` : '—'}</dd>
          </div>
        </dl>
        <div className="panel-foot">
          Measured at the browser compositor, not camera capture latency or inference FPS. Preview
          stops when you leave this view or hide the tab. Workspace access is rechecked every 15
          seconds; failure stops the preview.
        </div>
      </section>
      <SampledCapturePanel
        source={source}
        site={site}
        csrfToken={csrfToken}
        videoRef={videoRef}
        previewState={state}
        canCreate={canCreate}
        stopRequested={stopRequested}
        onReview={onReview}
      />
      <Panel kicker="PROVENANCE BOUNDARY" title="What this view establishes">
        <dl className="detail-list">
          <div>
            <dt>Source record</dt>
            <dd className="mono">{source.id}</dd>
          </div>
          <div>
            <dt>Registered by</dt>
            <dd>{source.createdBy}</dd>
          </div>
          <div>
            <dt>Registration time</dt>
            <dd>{formatTime(source.createdAt)} IST</dd>
          </div>
          <div>
            <dt>Preview started</dt>
            <dd>
              {state.startedAt
                ? `${formatTime(state.startedAt)} IST · browser clock`
                : 'Not running'}
            </dd>
          </div>
          <div>
            <dt>Continuous recording / inference</dt>
            <dd>Not implemented · sampled saving is a separate action</dd>
          </div>
        </dl>
        <div className="panel-foot">
          This does not establish authenticated camera hardware, continuous monitoring, or a
          verified site location. Preview alone sends no frames. An explicitly started sampled
          capture sends PNG snapshots to the local service; device IDs are never sent.
        </div>
      </Panel>
    </div>
  )
}
