import { createHash } from 'node:crypto'
import { makeEvaluationReceipt, intersectionOverUnion } from './intelligence-contracts.mjs'

export const EVALUATION_VERSION = 'suraksha-evaluation-v1'
export const TRACKING_METRICS_VERSION = 'tracking-metrics-v2'
export const REQUIRED_SEMANTIC_CLASSES = Object.freeze([
  'person',
  'vehicle',
  'backpack',
  'book',
  'bottle',
  'laptop',
  'phone',
])

const fail = (message) => {
  throw new Error(message)
}
const boundedText = (value, label, maximum = 160) => {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > maximum ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  )
    fail(`${label} must be a bounded printable string.`)
  return value.trim()
}
const identifier = (value, label) => {
  const normalized = boundedText(value, label, 160)
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(normalized))
    fail(`${label} must be an identifier.`)
  return normalized
}
const list = (value, label, maximum = 64) => {
  if (
    !Array.isArray(value) ||
    value.length > maximum ||
    value.some((item) => typeof item !== 'string' || !item.trim())
  )
    fail(`${label} must be a bounded list of strings.`)
  return [...new Set(value.map((item) => item.trim()))]
}
const number = (value, label, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum)
    fail(`${label} must be between ${minimum} and ${maximum}.`)
  return value
}
const percentile = (values, fraction) => {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))]
}
const canonicalKey = (category) => category

export function normalizeEvaluationDataset(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    fail('Dataset metadata is required.')
  if (!Array.isArray(input.scenarios) || input.scenarios.length > 64)
    fail('Dataset scenarios must be a bounded list.')
  const scenarios = input.scenarios.map((scenario) => {
    if (typeof scenario === 'string')
      return { id: identifier(scenario, 'Dataset scenario'), status: 'registered' }
    if (!scenario || typeof scenario !== 'object' || Array.isArray(scenario))
      fail('Dataset scenario metadata is invalid.')
    return {
      id: identifier(scenario.id, 'Dataset scenario'),
      status: boundedText(scenario.status || 'registered', 'Dataset scenario status', 40),
    }
  })
  return Object.freeze({
    id: identifier(input.id, 'Dataset'),
    version: boundedText(input.version, 'Dataset version', 80),
    title: boundedText(input.title, 'Dataset title', 160),
    kind: ['synthetic_control', 'authorized_local', 'public_benchmark'].includes(input.kind)
      ? input.kind
      : fail('Dataset kind is invalid.'),
    license: boundedText(input.license, 'Dataset license', 120),
    provenance: boundedText(input.provenance, 'Dataset provenance', 500),
    frameCount: Math.floor(number(input.frameCount, 'Dataset frame count', 0, 1000000)),
    videoCount: Math.floor(number(input.videoCount ?? 0, 'Dataset video count', 0, 100000)),
    scenarios,
    classes: list(input.classes || REQUIRED_SEMANTIC_CLASSES, 'Dataset classes', 64),
  })
}

export function normalizeEvaluationConfig(input = {}) {
  return Object.freeze({
    id: identifier(input.id || 'default-semantic-evaluation', 'Evaluation configuration'),
    version: boundedText(
      input.version || EVALUATION_VERSION,
      'Evaluation configuration version',
      80,
    ),
    iouThreshold: number(input.iouThreshold ?? 0.5, 'IoU threshold', 0, 1),
    confidenceThreshold: number(input.confidenceThreshold ?? 0.35, 'Confidence threshold', 0, 1),
    trackingIouThreshold: number(input.trackingIouThreshold ?? 0.5, 'Tracking IoU threshold', 0, 1),
    operatingConditions: list(input.operatingConditions || [], 'Operating conditions', 64),
    expectedClasses: list(
      input.expectedClasses || REQUIRED_SEMANTIC_CLASSES,
      'Expected classes',
      64,
    ),
    canonicalMappings: Object.freeze({ ...(input.canonicalMappings || {}) }),
  })
}

