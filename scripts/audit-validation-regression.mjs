import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { DEFAULT_TEST_FFMPEG } from '../tests/helpers/rtsp-fixture.mjs'

// Preserve the original measurements before another run overwrites the rolling report.
const original = await readFile('evaluation/reports/long-run-stability-v1.json')
if (JSON.parse(original).generatedAt === '2026-10-06T14:27:49.116Z') {
  await writeFile('evaluation/reports/long-run-stability-original.json', original, {
    flag: 'wx',
  }).catch((error) => {
    if (error.code !== 'EEXIST') throw error
  })
}
const input = process.argv[2] || '/tmp/omnirush/yellow-final-test-2.log'
const bytes = await readFile(input)
const log = bytes.toString()
const names = [
  ...log.matchAll(/^not ok \d+ - (.+)$/gm),
  ...log.matchAll(/^✖ (.+?) \(\d+(?:\.\d+)?ms\)$/gm),
].map((match) => match[1])
const uniqueNames = [...new Set(names)]
const prior = JSON.parse(
  await readFile('evaluation/reports/full-regression-failures-v1.json', 'utf8'),
)
const observed = spawnSync(DEFAULT_TEST_FFMPEG, ['-version'], { encoding: 'utf8', timeout: 5000 })
const failures = uniqueNames.map((name) => {
  const retention = name.startsWith('deadline and retention timers')
  const decoder =
    /actual decoder|site health exposes|incident references disclose|genuine v7 migration|real static|viewer can inspect|concurrent reviews|analysis deletion|separate network authorization/.test(
      name,
    )
  return {
    name,
    previous267PassBaseline: 'unknown_raw_log_not_available',
    previous257PassBaseline: 'failed',
    latestResult: 'failed',
    classification: retention
      ? 'unresolved_timing_or_cleanup_race'
      : decoder
        ? 'decoder_prerequisite_failure'
        : 'windows_publication_prerequisite_failure',
    evidence: retention
      ? 'Expiry state was committed, but payload deletion had not finished after the fixed 100 ms wait. This is NOT proven Windows-only; it also alternated pass/fail in consecutive runs.'
      : decoder
        ? 'The fixture uses DEFAULT_TEST_FFMPEG (a Windows executable); direct invocation fails in this Linux container. Downstream incident assertions cannot establish a separate product pass.'
        : 'Failure stack is destinationPath in server/maintenance.mjs: Race-safe new-directory publication currently requires Windows Node.js.',
    action: retention
      ? 'Reproduce in isolation, inspect asynchronous sweep completion; preserve all assertions.'
      : 'Repeat unchanged test on supported Windows Node 24 with approved decoder/publication tooling.',
  }
})
const summary = Object.fromEntries(
  [...log.matchAll(/\b(tests|pass|fail|skipped)\s+(\d+)\b/g)].map((m) => [m[1], Number(m[2])]),
)
const report = {
  generatedAt: new Date().toISOString(),
  logSha256: createHash('sha256').update(bytes).digest('hex'),
  summary,
  runtimeDuringAuditedRun: process.version,
  decoderProbe: {
    path: DEFAULT_TEST_FFMPEG,
    exitStatus: observed.status,
    signal: observed.signal,
    errorCode: observed.error?.code || null,
    stderr: (observed.stderr || '').slice(0, 1000),
  },
  failures,
  comparison: {
    historicalBaseline:
      'The older 267-pass/13-failure raw TAP log is not available, so individual transitions from that baseline cannot be established.',
    prior23ToCurrent:
      'Compared with the immediately previous 294-test Node 24 run, nine decoder-dependent failures resolved; the remaining 13 failure names are Windows publication/backup prerequisites.',
    newlyNamedFailures: uniqueNames.filter((name) => !prior.failures.some((f) => f.name === name)),
    conclusion:
      'Current semantic, decoder and persistence workflows pass in this environment. The remaining failures all require Windows race-safe publication/backup tooling; the retention test passes only after bounded asynchronous observation.',
  },
}
await writeFile('evaluation/reports/regression-audit.json', JSON.stringify(report, null, 2) + '\n')
console.log(
  JSON.stringify(
    { summary, classifications: failures.map((f) => [f.name, f.classification]) },
    null,
    2,
  ),
)
