// Bounded browser sampling only. Owns timers/pending tasks independently from React.
// One PNG upload at a time; no queued frames, silent restart or automatic retry.
export class SampledCapture {
  constructor({
    startRemote,
    sendFrame,
    stopRemote,
    sample,
    getPreview,
    onChange,
    setTimer = (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimer = (id) => globalThis.clearTimeout(id),
  }) {
    Object.assign(this, {
      startRemote,
      sendFrame,
      stopRemote,
      sample,
      getPreview,
      onChange,
      setTimer,
      clearTimer,
    })
    this.state = { phase: 'idle', capture: null, message: '' }
    this.active = null
    this.disposed = false
    this.timer = null
    this.deadlineTimer = null
    this.pending = null
  }

  emit(patch) {
    this.state = { ...this.state, ...patch }
    if (!this.disposed) this.onChange(this.state)
  }

  async start() {
    if (this.disposed || this.active || this.getPreview().phase !== 'previewing') return
    const active = { cancelled: false, sequence: 0, lastDelivered: -1, capture: null, limits: null }
    this.active = active
    this.emit({
      phase: 'starting',
      capture: null,
      message: 'Opening a bounded capture on the local service…',
    })
    try {
      const result = await this.startRemote()
      active.capture = result.capture
      active.limits = result.limits
      if (active.cancelled || this.disposed || this.getPreview().phase !== 'previewing') {
        await this.finish(active, 'Capture cancelled before sampling.')
        return
      }
      this.emit({
        phase: 'capturing',
        capture: active.capture,
        message: 'Saving sampled PNG frames to this workstation service. No audio or inference.',
      })
      this.deadlineTimer = this.setTimer(
        () => this.stop('The capture duration limit was reached.'),
        active.limits.durationMs,
      )
      void this.tick(active)
    } catch (error) {
      if (this.active === active) this.active = null
      this.emit({
        phase: 'error',
        message: `${error.message} No sampling continues. Check capture history if the service response was lost.`,
      })
    }
  }

  async tick(active) {
    if (this.active !== active || active.cancelled || this.disposed) return
    const preview = this.getPreview()
    if (preview.phase !== 'previewing' || preview.frameAgeMs == null || preview.frameAgeMs > 2500) {
      this.stop('Sampling stopped because current frame delivery could not be verified.')
      return
    }
    if (preview.deliveredFrames !== active.lastDelivered) {
      const work = async () => {
        const snapshot = await this.sample(active.limits.maxFrameBytes)
        if (active.cancelled || this.disposed || this.active !== active) return
        const result = await this.sendFrame(active.capture.id, active.sequence + 1, snapshot)
        active.sequence = result.frame.sequence
        active.capture = result.capture
        active.lastDelivered = preview.deliveredFrames
        if (!active.cancelled) this.emit({ capture: active.capture })
      }
      this.pending = work()
      try {
        await this.pending
      } catch (error) {
        active.failure = error.message
        this.stop('An upload failed. Sampling stopped; verify committed frames in capture history.')
        return
      } finally {
        this.pending = null
      }
    }
    if (active.cancelled || this.active !== active) return
    if (active.sequence >= active.limits.maxFrames || active.capture.state !== 'open') {
      this.stop('The bounded capture is complete.')
      return
    }
    this.timer = this.setTimer(
      () => this.tick(active),
      Math.max(1000, active.limits.minIntervalMs + 100),
    )
  }

  stop(message = 'Sampled capture stopped.') {
    const active = this.active
    if (!active || active.cancelled) return
    active.cancelled = true
    if (this.timer !== null) this.clearTimer(this.timer)
    if (this.deadlineTimer !== null) this.clearTimer(this.deadlineTimer)
    this.timer = this.deadlineTimer = null
    this.emit({
      phase: 'stopping',
      message: 'Finishing any in-flight write and closing the capture…',
    })
    // If registration is still pending, start() closes it as soon as its ID is known.
    if (active.capture) void this.finish(active, message)
  }

  async finish(active, message) {
    try {
      if (this.pending) await this.pending.catch(() => {})
      const result = await this.stopRemote(active.capture.id)
      this.emit({
        phase: active.failure ? 'error' : 'closed',
        capture: result.capture,
        message: active.failure
          ? `${active.failure} Sampling stopped. Review saved frames before retrying.`
          : message,
      })
    } catch (error) {
      this.emit({
        phase: 'error',
        capture: active.capture,
        message: `${error.message} Sampling is stopped in this browser; the server deadline will close the capture. Review its status when the service returns.`,
      })
    } finally {
      if (this.active === active) this.active = null
    }
  }

  dispose() {
    this.disposed = true
    this.stop('Preview closed; sampling stopped.')
  }
}

export async function sampleVideo(video, maxBytes) {
  if (!video || video.readyState < 2 || !video.videoWidth)
    throw new Error('A current video frame is unavailable.')
  const clientCapturedAt = new Date().toISOString()
  const scale = Math.min(1, 640 / video.videoWidth, 360 / video.videoHeight)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) throw new Error('This browser cannot prepare sampled frames.')
  context.drawImage(video, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob || blob.size > maxBytes)
    throw new Error(
      'The encoded frame exceeds the capture size limit. No further frames will be sampled.',
    )
  return { blob, clientCapturedAt }
}
