import { pathToFileURL } from 'node:url'
import { publishLocalReport } from './lib/local-feed-client.mjs'

const LIMIT = 16 * 1024
const HELP =
  'Usage: npm run feed:publish -- --integration <feed-id> [--port <loopback-port>]\nReads one JSON report from standard input. Inject SURAKSHA_FEED_TOKEN through protected secret handling, never a command-line token.\nLocal adapter helper only; no remote host, redirects, automatic retries, identity matching or external dispatch.\n'
export function parseFeedArguments(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) return { help: true }
  const result = { port: 3001 }
  const seen = new Set()
  for (let i = 0; i < args.length; i++) {
    const flag = args[i],
      value = args[++i]
    if (
      !['--integration', '--port'].includes(flag) ||
      seen.has(flag) ||
      !value ||
      value.startsWith('--')
    )
      throw new Error('Invalid arguments. Use --help.')
    seen.add(flag)
    if (flag === '--integration') result.integrationId = value
    else if (!/^\d{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535)
      throw new Error('Invalid loopback port.')
    else result.port = Number(value)
  }
  if (!result.integrationId) throw new Error('A feed ID is required. Use --help.')
  return result
}
export async function runPublisher({
  args = process.argv.slice(2),
  env = process.env,
  input = process.stdin,
  output = process.stdout,
} = {}) {
  const options = parseFeedArguments(args)
  if (options.help) {
    output.write(HELP)
    return
  }
  if (!env.SURAKSHA_FEED_TOKEN)
    throw new Error(
      'Supply SURAKSHA_FEED_TOKEN through protected secret injection. No default credential exists.',
    )
  let size = 0
  const chunks = []
  for await (const chunk of input) {
    const bytes = Buffer.from(chunk)
    size += bytes.length
    if (size > LIMIT) throw new Error('Input exceeds 16 KiB; no report was sent.')
    chunks.push(bytes)
  }
  let report
  try {
    report = JSON.parse(
      Buffer.concat(chunks)
        .toString('utf8')
        .replace(/^\uFEFF/, ''),
    )
  } catch {
    throw new Error('Standard input must contain one valid JSON report; no report was sent.')
  }
  const result = await publishLocalReport({ ...options, token: env.SURAKSHA_FEED_TOKEN, report })
  output.write(
    result.duplicate
      ? 'Report already accepted; no new report created. Review it in Command.\n'
      : 'External report accepted. Review its unverified provenance in Command. No external response was dispatched.\n',
  )
  return result
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runPublisher().catch((error) => {
    // All thrown messages come from fixed local strings. Never echo tokens or payloads.
    const message =
      /^(Invalid arguments|Invalid loopback port|A feed ID|Supply SURAKSHA_FEED_TOKEN|Input exceeds|Standard input|A valid feed|A JSON report|The report exceeds|Local report intake rejected|Local intake|The local service returned|The local response|The service response)/.test(
        error.message,
      )
        ? error.message
        : 'Report could not be published. Check the local service and contract; no private payload is printed.'
    process.stderr.write(`${message}\n`)
    process.exitCode = 1
  })
}
