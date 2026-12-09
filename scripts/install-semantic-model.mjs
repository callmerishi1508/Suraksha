import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import {
  DEFAULT_SEMANTIC_MODEL_PATH,
  YOLOX_MODEL_BYTES,
  YOLOX_MODEL_SHA256,
} from '../server/semantic-detector.mjs'

const MODEL_URL =
  'https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/object_detection_yolox/object_detection_yolox_2022nov.onnx'
const destination = resolve(process.env.SURAKSA_SEMANTIC_MODEL_PATH || DEFAULT_SEMANTIC_MODEL_PATH)

async function verified(path) {
  try {
    const details = await stat(path)
    if (!details.isFile() || details.size !== YOLOX_MODEL_BYTES) return false
    const digest = createHash('sha256')
      .update(await readFile(path))
      .digest('hex')
    return digest === YOLOX_MODEL_SHA256
  } catch {
    return false
  }
}

if (await verified(destination)) {
  process.stdout.write(`Verified semantic model already installed at ${destination}\n`)
  process.exit(0)
}

const response = await fetch(MODEL_URL)
if (!response.ok) throw new Error(`Semantic model download failed with HTTP ${response.status}.`)
const bytes = Buffer.from(await response.arrayBuffer())
const digest = createHash('sha256').update(bytes).digest('hex')
if (bytes.length !== YOLOX_MODEL_BYTES || digest !== YOLOX_MODEL_SHA256)
  throw new Error(
    `Semantic model verification failed: ${bytes.length} bytes / ${digest}; expected ${YOLOX_MODEL_BYTES} bytes / ${YOLOX_MODEL_SHA256}.`,
  )
await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
const temporary = `${destination}.${randomUUID()}.download`
await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
try {
  await rename(temporary, destination)
} catch (error) {
  await rm(temporary, { force: true }).catch(() => {})
  throw error
}
process.stdout.write(`Installed verified semantic model at ${destination}\n`)
