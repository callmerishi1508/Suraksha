import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import {
  AUTHORIZED_SCENARIO_IDS,
  validateAccessControlMetadata,
  validateAnnotationEntries,
  validateAuthorizedManifestMetadata,
  validateReviewEvidence,
  validateScenarioCoverage,
} from '../server/authorized-evaluation.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const hash = (value) => createHash('sha256').update(value).digest('hex')
const iso = '2026-10-15T12:00:00.000Z'

function review() {
  return {
    status: 'adjudicated',
    annotator: { ref: 'annotator-control', completedAt: iso },
    independentReviewer: {
      ref: 'reviewer-control',
      independentFromAnnotator: true,
      reviewedAt: iso,
      evidenceRef: 'review/reviewer.json',
      evidenceSha256: 'a'.repeat(64),
    },
    disagreements: {
      reportRef: 'review/disagreements.json',
      reportSha256: 'b'.repeat(64),
      materialOpenCount: 0,
    },
    adjudicator: {
      ref: 'adjudicator-control',
      adjudicatedAt: iso,
      decision: 'accepted',
      evidenceRef: 'review/adjudication.json',
      evidenceSha256: 'c'.repeat(64),
    },
    finalAnnotationManifest: { path: 'annotations.json', sha256: 'd'.repeat(64) },
  }
}

function coverage(status = 'not_run') {
  return AUTHORIZED_SCENARIO_IDS.map((id) => ({
    id,
    status: status === 'fixture_only' ? (id === 'indoor' ? 'fixture_only' : 'not_run') : status,
    sequenceIds: id === 'indoor' && status === 'fixture_only' ? ['sequence-1'] : [],
  }))
}

function manifest() {
  return {
    schemaVersion: 2,
    id: 'control-dataset',
    version: '1.0.0',
    kind: 'authorized_local',
    status: 'registered',
    promotionUse: 'not_authorized',
    scenarioCoverage: coverage('not_run'),
    authorizationRecords: [
      {
        recordId: 'auth-1',
        recordRef: { path: 'auth.json', sha256: 'a'.repeat(64) },
        permittedUses: ['evaluation', 'annotation', 'derivative_generation'],
        retentionUntil: iso,
        deletionContactRef: 'contact-control',
        privacyReview: { status: 'cleared', reviewerRef: 'privacy-control', reviewedAt: iso },
      },
    ],
    assets: [
      {
        assetId: 'asset-1',
        authorizationRecordIds: ['auth-1'],
        originalMedia: { path: 'original.bin', sha256: 'e'.repeat(64) },
      },
    ],
    sequences: [{ sequenceId: 'sequence-1', assetId: 'asset-1', scenarioIds: ['indoor'] }],
    derivativeManifest: 'derivatives.json',
    annotationManifest: 'annotations.json',
    annotationReview: review(),
    eventAnnotations: [],
    accessControl: { events: [] },
  }
}

