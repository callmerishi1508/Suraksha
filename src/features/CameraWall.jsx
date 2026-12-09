import React, { useEffect, useRef, useState } from 'react'
import {
  Camera,
  CameraOff,
  Grid2X2,
  Maximize2,
  Monitor,
  Plus,
  RefreshCw,
  Square,
  Video,
} from 'lucide-react'
import { EmptyState, Loading, Modal, Notice } from '../components/ui.jsx'
import { request } from '../lib/api.js'
import { LiveTracking } from './LiveTracking.jsx'
import './wall.css'

const phaseNames = {
  stopped: 'STOPPED',
  connecting: 'CONNECTING',
  live: 'DECODED PREVIEW',
  stale: 'STALE DELIVERY',
  reconnecting: 'RECONNECTING',
  error: 'DECODE UNAVAILABLE',
  stopping: 'STOPPING',
}
export function CameraWall({ site, user, csrfToken, onNavigate, stopRequested }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(!!site)
  const [revision, setRevision] = useState(0),
    [layout, setLayout] = useState(4),
    [page, setPage] = useState(0)
  const [registering, setRegistering] = useState(false),
    [connecting, setConnecting] = useState(null),
    [savingSource, setSavingSource] = useState(null),
    [expanded, setExpanded] = useState(false)
  const wall = useRef(null),
    owned = useRef(new Set()),
    alive = useRef(true)
  const token = useRef(csrfToken)
  token.current = csrfToken
  const stopping = useRef(stopRequested)
  stopping.current = stopRequested
  const busyRequest = useRef(false)
  const release = useRef(null)
  release.current = (reason = 'view_closed') => {
    for (const id of owned.current)
      void request(`/network-sources/${id}/stop`, {
        method: 'POST',
        body: {},
        csrfToken: token.current,
      }).catch(() => {})
    owned.current.clear()
    if (alive.current && reason !== 'view_closed') setRevision((value) => value + 1)
  }
  useEffect(() => {
    alive.current = true
    const hidden = () => {
      if (document.visibilityState === 'hidden') release.current('tab_hidden')
    }
    const leaving = () => release.current()
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', leaving)
    const renew = window.setInterval(() => {
      if (document.visibilityState === 'hidden' || busyRequest.current) return
      busyRequest.current = true
      Promise.all(
        [...owned.current].map(async (id) => {
          try {
            await request(`/network-sources/${id}/renew`, {
              method: 'POST',
              body: {},
              csrfToken: token.current,
            })
          } catch {
            owned.current.delete(id)
            void request(`/network-sources/${id}/stop`, {
              method: 'POST',
              body: {},
              csrfToken: token.current,
            }).catch(() => {})
          }
        }),
      ).finally(() => {
        busyRequest.current = false
      })
    }, 10000)
    return () => {
      alive.current = false
      release.current()
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', leaving)
      window.clearInterval(renew)
    }
  }, [])
  useEffect(() => {
    if (stopRequested) release.current('sign_out')
  }, [stopRequested])
  useEffect(() => {
    const changed = () => setExpanded(Boolean(document.fullscreenElement))
    const escape = (event) => {
      if (event.key === 'Escape' && !document.fullscreenElement) setExpanded(false)
    }
    document.addEventListener('fullscreenchange', changed)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('fullscreenchange', changed)
      document.removeEventListener('keydown', escape)
    }
  }, [])
  useEffect(() => {
    if (!site) return
    const controller = new AbortController()
    let pending = false
    async function load() {
      if (pending || document.visibilityState === 'hidden') return
      pending = true
      try {
        const [sources, streams] = await Promise.all([
          request(`/sites/${site.id}/network-sources`, { signal: controller.signal }),
          request(`/sites/${site.id}/streams`, { signal: controller.signal }),
        ])
        if (!controller.signal.aborted) {
          setData({ ...sources, ...streams })
          setError('')
          setLoading(false)
        }
      } catch (failure) {
        if (!controller.signal.aborted) {
          setData(null)
          setError(
            failure.status === 404
              ? 'The network-camera service is unavailable. Restart the updated API before using the live wall.'
              : failure.message,
          )
          setLoading(false)
          release.current()
        }
      } finally {
        pending = false
      }
    }
    void load()
    const timer = window.setInterval(load, 1000)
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
  async function start(source, credentials) {
    const result = await request(`/network-sources/${source.id}/start`, {
      method: 'POST',
      csrfToken,
      body: { ...credentials, authorized: true },
    })
    if (!alive.current || stopping.current || document.visibilityState === 'hidden') {
      await request(`/network-sources/${source.id}/stop`, {
        method: 'POST',
        csrfToken,
        body: {},
      }).catch(() => {})
      return
    }
    owned.current.add(source.id)
    setConnecting(null)
    setRevision((value) => value + 1)
    return result
  }
  async function stop(id) {
    try {
      await request(`/network-sources/${id}/stop`, { method: 'POST', csrfToken, body: {} })
      owned.current.delete(id)
      setRevision((value) => value + 1)
    } catch (failure) {
      setError(failure.message)
    }
  }
  async function saveSamples(source, body) {
    await request(`/network-sources/${source.id}/capture`, { method: 'POST', csrfToken, body })
    if (!alive.current || stopping.current || document.hidden)
      await request(`/network-sources/${source.id}/capture-stop`, {
        method: 'POST',
        csrfToken,
        body: {},
      }).catch(() => {})
    else {
      setSavingSource(null)
      setRevision((value) => value + 1)
    }
  }
  async function stopSamples(id) {
    try {
      await request(`/network-sources/${id}/capture-stop`, { method: 'POST', csrfToken, body: {} })
      setRevision((value) => value + 1)
    } catch (failure) {
      setError(failure.message)
    }
  }
  async function fullscreen() {
    if (expanded) {
      setExpanded(false)
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {})
      return
    }
    setExpanded(true)
    // A focused local wall still works when the desktop denies browser fullscreen.
    // Native View → Toggle fullscreen remains available without renderer privileges.
    try {
      await wall.current.requestFullscreen?.()
    } catch {
      /* retain focused layout */
    }
  }
  const visibleSources = data?.sources.slice(page * layout, (page + 1) * layout) || []
  const pages = data ? Math.max(1, Math.ceil(data.sources.length / layout)) : 1
  return (
    <div className={`wall-workspace ${expanded ? 'wall-expanded' : ''}`} ref={wall}>
      <header className="wall-heading">
        <div>
          <div className="eyebrow">SURAKSHA / LIVE SOURCE DESK</div>
          <h1>
            Camera wall<span>.</span>
          </h1>
          <p>
            {site?.name || 'Select an operational site'} · private-network RTSP / reduced-rate
            preview
          </p>
        </div>
        <div className="wall-actions">
          <button className="button" onClick={() => onNavigate('Command')}>
            Command
          </button>
          <button className="button" onClick={() => onNavigate('Captures')}>
            Saved captures
          </button>
          <button className="button" onClick={fullscreen} disabled={!site}>
            <Maximize2 size={15} />
            {expanded ? 'Exit focused wall' : 'Fullscreen wall'}
          </button>
          {site && user.role === 'admin' && (
            <button
              className="button primary"
              disabled={loading || !!error}
              onClick={() => setRegistering(true)}
            >
              <Plus size={15} />
              Register network camera
            </button>
          )}
        </div>
      </header>
      <div className="wall-toolbar">
        <span>
          <Monitor size={15} />
          NETWORK CAMERA WALL
        </span>
        <div className="wall-layout-controls" aria-label="Camera wall layout">
          {[1, 4, 9].map((value) => (
            <button
              key={value}
              aria-pressed={layout === value}
              onClick={() => {
                release.current('layout_changed')
                setLayout(value)
                setPage(0)
              }}
            >
              {value === 1 ? <Camera size={13} /> : <Grid2X2 size={13} />} {value}{' '}
              {value === 1 ? 'view' : 'tiles'}
            </button>
          ))}
        </div>
        <button
          className="button"
          onClick={() => setRevision((value) => value + 1)}
          disabled={!site}
        >
          <RefreshCw size={14} />
          Refresh wall
        </button>
      </div>
      {!site ? (
        <EmptyState
          icon={Monitor}
          title="Select a site before opening cameras"
          action={
            <button className="button primary" onClick={() => onNavigate('Sites')}>
              Open site registry
            </button>
          }
        >
          <p>
            Nothing opens automatically. Each network source requires approved endpoint access and
            explicit viewing authorization.
          </p>
        </EmptyState>
      ) : loading ? (
        <Loading label="Retrieving network camera registrations…" />
      ) : error ? (
        <Notice>{error}</Notice>
      ) : (
        data && (
          <>
            <div className="wall-boundary">
              <span>
                {data.sources.length} registered ·{' '}
                {data.streams.filter((stream) => stream.phase !== 'stopped').length} leased ·
                maximum {data.limits.maxActive} concurrent decoders
              </span>
              <span>
                No audio or live inference · PNG saving requires separate authorization · sensor
                timing unavailable
              </span>
            </div>
            {!data.decoderConfigured && (
              <Notice>
                The media decoder is not configured. Select an approved FFmpeg executable in desktop
                settings, or configure SURAKSHA_FFMPEG_PATH for the API. No fake video is
                substituted.
              </Notice>
            )}
            {!data.sources.length ? (
              <div className="wall-empty">
                <EmptyState
                  icon={CameraOff}
                  title="No network cameras registered"
                  action={
                    user.role === 'admin' && (
                      <button className="button primary" onClick={() => setRegistering(true)}>
                        Register your first network camera
                      </button>
                    )
                  }
                >
                  <p>
                    Connect approved private-network RTSP substreams from the existing VMS/camera
                    infrastructure. Browser-local camera controls remain available separately in
                    Cameras.
                  </p>
                </EmptyState>
              </div>
            ) : (
              <div className={`camera-wall-grid tiles-${layout}`}>
                {visibleSources.map((source) => {
                  const stream = data.streams.find((entry) => entry.sourceId === source.id)
                  return (
                    <LiveTile
                      key={source.id}
                      source={source}
                      stream={stream}
                      csrfToken={csrfToken}
                      canOperate={user.role === 'admin' && !stopRequested}
                      configured={data.decoderConfigured}
                      onStart={() => setConnecting(source)}
                      onStop={() => stop(source.id)}
                      onCapture={() => setSavingSource(source)}
                      onCaptureStop={() => stopSamples(source.id)}
                    />
                  )
                })}
              </div>
            )}
            {pages > 1 && (
              <div className="wall-paging">
                <button
                  className="button"
                  disabled={page === 0}
                  onClick={() => {
                    release.current('page_changed')
                    setPage((value) => value - 1)
                  }}
                >
                  Previous cameras
                </button>
                <span>
                  Page {page + 1} / {pages} · switching pages does not start cameras
                </span>
                <button
                  className="button"
                  disabled={page + 1 >= pages}
                  onClick={() => {
                    release.current('page_changed')
                    setPage((value) => value + 1)
                  }}
                >
                  Next cameras
                </button>
              </div>
            )}
            <div className="wall-foot">
              <p>
                Decode target: up to {data.limits.previewFps} frames/s, {data.limits.maxWidth} ×{' '}
                {data.limits.maxHeight}; actual delivery depends on the source and workstation.
                Freshness is measured at the local decoder, not the camera sensor. This is not a
                full-rate VMS replacement or proof of scene safety.
              </p>
              <p>
                Leases expire after {data.limits.leaseMs / 1000} seconds unless renewed by this
                foreground operator view. Leaving, hiding the tab or signing out stops this view’s
                decoders; another authorized viewer does not extend a lease automatically.
              </p>
            </div>
          </>
        )
      )}
      {registering && (
        <RegisterNetwork
          site={site}
          csrfToken={csrfToken}
          onClose={() => setRegistering(false)}
          onCreated={() => {
            setRegistering(false)
            setRevision((value) => value + 1)
          }}
        />
      )}
      {connecting && (
        <ConnectNetwork
          source={connecting}
          onClose={() => setConnecting(null)}
          onStart={(credentials) => start(connecting, credentials)}
        />
      )}
      {savingSource && (
        <SaveNetworkSamples
          source={savingSource}
          onClose={() => setSavingSource(null)}
          onStart={(body) => saveSamples(savingSource, body)}
        />
      )}
    </div>
  )
}
function LiveTile({
  source,
  stream,
  csrfToken,
  canOperate,
  configured,
  onStart,
  onStop,
  onCapture,
  onCaptureStop,
}) {
  const active = stream && !['stopped', 'stopping'].includes(stream.phase)
  return (
    <section
      className={`live-tile ${stream?.phase || 'stopped'}`}
      aria-label={`Camera tile ${source.name}`}
    >
      <header>
        <div>
          <Camera size={15} />
          <h2>{source.name}</h2>
        </div>
        <span className="tile-phase">{phaseNames[stream?.phase] || 'STOPPED'}</span>
      </header>
      <LivePicture source={source} active={active && !['error'].includes(stream.phase)} />
      <div className="tile-measurements">
        <span>
          Decoded frames <strong>{stream?.receivedFrames || 0}</strong>
        </span>
        <span>
          Decode age{' '}
          <strong>
            {stream?.frameAgeMs == null ? 'Unmeasured' : `${Math.round(stream.frameAgeMs)} ms`}
          </strong>
        </span>
        <span>
          {stream?.width ? `${stream.width} × ${stream.height}` : 'Dimensions unavailable'}
        </span>
      </div>
      <footer>
        <span>{source.endpointHost} · RTSP/TCP</span>
        {active ? (
          <button className="button" disabled={!canOperate || !stream.owned} onClick={onStop}>
            <Square size={13} />
            Stop camera
          </button>
        ) : (
          <button className="button" disabled={!canOperate || !configured} onClick={onStart}>
            <Video size={13} />
            Start camera
          </button>
        )}
      </footer>
      {stream?.capture ? (
        <div className="network-sampling-controls">
          <span role="status">
            Server PNG capture · {stream.capture.state} · {stream.capture.frameCount} saved samples
            · {stream.capture.skippedFrames} skipped deliveries
          </span>
          <button
            className="button"
            disabled={!canOperate || !stream.owned || stream.capture.state === 'stopping'}
            onClick={onCaptureStop}
          >
            Stop saving samples
          </button>
        </div>
      ) : (
        active && (
          <div className="network-sampling-controls">
            <button
              className="button"
              disabled={!canOperate || !stream.owned || stream.phase !== 'live'}
              onClick={onCapture}
            >
              Save network samples
            </button>
            <span>Separate authorization · up to 30 seconds</span>
          </div>
        )
      )}
      {active && !stream.owned && (
        <p className="tile-owner-note">
          Read-only view. Another lease owner controls this decoder.
        </p>
      )}
      <LiveTracking source={source} stream={stream} csrfToken={csrfToken} canOperate={canOperate} />
      {stream?.reason === 'reconnect_limit' && (
        <p className="tile-owner-note">
          Reconnect limit reached. Stop, check upstream access, then restart explicitly.
        </p>
      )}
    </section>
  )
}
function LivePicture({ source, active }) {
  const [state, setState] = useState({ url: '', message: 'No authorized stream is running.' })
  const imageUrl = useRef('')
  useEffect(() => {
    const controller = new AbortController()
    let pending = false,
      timer
    function clear() {
      if (imageUrl.current) URL.revokeObjectURL(imageUrl.current)
      imageUrl.current = ''
      setState({
        url: '',
        message: active ? 'Awaiting a fresh decoded frame…' : 'No authorized stream is running.',
      })
    }
    clear()
    async function load() {
      if (pending || controller.signal.aborted || document.visibilityState === 'hidden') return
      pending = true
      try {
        const response = await fetch(`/api/network-sources/${source.id}/frame`, {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        })
        if (!response.ok) {
          if (response.status === 401) window.dispatchEvent(new Event('suraksha:session-expired'))
          throw new Error('No fresh authorized decoded frame is available.')
        }
        const blob = await response.blob()
        if (controller.signal.aborted) return
        if (blob.type !== 'image/jpeg' || blob.size > 524288)
          throw new Error('Decoded payload could not be verified.')
        const url = URL.createObjectURL(blob),
          previous = imageUrl.current
        imageUrl.current = url
        setState({ url, message: '' })
        if (previous) URL.revokeObjectURL(previous)
      } catch (error) {
        if (!controller.signal.aborted) {
          clear()
          setState({ url: '', message: error.message })
        }
      } finally {
        pending = false
      }
    }
    const visibility = () => {
      if (document.visibilityState === 'hidden') clear()
      else if (active) void load()
    }
    document.addEventListener('visibilitychange', visibility)
    if (active) {
      void load()
      timer = window.setInterval(load, 333)
    }
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
      if (imageUrl.current) URL.revokeObjectURL(imageUrl.current)
      imageUrl.current = ''
    }
  }, [source.id, active])
  return (
    <div className="live-picture">
      {state.url && active ? (
        <img
          src={state.url}
          alt={`Live decoded preview ${source.name}`}
          onError={() =>
            setState({
              url: '',
              message: 'The decoded image could not be displayed. Do not rely on it.',
            })
          }
        />
      ) : (
        <div className="live-picture-empty">
          <CameraOff size={31} strokeWidth={1.2} />
          <strong>{state.message}</strong>
        </div>
      )}
      <span className="live-watermark">DECODED PREVIEW / SAVING IS SEPARATE</span>
    </div>
  )
}
function SaveNetworkSamples({ source, onClose, onStart }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function submit(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      await onStart({ purpose: form.get('purpose'), authorized: form.get('authorized') === 'on' })
    } catch (failure) {
      setError(failure.message)
      setBusy(false)
    }
  }
  return (
    <Modal title="Authorize network sample saving" onClose={onClose} busy={busy}>
      <form className="form-stack" onSubmit={submit}>
        <p className="modal-description">
          {source.name}: one additional server-side RTSP decoder saves reduced-rate PNG derivatives
          for up to 30 seconds/30 frames/12 MiB. Samples expire after 24 hours. This is not
          continuous video; camera capture timestamps are unavailable. Leaving/stopping the wall or
          losing authorization ends saving; it never resumes automatically.
        </p>
        {error && <Notice>{error}</Notice>}
        <label>
          Network capture purpose
          <textarea name="purpose" required minLength={10} maxLength={300} disabled={busy} />
        </label>
        <label className="capture-authorization">
          <input type="checkbox" name="authorized" required disabled={busy} />I separately authorize
          saving samples of this network camera and scene for this purpose.
        </label>
        <div className="modal-actions">
          <button className="button" type="button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? 'Starting owned sampler…' : 'Authorize and save network samples'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
function RegisterNetwork({ site, csrfToken, onClose, onCreated }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function submit(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      await request(`/sites/${site.id}/network-sources`, {
        method: 'POST',
        csrfToken,
        body: {
          name: form.get('name'),
          endpoint: form.get('endpoint'),
          purpose: form.get('purpose'),
          authorized: form.get('authorized') === 'on',
        },
      })
      onCreated()
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="Register an authorized network camera" onClose={onClose} busy={busy}>
      <form className="form-stack" onSubmit={submit}>
        <p className="modal-description">
          Registration saves a label, purpose and endpoint, but does not open the stream. Use a
          private IPv4/loopback RTSP substream. No discovery, public hosts or embedded credentials.
        </p>
        <label>
          Network camera name
          <input
            name="name"
            required
            minLength={2}
            maxLength={80}
            disabled={busy}
            data-initial-focus
          />
        </label>
        <label>
          RTSP endpoint
          <input
            name="endpoint"
            required
            maxLength={500}
            placeholder="rtsp://192.168.1.10:554/approved-substream"
            disabled={busy}
            autoComplete="off"
          />
        </label>
        <label>
          Authorized viewing purpose
          <textarea name="purpose" required minLength={10} maxLength={300} disabled={busy} />
        </label>
        <label className="consent-label">
          <input type="checkbox" name="authorized" required disabled={busy} />
          <span>
            I have approved access to this endpoint and a lawful, purpose-limited reason to view
            this scene.
          </span>
        </label>
        {error && <Notice>{error}</Notice>}
        <div className="modal-actions">
          <button type="button" className="button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? 'Registering…' : 'Save network camera'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
function ConnectNetwork({ source, onStart, onClose }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function submit(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      await onStart({ username: form.get('username'), password: form.get('password') })
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={`Start ${source.name}`} onClose={onClose} busy={busy}>
      <form className="form-stack" onSubmit={submit}>
        <p className="modal-description">
          Connect only with approved viewing authority. Credentials are kept in process memory for
          this lease, not saved to the database. The decoder process command line may expose them to
          privileged local process inspection; use a protected workstation.
        </p>
        <label>
          Camera username (optional)
          <input
            name="username"
            maxLength={100}
            autoComplete="off"
            disabled={busy}
            data-initial-focus
          />
        </label>
        <label>
          Camera password (optional)
          <input
            name="password"
            type="password"
            maxLength={200}
            autoComplete="new-password"
            disabled={busy}
          />
        </label>
        <label className="consent-label">
          <input type="checkbox" required disabled={busy} />
          <span>
            I authorize live viewing of this camera and scene. No recording, audio or inference is
            started.
          </span>
        </label>
        {error && <Notice>{error}</Notice>}
        <div className="modal-actions">
          <button type="button" className="button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? 'Connecting…' : 'Authorize and start camera'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
