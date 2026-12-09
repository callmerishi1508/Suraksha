import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = resolve(root, '.local/evaluation/media/walking-in-sands-frames')
const target = resolve(root, '.local/evaluation/media/walking-in-sands-api-frames')
await mkdir(target, { recursive: true })
const manifest = JSON.parse(await readFile(resolve(source, 'manifest.json'), 'utf8'))
manifest.derivedFrom = relative(root, source)
manifest.transform = {
  id: 'nearest-neighbor-rgba-640x360-v1',
  generator: 'scripts/prepare-real-api-frames.mjs',
  decoder: 'pngjs',
  inputManifest: relative(root, resolve(source, 'manifest.json')),
  annotations: 'evaluation/datasets/commons-real-video-sequence-v1.json',
}
manifest.width = 640
manifest.height = 360
for (const frame of manifest.frames) {
  const inputBytes = await readFile(resolve(root, frame.path))
  const sourceSha256 = createHash('sha256').update(inputBytes).digest('hex')
  if (sourceSha256 !== frame.sha256) throw new Error(`Source frame hash mismatch: ${frame.id}`)
  frame.originalFrame = {
    path: frame.path,
    sha256: sourceSha256,
    width: frame.width,
    height: frame.height,
  }
  const input = PNG.sync.read(inputBytes)
  const output = new PNG({ width: 640, height: 360 })
  for (let y = 0; y < output.height; y++) {
    const sourceY = Math.min(input.height - 1, Math.floor((y * input.height) / output.height))
    for (let x = 0; x < output.width; x++) {
      const sourceX = Math.min(input.width - 1, Math.floor((x * input.width) / output.width))
      const sourceOffset = (sourceY * input.width + sourceX) * 4
      const outputOffset = (y * output.width + x) * 4
      output.data[outputOffset] = input.data[sourceOffset]
      output.data[outputOffset + 1] = input.data[sourceOffset + 1]
      output.data[outputOffset + 2] = input.data[sourceOffset + 2]
      output.data[outputOffset + 3] = input.data[sourceOffset + 3]
    }
  }
  const outputPath = resolve(target, basename(frame.path))
  await writeFile(outputPath, PNG.sync.write(output, { deflateLevel: 9 }))
  frame.path = relative(root, outputPath)
  frame.sha256 = createHash('sha256')
    .update(await readFile(outputPath))
    .digest('hex')
  frame.width = output.width
  frame.height = output.height
}
manifest.annotations = 'evaluation/datasets/commons-real-video-sequence-v1.json'
manifest.mediaPath = relative(root, resolve(root, '.local/evaluation/media/walking-in-sands.webm'))
await writeFile(resolve(target, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
process.stdout.write(`Wrote ${target}\n`)