function classMetrics(predictions, groundTruth, iouThreshold) {
  const result = {
    predictions: predictions.length,
    groundTruth: groundTruth.length,
    truePositives: 0,
    falsePositives: 0,
    falseNegatives: 0,
    meanIoU: 0,
    precision: 0,
    recall: 0,
    f1: 0,
  }
  const matched = new Set()
  let totalIoU = 0
  for (const expected of groundTruth) {
    let best = null
    for (let index = 0; index < predictions.length; index++) {
      if (
        matched.has(index) ||
        predictions[index].frameId !== expected.frameId ||
        predictions[index].category !== expected.category
      )
        continue
      const score = intersectionOverUnion(predictions[index].bbox, expected.bbox)
      if (!best || score > best.score) best = { index, score }
    }
    if (best && best.score >= iouThreshold) {
      matched.add(best.index)
      result.truePositives++
      totalIoU += best.score
    }
  }
  result.falsePositives = predictions.length - matched.size
  result.falseNegatives = groundTruth.length - result.truePositives
  result.precision =
    result.truePositives / Math.max(1, result.truePositives + result.falsePositives)
  result.recall = result.truePositives / Math.max(1, result.truePositives + result.falseNegatives)
  result.f1 =
    result.precision + result.recall
      ? (2 * result.precision * result.recall) / (result.precision + result.recall)
      : 0
  result.meanIoU = result.truePositives ? totalIoU / result.truePositives : 0
  return result
}

function averagePrecision(predictions, groundTruth, iouThreshold) {
  if (!groundTruth.length) return null
  const ordered = [...predictions].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
  const matched = new Set()
  const precisions = []
  const recalls = []
  let truePositives = 0
  for (const prediction of ordered) {
    let best = null
    for (let index = 0; index < groundTruth.length; index++) {
      const expected = groundTruth[index]
      if (matched.has(index) || expected.frameId !== prediction.frameId) continue
      const score = intersectionOverUnion(prediction.bbox, expected.bbox)
      if (!best || score > best.score) best = { index, score }
    }
    if (best && best.score >= iouThreshold) {
      matched.add(best.index)
      truePositives++
    }
    precisions.push(truePositives / Math.max(1, precisions.length + 1))
    recalls.push(truePositives / groundTruth.length)
  }
  let area = 0
  for (let point = 0; point <= 10; point++) {
    const threshold = point / 10
    const candidates = precisions.filter((_, index) => recalls[index] >= threshold)
    area += candidates.length ? Math.max(...candidates) : 0
  }
  return area / 11
}

export function evaluateSemanticDetections({
  predictions = [],
  groundTruth = [],
  config = {},
} = {}) {
  const normalized = normalizeEvaluationConfig(config)
  const classes = [
    ...new Set([...normalized.expectedClasses, ...predictions.map((item) => item.category)]),
  ]
  const perClass = {}
  const averagePrecisions = []
  for (const category of classes) {
    const predicted = predictions.filter((item) => canonicalKey(item.category) === category)
    const expected = groundTruth.filter((item) => canonicalKey(item.category) === category)
    perClass[category] = classMetrics(predicted, expected, normalized.iouThreshold)
    const average = averagePrecision(predicted, expected, normalized.iouThreshold)
    if (average !== null) averagePrecisions.push(average)
  }
  const scores = predictions.map((item) => number(item.score ?? 0, 'Prediction score', 0, 1))
  const overall = classMetrics(predictions, groundTruth, normalized.iouThreshold)
  return {
    metricVersion: EVALUATION_VERSION,
    method:
      'greedy-frame-class-IoU; AP uses interpolated 11-point precision-recall; canonical classes are evaluated after mapping',
    iouThreshold: normalized.iouThreshold,
    overall: {
      ...overall,
      map: averagePrecisions.length
        ? averagePrecisions.reduce((sum, value) => sum + value, 0) / averagePrecisions.length
        : 0,
    },
    perClass,
    confidence: {
      count: scores.length,
      minimum: scores.length ? Math.min(...scores) : null,
      maximum: scores.length ? Math.max(...scores) : null,
      mean: scores.length ? scores.reduce((sum, value) => sum + value, 0) / scores.length : null,
      p50: percentile(scores, 0.5),
      p95: percentile(scores, 0.95),
    },
    canonicalMappings: normalized.canonicalMappings,
  }
}

