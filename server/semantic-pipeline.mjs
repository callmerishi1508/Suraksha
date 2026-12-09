import {
  makeDetection,
  makeSpatialEvent,
  makeTrack,
  makeUncertainty,
} from './intelligence-contracts.mjs'
import { cpus } from 'node:os'

export const SEMANTIC_PIPELINE_VERSION = 'semantic-pipeline-v1'
const MAX_ACCESS_EVENTS = 100
const MAX_TRACK_GAP_MS = 2500
const DEFAULT_DWELL_MS = 5000
const DEFAULT_ACCESS_TOLERANCE_MS = 5000
const DEFAULT_INFERENCE_TIMEOUT_MS = 120000

const center = (bbox) => ({ x: bbox.x + bbox.width / 2, y: bbox.y + bbox.height / 2 })
const distance = (first, second) => Math.hypot(first.x - second.x, first.y - second.y)
const bounded = (value, minimum, maximum, fallback) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(maximum, Math.max(minimum, value))
    : fallback

function polygonContains(point, polygon) {
  let inside = false
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const currentPoint = polygon[index]
    const previousPoint = polygon[previous]
    const intersects =
      currentPoint.y > point.y !== previousPoint.y > point.y &&
      point.x <
        ((previousPoint.x - currentPoint.x) * (point.y - currentPoint.y)) /
          (previousPoint.y - currentPoint.y) +
          currentPoint.x
    if (intersects) inside = !inside
  }
  return inside
}

function pointInZone(point, polygon) {
  return polygonContains(point, polygon)
}

function confidencePercentile(values, fraction) {
  if (!values.length) return 0
  const sorted = [...values].sort((first, second) => first - second)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))]
}

function boxesSpatiallyAssociated(first, second) {
  const overlap = boxIoU(first.bbox, second.bbox)
  const firstCenter = center(first.bbox)
  const secondCenter = center(second.bbox)
  return overlap >= 0.01 || distance(firstCenter, secondCenter) <= 0.18
}

function buildObjectAssociations(detections) {
  const associations = []
  const byFrame = new Map()
  for (const detection of detections) {
    if (!byFrame.has(detection.frameId)) byFrame.set(detection.frameId, [])
    byFrame.get(detection.frameId).push(detection)
  }
  for (const [frameId, frameDetections] of byFrame) {
    const persons = frameDetections.filter((detection) => detection.category === 'person')
    const objects = frameDetections.filter((detection) => detection.category !== 'person')
    for (const person of persons)
      for (const object of objects)
        if (boxesSpatiallyAssociated(person, object))
          associations.push({
            recordType: 'object_association',
            layer: 'inference',
            frameId,
            subjectTrackId: person.trackId,
            objectTrackId: object.trackId,
            subjectCategory: person.category,
            objectCategory: object.category,
            relation: 'spatially_associated',
            uncertainty: makeUncertainty({
              status: 'measured',
              confidence: 0.5,
              reasons: [
                'Association is based on same-frame normalized box proximity; carrying, ownership and placement are not inferred.',
              ],
            }),
          })
  }
  return associations
}

function boxIoU(first, second) {
  const left = Math.max(first.x, second.x)
  const top = Math.max(first.y, second.y)
  const right = Math.min(first.x + first.width, second.x + second.width)
  const bottom = Math.min(first.y + first.height, second.y + second.height)
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top)
  const union = first.width * first.height + second.width * second.height - intersection
  return union ? intersection / union : 0
}

function trackScore(detection, track, observedAt) {
  if (track.category !== detection.category || track.lastFrameId === detection.frameId) return null
  const gap = Date.parse(observedAt) - Date.parse(track.lastObservedAt)
  if (!Number.isFinite(gap) || gap < 0 || gap > MAX_TRACK_GAP_MS) return null
  const overlap = boxIoU(track.lastDetection.bbox, detection.bbox)
  const score = Math.max(overlap, 1 - distance(track.lastPoint, center(detection.bbox)))
  return score >= 0.25 || overlap >= 0.05 ? { score, overlap } : null
}

function trackObject(id, detection, observedAt) {
  return {
    id,
    category: detection.category,
    firstObservedAt: observedAt,
    lastObservedAt: observedAt,
    firstFrameId: detection.frameId,
    lastFrameId: detection.frameId,
    lastDetection: detection,
    lastPoint: center(detection.bbox),
    detectionIds: [detection.id],
    points: [{ frameId: detection.frameId, observedAt, point: center(detection.bbox) }],
    velocities: [],
  }
}

