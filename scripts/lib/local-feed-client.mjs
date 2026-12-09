import { request as httpRequest } from 'node:http'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const BODY_LIMIT = 16 * 1024

// Local adapter helper, not a browser client. Cannot redirect or target another host.
export function publishLocalReport({ integrationId, token, report, port = 3001 }) {
  if (!UUID.test(integrationId) || !Number.isInteger(port) || port < 1 || port > 65535)
    return Promise.reject(new Error('A valid feed ID and loopback port are required.'))
  if (typeof token !== 'string' || !/^suraksha_feed_[A-Za-z0-9_-]{20,200}$/.test(token))
    return Promise.reject(
      new Error('A valid feed credential is required through protected secret injection.'),
    )
  let body
  try {
    body = Buffer.from(JSON.stringify(report))
  } catch {
    return Promise.reject(new Error('A JSON report is required.'))
  }
  if (body.length > BODY_LIMIT)
    return Promise.reject(new Error('The report exceeds the 16 KiB admission limit.'))
  return new Promise((resolve, reject) => {
    let settled = false
    const fail = (error) => {
      if (!settled) {
        settled = true
        reject(error)
      }
    }
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: `/api/integrations/${integrationId}/reports`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
          Authorization: `Bearer ${token}`,
        },
      },
      (response) => {
        let size = 0
        const chunks = []
        response.on('data', (chunk) => {
          size += chunk.length
          if (size > BODY_LIMIT) {
            fail(
              new Error(
                'The local service returned an oversized response. Check committed reports before retrying.',
              ),
            )
            request.destroy()
          } else chunks.push(chunk)
        })
        response.on('error', () =>
          fail(
            new Error(
              'The local response was interrupted. Check committed reports before retrying.',
            ),
          ),
        )
        response.on('end', () => {
          if (settled) return
          if (![200, 201].includes(response.statusCode)) {
            fail(
              new Error(
                `Local report intake rejected the request (HTTP ${response.statusCode}). Check authorization, the report contract and admission limits.`,
              ),
            )
            return
          }
          try {
            const result = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            if (!result.report?.id) throw new Error('invalid response')
            settled = true
            resolve({ report: result.report, duplicate: response.statusCode === 200 })
          } catch {
            fail(
              new Error(
                'The service response could not be verified. Check committed reports before retrying.',
              ),
            )
          }
        })
      },
    )
    // Absolute bound, not just an idle socket timeout. Do not automatically retry.
    const timer = setTimeout(() => {
      fail(new Error('Local intake timed out. Check committed reports before retrying.'))
      request.destroy()
    }, 15000)
    request.on('close', () => clearTimeout(timer))
    request.on('error', () =>
      fail(new Error('Local intake is unavailable. Check the service before retrying.')),
    )
    request.end(body)
  })
}