function assignmentForFrame(predictions, groundTruth, iouThreshold) {
  const matches = []
  const usedPredictions = new Set()
  const usedTruth = new Set()
  const candidates = []
  for (let predictionIndex = 0; predictionIndex < predictions.length; predictionIndex++)
    for (let truthIndex = 0; truthIndex < groundTruth.length; truthIndex++) {
      if (predictions[predictionIndex].category !== groundTruth[truthIndex].category) continue
      const score = intersectionOverUnion(
        predictions[predictionIndex].bbox,
        groundTruth[truthIndex].bbox,
      )
      if (score >= iouThreshold) candidates.push({ predictionIndex, truthIndex, score })
    }
  candidates.sort((a, b) => b.score - a.score)
  for (const candidate of candidates) {
    if (usedPredictions.has(candidate.predictionIndex) || usedTruth.has(candidate.truthIndex))
      continue
    usedPredictions.add(candidate.predictionIndex)
    usedTruth.add(candidate.truthIndex)
    matches.push(candidate)
  }
  return {
    matches,
    unmatchedPredictions: predictions
      .map((_, index) => index)
      .filter((index) => !usedPredictions.has(index)),
    unmatchedTruth: groundTruth.map((_, index) => index).filter((index) => !usedTruth.has(index)),
  }
}

function maximumAssignment(weights) {
  if (!weights.length || !weights[0]?.length) return []
  const originalRows = weights.length
  const originalColumns = weights[0].length
  const transposed = originalRows > originalColumns
  const matrix = transposed
    ? Array.from({ length: originalColumns }, (_, row) =>
        Array.from({ length: originalRows }, (_, column) => weights[column][row]),
      )
    : weights
  const rows = matrix.length
  const columns = matrix[0].length
  const u = Array(rows + 1).fill(0)
  const v = Array(columns + 1).fill(0)
  const p = Array(columns + 1).fill(0)
  const way = Array(columns + 1).fill(0)
  for (let row = 1; row <= rows; row++) {
    p[0] = row
    let column0 = 0
    const minimum = Array(columns + 1).fill(Number.POSITIVE_INFINITY)
    const used = Array(columns + 1).fill(false)
    do {
      used[column0] = true
      const row0 = p[column0]
      let delta = Number.POSITIVE_INFINITY
      let column1 = 0
      for (let column = 1; column <= columns; column++) {
        if (used[column]) continue
        const cost = -matrix[row0 - 1][column - 1] - u[row0] - v[column]
        if (cost < minimum[column]) {
          minimum[column] = cost
          way[column] = column0
        }
        if (minimum[column] < delta) {
          delta = minimum[column]
          column1 = column
        }
      }
      for (let column = 0; column <= columns; column++) {
        if (used[column]) {
          u[p[column]] += delta
          v[column] -= delta
        } else minimum[column] -= delta
      }
      column0 = column1
    } while (p[column0] !== 0)
    do {
      const previous = way[column0]
      p[column0] = p[previous]
      column0 = previous
    } while (column0 !== 0)
  }
  const matches = []
  for (let column = 1; column <= columns; column++) {
    if (!p[column]) continue
    const row = p[column] - 1
    const matchedColumn = column - 1
    matches.push(
      transposed
        ? { predictionIndex: row, truthIndex: matchedColumn, score: weights[matchedColumn][row] }
        : { truthIndex: row, predictionIndex: matchedColumn, score: weights[row][matchedColumn] },
    )
  }
  return matches
}

