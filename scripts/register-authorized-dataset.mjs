import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import {
  AUTHORIZED_EVALUATION_SCHEMA_VERSION,
  AUTHORIZED_SCENARIO_IDS,
  failAuthorized,
  hashedFile,
  sha256,
  validateAuthorizedManifestMetadata,
} from '../server/authorized-evaluation.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)
function value(flag) {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : null
}
const manifestPath = value('--manifest')
const mediaRoot = value('--media-root')
const authorizationRoot = value('--authorization-root')
if (!manifestPath || !mediaRoot || !authorizationRoot)
  throw new Error(
    'Usage: node scripts/register-authorized-dataset.mjs --manifest <file> --media-root <directory> --authorization-root <controlled-evidence-directory>',
  )

const manifest = JSON.parse(await readFile(resolve(manifestPath), 'utf8'))
if (manifest.schemaVersion !== AUTHORIZED_EVALUATION_SCHEMA_VERSION)
  failAuthorized(
    'Authorized manifest schemaVersion 2 is required; legacy manifests must be migrated explicitly.',
  )
const metadata = validateAuthorizedManifestMetadata(manifest)
const authorizationById = new Map()
if (!Array.isArray(manifest.authorizationRecords) || !manifest.authorizationRecords.length)
  failAuthorized('At least one hash-addressed authorization record is required.')
for (const record of manifest.authorizationRecords) {
  if (!record?.recordId || authorizationById.has(record.recordId))
    failAuthorized('Authorization record IDs must be unique and present.')
  if (!record.recordRef?.path || !record.recordRef?.sha256)
    failAuthorized(`Authorization record ${record.recordId} is incomplete.`)
  const file = await hashedFile(authorizationRoot, record.recordRef.path, 'Authorization')
  if (file.sha256 !== record.recordRef.sha256)
    failAuthorized(`Authorization record hash mismatch: ${record.recordId}.`)
  let document
  try {
    document = JSON.parse(file.bytes.toString('utf8'))
  } catch {
    failAuthorized(`Authorization record ${record.recordId} is not valid JSON.`)
  }
  const permitted = new Set(record.permittedUses || document.permittedUses || [])
  for (const required of ['evaluation', 'annotation', 'derivative_generation'])
    if (!permitted.has(required))
      failAuthorized(`Authorization record ${record.recordId} does not permit ${required}.`)
  const retentionUntil = record.retentionUntil || document.retentionUntil
  if (!retentionUntil || !Number.isFinite(Date.parse(retentionUntil)))
    failAuthorized(`Authorization record ${record.recordId} requires a valid retentionUntil.`)
  if (!(record.deletionContactRef || document.deletionContactRef))
    failAuthorized(`Authorization record ${record.recordId} requires a deletionContactRef.`)
  const privacy = record.privacyReview || document.privacyReview
  if (privacy?.status !== 'cleared' || !privacy.reviewerRef || !privacy.reviewedAt)
    failAuthorized(`Authorization record ${record.recordId} requires a cleared privacy review.`)
  if (privacy.evidenceRef && privacy.evidenceSha256) {
    const evidence = await hashedFile(authorizationRoot, privacy.evidenceRef, 'Privacy review')
    if (evidence.sha256 !== privacy.evidenceSha256)
      failAuthorized(`Privacy review evidence hash mismatch: ${record.recordId}.`)
  } else failAuthorized(`Authorization record ${record.recordId} privacy evidence is incomplete.`)
  authorizationById.set(record.recordId, { ...record, recordSha256: file.sha256 })
}

const assets = []
for (const asset of manifest.assets) {
  if (!asset?.assetId || !asset.originalMedia?.path || !asset.originalMedia?.sha256)
    failAuthorized('Every asset requires assetId and hash-addressed originalMedia.')
  const refs = asset.authorizationRecordIds
  if (!Array.isArray(refs) || !refs.length || refs.some((id) => !authorizationById.has(id)))
    failAuthorized(`Asset ${asset.assetId} has missing authorization record references.`)
  const media = await hashedFile(mediaRoot, asset.originalMedia.path, 'Original media')
  if (media.sha256 !== asset.originalMedia.sha256)
    failAuthorized(`Original media hash mismatch: ${asset.assetId}.`)
  assets.push({
    ...asset,
    originalMedia: { ...asset.originalMedia, bytes: media.size, sha256: media.sha256 },
  })
}

const derivativePath = manifest.derivativeManifest
if (typeof derivativePath !== 'string' || derivativePath.includes('REPLACE_WITH'))
  failAuthorized('A completed derivativeManifest path is required.')
const derivativeFile = await hashedFile(mediaRoot, derivativePath, 'Derivative manifest')
let derivativeManifest
try {
  derivativeManifest = JSON.parse(derivativeFile.bytes.toString('utf8'))
} catch {
  failAuthorized('Derivative manifest is not valid JSON.')
}
if (!Array.isArray(derivativeManifest.frames) || derivativeManifest.frames.length < 3)
  failAuthorized('Derivative manifest must contain at least three frames.')
