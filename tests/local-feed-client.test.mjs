import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { publishLocalReport } from '../scripts/lib/local-feed-client.mjs'
import { parseFeedArguments, runPublisher } from '../scripts/publish-report.mjs'

const TOKEN = 'suraksha_feed_TEST_ONLY_abcdefghijklmnopqrstuvwx'
const report = {
  externalId: 'test-only-001',
  type: 'traffic_queue',
  occurredAt: '2026-10-02T00:00:00.000Z',
  summary: 'Synthetic queue report for isolated evaluation.',
  location: 'Test zone',
}
async function receiver(t, handler) {
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return server.address().port
}

test('local publisher sends a scoped bearer request without cookies, browser metadata or Origin', async (t) => {
  const integrationId = randomUUID()
  const port = await receiver(t, async (request, response) => {
    assert.equal(request.url, `/api/integrations/${integrationId}/reports`)
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.authorization, `Bearer ${TOKEN}`)
    assert.equal(request.headers.cookie, undefined)
    assert.equal(request.headers.origin, undefined)
    assert.ok(!Object.keys(request.headers).some((header) => header.startsWith('sec-fetch-')))
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), report)
    response
      .writeHead(201, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ report: { id: 'test-report' } }))
  })
  const result = await publishLocalReport({ integrationId, token: TOKEN, report, port })
  assert.equal(result.report.id, 'test-report')
  assert.equal(result.duplicate, false)
})

test('duplicate success is explicit, and failed requests are not retried or redirected', async (t) => {
  for (const code of [200, 302, 401, 429]) {
    await t.test(String(code), async (t) => {
      let calls = 0
      const port = await receiver(t, (request, response) => {
        calls++
        request.resume()
        response
          .writeHead(code, {
            'Content-Type': 'application/json',
            Location: 'https://example.invalid/never-followed',
          })
          .end(
            JSON.stringify({ report: { id: 'duplicate' }, error: { message: `PRIVATE ${TOKEN}` } }),
          )
      })
      if (code === 200)
        assert.equal(
          (await publishLocalReport({ integrationId: randomUUID(), token: TOKEN, report, port }))
            .duplicate,
          true,
        )
      else
        await assert.rejects(
          publishLocalReport({ integrationId: randomUUID(), token: TOKEN, report, port }),
          (error) => !error.message.includes(TOKEN) && error.message.includes(`HTTP ${code}`),
        )
      assert.equal(calls, 1)
    })
  }
})

test('invalid scope/token/oversized body is rejected before connecting', async () => {
  for (const patch of [
    { integrationId: '../traversal' },
    { port: 0 },
    { port: 70000 },
    { token: 'bad\r\nInjected: yes' },
    { report: { summary: 'x'.repeat(20000) } },
    { report: undefined },
  ]) {
    await assert.rejects(
      publishLocalReport({ integrationId: randomUUID(), token: TOKEN, report, port: 1, ...patch }),
    )
  }
})

test('malformed and oversized responses cannot be mistaken for accepted reports', async (t) => {
  for (const body of ['not json', JSON.stringify({ ok: true }), 'x'.repeat(20000)]) {
    await t.test(body.length.toString(), async (t) => {
      const port = await receiver(t, (request, response) => {
        request.resume()
        response.writeHead(201).end(body)
      })
      await assert.rejects(
        publishLocalReport({ integrationId: randomUUID(), token: TOKEN, report, port }),
      )
    })
  }
})

test('CLI uses protected environment plus bounded stdin, and prints no credential or report text', async (t) => {
  const port = await receiver(t, (request, response) => {
    request.resume()
    response.writeHead(201).end(JSON.stringify({ report: { id: 'test-report' } }))
  })
  let printed = ''
  await runPublisher({
    args: ['--integration', randomUUID(), '--port', String(port)],
    env: { SURAKSHA_FEED_TOKEN: TOKEN },
    input: Readable.from([JSON.stringify(report)]),
    output: {
      write: (value) => {
        printed += value
      },
    },
  })
  assert.match(printed, /External report accepted/)
  assert.ok(!printed.includes(TOKEN))
  assert.ok(!printed.includes(report.summary))
  await assert.rejects(
    runPublisher({
      args: ['--integration', randomUUID()],
      env: {},
      input: Readable.from([]),
      output: { write() {} },
    }),
    /protected secret injection/,
  )
  await assert.rejects(
    runPublisher({
      args: ['--integration', randomUUID()],
      env: { SURAKSHA_FEED_TOKEN: TOKEN },
      input: Readable.from(['x'.repeat(20000)]),
      output: { write() {} },
    }),
    /exceeds 16 KiB/,
  )
})

test('strict arguments and help do not read private stdin or use a default credential', async () => {
  assert.deepEqual(parseFeedArguments(['--help']), { help: true })
  for (const args of [
    [],
    ['--token', TOKEN],
    ['--integration', 'id', '--integration', 'id'],
    ['--integration', 'id', '--port', 'abc'],
    ['--integration'],
  ])
    assert.throws(() => parseFeedArguments(args))
  const script = fileURLToPath(new URL('../scripts/publish-report.mjs', import.meta.url))
  const child = spawnSync(process.execPath, [script, '--help'], {
    encoding: 'utf8',
    env: { ...process.env, SURAKSHA_FEED_TOKEN: TOKEN },
  })
  assert.equal(child.status, 0)
  assert.match(child.stdout, /Usage:/)
  assert.ok(!child.stdout.includes(TOKEN))
  assert.ok(!child.stderr.includes(TOKEN))
})
