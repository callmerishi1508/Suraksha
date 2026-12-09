import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:https'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertSafeDirectory } from '../server/installation-lock.mjs'

export const MEDIA_RUNTIME = Object.freeze({
  url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n9.0-latest-win64-lgpl-shared-9.0.zip',
  sha256: 'f566059a0885fff842091f185e27c6f49a284bcc15d3607bc2bf0a88d58f05c1',
  folder: 'ffmpeg-n9.0-latest-win64-lgpl-shared-9.0',
  release: 'BtbN LGPL/shared Windows x64 build, 2026-10-03',
})
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const TARGET = join(ROOT, '.local', 'media-tools', 'ffmpeg')
function run(exe, args) {
  return new Promise((resolveResult, reject) => {
    const process = spawn(exe, args, {
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let text = '',
      size = 0
    const collect = (chunk) => {
      size += chunk.length
      if (size > 65536) {
        process.kill()
        reject(new Error('Runtime inspection exceeded its output bound.'))
      } else text += chunk.toString()
    }
    process.stdout.on('data', collect)
    process.stderr.on('data', collect)
    const timer = setTimeout(() => {
      process.kill()
      reject(new Error('Runtime inspection timed out.'))
    }, 30000)
    process.once('error', () => {
      clearTimeout(timer)
      reject(new Error('Runtime tool could not be executed.'))
    })
    process.once('close', (code) => {
      clearTimeout(timer)
      code === 0 ? resolveResult(text) : reject(new Error('Runtime tool execution failed.'))
    })
  })
}
async function download(url, file, redirects = 0) {
  if (redirects > 5) throw new Error('Too many runtime download redirects.')
  const parsed = new URL(url)
  if (
    parsed.protocol !== 'https:' ||
    ![
      'github.com',
      'release-assets.githubusercontent.com',
      'objects.githubusercontent.com',
    ].includes(parsed.hostname)
  )
    throw new Error('Unapproved runtime download host.')
  const response = await new Promise((resolveResponse, reject) => {
    const req = request(
      parsed,
      { headers: { 'User-Agent': 'Suraksha-local-runtime-installer' } },
      resolveResponse,
    )
    req.setTimeout(30000, () => req.destroy(new Error('Runtime download timed out.')))
    req.once('error', reject)
    req.end()
  })
  if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
    const next = response.headers.location
    response.resume()
    if (!next) throw new Error('Runtime download redirect was invalid.')
    return download(new URL(next, url).href, file, redirects + 1)
  }
  if (response.statusCode !== 200) {
    response.resume()
    throw new Error('Runtime download unavailable; no runtime was installed.')
  }
  let bytes = 0
  const hash = createHash('sha256')
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length
      if (bytes > 100 * 1024 * 1024)
        return callback(new Error('Runtime archive exceeds its bound.'))
      hash.update(chunk)
      callback(null, chunk)
    },
  })
  await pipeline(response, meter, createWriteStream(file, { flags: 'wx', mode: 0o600 }))
  if (hash.digest('hex') !== MEDIA_RUNTIME.sha256)
    throw new Error(
      'Runtime checksum differs from the pinned build. Nothing installed; review a new release explicitly.',
    )
}
export async function installMediaRuntime() {
  if (process.platform !== 'win32')
    throw new Error('Use Windows Node for this Windows runtime installer.')
  const marker = join(TARGET, '.suraksha-media-runtime.json')
  try {
    const value = JSON.parse(await readFile(marker, 'utf8'))
    if (value.archiveSha256 === MEDIA_RUNTIME.sha256) {
      await access(join(TARGET, MEDIA_RUNTIME.folder, 'bin', 'ffmpeg.exe'))
      return join(TARGET, MEDIA_RUNTIME.folder, 'bin', 'ffmpeg.exe')
    }
    throw new Error('Existing runtime differs; do not overwrite it automatically.')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  // Never replace a pre-existing directory, even if its marker is missing.
  try {
    await access(TARGET)
    throw new Error('Runtime directory already exists without a verified marker.')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  await assertSafeDirectory(dirname(TARGET), { allowMissing: true })
  await mkdir(dirname(TARGET), { recursive: true })
  await assertSafeDirectory(dirname(TARGET))
  const stage = await mkdtemp(join(dirname(TARGET), '.runtime-download-'))
  const zip = join(stage, 'runtime.zip')
  try {
    await download(MEDIA_RUNTIME.url, zip)
    const extracted = join(stage, 'extracted')
    await mkdir(extracted)
    const quote = (value) => "'" + value.replaceAll("'", "''") + "'"
    await run('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory(${quote(zip)}, ${quote(extracted)})`,
    ])
    const executable = join(extracted, MEDIA_RUNTIME.folder, 'bin', 'ffmpeg.exe')
    const version = await run(executable, ['-version'])
    if (
      !version.startsWith('ffmpeg version') ||
      version.includes('--enable-gpl') ||
      version.includes('--enable-nonfree')
    )
      throw new Error('Runtime is not the expected non-GPL/nonfree-disabled build.')
    await writeFile(
      join(extracted, '.suraksha-media-runtime.json'),
      JSON.stringify(
        {
          format: 1,
          archiveSha256: MEDIA_RUNTIME.sha256,
          release: MEDIA_RUNTIME.release,
          version,
          localOnly: true,
        },
        null,
        2,
      ),
      { flag: 'wx' },
    )
    await writeFile(
      join(extracted, 'SURAKSHA_RUNTIME_NOTICE.txt'),
      'External local FFmpeg runtime, not bundled into SURAKSHA. Review its included LGPL and dependency notices and corresponding-source/commercial patent obligations before redistribution. SHA-256 verifies this pinned archive, not a signed software certification. No system PATH/global settings were changed.\n',
      { flag: 'wx' },
    )
    const { rename } = await import('node:fs/promises')
    await rename(extracted, TARGET)
    return join(TARGET, MEDIA_RUNTIME.folder, 'bin', 'ffmpeg.exe')
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.slice(2).some((arg) => !['--help', '-h'].includes(arg))) {
    process.stderr.write('Use --help or run without arguments.\n')
    process.exitCode = 1
  } else if (process.argv.length > 2)
    process.stdout.write(
      'Usage: node scripts/install-media-runtime.mjs\nWindows-only, downloads one SHA-256-pinned LGPL/shared FFmpeg build into .local/media-tools. No global install, camera access, service restart or application redistribution.\n',
    )
  else
    installMediaRuntime()
      .then((path) =>
        process.stdout.write(
          `Local media runtime ready: ${path}\nSelect this ffmpeg.exe in the desktop runtime settings or set SURAKSHA_FFMPEG_PATH for the API.\n`,
        ),
      )
      .catch(() => {
        process.stderr.write(
          'Media runtime installation failed. Check network, checksum, directory ownership and permissions. No unverified runtime was installed.\n',
        )
        process.exitCode = 1
      })
}
