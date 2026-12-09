import { verifyRelease } from './lib/release-verification.mjs'

const args = process.argv.slice(2)
if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
  process.stdout.write(
    'Usage: npm run verify:release -- --directory "C:\\path\\Suraksha-win32-x64" [--manifest-sha256 <separately trusted SHA-256>]\nRead-only and offline; verifies complete inventory, file sizes and hashes. Checksums do not authenticate the publisher.\n',
  )
} else {
  try {
    if (
      ![2, 4].includes(args.length) ||
      args[0] !== '--directory' ||
      !args[1] ||
      (args.length === 4 && args[2] !== '--manifest-sha256')
    )
      throw new Error('Use --help for the documented arguments.')
    const result = await verifyRelease(args[1], { expectedManifestSha256: args[3] })
    process.stdout.write(JSON.stringify(result, null, 2) + '\n')
  } catch (error) {
    process.stderr.write(error.message + '\n')
    process.exitCode = 1
  }
}