function run(command, args, { executable = process.execPath } = {}) {
  return new Promise((resolve) => {
    const child = spawn(executable, [command, ...args], { cwd: ROOT })
    let stdout = '',
      stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

test('canonical scenario coverage rejects missing, duplicate and invalid rows', () => {
  assert.throws(() => validateScenarioCoverage([]), /Scenario indoor is missing/)
  assert.throws(
    () => validateScenarioCoverage([...coverage(), { id: 'indoor', status: 'not_run' }]),
    /declared exactly once/,
  )
  const invalid = coverage()
  invalid[0].status = 'made_up'
  assert.throws(() => validateScenarioCoverage(invalid), /invalid status/)
  const unknown = coverage()
  unknown[0].id = 'lighting'
  assert.throws(() => validateScenarioCoverage(unknown), /Unknown scenario id/)
})

test('review evidence requires independent identities, hashes and resolved disagreements', () => {
  assert.throws(
    () => validateReviewEvidence({ status: 'adjudicated' }, { requireAdjudicated: true }),
    /incomplete/,
  )
  const unresolved = review()
  unresolved.disagreements.materialOpenCount = 1
  assert.throws(
    () => validateReviewEvidence(unresolved, { requireAdjudicated: true }),
    /incomplete/,
  )
  const pending = validateReviewEvidence({ status: 'pending' })
  assert.equal(pending.status, 'pending')
})

test('access-control metadata rejects identity claims and malformed events', () => {
  assert.throws(
    () =>
      validateAccessControlMetadata({
        events: [
          { eventId: 'e1', authorizationState: 'confirmed', occurredAt: iso, trackId: 'P-1' },
        ],
      }),
    /visual identity claim/,
  )
  assert.throws(
    () =>
      validateAccessControlMetadata({
        events: [{ eventId: 'e1', authorizationState: 'maybe', occurredAt: iso }],
      }),
    /invalid authorizationState/,
  )
})

test('annotation validation rejects duplicate frames, zero-area boxes and missing tracks', () => {
  const frames = [{ id: 'f1' }]
  const base = {
    frameId: 'f1',
    objects: [
      { category: 'person', trackId: 'P-1', bbox: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
    ],
  }
  assert.equal(validateAnnotationEntries([base], frames, ['person']), true)
  assert.throws(
    () => validateAnnotationEntries([base, base], frames, ['person']),
    /unique and present/,
  )
  assert.throws(
    () =>
      validateAnnotationEntries(
        [
          {
            ...base,
            objects: [{ ...base.objects[0], bbox: { x: 0, y: 0, width: 0, height: 0.2 } }],
          },
        ],
        frames,
        ['person'],
      ),
    /invalid normalized bounding box/,
  )
  assert.throws(
    () =>
      validateAnnotationEntries(
        [{ ...base, objects: [{ ...base.objects[0], trackId: null }] }],
        frames,
        ['person'],
      ),
    /requires a stable ground-truth track ID/,
  )
})

test('complete canonical control manifest validates without making a representative claim', () => {
  const value = manifest()
  value.scenarioCoverage = coverage('fixture_only')
  const result = validateAuthorizedManifestMetadata(value, { requireAdjudicated: true })
  assert.equal(result.scenarioCoverage.length, 16)
  assert.equal(value.promotionUse, 'not_authorized')
})

test('registration rejects incomplete authorization and produces a coverage receipt for a complete control fixture', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'suraksha-authorized-eval-'))
  const media = join(root, 'media')
  const evidence = join(root, 'evidence')
  await mkdir(join(evidence, 'review'), { recursive: true })
  await mkdir(media, { recursive: true })
  t.after(() => rm(root, { recursive: true, force: true }))
  const authBytes = Buffer.from(
    JSON.stringify({
      permittedUses: ['evaluation', 'annotation', 'derivative_generation'],
      retentionUntil: iso,
      deletionContactRef: 'contact-control',
      privacyReview: { status: 'cleared', reviewerRef: 'privacy-control' },
    }),
  )
  const original = Buffer.from('synthetic control original')
  const derivatives = []
  for (let index = 0; index < 3; index++) {
    const path = `frame-${index}.bin`
    const bytes = Buffer.from(`synthetic derivative ${index}`)
    await writeFile(join(media, path), bytes)
    derivatives.push({ id: `f-${index}`, path, sha256: hash(bytes), width: 1, height: 1 })
  }
  await writeFile(join(media, 'original.bin'), original)
  await writeFile(join(media, 'derivatives.json'), JSON.stringify({ frames: derivatives }))
  const annotationBytes = Buffer.from(
    JSON.stringify({ frames: derivatives.map((frame) => ({ frameId: frame.id, objects: [] })) }),
  )
  await writeFile(join(media, 'annotations.json'), annotationBytes)
  await writeFile(join(evidence, 'auth.json'), authBytes)
  await writeFile(join(evidence, 'review/reviewer.json'), 'reviewer')
  await writeFile(join(evidence, 'review/disagreements.json'), 'disagreements')
  await writeFile(join(evidence, 'review/adjudication.json'), 'adjudication')
  const value = manifest()
  value.status = 'intake_pending'
  value.scenarioCoverage = coverage('fixture_only')
  value.authorizationRecords[0].recordRef.sha256 = hash(authBytes)
  value.assets[0].originalMedia.sha256 = hash(original)
  value.derivativeManifest = 'derivatives.json'
  value.annotationManifest = 'annotations.json'
  value.annotationManifestSha256 = hash(annotationBytes)
  value.annotationReview = { status: 'pending' }
  const manifestPath = join(root, 'manifest.json')
  await writeFile(manifestPath, JSON.stringify(value))
  const invalid = await run('scripts/register-authorized-dataset.mjs', [
    '--manifest',
    manifestPath,
    '--media-root',
    media,
    '--authorization-root',
    evidence,
  ])
  assert.equal(invalid.code, 1)
  assert.match(invalid.stderr, /Authorization record auth-1 privacy evidence is incomplete/)
  value.authorizationRecords[0].recordRef.sha256 = '0'.repeat(64)
  await writeFile(manifestPath, JSON.stringify(value))
  const mismatched = await run('scripts/register-authorized-dataset.mjs', [
    '--manifest',
    manifestPath,
    '--media-root',
    media,
    '--authorization-root',
    evidence,
  ])
  assert.equal(mismatched.code, 1)
  assert.match(mismatched.stderr, /Authorization record hash mismatch/)
  value.authorizationRecords[0].recordRef.sha256 = hash(authBytes)
  value.authorizationRecords[0].privacyReview.evidenceRef = 'review/privacy.json'
  value.authorizationRecords[0].privacyReview.evidenceSha256 = hash(Buffer.from('privacy'))
  await writeFile(join(evidence, 'review/privacy.json'), 'privacy')
  await writeFile(manifestPath, JSON.stringify(value))
  const valid = await run('scripts/register-authorized-dataset.mjs', [
    '--manifest',
    manifestPath,
    '--media-root',
    media,
    '--authorization-root',
    evidence,
  ])
  assert.equal(valid.code, 0, valid.stderr)
  const result = JSON.parse(valid.stdout)
  const receipt = JSON.parse(await readFile(result.receiptPath, 'utf8'))
  assert.equal(receipt.schemaVersion, 2)
  assert.equal(receipt.scenarioCoverage.complete, true)
  assert.equal(receipt.derivativeManifest.frames.length, 3)
})