function hotaAtThreshold(predictions, groundTruth, iouThreshold) {
  const frames = [...new Set([...predictions, ...groundTruth].map((item) => item.frameId))].sort()
  const truthIds = [...new Set(groundTruth.map((item) => item.trackId).filter(Boolean))]
  const predictionIds = [...new Set(predictions.map((item) => item.trackId).filter(Boolean))]
  const truthIndex = new Map(truthIds.map((id, index) => [id, index]))
  const predictionIndex = new Map(predictionIds.map((id, index) => [id, index]))
  const truthCounts = Array(truthIds.length).fill(0)
  const predictionCounts = Array(predictionIds.length).fill(0)
  const potentialMatches = Array.from({ length: truthIds.length }, () =>
    Array(predictionIds.length).fill(0),
  )
  const frameData = []
  for (const frameId of frames) {
    const frameTruth = groundTruth.filter((item) => item.frameId === frameId && item.trackId)
    const framePredictions = predictions.filter((item) => item.frameId === frameId && item.trackId)
    frameTruth.forEach((item) => truthCounts[truthIndex.get(item.trackId)]++)
    framePredictions.forEach((item) => predictionCounts[predictionIndex.get(item.trackId)]++)
    const similarity = frameTruth.map((truth) =>
      framePredictions.map((prediction) =>
        truth.category === prediction.category
          ? intersectionOverUnion(truth.bbox, prediction.bbox)
          : 0,
      ),
    )
    for (let truthRow = 0; truthRow < frameTruth.length; truthRow++)
      for (
        let predictionColumn = 0;
        predictionColumn < framePredictions.length;
        predictionColumn++
      ) {
        const score = similarity[truthRow][predictionColumn]
        const rowSum = similarity[truthRow].reduce((sum, value) => sum + value, 0)
        const columnSum = similarity.reduce((sum, row) => sum + row[predictionColumn], 0)
        const denominator = rowSum + columnSum - score
        if (denominator > 0)
          potentialMatches[truthIndex.get(frameTruth[truthRow].trackId)][
            predictionIndex.get(framePredictions[predictionColumn].trackId)
          ] += score / denominator
      }
    frameData.push({ frameTruth, framePredictions, similarity })
  }
  const globalAlignment = potentialMatches.map((row, truthRow) =>
    row.map((score, predictionColumn) => {
      const denominator = truthCounts[truthRow] + predictionCounts[predictionColumn] - score
      return denominator > 0 ? score / denominator : 0
    }),
  )
  let truePositives = 0
  let falsePositives = 0
  let falseNegatives = 0
  let localizationTotal = 0
  const pairCounts = Array.from({ length: truthIds.length }, () =>
    Array(predictionIds.length).fill(0),
  )
  for (const { frameTruth, framePredictions, similarity } of frameData) {
    if (!frameTruth.length) {
      falsePositives += framePredictions.length
      continue
    }
    if (!framePredictions.length) {
      falseNegatives += frameTruth.length
      continue
    }
    const weights = similarity.map((row, truthRow) =>
      row.map(
        (score, predictionColumn) =>
          score *
          globalAlignment[truthIndex.get(frameTruth[truthRow].trackId)][
            predictionIndex.get(framePredictions[predictionColumn].trackId)
          ],
      ),
    )
    const matches = maximumAssignment(weights)
    const accepted = matches.filter(
      (match) => similarity[match.truthIndex][match.predictionIndex] >= iouThreshold,
    )
    truePositives += accepted.length
    falseNegatives += frameTruth.length - accepted.length
    falsePositives += framePredictions.length - accepted.length
    for (const match of accepted) {
      const truth = frameTruth[match.truthIndex]
      const prediction = framePredictions[match.predictionIndex]
      const row = truthIndex.get(truth.trackId)
      const column = predictionIndex.get(prediction.trackId)
      pairCounts[row][column]++
      localizationTotal += similarity[match.truthIndex][match.predictionIndex]
    }
  }
  const detectionAccuracy =
    truePositives / Math.max(1, truePositives + falseNegatives + falsePositives)
  let associationNumerator = 0
  for (let truthRow = 0; truthRow < truthIds.length; truthRow++)
    for (let predictionColumn = 0; predictionColumn < predictionIds.length; predictionColumn++) {
      const matches = pairCounts[truthRow][predictionColumn]
      const association =
        matches / Math.max(1, truthCounts[truthRow] + predictionCounts[predictionColumn] - matches)
      associationNumerator += matches * association
    }
  const associationAccuracy = associationNumerator / Math.max(1, truePositives)
  return {
    detectionAccuracy,
    associationAccuracy,
    localizationAccuracy: localizationTotal / Math.max(1, truePositives),
    hota: Math.sqrt(detectionAccuracy * associationAccuracy),
  }
}

