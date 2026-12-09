import { MODEL_LIFECYCLE_STATES, normalizeModelDescriptor } from './intelligence-contracts.mjs'

export const PROMOTION_RECORD_VERSION = 'suraksha-model-promotion-v1'
const TRANSITIONS = Object.freeze({
  registered: ['evaluating', 'rejected', 'deprecated'],
  evaluating: ['evaluated', 'rejected'],
  evaluated: ['approved', 'rejected', 'evaluating'],
  approved: ['production', 'deprecated', 'rolled_back'],
  production: ['deprecated', 'rolled_back'],
  rejected: ['evaluating', 'deprecated'],
  deprecated: ['evaluating'],
  rolled_back: ['evaluating', 'deprecated'],
  validated: ['evaluating', 'approved'],
  unavailable: ['registered', 'evaluating'],
  simulated: ['deprecated'],
})

const text = (value, label, maximum = 200) => {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > maximum ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  )
    throw new Error(`${label} must be a bounded printable string.`)
  return value.trim()
}
const id = (value, label) => {
  const normalized = text(value, label, 160)
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(normalized))
    throw new Error(`${label} must be an identifier.`)
  return normalized
}

export function transitionModelState(current, next) {
  if (!MODEL_LIFECYCLE_STATES.includes(current))
    throw new Error('Current model lifecycle state is invalid.')
  if (!MODEL_LIFECYCLE_STATES.includes(next))
    throw new Error('Next model lifecycle state is invalid.')
  if (current === next) return next
  if (!TRANSITIONS[current]?.includes(next))
    throw new Error(`Model transition ${current} → ${next} is not permitted.`)
  return next
}

export function makePromotionRecord({
  model,
  fromState = model?.status,
  toState,
  approvedBy = null,
  approvedAt = null,
  evaluationId = null,
  datasetId = null,
  datasetVersion = null,
  thresholds = {},
  runtime = null,
  benchmarkId = null,
  reason,
} = {}) {
  const descriptor = normalizeModelDescriptor(model)
  const state = transitionModelState(fromState, toState)
  if (['approved', 'production'].includes(state)) {
    if (!approvedBy || !approvedAt || !evaluationId || !datasetId || !benchmarkId)
      throw new Error(
        'Approved and production model states require approver, evaluation, dataset and benchmark references.',
      )
  }
  return Object.freeze({
    promotionVersion: PROMOTION_RECORD_VERSION,
    model: descriptor,
    fromState,
    toState: state,
    approvedBy: approvedBy ? text(approvedBy, 'Approver', 160) : null,
    approvedAt: approvedAt ? new Date(approvedAt).toISOString() : null,
    evaluationId: evaluationId ? id(evaluationId, 'Evaluation') : null,
    datasetId: datasetId ? id(datasetId, 'Dataset') : null,
    datasetVersion: datasetVersion ? text(datasetVersion, 'Dataset version', 80) : null,
    thresholds: { ...thresholds },
    runtime: runtime ? { ...runtime } : null,
    benchmarkId: benchmarkId ? id(benchmarkId, 'Benchmark') : null,
    reason: text(reason || `Transitioned ${fromState} to ${state}.`, 'Promotion reason', 500),
  })
}
