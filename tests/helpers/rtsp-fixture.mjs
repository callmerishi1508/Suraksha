import { spawn } from 'node:child_process'
import { createServer, connect } from 'node:net'
import { mkdtemp, writeFile, rm, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const DEFAULT_TEST_FFMPEG = resolve(
  '.local/media-tools/ffmpeg/ffmpeg-n9.0-latest-win64-lgpl-shared-9.0/bin/ffmpeg.exe',
)
export const DEFAULT_TEST_RTSP = resolve('.local/rtsp-test-tools-v1.21.1/extracted/mediamtx.exe')
export async function rtspToolsAvailable() {
  try {
    await access(process.env.SURAKSHA_TEST_FFMPEG || DEFAULT_TEST_FFMPEG)
    await access(process.env.SURAKSHA_TEST_RTSP || DEFAULT_TEST_RTSP)
    return process.platform === 'win32'
  } catch {
    return false
  }
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function freePort() {
  const server = createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}
function child(executable, args) {
  const process = spawn(executable, args, {
    windowsHide: true,
    shell: false,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let closed = false,
    diagnostics = ''
  process.stderr.on('data', (chunk) => {
    diagnostics = (diagnostics + chunk.toString()).slice(-2000)
  })
  const completed = new Promise((resolve) => {
    process.once('error', () => resolve())
    process.once('close', () => {
      closed = true
      resolve()
    })
  })
  return {
    get closed() {
      return closed
    },
    get diagnostics() {
      return diagnostics
    },
    async stop() {
      if (!closed) process.kill()
      await completed
    },
  }
}
async function rtspPathReady(url) {
  return new Promise((resolve) => {
    const parsed = new URL(url)
    const socket = connect({
      host: parsed.hostname,
      port: Number(parsed.port) || 554,
    })
    let response = ''
    let settled = false
    let timer
    const finish = (ready) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(ready)
    }
    timer = setTimeout(() => finish(false), 1000)
    socket.on('connect', () => {
      socket.write(
        `DESCRIBE ${url} RTSP/1.0\r\nCSeq: 1\r\nAccept: application/sdp\r\nUser-Agent: Suraksha-test\r\n\r\n`,
      )
    })
    socket.on('data', (chunk) => {
      response += chunk.toString()
      const status = /RTSP\/1\.0 (\d{3})/u.exec(response)?.[1]
      if (status) finish(status.startsWith('2'))
    })
    socket.on('error', () => finish(false))
    socket.on('close', () => finish(false))
  })
}
async function waitForRtspPath(url, publisher) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (publisher.closed) throw new Error('Synthetic publisher failed: ' + publisher.diagnostics)
    if (await rtspPathReady(url)) return
    await pause(100)
  }
  throw new Error(`Synthetic RTSP publisher did not publish its path: ${publisher.diagnostics}`)
}
export async function createRtspFixture({ count = 4 } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'suraksha-synthetic-rtsp-'))
  const port = await freePort()
  const config = join(directory, 'mediamtx.yml')
  await writeFile(
    config,
    `logLevel: warn\nrtsp: true\nrtspAddress: 127.0.0.1:${port}\nrtspTransports: [tcp]\nrtspEncryption: "no"\nrtmp: false\nhls: false\nwebrtc: false\nsrt: false\napi: false\nmetrics: false\npprof: false\nplayback: false\nauthInternalUsers:\n- user: any\n  pass: ""\n  ips: [127.0.0.1]\n  permissions:\n  - action: publish\n    path: ""\n  - action: read\n    path: ""\npaths:\n  all_others:\n`,
  )
  const broker = child(process.env.SURAKSHA_TEST_RTSP || DEFAULT_TEST_RTSP, [config])
  const publishers = []
  async function close() {
    await Promise.all(publishers.map((publisher) => publisher.stop()))
    await broker.stop()
    await rm(directory, { recursive: true, force: true })
  }
  try {
    let ready = false
    for (let attempt = 0; attempt < 40 && !ready; attempt++) {
      if (broker.closed) throw new Error('Synthetic RTSP broker failed: ' + broker.diagnostics)
      ready = await new Promise((resolve) => {
        const socket = connect({ host: '127.0.0.1', port })
        socket.once('connect', () => {
          socket.destroy()
          resolve(true)
        })
        socket.once('error', () => resolve(false))
      })
      if (!ready) await pause(100)
    }
    if (!ready) throw new Error('Synthetic loopback RTSP broker did not start.')
    const urls = []
    for (let i = 0; i < count; i++) {
      const url = `rtsp://127.0.0.1:${port}/synthetic${i}`
      urls.push(url)
      publishers.push(
        child(process.env.SURAKSHA_TEST_FFMPEG || DEFAULT_TEST_FFMPEG, [
          '-hide_banner',
          '-loglevel',
          'error',
          '-re',
          '-f',
          'lavfi',
          '-i',
          `testsrc2=size=320x240:rate=3`,
          '-vf',
          `hue=h=${i * 70}`,
          '-an',
          '-c:v',
          'mjpeg',
          '-q:v',
          '5',
          '-huffman',
          'default',
          '-pix_fmt',
          'yuvj420p',
          '-threads',
          '1',
          '-f',
          'rtsp',
          '-rtsp_transport',
          'tcp',
          url,
        ]),
      )
    }
    await Promise.all(urls.map((url, index) => waitForRtspPath(url, publishers[index])))
    return {
      urls,
      ffmpegPath: process.env.SURAKSHA_TEST_FFMPEG || DEFAULT_TEST_FFMPEG,
      close,
      diagnostics: () => publishers.map((publisher) => publisher.diagnostics),
      async interrupt(index) {
        await publishers[index].stop()
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}
