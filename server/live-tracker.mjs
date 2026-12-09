import { intersectionOverUnion } from './intelligence-contracts.mjs'

const DEFAULT_MAX_GAP_MS = 2500
const DEFAULT_MAX_TRACKS = 100
const DEFAULT_MAX_TRAJECTORY_POINTS = 60
const MAX_CONFIGURED_TRACKS = 1000
const MAX_CONFIGURED_TRAJECTORY_POINTS = 600
const MAX_CONFIGURED_GAP_MS = 24 * 60 * 60 * 1000
const ASSOCIATION_THRESHOLD = 0.25
const AMBIGUITY_MARGIN = 0.08

/**
 * This tracker is intentionally anonymous and deterministic. It uses only the
 * detector category, normalized-box IoU and normalized centroid distance.
 * It has no appearance embedding, re-identification model, camera calibration
 * or cross-source identity. A short miss can remain occluded; an expired or
 * reset track is never re-identified. Candidate ties and apparent crossings
 * are left unassigned because choosing an identity would be an unsupported
 * claim.
 */
export const LIVE_TRACKER_LIMITATIONS = Object.freeze([
  'Anonymous continuity uses category, normalized-box IoU and centroid distance only.',
  'No appearance, biometric, cross-camera or model-based re-identification is performed.',
  'Short misses are represented as occlusion; continuity expires after maxGapMs.',
  'Candidate ties and apparent crossings receive no confirmed track assignment.',
  'Out-of-order observations invalidate existing continuity conservatively.',
  'Track and trajectory history are bounded and older samples are discarded.',
])

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const center = (bbox) => ({ x: bbox.x + bbox.width / 2, y: bbox.y + bbox.height / 2 })
const distance = (first, second) => Math.hypot(first.x - second.x, first.y - second.y)
const clonePoint = (point) => ({ x: point.x, y: point.y })
const cloneBox = (bbox) => ({ ...bbox })

function printable(value, label, maximum = 200) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > maximum ||
    [...value].some((character) => {
      const code = character.codePointAt(0)
      return code <= 0x1f || code === 0x7f
    })
  )
    throw new TypeError(`${label} must be a bounded printable string.`)
  return value.trim()
}

function timestamp(value, label) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))
    throw new TypeError(`${label} must be an ISO timestamp.`)
  const milliseconds = Date.parse(value)
  return { value: new Date(milliseconds).toISOString(), milliseconds }
}

function boundedInteger(value, fallback, label, maximum) {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < 1)
    throw new TypeError(`${label} must be a positive integer.`)
  return Math.min(value, maximum)
}

function boundedGap(value) {
  if (value === undefined) return DEFAULT_MAX_GAP_MS
  if (!finite(value) || value < 0) throw new TypeError('maxGapMs must be a non-negative number.')
  return Math.min(value, MAX_CONFIGURED_GAP_MS)
}

function confidenceOf(detection) {
  const value = detection.confidence ?? detection.uncertainty?.confidence
  return finite(value) ? Math.min(1, Math.max(0, value)) : null
}

function normalizeBox(value) {
  if (!isRecord(value) || !['x', 'y', 'width', 'height'].every((key) => finite(value[key])))
    throw new TypeError('Detection bbox must contain finite normalized coordinates.')
  const bbox = {
    x: value.x,
    y: value.y,
    width: value.width,
    height: value.height,
  }
  if (
    bbox.x < 0 ||
    bbox.y < 0 ||
    bbox.width < 0 ||
    bbox.height < 0 ||
    bbox.x > 1 ||
    bbox.y > 1 ||
    bbox.width > 1 ||
    bbox.height > 1 ||
    bbox.x + bbox.width > 1 ||
    bbox.y + bbox.height > 1
  )
    throw new RangeError('Detection bbox must fit inside normalized image coordinates.')
  return bbox
}

function prepareDetection(detection, frameId) {
  if (!isRecord(detection)) throw new TypeError('Each live detection must be an object.')
  const category = printable(detection.category, 'Detection category', 80)
  const bbox = normalizeBox(detection.bbox)
  return {
    value: {
      ...detection,
      frameId,
      category,
      bbox: cloneBox(bbox),
      trackId: null,
    },
    category,
    bbox,
    confidence: confidenceOf(detection),
    point: center(bbox),
    frameId,
  }
}