function updateTrack(track, detection, observedAt) {
  const point = center(detection.bbox)
  const elapsedMs = Date.parse(observedAt) - Date.parse(track.lastObservedAt)
  if (elapsedMs > 0) {
    track.velocities.push({
      fromFrameId: track.lastFrameId,
      toFrameId: detection.frameId,
      pixelsPerSecond: distance(track.lastPoint, point) / (elapsedMs / 1000),
    })
  }
  track.lastObservedAt = observedAt
  track.lastFrameId = detection.frameId
  track.lastDetection = detection
  track.lastPoint = point
  track.detectionIds.push(detection.id)
  track.points.push({ frameId: detection.frameId, observedAt, point })
  return track
}

function assignFrameTracks(detections, observedAt, tracks, nextNumber) {
  const candidates = []
  for (let detectionIndex = 0; detectionIndex < detections.length; detectionIndex++)
    for (const track of tracks) {
      const score = trackScore(detections[detectionIndex], track, observedAt)
      if (score) candidates.push({ detectionIndex, track, ...score })
    }
  candidates.sort((first, second) => second.score - first.score || second.overlap - first.overlap)
  const assignedDetections = new Set()
  const assignedTracks = new Set()
  const assignments = new Map()
  for (const candidate of candidates) {
    if (assignedDetections.has(candidate.detectionIndex) || assignedTracks.has(candidate.track.id))
      continue
    assignedDetections.add(candidate.detectionIndex)
    assignedTracks.add(candidate.track.id)
    assignments.set(candidate.detectionIndex, candidate.track)
  }
  return detections.map((detection, detectionIndex) => {
    let track = assignments.get(detectionIndex)
    if (track) return updateTrack(track, detection, observedAt)
    track = trackObject(`P-${String(nextNumber.value++).padStart(3, '0')}`, detection, observedAt)
    tracks.push(track)
    return track
  })
}

