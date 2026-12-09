export const STALE_FRAME_MS = 2500

export function cameraErrorMessage(error) {
  const messages = {
    NotAllowedError:
      'Camera access was denied. Allow camera access in your browser and Windows privacy settings, then retry.',
    NotFoundError: 'No camera is available on this device. Connect a camera and retry.',
    NotReadableError: 'The camera could not be opened. It may be in use by another application.',
    OverconstrainedError: 'The camera cannot provide the requested video format.',
    SecurityError: 'The browser blocked camera access. Use localhost or a trusted HTTPS origin.',
  }
  return (
    messages[error?.name] ||
    error?.message ||
    'The camera could not be started. Stop the preview and retry.'
  )
}

const idleState = () => ({
  phase: 'idle',
  message: 'Preview is stopped. The browser camera is not in use.',
  deliveredFrames: 0,
  callbackFps: null,
  frameAgeMs: null,
  width: null,
  height: null,
  startedAt: null,
  lastFrameAt: null,
})

// Resource-owning browser adapter. No MediaRecorder, upload, device ID persistence or inference.
// This adapter never sends pixels. Separately authorized sampling is owned by SampledCapture.
export class CameraPreview {
  constructor({
    video,
    getMedia,
    authorize,
    onChange,
    clock = () => performance.now(),
    wallClock = () => new Date().toISOString(),
    setTimer = (callback, delay) => globalThis.setInterval(callback, delay),
    clearTimer = (id) => globalThis.clearInterval(id),
  }) {
    Object.assign(this, {
      video,
      getMedia,
      authorize,
      onChange,
      clock,
      wallClock,
      setTimer,
      clearTimer,
    })
    this.state = idleState()
    this.generation = 0
    this.disposed = false
    this.stream = null
    this.callbackId = null
    this.timer = null
    this.listeners = []
  }

  emit(patch) {
    this.state = { ...this.state, ...patch }
    if (!this.disposed) this.onChange(this.state)
  }

  release() {
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = null
    if (this.callbackId !== null) this.video.cancelVideoFrameCallback?.(this.callbackId)
    this.callbackId = null
    for (const [track, event, handler] of this.listeners) track.removeEventListener(event, handler)
    this.listeners = []
    this.stream?.getTracks().forEach((track) => track.stop())
    this.stream = null
    this.video.pause()
    this.video.srcObject = null
  }

  stop(message = 'Preview stopped. Camera access has been released.') {
    this.generation++
    this.release()
    this.emit({ ...idleState(), message })
  }

  fail(message) {
    this.stop(message)
    this.emit({ phase: 'error' })
  }

  async start() {
    if (
      this.disposed ||
      ['requesting', 'starting', 'previewing', 'stale'].includes(this.state.phase)
    )
      return
    this.stop()
    const generation = this.generation
    const current = () => !this.disposed && this.generation === generation
    this.emit({
      phase: 'requesting',
      message: 'Checking source access, then requesting browser camera permission…',
    })
    try {
      await this.authorize()
      if (!current()) return
      const stream = await this.getMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      })
      if (!current()) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      this.stream = stream
      // Permission prompts can remain open longer than the authenticated session.
      // Recheck before attaching any acquired stream to the preview.
      await this.authorize()
      if (!current()) return
      const track = stream.getVideoTracks()[0]
      if (!track || track.readyState === 'ended')
        throw new Error('The camera disconnected before preview could start.')
      const ended = () => {
        if (current())
          this.fail(
            'Camera disconnected or permission was revoked. No current frames are available.',
          )
      }
      const muted = () => {
        if (current())
          this.emit({
            phase: 'stale',
            message: 'Camera delivery is interrupted. The last image is not a current observation.',
          })
      }
      for (const [event, handler] of [
        ['ended', ended],
        ['mute', muted],
      ]) {
        track.addEventListener(event, handler)
        this.listeners.push([track, event, handler])
      }
      this.video.srcObject = stream
      this.frames = 0
      this.lastFrame = null
      this.lastFrameAt = null
      this.lastFrameWidth = null
      this.lastFrameHeight = null
      this.startTime = this.clock()
      this.sampleTime = this.startTime
      this.sampleFrames = 0
      this.authTime = this.startTime
      this.authPending = false
      this.fps = null
      const measurable = typeof this.video.requestVideoFrameCallback === 'function'
      this.emit({
        phase: 'starting',
        message: 'Camera opened. Waiting for the first delivered frame.',
        startedAt: this.wallClock(),
      })
      const frame = (_now, metadata) => {
        if (!current()) return
        this.frames++
        this.lastFrame = this.clock()
        this.lastFrameAt = this.wallClock()
        this.lastFrameWidth = metadata.width
        this.lastFrameHeight = metadata.height
        this.callbackId = this.video.requestVideoFrameCallback(frame)
      }
      if (measurable) this.callbackId = this.video.requestVideoFrameCallback(frame)
      this.timer = this.setTimer(() => {
        if (!current()) return
        const now = this.clock()
        const age = this.lastFrame === null ? null : Math.max(0, now - this.lastFrame)
        if (now - this.sampleTime >= 1000 && measurable) {
          this.fps = ((this.frames - this.sampleFrames) * 1000) / (now - this.sampleTime)
          this.sampleFrames = this.frames
          this.sampleTime = now
        }
        const waitingTooLong = this.lastFrame === null && now - this.startTime > STALE_FRAME_MS
        const stale = track.muted || age > STALE_FRAME_MS || (measurable && waitingTooLong)
        const phase = stale ? 'stale' : this.frames > 0 || !measurable ? 'previewing' : 'starting'
        this.emit({
          phase,
          message: stale
            ? 'Frame delivery is stale or interrupted. Do not treat the last image as current.'
            : !measurable
              ? 'Local video preview. Frame freshness measurement is not supported by this browser.'
              : this.frames
                ? 'Frames are arriving in this browser. This preview does not save them; sampled capture is a separate opt-in action.'
                : 'Waiting for the first delivered frame.',
          deliveredFrames: this.frames,
          callbackFps: this.fps,
          frameAgeMs: age,
          width: this.lastFrameWidth,
          height: this.lastFrameHeight,
          lastFrameAt: this.lastFrameAt,
        })
        // A local preview is stopped if membership/session validation becomes unavailable.
        if (now - this.authTime >= 15000 && !this.authPending) {
          this.authTime = now
          this.authPending = true
          this.authorize()
            .catch(() => {
              if (current())
                this.fail(
                  'Workspace access could not be verified. The camera was stopped. Sign in or restore the local service before retrying.',
                )
            })
            .finally(() => {
              if (current()) this.authPending = false
            })
        }
      }, 500)
      await this.video.play()
    } catch (error) {
      if (current()) this.fail(cameraErrorMessage(error))
    }
  }

  dispose() {
    this.disposed = true
    this.stop()
  }
}
