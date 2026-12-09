import { bootstrap, setupRequired } from '../server/database.mjs'
import { normalizeEmail, validatePassword } from '../server/credentials.mjs'

const FIELDS = ['organization', 'name', 'email', 'password', 'confirmPassword']
export function validateSetupFields(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== FIELDS.length ||
    Object.keys(value).some((key) => !FIELDS.includes(key))
  )
    throw new Error('Invalid setup fields.')
  for (const key of ['organization', 'name']) {
    if (
      typeof value[key] !== 'string' ||
      [...value[key].trim()].length < 2 ||
      [...value[key].trim()].length > 100 ||
      /[\p{Cc}\p{Cs}]/u.test(value[key])
    )
      throw new Error('Invalid setup fields.')
  }
  normalizeEmail(value.email)
  validatePassword(value.password)
  if (value.confirmPassword !== value.password) throw new Error('Invalid setup fields.')
  return {
    organization: value.organization.trim(),
    name: value.name.trim(),
    email: normalizeEmail(value.email),
    password: value.password,
  }
}
export function createSetupBridge(database) {
  let pending = false
  return async (value) => {
    if (pending || !setupRequired(database))
      return {
        ok: false,
        code: 'SETUP_UNAVAILABLE',
        message: 'Setup is already complete or in progress. Sign in instead.',
      }
    let fields
    try {
      fields = validateSetupFields(value)
    } catch {
      return {
        ok: false,
        code: 'INVALID_SETUP',
        message:
          'Check all fields: names must contain 2–100 characters, email must be valid, and matching passwords need at least 12 characters (maximum 1024 bytes).',
      }
    }
    pending = true
    try {
      // bootstrap also rechecks inside its transaction after password derivation.
      await bootstrap(database, fields)
      return { ok: true }
    } catch {
      return {
        ok: false,
        code: 'SETUP_FAILED',
        message:
          'Unable to complete local setup. No password or account was reset. Check installation status and try again.',
      }
    } finally {
      pending = false
      fields = null
    }
  }
}