function candidateFor(detection, track, observedMilliseconds, maxGapMs) {
  if (track.identityBlocked || track.category !== detection.category) return null
  if (track.lastFrameId === detection.frameId) return null
  const gapMs = observedMilliseconds - track.lastObservedMilliseconds
  if (gapMs < 0 || gapMs > maxGapMs) return null
  const overlap = intersectionOverUnion(track.bbox, detection.bbox)
  const score = Math.max(overlap, 1 - distance(track.lastPoint, detection.point))
  if (score < ASSOCIATION_THRESHOLD && overlap < 0.05) return null
  return { detectionIndex: detection.index, track, score, overlap, gapMs }
}

function candidateOrder(first, second) {
  return (
    second.score - first.score ||
    second.overlap - first.overlap ||
    first.detectionIndex - second.detectionIndex ||
    first.track.order - second.track.order
  )
}

function markNearTies(candidatesByDetection, candidatesByTrack) {
  const ambiguousDetections = new Set()
  const ambiguousTracks = new Set()
  for (const candidates of candidatesByDetection.values()) {
    candidates.sort(candidateOrder)
    const [best, next] = candidates
    if (best && next && best.score - next.score <= AMBIGUITY_MARGIN) {
      ambiguousDetections.add(best.detectionIndex)
      ambiguousTracks.add(best.track.id)
      ambiguousTracks.add(next.track.id)
      for (const candidate of candidates) {
        if (best.score - candidate.score <= AMBIGUITY_MARGIN)
          ambiguousTracks.add(candidate.track.id)
        else break
      }
    }
  }
  for (const candidates of candidatesByTrack.values()) {
    candidates.sort(candidateOrder)
    const [best, next] = candidates
    if (best && next && best.score - next.score <= AMBIGUITY_MARGIN) {
      ambiguousTracks.add(best.track.id)
      ambiguousDetections.add(best.detectionIndex)
      ambiguousDetections.add(next.detectionIndex)
      for (const candidate of candidates) {
        if (best.score - candidate.score <= AMBIGUITY_MARGIN)
          ambiguousDetections.add(candidate.detectionIndex)
        else break
      }
    }
  }
  return { ambiguousDetections, ambiguousTracks }
}

function apparentCrossings(assignments) {
  const ambiguousDetections = new Set()
  const ambiguousTracks = new Set()
  for (let firstIndex = 0; firstIndex < assignments.length; firstIndex++) {
    const first = assignments[firstIndex]
    for (let secondIndex = firstIndex + 1; secondIndex < assignments.length; secondIndex++) {
      const second = assignments[secondIndex]
      if (first.candidate.track.category !== second.candidate.track.category) continue
      const before = {
        x: first.candidate.track.lastPoint.x - second.candidate.track.lastPoint.x,
        y: first.candidate.track.lastPoint.y - second.candidate.track.lastPoint.y,
      }
      const after = {
        x: first.detection.point.x - second.detection.point.x,
        y: first.detection.point.y - second.detection.point.y,
      }
      if (before.x * after.x + before.y * after.y <= 0) {
        ambiguousDetections.add(first.detection.index)
        ambiguousDetections.add(second.detection.index)
        ambiguousTracks.add(first.candidate.track.id)
        ambiguousTracks.add(second.candidate.track.id)
      }
    }
  }
  return { ambiguousDetections, ambiguousTracks }
}

function addAmbiguities(target, source) {
  for (const value of source.ambiguousDetections) target.ambiguousDetections.add(value)
  for (const value of source.ambiguousTracks) target.ambiguousTracks.add(value)
}

function trackQuality(track) {
  return {
    status: track.qualityStatus,
    score: track.lastAssociationScore,
    matches: track.matchCount,
    misses: track.missCount,
  }
}

function snapshotTrack(track, state = track.state) {
  return {
    id: track.id,
    category: track.category,
    bbox: cloneBox(track.bbox),
    confidence: track.confidence,
    state,
    quality: trackQuality(track),
    trajectory: track.trajectory.map((sample) => ({
      frameId: sample.frameId,
      observedAt: sample.observedAt,
      point: clonePoint(sample.point),
    })),
    firstObservedAt: track.firstObservedAt,
    lastObservedAt: track.lastObservedAt,
    order: track.order,
  }
}

