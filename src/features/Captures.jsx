import React, { useEffect, useState } from 'react'
import { Camera, Images, RefreshCw, Trash2 } from 'lucide-react'
import { EmptyState, Loading, Modal, Notice, PageHeading, Panel } from '../components/ui.jsx'
import { formatTime, request } from '../lib/api.js'
import './cameras.css'

export function Captures({ site, user, csrfToken, onNavigate }) {
  const [list, setList] = useState({ loading: !!site, captures: [], error: '' })
  const [selected, setSelected] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!site) return
    const controller = new AbortController()
    setList({ loading: true, captures: [], error: '' })
    request(`/sites/${site.id}/captures`, { signal: controller.signal })
      .then(({ captures }) => {
        if (controller.signal.aborted) return
        setList({ loading: false, captures, error: '' })
        setSelected((id) => (captures.some((item) => item.id === id) ? id : captures[0]?.id || ''))
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setList({
            loading: false,
            captures: [],
            error:
              error.status === 404
                ? 'Capture history is unavailable. Restart the updated API before using sampled captures.'
                : error.message,
          })
      })
    return () => controller.abort()
  }, [site, revision])
  return (
    <div className="page-stack">
      <PageHeading
        eyebrow={`SITE / ${site?.name || 'NO SITE SELECTED'}`}
        title="Sampled captures"
        description="Review locally saved test frames and their provenance. Not original video, verified evidence, or an inference result."
      >
        <button className="button" onClick={() => onNavigate('Analysis')}>
          <Images size={16} />
          Analyze saved samples
        </button>
        <button className="button" onClick={() => onNavigate('Cameras')}>
          <Camera size={16} />
          Camera sources
        </button>
        {site && (
          <button
            className="button"
            onClick={() => setRevision((v) => v + 1)}
            disabled={list.loading}
          >
            <RefreshCw size={15} />
            Refresh history
          </button>
        )}
      </PageHeading>
      <div className="source-boundary">
        <Images size={19} />
        <p>
          Frames are retained for up to 24 hours after capture start, then removed by the local
          service. Deletion does not erase copies already viewed or saved elsewhere. Integrity
          hashes establish stored-byte consistency, not truth or legal admissibility.
        </p>
      </div>
      {!site ? (
        <Panel title="Select a site">
          <EmptyState
            icon={Images}
            title="Choose a site before reviewing captures"
            action={
              <button className="button primary" onClick={() => onNavigate('Sites')}>
                Open site registry
              </button>
            }
          >
            <p>Captures never cross workspace or site boundaries.</p>
          </EmptyState>
        </Panel>
      ) : list.loading ? (
        <Loading label="Retrieving site capture history…" />
      ) : list.error ? (
        <Notice>{list.error}</Notice>
      ) : !list.captures.length ? (
        <Panel title="No sampled captures yet">
          <EmptyState
            icon={Images}
            title="Nothing has been saved"
            action={
              <button className="button primary" onClick={() => onNavigate('Cameras')}>
                Open camera sources
              </button>
            }
          >
            <p>
              Local preview does not create recordings. Start an explicitly authorized sampled
              capture from a running camera preview.
            </p>
          </EmptyState>
        </Panel>
      ) : (
        <div className="camera-workspace">
          <aside>
            <Panel title="Capture history" kicker="LATEST SITE RECORDS">
              <div className="source-list capture-history-list">
                {list.captures.map((item) => (
                  <button
                    key={item.id}
                    className="source-choice"
                    aria-pressed={item.id === selected}
                    onClick={() => setSelected(item.id)}
                  >
                    <Images size={17} />
                    <span>
                      <strong>{item.sourceName}</strong>
                      <small>{formatTime(item.startedAt)} IST</small>
                      <small>
                        {item.state} · {item.frameCount} frames
                      </small>
                    </span>
                  </button>
                ))}
              </div>
            </Panel>
          </aside>
          <CaptureDetail
            key={`${selected}:${revision}`}
            id={selected}
            canDelete={user.role === 'admin'}
            csrfToken={csrfToken}
            onDeleted={() => setRevision((v) => v + 1)}
          />
        </div>
      )}
    </div>
  )
}

