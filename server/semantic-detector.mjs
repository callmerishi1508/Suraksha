import { stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import * as ort from 'onnxruntime-node'
import {
  makeBoundingBox,
  makeDetection,
  makeUncertainty,
  normalizeModelDescriptor,
} from './intelligence-contracts.mjs'

export const SEMANTIC_DETECTOR_VERSION = 'semantic-yolox-s-opencv-zoo-v1'
export const YOLOX_MODEL_SHA256 = 'c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063'
export const YOLOX_MODEL_BYTES = 35858002
export const DEFAULT_SEMANTIC_MODEL_PATH = resolve(
  fileURLToPath(
    new URL('../.local/models/opencv-yolox/object_detection_yolox_2022nov.onnx', import.meta.url),
  ),
)

const COCO_CLASSES = Object.freeze([
  'person',
  'bicycle',
  'car',
  'motorcycle',
  'airplane',
  'bus',
  'train',
  'truck',
  'boat',
  'traffic light',
  'fire hydrant',
  'stop sign',
  'parking meter',
  'bench',
  'bird',
  'cat',
  'dog',
  'horse',
  'sheep',
  'cow',
  'elephant',
  'bear',
  'zebra',
  'giraffe',
  'backpack',
  'umbrella',
  'handbag',
  'tie',
  'suitcase',
  'frisbee',
  'skis',
  'snowboard',
  'sports ball',
  'kite',
  'baseball bat',
  'baseball glove',
  'skateboard',
  'surfboard',
  'tennis racket',
  'bottle',
  'wine glass',
  'cup',
  'fork',
  'knife',
  'spoon',
  'bowl',
  'banana',
  'apple',
  'sandwich',
  'orange',
  'broccoli',
  'carrot',
  'hot dog',
  'pizza',
  'donut',
  'cake',
  'chair',
  'couch',
  'potted plant',
  'bed',
  'dining table',
  'toilet',
  'tv',
  'laptop',
  'mouse',
  'remote',
  'keyboard',
  'cell phone',
  'microwave',
  'oven',
  'toaster',
  'sink',
  'refrigerator',
  'book',
  'clock',
  'vase',
  'scissors',
  'teddy bear',
  'hair drier',
  'toothbrush',
])

const CANONICAL_CLASSES = Object.freeze({
  person: 'person',
  car: 'vehicle',
  motorcycle: 'vehicle',
  bus: 'vehicle',
  train: 'vehicle',
  truck: 'vehicle',
  backpack: 'backpack',
  bottle: 'bottle',
  laptop: 'laptop',
  'cell phone': 'phone',
  book: 'book',
})
const SUPPORTED_RAW_CLASSES = new Set(Object.keys(CANONICAL_CLASSES))
const MODEL_DESCRIPTOR_BASE = {
  providerId: 'opencv-zoo',
  modelId: 'yolox-s-coco',
  version: '2022nov',
  artifactSha256: YOLOX_MODEL_SHA256,
  status: 'registered',
  runtime: 'cpu',
  capabilities: ['detection', 'supported_classes', 'cpu_inference'],
  input: { media: 'png-frame', colorSpace: 'rgb', minimumWidth: 32, minimumHeight: 32 },
  outputSchemaVersion: 'v1',
  license: {
    name: 'Apache-2.0',
    source:
      'https://raw.githubusercontent.com/opencv/opencv_zoo/main/models/object_detection_yolox/LICENSE',
    reviewStatus: 'cleared',
    evidenceRef: 'docs/MODEL_PROVENANCE.md',
  },
  failureModes: [
    'COCO-trained detector has not been site-calibrated.',
    'Small-object and occlusion performance is unmeasured for the local site.',
    'No identity, intent, threat or criminality classification is available.',
  ],
}

export const SEMANTIC_MODEL = normalizeModelDescriptor(MODEL_DESCRIPTOR_BASE)
export const SUPPORTED_SEMANTIC_CLASSES = Object.freeze([
  ...new Set(Object.values(CANONICAL_CLASSES)),
])
const verificationCache = new Map()

const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value))
const iou = (first, second) => {
  const left = Math.max(first.x, second.x)
  const top = Math.max(first.y, second.y)
  const right = Math.min(first.x + first.width, second.x + second.width)
  const bottom = Math.min(first.y + first.height, second.y + second.height)
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top)
  const union = first.width * first.height + second.width * second.height - intersection
  return union ? intersection / union : 0
}

