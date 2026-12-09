import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto'
import { promisify } from 'node:util'

const derive = promisify(scrypt)
const SCRYPT_OPTIONS = Object.freeze({ N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
const DUMMY_SALT = '00000000000000000000000000000000'

export function validatePassword(password) {
  if (
    typeof password !== 'string' ||
    [...password].length < 12 ||
    Buffer.byteLength(password) > 1024
  ) {
    throw new Error('Password must contain at least 12 characters and at most 1024 bytes.')
  }
}

export function normalizeEmail(email) {
  if (typeof email !== 'string') throw new Error('A valid administrator email is required.')
  const normalized = email.trim().toLowerCase()
  if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(normalized)) {
    throw new Error('A valid administrator email is required.')
  }
  return normalized
}

export async function hashPassword(password) {
  validatePassword(password)
  const salt = randomBytes(16).toString('hex')
  const hash = await derive(password, salt, 64, SCRYPT_OPTIONS)
  return { salt, hash: hash.toString('hex') }
}

export async function verifyPassword(password, user) {
  // Missing accounts still perform the same expensive derivation.
  const actual = await derive(password, user?.password_salt ?? DUMMY_SALT, 64, SCRYPT_OPTIONS)
  const expected = user ? Buffer.from(user.password_hash, 'hex') : Buffer.alloc(64)
  return expected.length === actual.length && timingSafeEqual(actual, expected) && Boolean(user)
}

export function randomToken() {
  return randomBytes(32).toString('base64url')
}

export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

export function equalToken(actual, expected) {
  if (typeof actual !== 'string' || actual.length !== expected.length) return false
  const left = Buffer.from(actual)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}