const derivativeIds = new Set()
const derivativePaths = new Set()
const derivativeChecks = []
for (const frame of derivativeManifest.frames) {
  const frameId = frame.frameId || frame.id
  if (!frameId || !frame.path || !frame.sha256)
    failAuthorized(`Derivative ${frameId || '<unknown>'} is missing id/path/hash.`)
  if (derivativeIds.has(frameId)) failAuthorized(`Derivative frame IDs must be unique: ${frameId}.`)
  if (derivativePaths.has(frame.path))
    failAuthorized(`Derivative frame paths must be unique: ${frame.path}.`)
  derivativeIds.add(frameId)
  derivativePaths.add(frame.path)
  const file = await hashedFile(mediaRoot, frame.path, `Derivative ${frameId}`)
  if (file.sha256 !== frame.sha256) failAuthorized(`Derivative hash mismatch: ${frameId}.`)
  derivativeChecks.push({ ...frame, frameId, sha256: file.sha256, bytes: file.size })
}

let annotationManifestSha256 = null
if (
  typeof manifest.annotationManifest !== 'string' ||
  manifest.annotationManifest.includes('REPLACE_WITH')
)
  failAuthorized('A completed annotationManifest path is required.')
const annotationFile = await hashedFile(
  mediaRoot,
  manifest.annotationManifest,
  'Annotation manifest',
)
annotationManifestSha256 = annotationFile.sha256
if (
  manifest.annotationManifestSha256 &&
  manifest.annotationManifestSha256 !== annotationManifestSha256
)
  failAuthorized('Annotation manifest hash mismatch.')

if (metadata.review.status === 'adjudicated') {
  const review = manifest.annotationReview
  for (const item of [review.independentReviewer, review.adjudicator]) {
    const evidence = await hashedFile(authorizationRoot, item.evidenceRef, 'Annotation review')
    if (evidence.sha256 !== item.evidenceSha256)
      failAuthorized('Annotation review evidence hash mismatch.')
  }
  const disagreement = await hashedFile(
    authorizationRoot,
    review.disagreements.reportRef,
    'Disagreement',
  )
  if (disagreement.sha256 !== review.disagreements.reportSha256)
    failAuthorized('Disagreement report hash mismatch.')
  if (review.finalAnnotationManifest.sha256 !== annotationManifestSha256)
    failAuthorized('Final annotation manifest hash mismatch.')
}

const sourceManifestBytes = await readFile(resolve(manifestPath))
const sourceManifestSha256 = sha256(sourceManifestBytes)
const outputDirectory = resolve(root, '.local/evaluation/authorized', manifest.id, manifest.version)
await mkdir(outputDirectory, { recursive: true, mode: 0o700 })
const registeredAt = new Date().toISOString()
const registrationReceiptPath = join(outputDirectory, 'registration-receipt.json')
const registeredManifestPath = join(outputDirectory, 'registered-manifest.json')
const coverage = {
  required: AUTHORIZED_SCENARIO_IDS,
  observed: metadata.scenarioCoverage.map((entry) => entry.id),
  statuses: Object.fromEntries(metadata.scenarioCoverage.map((entry) => [entry.id, entry.status])),
  complete: metadata.scenarioCoverage.length === AUTHORIZED_SCENARIO_IDS.length,
}
const registeredManifest = {
  ...manifest,
  status: 'registered',
  annotationManifestSha256,
  assets,
  derivativeManifest: derivativePath,
  derivatives: { path: derivativePath, frameCount: derivativeChecks.length, hashesVerified: true },
  registration: {
    registeredAt,
    sourceManifest: resolve(manifestPath),
    sourceManifestSha256,
    receiptPath: registrationReceiptPath,
  },
}
const receipt = {
  reportId: 'authorized-dataset-registration-v2',
  schemaVersion: 2,
  registeredAt,
  datasetId: manifest.id,
  datasetVersion: manifest.version,
  sourceManifest: resolve(manifestPath),
  sourceManifestSha256,
  mediaRoot: resolve(mediaRoot),
  authorizationRoot: resolve(authorizationRoot),
  authorizationRecords: [...authorizationById.values()],
  assets,
  derivativeManifest: {
    path: derivativePath,
    sha256: derivativeFile.sha256,
    frames: derivativeChecks,
  },
  annotationManifest: { path: manifest.annotationManifest, sha256: annotationManifestSha256 },
  annotationReview: manifest.annotationReview,
  scenarioCoverage: coverage,
  status: 'registered_for_engineering_evaluation',
  promotionUse: 'not_authorized',
}
await writeFile(registeredManifestPath, `${JSON.stringify(registeredManifest, null, 2)}\n`, {
  mode: 0o600,
})
await writeFile(
  registrationReceiptPath,
  `${JSON.stringify({ ...receipt, registeredManifestPath }, null, 2)}\n`,
  {
    mode: 0o600,
  },
)
console.log(
  JSON.stringify(
    { receiptPath: registrationReceiptPath, registeredManifestPath, coverage },
    null,
    2,
  ),
)