function publicTrack(snapshot) {
  const track = { ...snapshot }
  delete track.order
  return track
}

function lossFor(track, reason, observedAt, gapMs = null) {
  return {
    trackId: track.id,
    category: track.category,
    state: 'lost',
    reason,
    lastFrameId: track.lastFrameId,
    lastObservedAt: track.lastObservedAt,
    observedAt,
    gapMs,
  }
}

/**
 * Incremental, source-local anonymous tracker. The returned objects are
 * snapshots: callers may mutate them without changing tracker state.
 */
export class LiveTracker {
  constructor({
    sourceId,
    idPrefix = 'track',
    maxGapMs = DEFAULT_MAX_GAP_MS,
    maxTracks = DEFAULT_MAX_TRACKS,
    maxTrajectoryPoints = DEFAULT_MAX_TRAJECTORY_POINTS,
  } = {}) {
    this.sourceId = printable(sourceId, 'Tracker source', 160)
    this.idPrefix = printable(idPrefix, 'Tracker idPrefix', 80).replace(/-+$/, '') || 'track'
    this.maxGapMs = boundedGap(maxGapMs)
    this.maxTracks = boundedInteger(
      maxTracks,
      DEFAULT_MAX_TRACKS,
      'maxTracks',
      MAX_CONFIGURED_TRACKS,
    )
    this.maxTrajectoryPoints = boundedInteger(
      maxTrajectoryPoints,
      DEFAULT_MAX_TRAJECTORY_POINTS,
      'maxTrajectoryPoints',
      MAX_CONFIGURED_TRAJECTORY_POINTS,
    )
    this.tracksById = new Map()
    this.nextNumber = 1
    this.nextOrder = 1
    this.lastObservedMilliseconds = null
    this.lastObservedAt = null
    this.pendingLosses = []
  }

  nextId() {
    const suffix = String(this.nextNumber++).padStart(3, '0')
    return `${this.idPrefix}-${suffix}`
  }

  createTrack(detection, observedAt, observedMilliseconds) {
    const track = {
      id: this.nextId(),
      category: detection.category,
      bbox: cloneBox(detection.bbox),
      confidence: detection.confidence,
      state: 'active',
      qualityStatus: 'new',
      lastAssociationScore: null,
      matchCount: 1,
      missCount: 0,
      trajectory: [
        {
          frameId: detection.frameId,
          observedAt,
          point: clonePoint(detection.point),
        },
      ],
      firstObservedAt: observedAt,
      lastObservedAt: observedAt,
      lastObservedMilliseconds: observedMilliseconds,
      lastFrameId: detection.frameId,
      lastPoint: clonePoint(detection.point),
      identityBlocked: false,
      order: this.nextOrder++,
    }
    this.tracksById.set(track.id, track)
    return track
  }

  updateTrack(track, detection, observedAt, observedMilliseconds, score) {
    track.bbox = cloneBox(detection.bbox)
    track.confidence = detection.confidence
    track.state = 'active'
    track.qualityStatus = 'confirmed'
    track.lastAssociationScore = score
    track.matchCount++
    track.lastObservedAt = observedAt
    track.lastObservedMilliseconds = observedMilliseconds
    track.lastFrameId = detection.frameId
    track.lastPoint = clonePoint(detection.point)
    track.trajectory.push({
      frameId: detection.frameId,
      observedAt,
      point: clonePoint(detection.point),
    })
    if (track.trajectory.length > this.maxTrajectoryPoints)
      track.trajectory.splice(0, track.trajectory.length - this.maxTrajectoryPoints)
    return track
  }

  markOccluded(track) {
    track.missCount++
    track.state = 'occluded'
    track.qualityStatus = track.identityBlocked ? 'ambiguous' : 'occluded'
    return track
  }

  markLost(track, reason, observedAt, gapMs, losses, lostTracks) {
    track.state = 'lost'
    track.qualityStatus = track.identityBlocked ? 'ambiguous' : 'lost'
    losses.push(lossFor(track, reason, observedAt, gapMs))
    lostTracks.push(snapshotTrack(track, 'lost'))
    this.tracksById.delete(track.id)
  }

