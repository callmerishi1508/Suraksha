import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'

const [firstPath, secondPath, outputPath] = process.argv.slice(2)
if (!firstPath || !secondPath || !outputPath)
  throw new Error('Usage: compare-sequence-repeats.mjs <first.json> <second.json> <output.json>')
const [first, second] = await Promise.all(
  [firstPath, secondPath].map(async (path) => JSON.parse(await readFile(path, 'utf8'))),
)
const identity = (report) => ({
  datasetId: report.dataset.id,
  datasetVersion: report.dataset.version,
  mediaSha256: report.dataset.mediaSha256,
  sourceMediaSha256: report.dataset.sourceMediaSha256,
  modelArtifactSha256: report.model.artifactSha256,
  annotationManifestSha256: report.provenance.annotationManifestSha256,
  derivativeManifest: report.provenance.derivativeManifest,
  frameReceiptSha256: report.provenance.frameReceipts?.sha256 || null,
  rawPredictionSha256: report.provenance.rawPredictions?.sha256 || null,
})
const firstIdentity = identity(first)
const secondIdentity = identity(second)
const sameInput = JSON.stringify(firstIdentity) === JSON.stringify(secondIdentity)
const frameDigests = (report) =>
  Array.isArray(report.frameReceipts)
    ? report.frameReceipts.map((receipt) => [receipt.frameId, receipt.predictionDigest])
    : []
const firstFrames = frameDigests(first)
const secondFrames = frameDigests(second)
const outputIdentity = JSON.stringify(firstFrames) === JSON.stringify(secondFrames)
const metrics = (report) => ({
  precision: report.detection.overall.precision,
  recall: report.detection.overall.recall,
  hota: report.tracking.hota,
  idf1: report.tracking.idf1,
  mota: report.tracking.mota,
  motp: report.tracking.motp,
  averageInferenceMs: report.runtime.averageInferenceMs,
})
const report = {
  reportId: `${first.dataset.id}-repeatability`,
  generatedAt: new Date().toISOString(),
  sourceReports: [firstPath, secondPath],
  datasetId: first.dataset.id,
  datasetVersion: first.dataset.version,
  modelArtifactSha256: first.model.artifactSha256,
  provenance: {
    sameInput,
    first: firstIdentity,
    second: secondIdentity,
  },
  repeatability: {
    repeats: 2,
    outputIdentity,
    metricIdentity:
      JSON.stringify(
        metrics(first),
        Object.keys(metrics(first))
          .filter((key) => key !== 'averageInferenceMs')
          .sort(),
      ) ===
      JSON.stringify(
        metrics(second),
        Object.keys(metrics(second))
          .filter((key) => key !== 'averageInferenceMs')
          .sort(),
      ),
    runtimeLatencyIdentity:
      metrics(first).averageInferenceMs === metrics(second).averageInferenceMs,
    status: sameInput && outputIdentity ? 'repeatable_output_identity' : 'not_repeatable',
    conclusion:
      sameInput && outputIdentity
        ? 'Ordered frame prediction digests matched across unchanged-detector runs; runtime latency is reported separately.'
        : 'Repeatability is not established because input identity or ordered frame prediction digests differ.',
  },
  runs: [
    { path: firstPath, metrics: metrics(first), frameCount: firstFrames.length },
    { path: secondPath, metrics: metrics(second), frameCount: secondFrames.length },
  ],
  limitations: [
    'Repeatability does not establish representative or promotion-grade performance.',
    'Runtime latency, CPU and memory are not output identity and remain separate measurements.',
  ],
}
report.outputDigest = createHash('sha256')
  .update(JSON.stringify({ provenance: report.provenance, repeatability: report.repeatability }))
  .digest('hex')
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
console.log(`Wrote ${outputPath}`)
