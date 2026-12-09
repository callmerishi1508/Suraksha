import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { listenLoopback } from '../server/http-listen.mjs'

class Allocator extends EventEmitter {
  constructor(ports) {
    super()
    this.ports = [...ports]
    this.requests = []
    this.closes = 0
  }
  listen(port, host) {
    this.requests.push({ port, host })
    this.current = this.ports.shift()
    if (this.current instanceof Error) this.emit('error', this.current)
    else this.emit('listening')
  }
  address() {
    return { address: '127.0.0.1', port: this.current }
  }
  close(done) {
    this.closes++
    done()
  }
}

test('automatic HTTP binding releases restricted allocations and selects only owned loopback addresses', async () => {
  const server = new Allocator([5060, 6000, 10080, 52123])
  assert.equal((await listenLoopback(server)).port, 52123)
  assert.equal(server.closes, 3)
  assert.ok(server.requests.every((item) => item.port === 0 && item.host === '127.0.0.1'))
  assert.equal(server.listenerCount('listening'), 0)
  assert.equal(server.listenerCount('error'), 0)
})

test('port selection is bounded and explicit occupied ports never switch to an unrelated service', async () => {
  const exhausted = new Allocator(Array(8).fill(5060))
  await assert.rejects(listenLoopback(exhausted), /browser-compatible/)
  assert.equal(exhausted.closes, 8)
  const occupied = new Allocator([Object.assign(new Error('Occupied'), { code: 'EADDRINUSE' })])
  await assert.rejects(listenLoopback(occupied, 5174), { code: 'EADDRINUSE' })
  assert.equal(occupied.requests.length, 1)
  assert.equal(occupied.closes, 0)
  assert.equal(occupied.listenerCount('listening'), 0)
})

test('selected ephemeral HTTP listener works through Fetch and closes cleanly', async (t) => {
  const server = createServer((_request, response) => response.end('isolated loopback probe'))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const address = await listenLoopback(server)
  assert.equal(address.address, '127.0.0.1')
  assert.equal(
    await (await fetch(`http://127.0.0.1:${address.port}`)).text(),
    'isolated loopback probe',
  )
})
