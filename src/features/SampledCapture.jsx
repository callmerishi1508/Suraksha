import React, { useEffect, useRef, useState } from 'react'
import { Camera, Square } from 'lucide-react'
import { Notice } from '../components/ui.jsx'
import { request, upload } from '../lib/api.js'
import { SampledCapture, sampleVideo } from '../lib/sampled-capture.js'

export function SampledCapturePanel({
  source,
  site,
  csrfToken,
  videoRef,
  previewState,
  canCreate,
  stopRequested,
  onReview,
}) {
  const previewRef = useRef(previewState)
  previewRef.current = previewState
  const controller = useRef(null)
  const [authorized, setAuthorized] = useState(false)
  const [state, setState] = useState({ phase: 'idle', capture: null, message: '' })
  useEffect(() => {
    const instance = new SampledCapture({
      startRemote: () =>
        request(`/sites/${site.id}/sources/${source.id}/captures`, {
          method: 'POST',
          body: { authorized: true },
          csrfToken,
        }),
      sendFrame: (id, sequence, snapshot) =>
        upload(`/captures/${id}/frames`, {
          body: snapshot.blob,
          csrfToken,
          headers: {
            'Content-Type': 'image/png',
            'X-Frame-Sequence': String(sequence),
            'X-Client-Captured-At': snapshot.clientCapturedAt,
          },
        }),
      stopRemote: (id) => request(`/captures/${id}/stop`, { method: 'POST', body: {}, csrfToken }),
      sample: (maxBytes) => sampleVideo(videoRef.current, maxBytes),
      getPreview: () => previewRef.current,
      onChange: setState,
    })
    controller.current = instance
    const hidden = () => {
      if (document.visibilityState === 'hidden')
        instance.stop('Tab hidden; sampled capture stopped.')
    }
    const leaving = () => instance.stop('Page closed; sampled capture stopped.')
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', leaving)
    return () => {
      instance.dispose()
      controller.current = null
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', leaving)
    }
  }, [source.id, site.id, csrfToken, videoRef])
  useEffect(() => {
    if (stopRequested || previewState.phase !== 'previewing')
      controller.current?.stop('Preview is no longer current; sampling stopped.')
  }, [previewState.phase, stopRequested])
  const busy = ['starting', 'capturing', 'stopping'].includes(state.phase)
  const current = previewState.phase === 'previewing' && previewState.frameAgeMs != null
  return (
    <section
      className={`sample-capture-section ${busy ? 'active' : ''}`}
      aria-label="Sampled capture controls"
    >
      <div className="sample-capture-bar">
        <div>
          <div className="eyebrow">OPT-IN / LOCAL SAMPLED CAPTURE</div>
          <strong>
            {busy
              ? 'Saving sampled frames locally'
              : state.capture
                ? 'Sampled capture retained locally'
                : 'Saving is off by default'}
          </strong>
          <p>
            Up to 30 seconds / 30 PNG frames / 12 MiB. Frames are copied to the local workstation
            service and expire after 24 hours. Audio and inference stay off. This is not continuous
            video or an original camera recording.
          </p>
        </div>
      </div>
      {state.phase === 'error' && <Notice>{state.message}</Notice>}
      {state.phase !== 'error' && state.message && (
        <p className="sample-capture-status" role="status">
          {state.message}
        </p>
      )}
      <div className="sample-capture-actions">
        {canCreate ? (
          <>
            <label className="consent-label">
              <input
                type="checkbox"
                checked={authorized}
                disabled={busy}
                onChange={(event) => setAuthorized(event.target.checked)}
              />
              <span>I authorize saving this short sampled sequence to the local workstation.</span>
            </label>
            {busy ? (
              <button
                className="button"
                onClick={() => controller.current?.stop()}
                disabled={state.phase === 'stopping'}
              >
                <Square size={14} />
                {state.phase === 'stopping' ? 'Closing…' : 'Stop sampled capture'}
              </button>
            ) : (
              <button
                className="button"
                disabled={!authorized || !current || stopRequested}
                onClick={() => controller.current?.start()}
              >
                <Camera size={15} />
                Begin sampled capture
              </button>
            )}
          </>
        ) : (
          <p className="subtle-label">Administrator access is required to save sampled frames.</p>
        )}
        <button className="text-link" onClick={onReview} disabled={busy}>
          Open capture history →
        </button>
      </div>
      {state.capture && (
        <dl className="sample-capture-meter">
          <div>
            <dt>Saved frames</dt>
            <dd>{state.capture.frameCount}</dd>
          </div>
          <div>
            <dt>Stored payload</dt>
            <dd>{Math.round(state.capture.totalBytes / 1024)} KiB</dd>
          </div>
          <div>
            <dt>Server state</dt>
            <dd>{state.capture.state}</dd>
          </div>
        </dl>
      )}
      {!current && !busy && (
        <p className="sample-capture-status">
          Start the local preview first. Saving also requires measurable, current browser frame
          delivery.
        </p>
      )}
    </section>
  )
}