export function evaluateTracking({ predictions = [], groundTruth = [], config = {} } = {}) {
  const normalized = normalizeEvaluationConfig(config)
  const frames = [...new Set([...predictions, ...groundTruth].map((item) => item.frameId))].sort()
  const previousAssignments = new Map()
  const activeMatched = new Map()
  const fragments = new Map()
  const identityCounts = new Map()
  let idSwitches = 0
  let totalIoU = 0
  let matchedCount = 0
  let falsePositives = 0
  let falseNegatives = 0
  for (const frameId of frames) {
    const framePredictions = predictions.filter((item) => item.frameId === frameId)
    const frameTruth = groundTruth.filter((item) => item.frameId === frameId)
    const assignment = assignmentForFrame(
      framePredictions,
      frameTruth,
      normalized.trackingIouThreshold,
    )
    falsePositives += assignment.unmatchedPredictions.length
    falseNegatives += assignment.unmatchedTruth.length
    for (const match of assignment.matches) {
      const prediction = framePredictions[match.predictionIndex]
      const truth = frameTruth[match.truthIndex]
      matchedCount++
      totalIoU += match.score
      if (prediction.trackId && truth.trackId) {
        if (!identityCounts.has(truth.trackId)) identityCounts.set(truth.trackId, new Map())
        const counts = identityCounts.get(truth.trackId)
        counts.set(prediction.trackId, (counts.get(prediction.trackId) || 0) + 1)
      }
      if (truth.trackId) {
        const prior = previousAssignments.get(truth.trackId)
        if (prior && prior !== prediction.trackId) idSwitches++
        previousAssignments.set(truth.trackId, prediction.trackId || null)
        const matchedNow = Boolean(prediction.trackId)
        const wasMatched = activeMatched.get(truth.trackId) ?? false
        if (!matchedNow && wasMatched)
          fragments.set(truth.trackId, (fragments.get(truth.trackId) || 0) + 1)
        activeMatched.set(truth.trackId, matchedNow)
      }
    }
    for (const truth of assignment.unmatchedTruth.map((index) => frameTruth[index])) {
      if (!truth.trackId) continue
      if (activeMatched.get(truth.trackId))
        fragments.set(truth.trackId, (fragments.get(truth.trackId) || 0) + 1)
      activeMatched.set(truth.trackId, false)
    }
  }
  const identityPairs = []
  for (const [truthId, predictionsById] of identityCounts)
    for (const [predictionId, count] of predictionsById)
      identityPairs.push({ truthId, predictionId, count })
  identityPairs.sort((first, second) => second.count - first.count)
  const mappedTruth = new Set()
  const mappedPredictions = new Set()
  let idTruePositive = 0
  for (const pair of identityPairs) {
    if (mappedTruth.has(pair.truthId) || mappedPredictions.has(pair.predictionId)) continue
    mappedTruth.add(pair.truthId)
    mappedPredictions.add(pair.predictionId)
    idTruePositive += pair.count
  }
  const idFalsePositive = predictions.length - idTruePositive
  const idFalseNegative = groundTruth.length - idTruePositive
  const groundTruthCount = groundTruth.length
  const hotaThresholds = Array.from({ length: 19 }, (_, index) => (index + 1) / 20)
  const hotaByThreshold = hotaThresholds.map((threshold) => ({
    threshold,
    ...hotaAtThreshold(predictions, groundTruth, threshold),
  }))
  const configuredHota = hotaAtThreshold(predictions, groundTruth, normalized.trackingIouThreshold)
  return {
    metricVersion: TRACKING_METRICS_VERSION,
    method:
      'HOTA follows TrackEval-style global association alignment and Hungarian matching across IoU thresholds 0.05–0.95; IDF1/MOTA/MOTP use frame-wise greedy IoU assignment by canonical category without identity interpolation',
    hota: hotaByThreshold.length
      ? hotaByThreshold.reduce((sum, item) => sum + item.hota, 0) / hotaByThreshold.length
      : 0,
    hotaAtConfiguredThreshold: configuredHota.hota,
    hotaDetectionAccuracyAtConfiguredThreshold: configuredHota.detectionAccuracy,
    hotaAssociationAccuracyAtConfiguredThreshold: configuredHota.associationAccuracy,
    hotaByThreshold,
    idf1:
      (2 * idTruePositive) / Math.max(1, 2 * idTruePositive + idFalsePositive + idFalseNegative),
    mota: 1 - (falseNegatives + falsePositives + idSwitches) / Math.max(1, groundTruthCount),
    motp: matchedCount ? totalIoU / matchedCount : 0,
    idTruePositive,
    idFalsePositive,
    idFalseNegative,
    idSwitches,
    fragmentations: [...fragments.values()].reduce((sum, value) => sum + value, 0),
    trackLosses: falseNegatives,
    trackRecoveries: [...fragments.values()].filter((value) => value > 0).length,
    evaluatedFrames: frames.length,
    groundTruthObjects: groundTruthCount,
  }
}

