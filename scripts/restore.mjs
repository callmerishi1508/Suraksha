import {
  restoreInstallation,
  parseMaintenanceArguments,
  maintenanceErrorMessage,
  MAINTENANCE_CAVEATS,
} from '../server/maintenance.mjs'

try {
  const args = parseMaintenanceArguments(process.argv.slice(2), 'restore')
  if (args.help) {
    process.stdout.write(
      'Usage: node scripts/restore.mjs --backup <backup-directory> --output <new-installation-directory>\nWindows Node.js 24; existing destination parent required. Never overwrites an existing directory.\nCreates suraksha.sqlite, sampled-frames and database-linked live-recordings when present. All sessions are invalidated and restored event-feed credentials are revoked; expiry is preserved.\nOpen captures await startup interruption recovery. Original manifest is not a checksum of the changed restored database.\n' +
        MAINTENANCE_CAVEATS +
        '\n',
    )
  } else {
    const result = await restoreInstallation({
      backupDirectory: args['--backup'],
      output: args['--output'],
    })
    process.stdout.write(
      `Offline restore verified and published: ${result.frames} frames; all sessions invalidated; ${result.integrationsRevoked} restored feed credentials revoked; ${result.auditEvents} workspace restore audit events.\nDatabase: <output>/suraksha.sqlite; media: <output>/sampled-frames and database-linked live-recordings when present. Set SURAKSHA_DATABASE_PATH to the restored database before starting the API.\nCapture expiry is unchanged; already-due retention runs at startup. Open captures await startup interruption recovery.\nThe restored database differs intentionally from the backup checksum.\n${MAINTENANCE_CAVEATS}\n`,
    )
  }
} catch (error) {
  process.stderr.write(`Restore failed: ${maintenanceErrorMessage(error)}\n`)
  process.exitCode = 1
}
