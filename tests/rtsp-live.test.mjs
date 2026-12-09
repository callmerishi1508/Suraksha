import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { createApp } from '../server/app.mjs'
import { bootstrap } from '../server/database.mjs'
import { inspectJpeg } from '../server/rtsp-decoder.mjs'
import { createRtspFixture, rtspToolsAvailable } from './helpers/rtsp-fixture.mjs'

const available = await rtspToolsAvailable()
test(
  'four real FFmpeg decoders receive synthetic RTSP/TCP feeds, reject stale delivery and terminate on close',
  {
    skip: available
      ? false
      : 'Requires approved local Windows FFmpeg and test-only MediaMTX runtime.',
    timeout: 45000,
  },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'suraksha-real-rtsp-test-'))
    const fixture = await createRtspFixture()
    const app = createApp({
      databasePath: join(directory, 'db.sqlite'),
      ffmpegPath: fixture.ffmpegPath,
    })
    t.after(async () => {
      await app.close()
      await fixture.close()
      await rm(directory, { recursive: true, force: true })
    })
    const address = await app.listen(0)
    const admin = {
      organization: 'Real protocol synthetic test',
      email: 'test@example.test',
      password: 'Synthetic-protocol-test-password-2026',
    }
    await bootstrap(app.database, admin)
    const origin = 'http://127.0.0.1:5173'
    const call = async (path, method = 'GET', body, auth = {}) => {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
        method,
        headers: {
          Origin: origin,
          ...(auth.cookie ? { Cookie: auth.cookie, 'X-CSRF-Token': auth.csrf } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return {
        response,
        body: response.headers.get('content-type')?.startsWith('image/jpeg')
          ? Buffer.from(await response.arrayBuffer())
          : await response.json(),
      }
    }
    const login = await call('/api/login', 'POST', { email: admin.email, password: admin.password })
    const auth = {
      cookie: login.response.headers.get('set-cookie').split(';')[0],
      csrf: login.body.csrfToken,
    }
    const site = (
      await call(
        '/api/sites',
        'POST',
        { name: 'Synthetic four-camera wall', region: 'Loopback fixture only' },
        auth,
      )
    ).body.site
    const sources = []
    for (let i = 0; i < fixture.urls.length; i++) {
      const created = await call(
        `/api/sites/${site.id}/network-sources`,
        'POST',
        {
          name: `Synthetic RTSP ${i + 1}`,
          endpoint: fixture.urls[i],
          purpose: 'Real RTSP protocol validation using synthetic test patterns.',
          authorized: true,
        },
        auth,
      )
      assert.equal(created.response.status, 201)
      sources.push(created.body.source)
      assert.equal(
        (
          await call(
            `/api/network-sources/${sources[i].id}/start`,
            'POST',
            { authorized: true, username: '', password: '' },
            auth,
          )
        ).response.status,
        200,
      )
    }
    let statuses
    for (let attempts = 0; attempts < 60; attempts++) {
      statuses = (await call(`/api/sites/${site.id}/streams`, 'GET', undefined, auth)).body.streams
      if (statuses.every((status) => status.phase === 'live' && status.receivedFrames >= 3)) break
      await pause(150)
    }
    assert.ok(
      statuses.every((status) => status.phase === 'live' && status.receivedFrames >= 3),
      JSON.stringify(statuses),
    )
    const buffers = []
    for (const source of sources) {
      const frame = await call(`/api/network-sources/${source.id}/frame`, 'GET', undefined, auth)
      assert.equal(frame.response.status, 200)
      assert.deepEqual(inspectJpeg(frame.body), { width: 480, height: 360 })
      buffers.push(frame.body)
    }
    assert.ok(!buffers[0].equals(buffers[1]))
    const before = statuses.map((status) => status.receivedFrames)
    await pause(2000)
    const after = (await call(`/api/sites/${site.id}/streams`, 'GET', undefined, auth)).body.streams
    assert.ok(after.every((status, i) => status.receivedFrames > before[i]))
    await fixture.interrupt(0)
    await pause(3200)
    assert.equal(
      (await call(`/api/network-sources/${sources[0].id}/frame`, 'GET', undefined, auth)).response
        .status,
      503,
    )
    const children = [...app.streams.streams.values()]
      .map((stream) => stream.decoder)
      .filter(Boolean)
    await app.close()
    assert.ok(children.every((decoder) => decoder.closed))
  },
)
