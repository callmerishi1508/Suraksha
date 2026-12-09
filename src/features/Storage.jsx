import React, { useEffect, useState } from 'react'
import { AlertTriangle, ArchiveRestore, HardDrive, RefreshCw } from 'lucide-react'
import { Loading, Notice, Panel } from '../components/ui.jsx'
import { formatTime, request } from '../lib/api.js'
import './storage.css'

const reasons = {
  storage_probe_unavailable:
    'The storage worker could not be checked promptly. New writes may be unavailable; do not assume captures are being saved.',
  host_disk_low:
    'The shared host volume is below the 16 MiB free-space warning threshold. Stop saving and free protected storage through your local operating procedure.',
  host_disk_unmeasured:
    'Host free space could not be measured. The workspace budget is not a substitute for actual disk capacity.',
  workspace_payload_pressure:
    'Less than one maximum-size frame remains in this workspace payload budget. Review and delete unneeded captures before continuing.',
  workspace_capture_limit:
    'The retained-capture count limit has been reached. Review captures or wait for expiry cleanup before starting another.',
  shared_payload_pressure:
    'The installation-wide payload budget is under pressure. A local administrator must review shared storage; other workspaces are not exposed here.',
  cleanup_pending:
    'Expiry or staged-file cleanup is pending or retrying. Expired media stays unavailable; retained payload remains charged until cleanup succeeds.',
}
const workerLabels = {
  reachable: 'Worker responded',
  busy: 'Probe delayed / busy',
  unavailable: 'Storage probe unavailable',
}
const volumeLabels = {
  space_available: 'Above the warning threshold',
  low_space: 'Low free space',
  unmeasured: 'Not measured',
}
const sweepLabels = {
  not_run: 'No completed sweep in this process',
  ok: 'Last sweep completed without reported cleanup errors',
  retrying: 'Cleanup needs retry or local investigation',
}

