export const FULL_FRAME_CROP = Object.freeze({ x: 0, y: 0, width: 1, height: 1 })

export const DEFAULT_FOLLOW_OPTIONS = Object.freeze({
  minCrop: 0.24,
  padding: 0.2,
  smoothing: 0.24,
  smoothingMs: 350,
  occlusionGraceMs: 1250,
})

const finite = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback)

export function clamp(value, minimum = 0, maximum = 1) {
  return Math.min(maximum, Math.max(minimum, finite(value, minimum)))
}

export function clampBox(box = {}) {
  const x = clamp(box.x)
  const y = clamp(box.y)
  const width = clamp(box.width, 0, 1 - x)
  const height = clamp(box.height, 0, 1 - y)
  return { x, y, width, height }
}

export function clampCrop(crop = FULL_FRAME_CROP, minimum = DEFAULT_FOLLOW_OPTIONS.minCrop) {
  const minCrop = clamp(minimum, 0.05, 1)
  const width = clamp(crop.width, minCrop, 1)
  const height = clamp(crop.height, minCrop, 1)
  return {
    x: clamp(crop.x, 0, 1 - width),
    y: clamp(crop.y, 0, 1 - height),
    width,
    height,
  }
}

export function cropForBox(box, options = {}) {
  const { minCrop, padding, aspectRatio } = { ...DEFAULT_FOLLOW_OPTIONS, ...options }
  const bounded = clampBox(box)
  const centerX = bounded.x + bounded.width / 2
  const centerY = bounded.y + bounded.height / 2
  let width = Math.max(minCrop, bounded.width * (1 + padding * 2))
  let height = Math.max(minCrop, bounded.height * (1 + padding * 2))

  if (Number.isFinite(aspectRatio) && aspectRatio > 0) {
    if (width / height < aspectRatio) width = height * aspectRatio
    else height = width / aspectRatio
  }

  return clampCrop(
    {
      x: centerX - width / 2,
      y: centerY - height / 2,
      width,
      height,
    },
    minCrop,
  )
}

export function smoothCrop(current, target, smoothing = DEFAULT_FOLLOW_OPTIONS.smoothing) {
  const amount = clamp(smoothing, 0, 1)
  return {
    x: finite(current.x) + (finite(target.x) - finite(current.x)) * amount,
    y: finite(current.y) + (finite(target.y) - finite(current.y)) * amount,
    width: finite(current.width, 1) + (finite(target.width, 1) - finite(current.width, 1)) * amount,
    height:
      finite(current.height, 1) + (finite(target.height, 1) - finite(current.height, 1)) * amount,
  }
}

export function createFollowState(options = {}) {
  return {
    options: { ...DEFAULT_FOLLOW_OPTIONS, ...options },
    crop: { ...FULL_FRAME_CROP },
    selectedTrackId: null,
    status: 'idle',
    lostSince: null,
    lastObservedAt: null,
    lastFollowAt: null,
    paused: false,
    manualOverride: false,
  }
}

export function selectTarget(state, trackId) {
  if (trackId === null || trackId === undefined || trackId === '') return clearTarget(state)
  return {
    ...state,
    selectedTrackId: String(trackId),
    status: 'armed',
    lostSince: null,
    paused: false,
    manualOverride: false,
    lastFollowAt: null,
  }
}

export function clearTarget(state) {
  return {
    ...state,
    crop: { ...FULL_FRAME_CROP },
    selectedTrackId: null,
    status: 'idle',
    lostSince: null,
    lastObservedAt: null,
    lastFollowAt: null,
    paused: false,
    manualOverride: false,
  }
}

export function setFollowPaused(state, paused = true) {
  return {
    ...state,
    paused: Boolean(paused),
    status: paused ? 'paused' : state.selectedTrackId ? 'armed' : 'idle',
  }
}

export function resetFollow(state, { clearSelectedTarget = false } = {}) {
  const keepTargetPaused = !clearSelectedTarget && Boolean(state.selectedTrackId)
  return {
    ...state,
    crop: { ...FULL_FRAME_CROP },
    selectedTrackId: clearSelectedTarget ? null : state.selectedTrackId,
    status: keepTargetPaused ? 'paused' : 'idle',
    lostSince: null,
    lastObservedAt: null,
    lastFollowAt: null,
    paused: keepTargetPaused,
    manualOverride: false,
  }
}

export function manuallyAdjust(state, { panX = 0, panY = 0, zoom = 1 } = {}) {
  const crop = state.crop || FULL_FRAME_CROP
  const boundedZoom = clamp(zoom, 0.5, 2)
  const width = crop.width / boundedZoom
  const height = crop.height / boundedZoom
  const centerX = crop.x + crop.width / 2 + finite(panX)
  const centerY = crop.y + crop.height / 2 + finite(panY)
  const nextCrop = clampCrop(
    {
      x: centerX - width / 2,
      y: centerY - height / 2,
      width,
      height,
    },
    state.options.minCrop,
  )
  return {
    ...state,
    crop: nextCrop,
    status: 'manual',
    manualOverride: true,
    paused: false,
  }
}

export function stepFollow(state, { tracks = [], now = Date.now() } = {}) {
  if (state.paused || state.manualOverride || !state.selectedTrackId || state.status === 'lost')
    return state

  const selected = tracks.find(
    (track) =>
      track &&
      String(track.id) === String(state.selectedTrackId) &&
      track.bbox &&
      track.state !== 'occluded' &&
      track.state !== 'lost',
  )
  if (selected) {
    const targetCrop = cropForBox(selected.bbox, state.options)
    const elapsed =
      state.lastFollowAt === null
        ? state.options.smoothingMs
        : Math.max(0, now - state.lastFollowAt)
    const smoothingMs = Math.max(1, state.options.smoothingMs)
    const timeSmoothing = 1 - Math.exp(-elapsed / smoothingMs)
    return {
      ...state,
      crop: clampCrop(smoothCrop(state.crop, targetCrop, timeSmoothing), state.options.minCrop),
      status: 'tracking',
      lostSince: null,
      lastObservedAt: selected.observedAt || selected.lastObservedAt || state.lastObservedAt,
      lastFollowAt: now,
    }
  }

  const lostSince = state.lostSince ?? now
  if (now - lostSince <= state.options.occlusionGraceMs)
    return { ...state, lostSince, status: 'occluded' }
  return { ...state, lostSince, status: 'lost', paused: true }
}
