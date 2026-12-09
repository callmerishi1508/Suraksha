export class ApiError extends Error {
  constructor(message, status = 0, code = 'UNAVAILABLE') {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

// Session secrets live only in the HttpOnly cookie. The CSRF token stays in memory.
export async function request(path, { method = 'GET', body, csrfToken, signal } = {}) {
  let response
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ApiError(
      'The local service is unavailable. Check that the API is running and try again.',
    )
  }
  let data
  try {
    data = response.status === 204 ? null : await response.json()
  } catch {
    throw new ApiError(
      'The local service returned an unreadable response. Please retry.',
      response.status,
    )
  }
  if (!response.ok) {
    if (response.status === 401 && path !== '/login')
      window.dispatchEvent(new Event('suraksha:session-expired'))
    throw new ApiError(
      data?.error?.message || 'The request could not be completed.',
      response.status,
      data?.error?.code,
    )
  }
  return data
}

export async function upload(
  path,
  { method = 'POST', body, headers = {}, csrfToken, signal } = {},
) {
  let response
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        ...headers,
      },
      body,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ApiError('The local service is unavailable. The sampled capture was not completed.')
  }
  let data
  try {
    data = response.status === 204 ? null : await response.json()
  } catch {
    throw new ApiError(
      'The local service returned an unreadable capture response.',
      response.status,
    )
  }
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new Event('suraksha:session-expired'))
    throw new ApiError(
      data?.error?.message || 'The sampled capture request could not be completed.',
      response.status,
      data?.error?.code,
    )
  }
  return data
}

export function formatTime(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Unavailable'
    : new Intl.DateTimeFormat('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'medium',
        timeZone: 'Asia/Kolkata',
      }).format(date)
}