function CaptureDetail({ id, canDelete, csrfToken, onDeleted }) {
  const [state, setState] = useState({ loading: true, capture: null, frames: [], error: '' })
  const [selectedFrame, setSelectedFrame] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const load = () =>
      request(`/captures/${id}`, { signal: controller.signal })
        .then((data) => {
          if (controller.signal.aborted) return
          setState({ ...data, loading: false, error: '' })
          setSelectedFrame((frameId) =>
            data.frames.some((frame) => frame.id === frameId) ? frameId : data.frames[0]?.id || '',
          )
        })
        .catch((error) => {
          if (!controller.signal.aborted)
            setState({ loading: false, capture: null, frames: [], error: error.message })
        })
    void load()
    const timer = window.setInterval(load, 15000)
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [id])
  async function remove() {
    setBusy(true)
    setFailure('')
    try {
      await request(`/captures/${id}/delete`, { method: 'POST', body: {}, csrfToken })
      setDeleting(false)
      onDeleted()
    } catch (error) {
      setFailure(error.message)
    } finally {
      setBusy(false)
    }
  }
  const frame = state.frames.find((item) => item.id === selectedFrame)
  if (state.loading) return <Loading label="Retrieving capture provenance…" />
  if (state.error) return <Notice>{state.error}</Notice>
  const capture = state.capture
  return (
    <div className="page-stack">
      <Panel
        kicker={`CAPTURE / ${capture.state}`}
        title={capture.sourceName}
        action={
          canDelete &&
          !['deleted', 'expired'].includes(capture.state) && (
            <button className="button" onClick={() => setDeleting(true)}>
              <Trash2 size={14} />
              Delete saved frames
            </button>
          )
        }
      >
        {frame ? (
          <>
            <SavedFrame key={frame.id} captureId={id} frame={frame} />
            <div className="frame-strip" aria-label="Sampled frame sequence">
              {state.frames.map((item) => (
                <button
                  key={item.id}
                  aria-pressed={item.id === selectedFrame}
                  onClick={() => setSelectedFrame(item.id)}
                >
                  Frame {item.sequence}
                </button>
              ))}
            </div>
            <dl className="detail-list">
              <div>
                <dt>{frame.decoderReceivedAt ? 'Decoder receipt time' : 'Browser sample time'}</dt>
                <dd>
                  {formatTime(frame.decoderReceivedAt ?? frame.clientCapturedAt)} IST{' '}
                  <small>
                    {frame.decoderReceivedAt
                      ? '· server-side decoded derivative; sensor capture time unavailable'
                      : '· untrusted browser clock, not camera capture time'}
                  </small>
                </dd>
              </div>
              <div>
                <dt>Service receipt time</dt>
                <dd>{formatTime(frame.receivedAt)} IST</dd>
              </div>
              <div>
                <dt>PNG artifact</dt>
                <dd>
                  {frame.width} × {frame.height} · {frame.bytes} bytes
                </dd>
              </div>
              <div>
                <dt>Stored SHA-256</dt>
                <dd className="mono">{frame.sha256}</dd>
              </div>
            </dl>
          </>
        ) : (
          <EmptyState
            icon={Images}
            title={
              ['deleted', 'expired'].includes(capture.state)
                ? 'Frames are no longer retained'
                : 'No frames were committed'
            }
          >
            <p>
              The capture record is retained for operational accountability. No sample image is
              substituted.
            </p>
          </EmptyState>
        )}
        <div className="panel-foot">
          {capture.sourceKind === 'rtsp'
            ? 'Server-decoded RTSP PNG derivatives.'
            : 'Browser-rendered, resized PNG samples.'}{' '}
          No audio, live inference, motion continuity, or original-camera provenance. A partial
          sequence must not be interpreted as complete coverage.
        </div>
      </Panel>
      <Panel title="Capture provenance">
        <dl className="detail-list">
          {capture.sourceKind === 'rtsp' && (
            <>
              <div>
                <dt>Source adapter</dt>
                <dd>RTSP/TCP · rtsp-png-sampler-v1 · decoder receipt, not sensor time</dd>
              </div>
              <div>
                <dt>Authorized capture purpose</dt>
                <dd>{capture.purpose}</dd>
              </div>
              <div>
                <dt>Sampler delivery</dt>
                <dd>
                  {capture.decodedFrames} decoded frames · {capture.skippedFrames} skipped before
                  storage. Counts finalized at sampler shutdown; not original-camera dropped frames.
                </dd>
              </div>
            </>
          )}
          <div>
            <dt>Capture identifier</dt>
            <dd className="mono">{id}</dd>
          </div>
          <div>
            <dt>Source identifier</dt>
            <dd className="mono">{capture.sourceId}</dd>
          </div>
          <div>
            <dt>Creator account ID</dt>
            <dd>{capture.createdBy}</dd>
          </div>
          <div>
            <dt>Service start</dt>
            <dd>{formatTime(capture.startedAt)} IST</dd>
          </div>
          <div>
            <dt>Expiry</dt>
            <dd>{formatTime(capture.expiresAt)} IST</dd>
          </div>
          <div>
            <dt>State / reason</dt>
            <dd>
              {capture.state} · {capture.closeReason || 'No close reason recorded'}
            </dd>
          </div>
          <div>
            <dt>Stored frames / bytes</dt>
            <dd>
              {capture.frameCount} / {capture.totalBytes}
            </dd>
          </div>
        </dl>
      </Panel>
      {deleting && (
        <Modal title="Delete saved frames?" onClose={() => setDeleting(false)} busy={busy}>
          <div className="form-stack">
            <p className="modal-description">
              This removes locally retained media for this capture. A minimal capture record and
              audit history remain. This cannot erase files exported or saved outside SURAKSHA.
            </p>
            {failure && <Notice>{failure}</Notice>}
            <div className="modal-actions">
              <button className="button" disabled={busy} onClick={() => setDeleting(false)}>
                Cancel
              </button>
              <button className="button" disabled={busy} onClick={remove}>
                {busy ? 'Deleting…' : 'Confirm deletion'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

export function SavedFrame({ captureId, frame }) {
  const [state, setState] = useState({ url: '', error: '' })
  useEffect(() => {
    const controller = new AbortController()
    let objectUrl = ''
    async function load() {
      try {
        const response = await fetch(`/api/captures/${captureId}/frames/${frame.id}`, {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        })
        if (!response.ok) {
          if (response.status === 401) window.dispatchEvent(new Event('suraksha:session-expired'))
          throw new Error(
            'The saved frame is unavailable, expired, or failed its integrity check. Refresh capture history.',
          )
        }
        const blob = await response.blob()
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setState({ url: objectUrl, error: '' })
      } catch (error) {
        if (!controller.signal.aborted) setState({ url: '', error: error.message })
      }
    }
    void load()
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [captureId, frame.id])
  if (state.error)
    return (
      <div className="panel-body">
        <Notice>{state.error}</Notice>
      </div>
    )
  return (
    <div className="saved-frame-view">
      {state.url ? (
        <img
          src={state.url}
          alt={`Saved sampled frame ${frame.sequence}`}
          onError={() =>
            setState({
              url: '',
              error: 'This payload could not be decoded as an image. Do not rely on it.',
            })
          }
        />
      ) : (
        <Loading label="Verifying and retrieving the sampled frame…" />
      )}
      <span className="preview-watermark">SAMPLED PNG / NOT ORIGINAL VIDEO</span>
    </div>
  )
}