function buildEvents({ tracks, sourceId, polygon, dwellMs, accessEvents, accessToleranceMs }) {
  const events = []
  const situations = []
  const suppressed = []
  let eventNumber = 0
  for (const track of tracks) {
    let previousInside = false
    let enteredAt = null
    let entryDetection = null
    for (const point of track.points) {
      const inside = pointInZone(point.point, polygon)
      if (inside && !previousInside) {
        enteredAt = point.observedAt
        entryDetection = point
        events.push(
          makeSpatialEvent({
            id: `semantic-event-${String(++eventNumber).padStart(3, '0')}`,
            sourceId,
            kind: 'zone_entry',
            occurredAt: point.observedAt,
            basis: [track.id, point.frameId],
            uncertainty: makeUncertainty({
              status: 'measured',
              confidence: 0.9,
              reasons: [
                'Entry is inferred from a detector track centroid crossing a configured polygon.',
              ],
            }),
          }),
        )
      }
      if (!inside && previousInside) {
        events.push(
          makeSpatialEvent({
            id: `semantic-event-${String(++eventNumber).padStart(3, '0')}`,
            sourceId,
            kind: 'zone_exit',
            occurredAt: point.observedAt,
            basis: [track.id, point.frameId],
            uncertainty: makeUncertainty({
              status: 'measured',
              confidence: 0.9,
              reasons: [
                'Exit is inferred from a detector track centroid leaving a configured polygon.',
              ],
            }),
          }),
        )
        if (enteredAt && entryDetection) {
          const dwell = Date.parse(point.observedAt) - Date.parse(enteredAt)
          if (dwell >= dwellMs)
            events.push(
              makeSpatialEvent({
                id: `semantic-event-${String(++eventNumber).padStart(3, '0')}`,
                sourceId,
                kind: 'zone_dwell',
                occurredAt: point.observedAt,
                basis: [track.id, entryDetection.frameId, point.frameId],
                uncertainty: makeUncertainty({
                  status: 'measured',
                  confidence: 0.85,
                  reasons: [
                    'Dwell is measured between observed entry and exit samples; gaps may hide motion.',
                  ],
                }),
              }),
            )
        }
        enteredAt = null
        entryDetection = null
      }
      previousInside = inside
    }
    if (!entryDetection || !enteredAt) continue
    const openDwell = Date.parse(track.lastObservedAt) - Date.parse(enteredAt)
    if (openDwell >= dwellMs)
      events.push(
        makeSpatialEvent({
          id: `semantic-event-${String(++eventNumber).padStart(3, '0')}`,
          sourceId,
          kind: 'zone_dwell',
          occurredAt: track.lastObservedAt,
          basis: [track.id, entryDetection.frameId, track.lastFrameId],
          uncertainty: makeUncertainty({
            status: 'measured',
            confidence: 0.8,
            reasons: [
              'Dwell is measured through the last retained sample; the eventual exit is not observed.',
            ],
          }),
        }),
      )
    const matchingAccess = accessEvents.find(
      (access) =>
        access.authorizationState !== 'ambiguous' &&
        Math.abs(Date.parse(access.occurredAt) - Date.parse(enteredAt)) <= accessToleranceMs,
    )
    const ambiguousAccess = accessEvents.find(
      (access) =>
        access.authorizationState === 'ambiguous' &&
        Math.abs(Date.parse(access.occurredAt) - Date.parse(enteredAt)) <= accessToleranceMs,
    )
    const correlationState = matchingAccess
      ? 'confirmed'
      : ambiguousAccess
        ? 'ambiguous'
        : 'no_match'
    const noMatch = correlationState === 'no_match'
    if (matchingAccess) {
      suppressed.push({
        kind: 'authorized_zone_entry_suppressed',
        trackId: track.id,
        category: track.category,
        occurredAt: enteredAt,
        accessEventId: matchingAccess.id,
        basis: [track.id, entryDetection.frameId, matchingAccess.id],
        explanation:
          'Alert suppressed because a matching authorized access event was observed within the configured time tolerance.',
        layer: 'interpretation',
        uncertainty: makeUncertainty({
          status: 'measured',
          confidence: 0.85,
          reasons: [
            'Suppression is a temporal correlation rule, not an identity or safety conclusion.',
          ],
        }),
      })
      continue
    }
    const related = events.filter((event) => event.basis.includes(track.id))
    if (noMatch) {
      events.push(
        makeSpatialEvent({
          id: `semantic-event-${String(++eventNumber).padStart(3, '0')}`,
          sourceId,
          kind: 'access_no_match',
          occurredAt: enteredAt,
          basis: [track.id, entryDetection.frameId],
          uncertainty: makeUncertainty({
            status: 'measured',
            confidence: 0.7,
            reasons: [
              'Temporal correlation found no simulated authorized access event; this is not an identity or breach finding.',
            ],
          }),
        }),
      )
    }
    const primaryBase = makeSpatialEvent({
      id: `semantic-event-${String(++eventNumber).padStart(3, '0')}`,
      sourceId,
      kind: 'semantic_situation',
      occurredAt: enteredAt,
      basis: [track.id, entryDetection.frameId, ...related.map((event) => event.id)],
      uncertainty: makeUncertainty({
        status: 'measured',
        confidence: correlationState === 'confirmed' ? 0.85 : 0.7,
        reasons: [
          'Situation is a review lead assembled from detector, track, zone and temporal correlation outputs.',
        ],
      }),
    })
    const relatedEvents = events.filter((event) => event.basis.includes(track.id))
    const risk = {
      level: correlationState === 'confirmed' ? 'contextual_review' : 'review_required',
      score: null,
      factors: [
        'A supported object track crossed a configured restricted polygon.',
        ...(correlationState === 'no_match'
          ? ['No matching simulated access event was found within the configured time tolerance.']
          : correlationState === 'ambiguous'
            ? [
                'A temporally correlated access event was marked ambiguous and requires human review.',
              ]
            : ['A simulated access event occurred within the configured time tolerance.']),
      ],
    }
    const why = {
      facts: [
        `${track.category} track ${track.id} was detected in ${track.detectionIds.length} frame(s).`,
        `Track centroid crossed the configured polygon at ${enteredAt}.`,
      ],
      inferences: [
        correlationState === 'no_match'
          ? 'No matching simulated access event was temporally correlated.'
          : correlationState === 'ambiguous'
            ? 'A temporally correlated access event was ambiguous; no alert suppression was applied.'
            : 'A simulated access event was temporally correlated.',
      ],
      interpretation:
        'Create a human review lead; this output does not determine identity, intent, breach or danger.',
      humanDecision: 'pending',
    }
    const primary = {
      ...primaryBase,
      trackId: track.id,
      category: track.category,
      detectionIds: [...track.detectionIds],
      frameIds: [...new Set(track.points.map((point) => point.frameId))],
      accessCorrelation: {
        state: correlationState,
        eventId: matchingAccess?.id || ambiguousAccess?.id || null,
        explanation:
          correlationState === 'confirmed'
            ? 'A matching confirmed authorized access event was temporally correlated.'
            : correlationState === 'ambiguous'
              ? 'A matching access event was ambiguous; the situation remains a human review lead.'
              : 'No matching confirmed authorized access event was temporally correlated.',
      },
      risk,
      why,
    }
    situations.push({
      trackId: track.id,
      category: track.category,
      event: primary,
      relatedEvents,
      firstObservedAt: enteredAt,
      lastObservedAt: track.lastObservedAt,
      risk,
      why,
      supportingFrameIds: [...new Set(track.points.map((point) => point.frameId))],
    })
  }
  return { events, situations, suppressed }
}

