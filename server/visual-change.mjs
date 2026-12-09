export const DETECTOR_VERSION = 'zone-pixel-change-v1'
export const ANALYSIS_WIDTH = 160
export const ANALYSIS_HEIGHT = 90

const PIXELS = ANALYSIS_WIDTH * ANALYSIS_HEIGHT
const MAX_FRAMES = 30
const GLOBAL_CHANGE_FRACTION = 0.65
const LIMITATIONS = [
  'This detector reports sampled pixel changes only; it cannot identify people, objects or intent.',
  'No qualifying episode is not evidence of no activity. Motionless activity and small or subtle changes can be missed.',
  'Sampling and downscaling can miss events between frames or remove small details; the first frame is only a baseline.',
  'Lighting, exposure, shadows and image compression can cause changes. Broad changes are suppressed as ambiguous, not classified.',
  'Camera movement can produce apparent changes or hide activity. Episodes use server receipt times, not verified event times or client clocks.',
]

function invalid() {
  throw new TypeError('Invalid visual-change input.')
}

function validateContext(metadata, config, count) {
  if (!Array.isArray(metadata) || metadata.length !== count) invalid()
  const ids = new Set()
  let previousSequence = -1
  let previousTime = -Infinity
  const times = Array.from(metadata, (frame) => {
    if (
      !frame ||
      typeof frame.id !== 'string' ||
      !frame.id.length ||
      frame.id.length > 128 ||
      ids.has(frame.id) ||
      !Number.isSafeInteger(frame.sequence) ||
      frame.sequence <= previousSequence ||
      typeof frame.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(frame.sha256) ||
      !Number.isInteger(frame.width) ||
      !Number.isInteger(frame.height) ||
      frame.width < 1 ||
      frame.height < 1 ||
      frame.width > 1280 ||
      frame.height > 1280 ||
      frame.width * frame.height > 1280 * 720
    )
      invalid()
    const timestamp = (value) => {
      if (typeof value !== 'string' || value.length > 64 || !value.includes('T')) invalid()
      const time = Date.parse(value)
      if (!Number.isFinite(time)) invalid()
      return time
    }
    const time = timestamp(frame.receivedAt)
    if (time < previousTime) invalid()
    if (frame.clientCapturedAt !== null && frame.clientCapturedAt !== undefined)
      timestamp(frame.clientCapturedAt)
    ids.add(frame.id)
    previousSequence = frame.sequence
    previousTime = time
    return time
  })
  const zone = config?.zone
  if (
    !zone ||
    ![zone.x, zone.y, zone.width, zone.height].every(Number.isFinite) ||
    zone.x < 0 ||
    zone.y < 0 ||
    zone.width <= 0 ||
    zone.height <= 0 ||
    zone.x + zone.width > 1 ||
    zone.y + zone.height > 1 ||
    !Number.isInteger(config.deltaThreshold) ||
    config.deltaThreshold < 1 ||
    config.deltaThreshold > 255 ||
    !Number.isFinite(config.changedFraction) ||
    config.changedFraction <= 0 ||
    config.changedFraction > 1 ||
    !Number.isInteger(config.maximumGapMs) ||
    config.maximumGapMs < 1 ||
    config.maximumGapMs > 60000 ||
    !Number.isInteger(config.minConsecutive) ||
    config.minConsecutive < 2 ||
    config.minConsecutive >= MAX_FRAMES
  )
    invalid()
  return times
}

// Zones are normalized rectangles. Include each downscaled pixel overlapped by the rectangle.
// Receipt-order comparisons are deterministic; there is no model, identity inference or confidence.
export function analyzeGrayFrames({ frames, metadata, config } = {}) {
  if (
    !Array.isArray(frames) ||
    frames.length < 3 ||
    frames.length > MAX_FRAMES ||
    Array.from(frames).some(
      (frame) =>
        !(frame instanceof Uint8Array) ||
        frame.length !== PIXELS ||
        frame.buffer instanceof SharedArrayBuffer,
    )
  )
    invalid()
  const times = validateContext(metadata, config, frames.length)
  const zone = config.zone
  const left = Math.floor(zone.x * ANALYSIS_WIDTH)
  const top = Math.floor(zone.y * ANALYSIS_HEIGHT)
  const right = Math.min(ANALYSIS_WIDTH, Math.ceil((zone.x + zone.width) * ANALYSIS_WIDTH))
  const bottom = Math.min(ANALYSIS_HEIGHT, Math.ceil((zone.y + zone.height) * ANALYSIS_HEIGHT))
  const zonePixels = (right - left) * (bottom - top)
  const observations = []
  const episodes = []
  let run = null

  const finishRun = () => {
    if (run && run.supportingFrameIds.length - 1 >= config.minConsecutive) episodes.push(run)
    run = null
  }

  for (let index = 1; index < frames.length; index++) {
    const previous = metadata[index - 1]
    const current = metadata[index]
    const gapMs = times[index] - times[index - 1]
    const observation = {
      previousFrameId: previous.id,
      frameId: current.id,
      sequence: current.sequence,
      receivedAt: current.receivedAt,
      gapMs,
      zoneChangedFraction: null,
      globalChangedFraction: null,
      qualified: false,
      reason: 'gap_reset',
    }
    // Never assert change/no-change across a missing interval. Current frame becomes the baseline.
    if (gapMs <= config.maximumGapMs) {
      let zoneChanges = 0
      let globalChanges = 0
      for (let y = 0; y < ANALYSIS_HEIGHT; y++) {
        for (let x = 0; x < ANALYSIS_WIDTH; x++) {
          const pixel = y * ANALYSIS_WIDTH + x
          if (Math.abs(frames[index][pixel] - frames[index - 1][pixel]) < config.deltaThreshold)
            continue
          globalChanges++
          if (x >= left && x < right && y >= top && y < bottom) zoneChanges++
        }
      }
      observation.zoneChangedFraction = zoneChanges / zonePixels
      observation.globalChangedFraction = globalChanges / PIXELS
      if (observation.globalChangedFraction >= GLOBAL_CHANGE_FRACTION) {
        observation.reason = 'global_change'
      } else if (observation.zoneChangedFraction >= config.changedFraction) {
        observation.qualified = true
        observation.reason = 'zone_change'
      } else {
        observation.reason = 'below_threshold'
      }
    }
    observations.push(observation)
    if (!observation.qualified) {
      finishRun()
      continue
    }
    if (!run) {
      run = {
        firstFrameId: previous.id,
        lastFrameId: current.id,
        supportingFrameIds: [previous.id, current.id],
        startAt: previous.receivedAt,
        endAt: current.receivedAt,
        peakZoneChangedFraction: observation.zoneChangedFraction,
      }
    } else {
      run.lastFrameId = current.id
      run.supportingFrameIds.push(current.id)
      run.endAt = current.receivedAt
      run.peakZoneChangedFraction = Math.max(
        run.peakZoneChangedFraction,
        observation.zoneChangedFraction,
      )
    }
  }
  finishRun()
  return {
    version: DETECTOR_VERSION,
    width: ANALYSIS_WIDTH,
    height: ANALYSIS_HEIGHT,
    observations,
    episodes,
    limitations: [...LIMITATIONS],
  }
}