  invalidate(reason, observedAt, queue = false) {
    const losses = []
    for (const track of this.tracksById.values())
      losses.push(lossFor(track, reason, observedAt, null))
    this.tracksById.clear()
    if (queue) this.pendingLosses.push(...losses)
    return losses
  }

  reset(reason = 'reset', observedAt = new Date().toISOString()) {
    const normalizedReason = printable(reason, 'Reset reason', 120)
    const time = timestamp(observedAt, 'Reset observedAt')
    const losses = this.invalidate(normalizedReason, time.value, true)
    this.lastObservedMilliseconds = time.milliseconds
    this.lastObservedAt = time.value
    return { reason: normalizedReason, observedAt: time.value, losses }
  }

  evictForCapacity(observedAt, losses, lostTracks) {
    if (this.tracksById.size < this.maxTracks) return true
    const evictable = [...this.tracksById.values()]
      .filter((track) => track.state === 'occluded')
      .sort((first, second) => first.order - second.order)[0]
    if (!evictable) return false
    const gapMs = Math.max(0, Date.parse(observedAt) - evictable.lastObservedMilliseconds)
    this.markLost(evictable, 'capacity', observedAt, gapMs, losses, lostTracks)
    return true
  }

  associate(detections, observedMilliseconds) {
    const candidatesByDetection = new Map()
    const candidatesByTrack = new Map()
    for (const detection of detections) candidatesByDetection.set(detection.index, [])
    for (const track of this.tracksById.values()) candidatesByTrack.set(track.id, [])
    for (const detection of detections) {
      const candidates = candidatesByDetection.get(detection.index)
      for (const track of this.tracksById.values()) {
        const candidate = candidateFor(detection, track, observedMilliseconds, this.maxGapMs)
        if (!candidate) continue
        candidates.push(candidate)
        candidatesByTrack.get(track.id).push(candidate)
      }
    }

    const ambiguity = markNearTies(candidatesByDetection, candidatesByTrack)
    const provisional = []
    const assignedDetections = new Set()
    const assignedTracks = new Set()
    const candidates = [...candidatesByDetection.values()].flat().sort(candidateOrder)
    for (const candidate of candidates) {
      if (
        assignedDetections.has(candidate.detectionIndex) ||
        assignedTracks.has(candidate.track.id)
      )
        continue
      assignedDetections.add(candidate.detectionIndex)
      assignedTracks.add(candidate.track.id)
      provisional.push({ detection: detections[candidate.detectionIndex], candidate })
    }
    addAmbiguities(ambiguity, apparentCrossings(provisional))

    const assignments = new Map()
    for (const { detection, candidate } of provisional) {
      if (
        ambiguity.ambiguousDetections.has(detection.index) ||
        ambiguity.ambiguousTracks.has(candidate.track.id)
      )
        continue
      assignments.set(detection.index, candidate)
    }
    for (const detectionIndex of ambiguity.ambiguousDetections) {
      const candidatesForDetection = candidatesByDetection.get(detectionIndex) || []
      for (const candidate of candidatesForDetection)
        ambiguity.ambiguousTracks.add(candidate.track.id)
    }
    return { assignments, ambiguity }
  }