export function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return 'Unavailable'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`
}

export function Storage({ onNavigate }) {
  const [state, setState] = useState({ loading: true, data: null, error: '' })
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let pending = false
    async function load() {
      if (pending || document.visibilityState === 'hidden') return
      pending = true
      setState((current) => ({ ...current, loading: true }))
      try {
        const { storage } = await request('/storage', { signal: controller.signal })
        if (!controller.signal.aborted) setState({ loading: false, data: storage, error: '' })
      } catch (error) {
        if (!controller.signal.aborted)
          setState({
            loading: false,
            data: null,
            error:
              error.status === 404
                ? 'Storage health is unavailable in the running API. Restart the updated API before using this view.'
                : error.message,
          })
      } finally {
        pending = false
      }
    }
    void load()
    const timer = window.setInterval(load, 15000)
    const visible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    document.addEventListener('visibilitychange', visible)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [revision])
  const storage = state.data
  const used = storage ? storage.workspace.storedBytes + storage.workspace.reservedBytes : 0
  return (
    <div className="page-stack">
      <Panel
        kicker="WORKSPACE / LOCAL PAYLOAD STORAGE"
        title="Storage & recovery"
        action={
          <button
            className="button"
            disabled={state.loading}
            onClick={() => setRevision((value) => value + 1)}
          >
            <RefreshCw size={15} />
            {state.loading ? 'Checking…' : 'Refresh storage'}
          </button>
        }
      >
        {state.loading && !storage ? (
          <Loading label="Checking workspace storage…" />
        ) : state.error ? (
          <div className="panel-body">
            <Notice>{state.error}</Notice>
            <p className="storage-explainer">
              Previous values are hidden because current storage health could not be verified. No
              sample metrics are substituted.
            </p>
          </div>
        ) : (
          storage && (
            <>
              <div className="storage-overview">
                <HardDrive size={27} strokeWidth={1.4} />
                <div>
                  <div className="eyebrow">RETAINED PNG PAYLOAD</div>
                  <strong data-testid="storage-bytes">
                    {formatBytes(storage.workspace.storedBytes)}
                  </strong>
                  <span>of {formatBytes(storage.limits.workspaceBytes)} workspace budget</span>
                </div>
                <div className={`storage-status ${storage.status}`} role="status">
                  {storage.status === 'normal'
                    ? 'No reported storage pressure'
                    : storage.status === 'unavailable'
                      ? 'Storage check unavailable'
                      : 'Attention required'}
                </div>
              </div>
              <div className="storage-budget">
                <meter
                  aria-label="Workspace sampled payload budget used including reservations"
                  min="0"
                  max={storage.limits.workspaceBytes}
                  value={Math.min(used, storage.limits.workspaceBytes)}
                />
                <p>
                  {formatBytes(storage.capacity.remainingBytes)} budget remaining ·{' '}
                  {formatBytes(storage.workspace.reservedBytes)} reserved for in-flight or
                  uncommitted payload
                </p>
              </div>
              {storage.reasons.length > 0 && (
                <div className="storage-warnings" role="status">
                  {storage.reasons.map((code) => (
                    <p key={code}>
                      <AlertTriangle size={16} />
                      <span>
                        {reasons[code] ||
                          'An unknown storage warning was reported. Refresh after checking the local service.'}
                      </span>
                    </p>
                  ))}
                </div>
              )}
              <dl className="detail-list">
                <div>
                  <dt>Retained captures</dt>
                  <dd data-testid="storage-captures">
                    {storage.workspace.retainedCaptures} / {storage.limits.retainedCaptures}
                  </dd>
                </div>
                <div>
                  <dt>Committed frames</dt>
                  <dd data-testid="storage-frames">{storage.workspace.storedFrames}</dd>
                </div>
                <div>
                  <dt>Open captures</dt>
                  <dd>{storage.workspace.openCaptures}</dd>
                </div>
                <div>
                  <dt>Awaiting expiry cleanup</dt>
                  <dd>
                    {storage.workspace.pendingCleanupCaptures} captures ·{' '}
                    {formatBytes(storage.workspace.pendingCleanupBytes)}
                  </dd>
                </div>
                <div>
                  <dt>Metadata measured</dt>
                  <dd>
                    {formatTime(storage.measuredAt)} IST · refreshes every 15 seconds while visible
                  </dd>
                </div>
              </dl>
              <div className="panel-foot">
                Workspace-scoped accounting, not a full disk scan. Database/WAL files, audit
                history, backup copies and filesystem overhead are outside this payload budget.
                These measurements do not establish camera availability or verify every saved image.
              </div>
            </>
          )
        )}
      </Panel>
      {storage && (
        <div className="storage-detail-grid">
          <Panel kicker="SHARED LOCAL SERVICE" title="Worker & host volume">
            <dl className="detail-list">
              <div>
                <dt>Storage probe</dt>
                <dd>{workerLabels[storage.worker.state]}</dd>
              </div>
              <div>
                <dt>Probe checked</dt>
                <dd>
                  {storage.worker.checkedAt
                    ? `${formatTime(storage.worker.checkedAt)} IST`
                    : 'No completed measurement'}
                </dd>
              </div>
              <div>
                <dt>Volume free space</dt>
                <dd>{volumeLabels[storage.volume.state]}</dd>
              </div>
              <div>
                <dt>Warning threshold</dt>
                <dd>{formatBytes(storage.volume.warningThresholdBytes)} · advisory only</dd>
              </div>
            </dl>
            <div className="panel-foot">
              The probe checks the owned storage directory and host-volume headroom; it does not
              test write permissions or certify disk integrity. Cached for up to 5 seconds. Other
              workspace counters and filesystem paths are not exposed.
            </div>
          </Panel>
          <Panel kicker="SERVICE LIFECYCLE" title="Retention & cleanup">
            <dl className="detail-list">
              <div>
                <dt>Payload retention</dt>
                <dd>{storage.limits.retentionMs / 3600000} hours from capture start</dd>
              </div>
              <div>
                <dt>Last sweep result</dt>
                <dd>{sweepLabels[storage.retention.result]}</dd>
              </div>
              <div>
                <dt>Last completed sweep</dt>
                <dd>
                  {storage.retention.lastCompletedAt
                    ? `${formatTime(storage.retention.lastCompletedAt)} IST`
                    : 'None in this process'}
                </dd>
              </div>
              <div>
                <dt>Last reported failure</dt>
                <dd>
                  {storage.retention.lastFailedAt
                    ? `${formatTime(storage.retention.lastFailedAt)} IST`
                    : 'None in this process · not a historical guarantee'}
                </dd>
              </div>
            </dl>
            <div className="panel-foot">
              Shared-service sweep status is held in memory and resets on restart. Expired media is
              unreadable immediately; physical cleanup needs the service running. Deletion is not
              secure erasure.
            </div>
          </Panel>
        </div>
      )}
      <Panel
        kicker="OFFLINE MAINTENANCE / LOCAL ADMINISTRATOR"
        title="Recover without overwriting"
        action={<ArchiveRestore size={21} strokeWidth={1.4} />}
      >
        <div className="recovery-guide">
          <p>
            Verified backup and restore are Windows CLI operations requiring local filesystem
            access, not browser actions. Stop the API before backup. Restore only into a new
            installation directory, verify it, and deliberately select its database before
            restarting.
          </p>
          <ol>
            <li>
              Keep backups on protected storage. They contain the whole installation, including all
              workspaces, account records and imagery. SURAKSHA does not encrypt them.
            </li>
            <li>
              Use the backup command to create a new bundle with database and media checksums.
            </li>
            <li>
              Use restore to validate the bundle and create a separate installation. Restored
              sessions are revoked; sign in again.
            </li>
            <li>
              Expiry dates remain unchanged. An older snapshot can restore media deleted after it
              was saved; review deletion obligations. Backups need their own retention policy.
            </li>
          </ol>
          <div className="maintenance-commands">
            <code>npm run backup -- --help</code>
            <code>npm run restore -- --help</code>
          </div>
          <p className="storage-explainer">
            See <code>docs/RECOVERY.md</code> for the stop, backup, verification and recovery drill.
            This interface does not track whether you have made a recent backup. Checksums detect
            byte changes; they are not signed authenticity or a disaster-recovery certification.
          </p>
          <button className="button" onClick={() => onNavigate('Captures')}>
            Review retained captures
          </button>
        </div>
      </Panel>
    </div>
  )
}
