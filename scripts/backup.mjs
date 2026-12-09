import {
  backupInstallation,
  parseMaintenanceArguments,
  maintenanceErrorMessage,
  MAINTENANCE_CAVEATS,
} from '../server/maintenance.mjs'
import { DEFAULT_DATABASE_PATH } from '../server/config.mjs'
import { SCHEMA_VERSION } from '../server/database.mjs'

try {
  const args = parseMaintenanceArguments(process.argv.slice(2), 'backup')
  if (args.help) {
    process.stdout.write(
      `Usage: node scripts/backup.mjs [--database <file>] --output <new-directory> --confirm-service-stopped\nStop the API and all other writers first. Windows Node.js 24; existing destination parent required.\nDatabase defaults to SURAKSHA_DATABASE_PATH or local configuration. Only exact schema v${SCHEMA_VERSION}, known retained PNGs and database-linked live-recordings are supported; older bundles are not automatically migrated.\n` +
        MAINTENANCE_CAVEATS +
        '\n',
    )
  } else {
    const result = await backupInstallation({
      databasePath:
        args['--database'] || process.env.SURAKSHA_DATABASE_PATH || DEFAULT_DATABASE_PATH,
      output: args['--output'],
      confirmServiceStopped: args['--confirm-service-stopped'] === true,
    })
    process.stdout.write(
      `Offline backup verified and published: ${result.files} files, ${result.frames} frames.\n${MAINTENANCE_CAVEATS}\n`,
    )
  }
} catch (error) {
  process.stderr.write(`Backup failed: ${maintenanceErrorMessage(error)}\n`)
  process.exitCode = 1
}
