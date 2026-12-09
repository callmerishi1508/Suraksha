import { createHash } from 'node:crypto'
import { lstat, open, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { equalToken } from '../server/credentials.mjs'
import { appendAudit, transaction } from '../server/database.mjs'
import { assertSafeDirectory } from '../server/installation-lock.mjs'

class ExportError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}
const deny = () => {
  throw new ExportError('EXPORT_DENIED', 'Export authority ended or this request is unavailable.')
}

// Only a scoped identifier/revision and session-bound CSRF token cross IPC. Neither
// file contents nor a filesystem path can be supplied by the renderer.
export function createIncidentExport({
  analyses,
  installationPath,
  getSession,
  pickDestination,
  active,
}) {
  let pending = false
  return async (value) => {
    if (pending)
      return { ok: false, code: 'EXPORT_BUSY', message: 'An export is already in progress.' }
    let path,
      handle,
      identity,
      committed = false
    pending = true
    try {
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.keys(value).length !== 3 ||
        Object.keys(value).some(
          (key) => !['incidentId', 'expectedRevision', 'csrfToken'].includes(key),
        ) ||
        typeof value.incidentId !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(value.incidentId) ||
        !Number.isSafeInteger(value.expectedRevision) ||
        value.expectedRevision < 0 ||
        typeof value.csrfToken !== 'string' ||
        value.csrfToken.length > 100
      )
        deny()
      async function authorized(tokenHash) {
        if (!active()) deny()
        const session = await getSession()
        if (
          !active() ||
          !session ||
          !equalToken(value.csrfToken, session.csrf_token) ||
          (tokenHash && session.token_hash !== tokenHash)
        )
          deny()
        const member = analyses.member(session, true)
        const incident = analyses.incident(value.incidentId, session)
        if (incident.revision !== value.expectedRevision)
          throw new ExportError(
            'REVIEW_CONFLICT',
            'The incident review changed. Refresh before exporting.',
          )
        return { session, member, incident }
      }
      const initial = await authorized()
      const selection = await pickDestination(`suraksha-incident-${value.incidentId}.json`)
      if (!selection) return { ok: false, canceled: true }
      const current = await authorized(initial.session.token_hash)
      if (
        typeof selection !== 'string' ||
        !isAbsolute(selection) ||
        !/^[^:]+\.json$/i.test(basename(selection)) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(basename(selection))
      )
        throw new ExportError(
          'EXPORT_PATH',
          'Choose a new JSON file outside the installation directory.',
        )
      path = resolve(selection)
      const inside = relative(dirname(resolve(installationPath)), path)
      if (!inside || (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)))
        throw new ExportError(
          'EXPORT_PATH',
          'Choose a new JSON file outside the installation directory.',
        )
      await assertSafeDirectory(dirname(path))
      // Recheck after asynchronous path validation, before creating any output.
      const snapshot = await authorized(initial.session.token_hash)
      if (JSON.stringify(snapshot.incident) !== JSON.stringify(current.incident))
        throw new ExportError(
          'SNAPSHOT_CHANGED',
          'Incident metadata changed. Refresh before exporting.',
        )
      const bundle = {
        format: 'suraksha-incident-provenance-v1',
        exportedAt: new Date(analyses.now()).toISOString(),
        exportedBy: { userId: snapshot.member.user_id, name: snapshot.member.name },
        scope: 'One incident; metadata and references only',
        incident: snapshot.incident,
        limitations: [
          'No media bytes, credentials, installation paths, signature or legal certification are included.',
          'Media availability is metadata at export time; media bytes were not read or hash-checked by this export.',
          'Stored hashes detect byte changes, not camera authenticity or legal chain of custody.',
          'External copies are not retracted by later deletion, retention expiry or review changes.',
          'Inspect the original analysis for non-qualifying and suppressed comparisons; no semantic detection is claimed.',
        ],
      }
      const bytes = Buffer.from(JSON.stringify(bundle, null, 2) + '\n')
      if (bytes.length > 256 * 1024) deny()
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      handle = await open(path, 'wx', 0o600) // Never overwrite an existing file or follow a file link.
      identity = await handle.stat()
      await handle.writeFile(bytes)
      await handle.sync()
      await handle.close()
      handle = null
      const final = await authorized(initial.session.token_hash)
      if (JSON.stringify(final.incident) !== JSON.stringify(snapshot.incident))
        throw new ExportError(
          'SNAPSHOT_CHANGED',
          'Incident metadata changed. Refresh before exporting.',
        )
      transaction(analyses.database, () => {
        analyses.member(final.session, true)
        appendAudit(analyses.database, {
          workspaceId: final.session.workspace_id,
          userId: final.member.user_id,
          actor: final.member.name,
          action: 'incident.provenance_exported',
          target: value.incidentId,
          details: `Metadata-only incident export; revision ${value.expectedRevision}; ${bytes.length} bytes; SHA-256 ${sha256}. No media or certified chain of custody.`,
          occurredAt: new Date(analyses.now()).toISOString(),
        })
      })
      committed = true
      return { ok: true, filename: basename(path), bytes: bytes.length, sha256 }
    } catch (error) {
      return {
        ok: false,
        code: error instanceof ExportError ? error.code : 'EXPORT_FAILED',
        message:
          error instanceof ExportError
            ? error.message
            : 'Export did not complete. Check live authority and choose a new writable file outside the installation.',
      }
    } finally {
      await handle?.close().catch(() => {})
      if (identity && !committed) {
        try {
          await assertSafeDirectory(dirname(path))
          const info = await lstat(path)
          if (
            info.isFile() &&
            !info.isSymbolicLink() &&
            info.dev === identity.dev &&
            info.ino === identity.ino
          )
            await unlink(path)
        } catch {
          /* Failed cleanup is not reported as a successful export. */
        }
      }
      pending = false
    }
  }
}