export function evaluateConfidenceCalibration({
  predictions = [],
  groundTruth = [],
  config = {},
} = {}) {
  const normalized = normalizeEvaluationConfig(config)
  const bins = Array.from({ length: 10 }, (_, index) => ({
    lower: index / 10,
    upper: (index + 1) / 10,
    count: 0,
    meanConfidence: 0,
    accuracy: 0,
  }))
  for (const prediction of predictions) {
    const confidence = number(prediction.score ?? 0, 'Prediction score', 0, 1)
    const bin = bins[Math.min(9, Math.floor(confidence * 10))]
    const best = groundTruth
      .filter(
        (truth) => truth.frameId === prediction.frameId && truth.category === prediction.category,
      )
      .reduce(
        (score, truth) => Math.max(score, intersectionOverUnion(prediction.bbox, truth.bbox)),
        0,
      )
    bin.count++
    bin.meanConfidence += confidence
    bin.accuracy += best >= normalized.iouThreshold ? 1 : 0
  }
  let expectedCalibrationError = 0
  for (const bin of bins) {
    if (!bin.count) continue
    bin.meanConfidence /= bin.count
    bin.accuracy /= bin.count
    expectedCalibrationError +=
      (bin.count / Math.max(1, predictions.length)) * Math.abs(bin.meanConfidence - bin.accuracy)
  }
  return {
    metricVersion: EVALUATION_VERSION,
    method: 'ten equal-width confidence bins; accuracy means matched at configured IoU threshold',
    expectedCalibrationError,
    bins,
    limitations: [
      'Calibration requires representative labeled data; synthetic calibration must not be promoted as site evidence.',
    ],
  }
}

export function benchmarkLatency(values = []) {
  const latencies = values.map((value) => number(value, 'Latency', 0, 120000))
  return {
    count: latencies.length,
    averageMs: latencies.length
      ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length
      : 0,
    p50Ms: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
    p99Ms: percentile(latencies, 0.99),
    maximumMs: latencies.length ? Math.max(...latencies) : null,
  }
}

export function makeBenchmarkReport({
  model,
  dataset,
  configuration,
  runtime,
  detection,
  tracking,
  calibration,
  latency,
  hardware,
  failureTests = [],
  repeatability,
  promotion,
  generatedAt = new Date().toISOString(),
} = {}) {
  const normalizedDataset = normalizeEvaluationDataset(dataset)
  const normalizedConfiguration = normalizeEvaluationConfig(configuration)
  const receipt = makeEvaluationReceipt({
    model,
    dataset: normalizedDataset,
    metrics: { detection, tracking, calibration, latency },
    operatingConditions: normalizedConfiguration.operatingConditions,
    limitations: [
      'Benchmark scope and scenario coverage are limited to the registered dataset manifest.',
      'Accuracy and calibration results must not be generalized beyond the recorded dataset and configuration.',
    ],
    evaluationId: normalizedConfiguration.id,
    evaluationVersion: EVALUATION_VERSION,
    configuration: normalizedConfiguration,
    runtime,
    hardware,
    failureTests,
    repeatability,
    generatedAt,
  })
  return Object.freeze({
    evaluationVersion: EVALUATION_VERSION,
    generatedAt: new Date(generatedAt).toISOString(),
    model: receipt.model,
    dataset: normalizedDataset,
    configuration: normalizedConfiguration,
    runtime: { ...runtime },
    hardware: { ...hardware },
    detection,
    tracking,
    calibration,
    latency,
    failureTests: failureTests.map((item) => ({ ...item })),
    repeatability: repeatability || { status: 'not_run', digest: null, repeats: 0 },
    promotion: promotion || {
      state: 'registered',
      eligible: false,
      reason: 'Promotion review has not been recorded.',
    },
    receipt,
  })
}

export function repeatabilityDigest(value) {
  const serialized = JSON.stringify(value)
  return createHash('sha256').update(serialized).digest('hex')
}
