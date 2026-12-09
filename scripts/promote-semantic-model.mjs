import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { SEMANTIC_MODEL } from '../server/semantic-detector.mjs'
import { makePromotionRecord } from '../server/model-lifecycle.mjs'

const values = {}
for (let index = 2; index < process.argv.length; index++) {
  const argument = process.argv[index]
  if (!argument.startsWith('--') || !process.argv[index + 1])
    throw new Error('Promotion arguments must be bounded --key value pairs.')
  values[argument.slice(2)] = process.argv[++index]
}
const state = values.state
if (
  ![
    'evaluating',
    'evaluated',
    'approved',
    'production',
    'rejected',
    'deprecated',
    'rolled_back',
  ].includes(state)
)
  throw new Error('Use an explicit valid promotion state.')
const registryPath = resolve(values.registry || 'models/opencv-yolox-s-promotion.json')
const benchmarkPath = resolve(values.benchmark || 'evaluation/reports/semantic-baseline.json')
const registry = JSON.parse(await readFile(registryPath, 'utf8'))
const benchmark = JSON.parse(await readFile(benchmarkPath, 'utf8'))
if (benchmark.model.artifactSha256 !== SEMANTIC_MODEL.artifactSha256)
  throw new Error('Benchmark model hash does not match the registered semantic model.')
if (state === 'approved' || state === 'production') {
  if (benchmark.dataset.kind !== 'authorized_local')
    throw new Error('Only an authorized_local dataset can support approval or production.')
  if (benchmark.failureTests.some((item) => item.status !== 'passed'))
    throw new Error('Every registered failure test must pass before approval or production.')
}
const record = makePromotionRecord({
  model: SEMANTIC_MODEL,
  fromState: registry.state,
  toState: state,
  approvedBy: values.approver,
  approvedAt: values.approvedAt || new Date().toISOString(),
  evaluationId: values.evaluation || benchmark.receipt.evaluationId,
  datasetId: values.dataset || benchmark.dataset.id,
  datasetVersion: values.datasetVersion || benchmark.dataset.version,
  thresholds: benchmark.configuration,
  runtime: benchmark.runtime,
  benchmarkId: values.benchmarkId || benchmark.receipt.evaluationId,
  reason: values.reason || `Explicit promotion transition to ${state}.`,
})
const next = {
  ...registry,
  state: record.toState,
  history: [...(registry.history || []), record],
}
await writeFile(registryPath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
process.stdout.write(`Recorded ${record.fromState} → ${record.toState} in ${registryPath}\n`)