function letterbox(data, width, height) {
  const ratio = Math.min(640 / height, 640 / width)
  const resizedWidth = Math.max(1, Math.round(width * ratio))
  const resizedHeight = Math.max(1, Math.round(height * ratio))
  const tensor = new Float32Array(1 * 3 * 640 * 640)
  tensor.fill(114)
  for (let y = 0; y < resizedHeight; y++) {
    const sourceY = Math.min(height - 1, Math.floor(y / ratio))
    for (let x = 0; x < resizedWidth; x++) {
      const sourceX = Math.min(width - 1, Math.floor(x / ratio))
      const source = (sourceY * width + sourceX) * 4
      const offset = y * 640 + x
      tensor[offset] = data[source]
      tensor[640 * 640 + offset] = data[source + 1]
      tensor[2 * 640 * 640 + offset] = data[source + 2]
    }
  }
  return { tensor, ratio }
}

function nms(candidates, threshold) {
  const kept = []
  const byClass = new Map()
  for (const candidate of candidates) {
    if (!byClass.has(candidate.category)) byClass.set(candidate.category, [])
    byClass.get(candidate.category).push(candidate)
  }
  for (const group of byClass.values()) {
    group.sort((a, b) => b.score - a.score)
    while (group.length) {
      const candidate = group.shift()
      kept.push(candidate)
      for (let index = group.length - 1; index >= 0; index--)
        if (iou(candidate.bbox, group[index].bbox) > threshold) group.splice(index, 1)
    }
  }
  return kept.sort((a, b) => b.score - a.score)
}

export function decodeSemanticOutput(
  output,
  width,
  height,
  ratio,
  confidenceThreshold,
  nmsThreshold,
) {
  const data = output.data
  const candidates = []
  const grids = []
  for (const stride of [8, 16, 32]) {
    const size = 640 / stride
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) grids.push({ x, y, stride })
  }
  for (let index = 0; index < 8400; index++) {
    const offset = index * 85
    const grid = grids[index]
    const centerX = (data[offset] + grid.x) * grid.stride
    const centerY = (data[offset + 1] + grid.y) * grid.stride
    const boxWidth = Math.exp(data[offset + 2]) * grid.stride
    const boxHeight = Math.exp(data[offset + 3]) * grid.stride
    let classIndex = -1
    let score = 0
    for (let classOffset = 0; classOffset < 80; classOffset++) {
      const rawClass = COCO_CLASSES[classOffset]
      if (!SUPPORTED_RAW_CLASSES.has(rawClass)) continue
      const candidateScore = data[offset + 4] * data[offset + 5 + classOffset]
      if (candidateScore > score) {
        score = candidateScore
        classIndex = classOffset
      }
    }
    if (classIndex < 0 || score < confidenceThreshold) continue
    const x = clamp((centerX - boxWidth / 2) / ratio, 0, width)
    const y = clamp((centerY - boxHeight / 2) / ratio, 0, height)
    const right = clamp((centerX + boxWidth / 2) / ratio, 0, width)
    const bottom = clamp((centerY + boxHeight / 2) / ratio, 0, height)
    const bbox = makeBoundingBox({
      x: width ? x / width : 0,
      y: height ? y / height : 0,
      width: width ? Math.max(0, right - x) / width : 0,
      height: height ? Math.max(0, bottom - y) / height : 0,
    })
    candidates.push({
      category: CANONICAL_CLASSES[COCO_CLASSES[classIndex]],
      sourceCategory: COCO_CLASSES[classIndex],
      score,
      bbox,
    })
  }
  return nms(candidates, nmsThreshold)
}

export async function semanticModelReadiness(modelPath) {
  if (!modelPath)
    return {
      status: 'not_configured',
      provider: SEMANTIC_MODEL.providerId,
      model: null,
      artifact: { path: null, bytes: null, sha256: YOLOX_MODEL_SHA256, verified: false },
      limitations: ['No semantic model path is configured for this application process.'],
    }
  try {
    const details = await stat(modelPath)
    const cacheKey = `${details.size}:${details.mtimeMs}`
    let digest = verificationCache.get(modelPath)
    if (details.isFile() && details.size === YOLOX_MODEL_BYTES && digest?.key !== cacheKey) {
      const bytes = await readFile(modelPath)
      digest = {
        key: cacheKey,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      }
      verificationCache.set(modelPath, digest)
    }
    const available =
      details.isFile() &&
      details.size === YOLOX_MODEL_BYTES &&
      digest?.sha256 === YOLOX_MODEL_SHA256
    return {
      status: available ? 'available' : 'unavailable',
      provider: SEMANTIC_MODEL.providerId,
      model: available ? SEMANTIC_MODEL : null,
      artifact: {
        path: modelPath,
        bytes: details.size,
        sha256: digest?.sha256 ?? YOLOX_MODEL_SHA256,
        verified: available,
      },
      limitations: available
        ? [...SEMANTIC_MODEL.failureModes]
        : ['Verified model artifact is not installed.'],
    }
  } catch {
    return {
      status: 'unavailable',
      provider: SEMANTIC_MODEL.providerId,
      model: null,
      artifact: { path: modelPath, bytes: null, sha256: YOLOX_MODEL_SHA256, verified: false },
      limitations: ['Verified model artifact is not installed.'],
    }
  }
}