  observe({ detections = [], frameId, observedAt } = {}) {
    const normalizedFrameId = printable(frameId, 'Observation frame', 160)
    const time = timestamp(observedAt, 'Observation observedAt')
    if (!Array.isArray(detections)) throw new TypeError('Observation detections must be an array.')

    const losses = this.pendingLosses.splice(0)
    const outOfOrder =
      this.lastObservedMilliseconds !== null && time.milliseconds < this.lastObservedMilliseconds
    if (outOfOrder) losses.push(...this.invalidate('out_of_order_timestamp', time.value))

    const boundedDetections = detections
      .slice(0, this.maxTracks)
      .map((detection) => prepareDetection(detection, normalizedFrameId))
    boundedDetections.forEach((detection, index) => {
      detection.index = index
      detection.frameId = normalizedFrameId
    })
    const droppedDetections = Math.max(0, detections.length - boundedDetections.length)
    const lostTracks = []
    let ambiguousDetectionCount = 0
    let createdTrackCount = 0

    if (outOfOrder) {
      // Old IDs were invalidated above. New detections deliberately start a
      // fresh continuity boundary, while the timestamp watermark remains the
      // newest timestamp already accepted by this tracker.
      for (const detection of boundedDetections) {
        if (!this.evictForCapacity(time.value, losses, lostTracks)) break
        const track = this.createTrack(detection, time.value, time.milliseconds)
        detection.value.trackId = track.id
        createdTrackCount++
      }
    } else {
      for (const track of [...this.tracksById.values()]) {
        const gapMs = time.milliseconds - track.lastObservedMilliseconds
        if (gapMs > this.maxGapMs)
          this.markLost(track, 'gap', time.value, gapMs, losses, lostTracks)
      }

      const availableDetections = boundedDetections
      const { assignments, ambiguity } = this.associate(availableDetections, time.milliseconds)
      const assignedTrackIds = new Set()
      for (const [detectionIndex, candidate] of assignments) {
        const detection = availableDetections[detectionIndex]
        this.updateTrack(candidate.track, detection, time.value, time.milliseconds, candidate.score)
        assignedTrackIds.add(candidate.track.id)
        detection.value.trackId = candidate.track.id
      }

      for (const track of this.tracksById.values()) {
        if (ambiguity.ambiguousTracks.has(track.id)) {
          track.identityBlocked = true
          track.qualityStatus = 'ambiguous'
          this.markOccluded(track)
        } else if (!assignedTrackIds.has(track.id)) this.markOccluded(track)
      }

      for (const detection of availableDetections) {
        if (detection.value.trackId || ambiguity.ambiguousDetections.has(detection.index)) continue
        if (!this.evictForCapacity(time.value, losses, lostTracks)) continue
        const track = this.createTrack(detection, time.value, time.milliseconds)
        detection.value.trackId = track.id
        createdTrackCount++
      }
      ambiguousDetectionCount = ambiguity.ambiguousDetections.size
    }

    const currentSnapshots = [...this.tracksById.values()].map((track) => snapshotTrack(track))
    const snapshots = [
      ...lostTracks.slice(0, Math.max(0, this.maxTracks - currentSnapshots.length)),
      ...currentSnapshots,
    ].sort((first, second) => first.order - second.order)
    const outputTracks = snapshots.map(publicTrack)
    const outputDetections = boundedDetections.map((detection) => ({ ...detection.value }))
    const activeCount = outputTracks.filter((track) => track.state === 'active').length
    const occludedCount = outputTracks.filter((track) => track.state === 'occluded').length
    const lostCount = outputTracks.filter((track) => track.state === 'lost').length
    const assignedCount = outputDetections.filter((detection) => detection.trackId !== null).length
    const trajectoryPoints = outputTracks.reduce((sum, track) => sum + track.trajectory.length, 0)

    if (!outOfOrder || this.lastObservedMilliseconds === null) {
      this.lastObservedMilliseconds = Math.max(
        this.lastObservedMilliseconds ?? time.milliseconds,
        time.milliseconds,
      )
      this.lastObservedAt =
        this.lastObservedMilliseconds === time.milliseconds ? time.value : this.lastObservedAt
    }

    return {
      detections: outputDetections,
      tracks: outputTracks,
      losses,
      metrics: {
        sourceId: this.sourceId,
        frameId: normalizedFrameId,
        observedAt: time.value,
        detections: outputDetections.length,
        detectionCount: outputDetections.length,
        droppedDetections,
        assignedDetections: assignedCount,
        newTracks: createdTrackCount,
        tracks: outputTracks.length,
        trackCount: outputTracks.length,
        active: activeCount,
        occluded: occludedCount,
        lost: lostCount,
        losses: losses.length,
        ambiguousDetections: ambiguousDetectionCount,
        outOfOrder,
        timestampOrder: outOfOrder ? 'out_of_order_reset' : 'in_order',
        maxTracks: this.maxTracks,
        maxTrajectoryPoints: this.maxTrajectoryPoints,
        trajectoryPoints,
        bounded: true,
        memory: {
          trackCount: this.tracksById.size,
          trajectoryPoints: [...this.tracksById.values()].reduce(
            (sum, track) => sum + track.trajectory.length,
            0,
          ),
        },
      },
    }
  }
}