export async function runSemanticPipeline({
  frames,
  sourceId,
  detector,
  polygon,
  dwellMs = DEFAULT_DWELL_MS,
  accessEvents = [],
  accessToleranceMs = DEFAULT_ACCESS_TOLERANCE_MS,
  inferenceTimeoutMs = DEFAULT_INFERENCE_TIMEOUT_MS,
}) {
  if (!Array.isArray(frames) || frames.length < 3 || frames.length > 30)
    throw new Error('Semantic analysis requires 3–30 retained frames.')
  const tracks = []
  const allDetections = []
  const observations = []
  const nextNumber = { value: 1 }
  const lostTrackIds = new Set()
  const trackLosses = []
  const trackRecoveries = []
  const initialMemory = process.memoryUsage()
  let peakRssBytes = initialMemory.rss
  const startedAt = performance.now()
  const cpuStarted = process.cpuUsage()
  for (const frame of frames) {
    for (const track of tracks) {
      const gapMs = Date.parse(frame.receivedAt) - Date.parse(track.lastObservedAt)
      if (gapMs > MAX_TRACK_GAP_MS && !lostTrackIds.has(track.id)) {
        lostTrackIds.add(track.id)
        trackLosses.push({
          trackId: track.id,
          lastFrameId: track.lastFrameId,
          nextFrameId: frame.id,
          gapMs,
          occurredAt: frame.receivedAt,
          explanation:
            'Track continuity was reset after the bounded observation gap; a later detection receives a new temporary ID rather than silently reusing the old ID.',
        })
      }
    }
    let timeout
    let result
    try {
      result = await Promise.race([
        detector.detect({
          bytes: frame.bytes,
          frameId: frame.id,
          sourceId,
          receivedAt: frame.receivedAt,
        }),
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => {
              const error = new Error('Semantic inference exceeded the configured frame timeout.')
              error.code = 'SEMANTIC_INFERENCE_TIMEOUT'
              reject(error)
            },
            bounded(inferenceTimeoutMs, 1000, 120000, DEFAULT_INFERENCE_TIMEOUT_MS),
          )
          timeout.unref?.()
        }),
      ])
    } finally {
      clearTimeout(timeout)
    }
    const assignedTracks = assignFrameTracks(
      result.detections,
      frame.receivedAt,
      tracks,
      nextNumber,
    )
    peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss)
    const detections = result.detections.map((detection, detectionIndex) => {
      const track = assignedTracks[detectionIndex]
      return makeDetection({
        id: detection.id,
        frameId: detection.frameId,
        sourceId: detection.sourceId,
        category: detection.category,
        bbox: detection.bbox,
        trackId: track.id,
        model: detection.model,
        uncertainty: detection.uncertainty,
        receivedAt: detection.provenance.receivedAt,
      })
    })
    allDetections.push(...detections)
    observations.push({
      frameId: frame.id,
      receivedAt: frame.receivedAt,
      detectionIds: detections.map((detection) => detection.id),
      detectionCount: detections.length,
      inferenceMs: result.inferenceMs,
      runtime: result.runtime,
      providerAttempt: result.providerAttempt,
      providerTelemetry: result.providerTelemetry,
      quality: 'measured',
    })
  }
  const normalizedTracks = tracks.map((track) =>
    makeTrack({
      id: track.id,
      sourceId,
      category: track.category,
      detectionIds: track.detectionIds,
      firstObservedAt: track.firstObservedAt,
      lastObservedAt: track.lastObservedAt,
      uncertainty: makeUncertainty({
        status: 'measured',
        confidence: track.detectionIds.length > 1 ? 0.8 : 0.55,
        reasons: [
          'Track association uses category, IoU and normalized centroid continuity; occlusion identity is not established.',
        ],
      }),
    }),
  )
  const eventResult = buildEvents({
    tracks,
    sourceId,
    polygon,
    dwellMs: bounded(dwellMs, 1000, 60000, DEFAULT_DWELL_MS),
    accessEvents: accessEvents.slice(0, MAX_ACCESS_EVENTS),
    accessToleranceMs: bounded(accessToleranceMs, 1000, 30000, DEFAULT_ACCESS_TOLERANCE_MS),
  })
  const inferenceMs = performance.now() - startedAt
  const cpuUsage = process.cpuUsage(cpuStarted)
  const runtime = observations[0]?.runtime || 'cpu'
  const inferenceLatencies = observations.map((observation) => observation.inferenceMs)
  const finalMemory = process.memoryUsage()
  peakRssBytes = Math.max(peakRssBytes, finalMemory.rss)
  const objectAssociations = buildObjectAssociations(allDetections)
  const selectedProvider = observations[0]?.providerTelemetry?.selectedProvider || runtime
  return {
    version: SEMANTIC_PIPELINE_VERSION,
    model: detector.model,
    detections: allDetections,
    tracks: normalizedTracks.map((normalized, index) => ({
      ...normalized,
      trajectory: tracks[index].points,
      velocities: tracks[index].velocities,
    })),
    observations,
    objectAssociations,
    events: [...eventResult.events, ...eventResult.situations.map((situation) => situation.event)],
    situations: eventResult.situations,
    suppressed: eventResult.suppressed,
    episodes: eventResult.situations,
    metrics: {
      frames: frames.length,
      detections: allDetections.length,
      tracks: normalizedTracks.length,
      situations: eventResult.situations.length,
      inferenceMs,
      averageInferenceMs: observations.length
        ? observations.reduce((sum, observation) => sum + observation.inferenceMs, 0) /
          observations.length
        : 0,
      modelInferenceMs: inferenceLatencies.reduce((sum, value) => sum + value, 0),
      orchestrationMs: Math.max(
        0,
        inferenceMs - inferenceLatencies.reduce((sum, value) => sum + value, 0),
      ),
      fps: inferenceMs ? (frames.length * 1000) / inferenceMs : 0,
      runtime,
      provider: selectedProvider,
      cpu: {
        userMs: cpuUsage.user / 1000,
        systemMs: cpuUsage.system / 1000,
        utilizationPercent: inferenceMs
          ? ((cpuUsage.user + cpuUsage.system) / 1000 / inferenceMs / Math.max(1, cpus().length)) *
            100
          : 0,
        logicalCores: cpus().length,
      },
      latency: {
        averageMs: inferenceLatencies.length
          ? inferenceLatencies.reduce((sum, value) => sum + value, 0) / inferenceLatencies.length
          : 0,
        p50Ms: confidencePercentile(inferenceLatencies, 0.5),
        p95Ms: confidencePercentile(inferenceLatencies, 0.95),
        p99Ms: confidencePercentile(inferenceLatencies, 0.99),
        maximumMs: inferenceLatencies.length ? Math.max(...inferenceLatencies) : 0,
      },
      framesDropped: 0,
      queueDepth: 0,
      streams: 1,
      rssBytes: process.memoryUsage().rss,
      memoryProfile: {
        rssStartBytes: initialMemory.rss,
        rssEndBytes: finalMemory.rss,
        rssGrowthBytes: finalMemory.rss - initialMemory.rss,
        peakRssBytes,
        heapUsedStartBytes: initialMemory.heapUsed,
        heapUsedEndBytes: finalMemory.heapUsed,
        heapUsedGrowthBytes: finalMemory.heapUsed - initialMemory.heapUsed,
      },
      trackLosses: trackLosses.length,
      trackRecoveries: trackRecoveries.length,
    },
    limitations: [
      'Detector confidence is not calibrated site-specific uncertainty.',
      'Tracking is deterministic IoU/centroid association and can fragment under occlusion or missed frames.',
      ...(trackLosses.length
        ? [
            'One or more track continuity gaps exceeded the bounded association interval; IDs were not silently reused.',
          ]
        : []),
      'Zone and no-match outputs are review leads; they do not identify people or establish intent, breach or danger.',
      'Access correlation is a local simulated stream in this slice; no external access-control system was queried.',
    ],
  }
}

export const semanticDefaults = Object.freeze({
  dwellMs: DEFAULT_DWELL_MS,
  accessToleranceMs: DEFAULT_ACCESS_TOLERANCE_MS,
  maxAccessEvents: MAX_ACCESS_EVENTS,
})