export class SemanticDetector {
  constructor({
    modelPath = DEFAULT_SEMANTIC_MODEL_PATH,
    confidenceThreshold = 0.35,
    nmsThreshold = 0.5,
    runtime = ort,
    readiness = semanticModelReadiness,
  } = {}) {
    this.modelPath = modelPath
    this.confidenceThreshold = confidenceThreshold
    this.nmsThreshold = nmsThreshold
    this.session = null
    this.runtime = 'cpu'
    this.providerAttempt = 'cpu'
    this.model = SEMANTIC_MODEL
    this.availableProviders = []
    this.fallbackReason = null
    this.runtimeModule = runtime
    this.readiness = readiness
  }

  async init() {
    const readiness = await this.readiness(this.modelPath)
    if (readiness.status !== 'available') {
      const error = new Error('A verified semantic model artifact is unavailable.')
      error.code = 'SEMANTIC_MODEL_UNAVAILABLE'
      throw error
    }
    const supported = await this.runtimeModule.listSupportedBackends()
    this.availableProviders = supported.map((backend) => ({ ...backend }))
    const hasCuda = supported.some((backend) => backend.name === 'cuda' && backend.bundled)
    if (hasCuda) {
      this.providerAttempt = 'cuda'
      try {
        this.session = await this.runtimeModule.InferenceSession.create(this.modelPath, {
          executionProviders: ['cuda', 'cpu'],
        })
        this.runtime = 'gpu'
      } catch {
        this.session = null
      }
    }
    if (!this.session) {
      if (!hasCuda) this.fallbackReason = 'cuda_unavailable_or_not_bundled'
      else this.fallbackReason = 'cuda_session_initialization_failed'
      this.providerAttempt = 'cpu'
      try {
        this.session = await this.runtimeModule.InferenceSession.create(this.modelPath, {
          executionProviders: ['cpu'],
        })
      } catch (cause) {
        const error = new Error('The verified semantic model could not be loaded by the provider.')
        error.code = 'SEMANTIC_MODEL_LOAD_FAILED'
        error.cause = cause
        throw error
      }
      this.runtime = 'cpu'
    }
    return this
  }

  async detect({ bytes, frameId, sourceId, receivedAt }) {
    if (!this.session) await this.init()
    const startedAt = performance.now()
    let decoded
    try {
      decoded = PNG.sync.read(bytes)
    } catch {
      const error = new Error('Semantic detector received an invalid PNG frame.')
      error.code = 'SEMANTIC_FRAME_INVALID'
      throw error
    }
    if (!decoded.width || !decoded.height || decoded.width > 1280 || decoded.height > 1280) {
      const error = new Error('Semantic detector frame dimensions are outside the bounded range.')
      error.code = 'SEMANTIC_FRAME_DIMENSIONS'
      throw error
    }
    const prepared = letterbox(decoded.data, decoded.width, decoded.height)
    const result = await this.session.run({
      images: new ort.Tensor('float32', prepared.tensor, [1, 3, 640, 640]),
    })
    const output = result.output
    const candidates = decodeSemanticOutput(
      output,
      decoded.width,
      decoded.height,
      prepared.ratio,
      this.confidenceThreshold,
      this.nmsThreshold,
    )
    const inferenceMs = performance.now() - startedAt
    return {
      model: SEMANTIC_MODEL,
      runtime: this.runtime,
      providerAttempt: this.providerAttempt,
      providerTelemetry: {
        availableProviders: this.availableProviders,
        selectedProvider: this.runtime,
        fallbackProvider: this.runtime === 'cpu' ? 'cpu' : null,
        fallbackReason: this.fallbackReason,
      },
      width: decoded.width,
      height: decoded.height,
      inferenceMs,
      detections: candidates.map((candidate, index) =>
        makeDetection({
          id: `det-${frameId}-${index + 1}`,
          frameId,
          sourceId,
          category: candidate.category,
          bbox: candidate.bbox,
          model: SEMANTIC_MODEL,
          uncertainty: makeUncertainty({
            status: 'measured',
            confidence: candidate.score,
            reasons: [
              'Model confidence is a detector score; site-specific uncertainty remains unmeasured.',
            ],
          }),
          receivedAt,
        }),
      ),
    }
  }

  async close() {
    this.session = null
  }
}
