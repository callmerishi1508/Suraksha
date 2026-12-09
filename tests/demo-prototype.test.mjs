import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPrototypeDemo, runDemo } from '../scripts/demo-prototype.mjs'
import { DEFAULT_TEST_FFMPEG } from './helpers/rtsp-fixture.mjs'

test(
  'generated-pattern demonstration uses actual APIs/decoder and refuses to adopt an existing destination',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'suraksha-demo-test-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const output = join(root, 'new-demo'),
      password = randomBytes(24).toString('base64url')
    const result = await createPrototypeDemo({
      output,
      decoder: DEFAULT_TEST_FFMPEG,
      email: 'generated-demo@example.test',
      password,
    })
    t.diagnostic(
      JSON.stringify(
        result.summary.map(({ scenario, metrics }) => ({
          scenario,
          workerMs: Number(metrics.workerMs.toFixed(1)),
          decodeMs: Number(metrics.decodeMs.toFixed(1)),
          comparisonMs: Number(metrics.comparisonMs.toFixed(1)),
          inputBytes: metrics.inputBytes,
        })),
      ),
    )
    assert.deepEqual(
      result.summary.map((item) => [item.scenario, item.comparisons, item.derivedLeads]),
      [
        ['zone_change', 7, 1],
        ['quiet', 7, 0],
        ['global_change', 7, 0],
      ],
    )
    const notes = await readFile(join(output, 'DEMO_README.txt'), 'utf8')
    assert.ok(notes.includes('GENERATED-PATTERN'))
    assert.ok(!notes.includes(password))
    const before = await readFile(result.databasePath)
    await assert.rejects(
      createPrototypeDemo({
        output,
        decoder: DEFAULT_TEST_FFMPEG,
        email: 'generated-demo@example.test',
        password,
      }),
      /Destination already exists/,
    )
    assert.deepEqual(await readFile(result.databasePath), before)
  },
)

test('demo CLI requires exact new-destination/decoder/synthetic confirmation and sanitized credentials', async () => {
  let text = ''
  const output = {
    write: (value) => {
      text += value
    },
  }
  assert.equal(await runDemo({ args: ['--help'], output }), 0)
  assert.ok(text.includes('--confirm-synthetic-fixtures'))
  for (const args of [
    [],
    ['--output', 'private'],
    ['--output', 'private', '--decoder', 'private', '--unknown'],
    ['--confirm-synthetic-fixtures', '--confirm-synthetic-fixtures'],
  ]) {
    text = ''
    assert.equal(await runDemo({ args, output, env: {} }), 1)
    assert.ok(!text.includes('password-secret'))
  }
})
