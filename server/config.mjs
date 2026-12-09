import { fileURLToPath } from 'node:url'

export const DEFAULT_DATABASE_PATH = fileURLToPath(
  new URL('./data/suraksha.sqlite', import.meta.url),
)
export const DEFAULT_ALLOWED_ORIGINS = Object.freeze([
  'http://127.0.0.1:5173',
  'http://localhost:5173',
  'http://127.0.0.1:4173',
  'http://localhost:4173',
  'http://127.0.0.1:3001',
  'http://localhost:3001',
])
export const SESSION_COOKIE = 'suraksha_session'
export const BODY_LIMIT = 16 * 1024
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000
