import React, { useEffect, useState } from 'react'
import { Cable, Copy, KeyRound, LockKeyhole, Plus, RefreshCw, Unplug } from 'lucide-react'
import { EmptyState, Loading, Modal, Notice, PageHeading, Panel } from '../components/ui.jsx'
import { formatTime, request } from '../lib/api.js'
import { INTEGRATION_KINDS } from '../lib/reports.js'
import './operations.css'

export function Integrations({ site, user, csrfToken, onNavigate }) {
  const [state, setState] = useState({ loading: !!site, integrations: [], sources: [], error: '' })
  const [revision, setRevision] = useState(0)
  const [registering, setRegistering] = useState(false)
  const [issued, setIssued] = useState(null)
  const [revoking, setRevoking] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!site) return
    const controller = new AbortController()
    setState({ loading: true, integrations: [], sources: [], error: '' })
    Promise.all([
      request(`/sites/${site.id}/integrations`, { signal: controller.signal }),
      request(`/sites/${site.id}/sources`, { signal: controller.signal }),
    ])
      .then(([feeds, sources]) => {
        if (!controller.signal.aborted)
          setState({
            loading: false,
            integrations: feeds.integrations,
            sources: sources.sources,
            error: '',
          })
      })
      .catch((failure) => {
        if (!controller.signal.aborted)
          setState({
            loading: false,
            integrations: [],
            sources: [],
            error:
              failure.status === 404
                ? 'The event bridge is unavailable in the running API. Restart the updated API before provisioning a feed.'
                : failure.message,
          })
      })
    return () => controller.abort()
  }, [site, revision])
  async function revoke() {
    setBusy(true)
    setError('')
    try {
      await request(`/integrations/${revoking.id}/revoke`, { method: 'POST', body: {}, csrfToken })
      setRevoking(null)
      setRevision((value) => value + 1)
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="page-stack">
      <PageHeading
        eyebrow={`INTEROPERABILITY / ${site?.name || 'NO SITE SELECTED'}`}
        title="Existing systems. One operational view."
        description="Receive bounded reports from an authorized local adapter without replacing the customer's VMS, traffic or access-control platform."
      >
        <button className="button" onClick={() => onNavigate('Command')}>
          Open command workspace
        </button>
        {site && user.role === 'admin' && (
          <button
            className="button primary"
            disabled={state.loading || !!state.error}
            onClick={() => setRegistering(true)}
          >
            <Plus size={16} />
            Register event feed
          </button>
        )}
      </PageHeading>
      <div className="integration-boundary">
        <Cable size={22} />
        <div>
          <strong>Local event bridge / not a live camera connector</strong>
          <p>
            Credential issuance enables report intake only. It does not prove an upstream
            connection, commission a camera, or detect suspicious intent. RTSP, ONVIF, vendor SDKs,
            remote TLS deployment and external dispatch are not included.
          </p>
        </div>
      </div>
      {!site ? (
        <Panel title="Select an operational site">
          <EmptyState
            icon={Cable}
            title="Integration scope starts with a site"
            action={
              <button className="button primary" onClick={() => onNavigate('Sites')}>
                Open site registry
              </button>
            }
          >
            <p>
              Each credential is bound to one site’s report feed. No global camera access is
              granted.
            </p>
          </EmptyState>
        </Panel>
      ) : state.loading ? (
        <Loading label="Retrieving authorized feed registrations…" />
      ) : state.error ? (
        <Notice>{state.error}</Notice>
      ) : (
        <Panel
          title="Authorized report feeds"
          kicker="CREDENTIAL STATE ≠ CONNECTION STATE"
          action={
            <button
              className="icon-button"
              aria-label="Refresh event feeds"
              onClick={() => setRevision((value) => value + 1)}
            >
              <RefreshCw size={16} />
            </button>
          }
        >
          {!state.integrations.length ? (
            <EmptyState
              icon={Cable}
              title="No event feeds registered"
              action={
                user.role === 'admin' && (
                  <button className="button" onClick={() => setRegistering(true)}>
                    Register first event feed
                  </button>
                )
              }
            >
              <p>
                Create a purpose-limited feed, then configure an authorized local adapter using the
                documented contract. Nothing connects automatically.
              </p>
            </EmptyState>
          ) : (
            <div className="integration-list">
              {state.integrations.map((feed) => (
                <article key={feed.id} className="integration-row">
                  <Cable size={22} strokeWidth={1.4} />
                  <div>
                    <div className="integration-name">
                      <h3>{feed.name}</h3>
                      <span className={`feed-badge ${feed.state}`}>
                        {feed.state === 'active' ? 'CREDENTIAL ACTIVE' : 'CREDENTIAL REVOKED'}
                      </span>
                    </div>
                    <p>{feed.purpose}</p>
                    <dl>
                      <div>
                        <dt>System</dt>
                        <dd>{INTEGRATION_KINDS[feed.kind]}</dd>
                      </div>
                      <div>
                        <dt>Last accepted report</dt>
                        <dd>
                          {feed.lastReceivedAt
                            ? `${formatTime(feed.lastReceivedAt)} IST`
                            : 'None received'}
                        </dd>
                      </div>
                      <div>
                        <dt>Source binding</dt>
                        <dd>
                          {feed.sourceId
                            ? state.sources.find((source) => source.id === feed.sourceId)?.name ||
                              'Registered source'
                            : 'Site-level report feed'}
                        </dd>
                      </div>
                      <div>
                        <dt>Issued by</dt>
                        <dd>{feed.createdBy}</dd>
                      </div>
                    </dl>
                    <code>POST /api/integrations/{feed.id}/reports</code>
                  </div>
                  {user.role === 'admin' && feed.state === 'active' && (
                    <button
                      className="button"
                      onClick={() => {
                        setError('')
                        setRevoking(feed)
                      }}
                    >
                      <Unplug size={14} />
                      Revoke credential
                    </button>
                  )}
                </article>
              ))}
            </div>
          )}
        </Panel>
      )}
      <div className="integration-guide-grid">
        <Panel title="Fit the existing control room" kicker="INTEGRATION CONTRACT">
          <div className="panel-body integration-guide">
            <ol>
              <li>Define authorized purpose, operator ownership and source scope.</li>
              <li>
                Provision a site-scoped credential and store it outside the project in the adapter’s
                protected secret store.
              </li>
              <li>
                Map supported upstream events to the bounded report contract. Use stable external
                IDs for retries.
              </li>
              <li>Publish locally; inspect server receipt and unverified provenance in Command.</li>
              <li>
                Have an authorized human acknowledge or dismiss reports. Revocation stops further
                intake.
              </li>
            </ol>
            <p>
              See <code>docs/INTEGRATIONS.md</code> for the request schema, security boundaries and
              adapter example. This dev API binds to loopback; do not expose it as a
              public-control-room endpoint.
            </p>
          </div>
        </Panel>
        <Panel title="Purpose before access" kicker="AUTHORITY / DATA MINIMIZATION">
          <div className="panel-body integration-guide">
            <LockKeyhole size={25} strokeWidth={1.4} />
            <p>
              Supply operational descriptions only. Do not send names, face templates, plates,
              private addresses, authentication secrets or accusations in report text.
            </p>
            <p>
              External reports remain unverified assertions. They do not establish guilt, intent,
              threat or a reason for automatic enforcement. Identification, if later introduced,
              needs a separate purpose-limited authorized design.
            </p>
            <p>
              Reviewing a report does not dispatch personnel, alter traffic signals, acknowledge an
              upstream alarm or issue commands to another system.
            </p>
          </div>
        </Panel>
      </div>
      {registering && (
        <RegisterFeed
          site={site}
          sources={state.sources}
          csrfToken={csrfToken}
          onClose={() => setRegistering(false)}
          onCreated={(result) => {
            setRegistering(false)
            setIssued(result)
            setRevision((value) => value + 1)
          }}
        />
      )}
      {issued && (
        <IssuedCredential
          key={issued.integration.id}
          issued={issued}
          onClose={() => setIssued(null)}
        />
      )}
      {revoking && (
        <Modal title="Revoke this feed credential?" busy={busy} onClose={() => setRevoking(null)}>
          <div className="form-stack">
            <p className="modal-description">
              The adapter for {revoking.name} will no longer be able to submit reports. Existing
              reports and their review history remain. Configure a new feed if authorized intake is
              needed again.
            </p>
            {error && <Notice>{error}</Notice>}
            <div className="modal-actions">
              <button className="button" disabled={busy} onClick={() => setRevoking(null)}>
                Cancel
              </button>
              <button className="button primary" disabled={busy} onClick={revoke}>
                {busy ? 'Revoking…' : 'Confirm revocation'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

function RegisterFeed({ site, sources, csrfToken, onClose, onCreated }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function submit(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      onCreated(
        await request(`/sites/${site.id}/integrations`, {
          method: 'POST',
          csrfToken,
          body: {
            name: form.get('name'),
            kind: form.get('kind'),
            purpose: form.get('purpose'),
            sourceId: form.get('sourceId') || null,
            authorized: form.get('authorized') === 'on',
          },
        }),
      )
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="Authorize a local report feed" busy={busy} onClose={onClose}>
      <form className="form-stack" onSubmit={submit}>
        <p className="modal-description">
          This issues a secret for one local adapter and site. No upstream network connection or
          camera access is opened.
        </p>
        <label>
          Feed name
          <input
            data-initial-focus
            name="name"
            required
            minLength={2}
            maxLength={80}
            placeholder="Junction control event adapter"
            disabled={busy}
          />
        </label>
        <label>
          Existing system
          <select name="kind" disabled={busy}>
            {Object.entries(INTEGRATION_KINDS).map(([value, label]) => (
              <option value={value} key={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Authorized operational purpose
          <textarea
            name="purpose"
            required
            minLength={10}
            maxLength={300}
            placeholder="Report authorized traffic-queue conditions for operator review."
            disabled={busy}
          />
        </label>
        <label>
          Source binding
          <select name="sourceId" disabled={busy}>
            <option value="">Site-level reports (no camera binding)</option>
            {sources.map((source) => (
              <option key={source.id} value={source.id}>
                {source.name}
              </option>
            ))}
          </select>
        </label>
        <label className="consent-label">
          <input type="checkbox" name="authorized" required disabled={busy} />
          <span>I am authorized to enable this purpose-limited feed for this site.</span>
        </label>
        {error && <Notice>{error}</Notice>}
        <div className="modal-actions">
          <button type="button" className="button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={busy}>
            <KeyRound size={15} />
            {busy ? 'Issuing…' : 'Issue feed credential'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function IssuedCredential({ issued, onClose }) {
  const [saved, setSaved] = useState(false),
    [message, setMessage] = useState('')
  const endpoint = `${window.location.origin}/api/integrations/${issued.integration.id}/reports`
  const template = JSON.stringify(
    {
      externalId: 'replace-with-stable-upstream-id',
      type: 'traffic_queue',
      occurredAt: new Date().toISOString(),
      summary: 'Describe the upstream operational condition for human review.',
      location: 'Optional upstream location descriptor',
    },
    null,
    2,
  )
  async function copyValue(value, success) {
    try {
      await navigator.clipboard.writeText(value)
      setMessage(success)
    } catch {
      setMessage('Clipboard unavailable. Select and copy the value manually.')
    }
  }
  return (
    <Modal title="Credential issued — shown once" onClose={onClose}>
      <div className="form-stack">
        <p className="modal-description">
          Treat this as a secret. SURAKSHA stores only its hash and cannot reveal it again. Do not
          capture screenshots, log it, or place it in a URL.
        </p>
        <label>
          One-time feed credential
          <input
            type="password"
            readOnly
            autoComplete="off"
            value={issued.token}
            className="mono"
            onFocus={(event) => event.target.select()}
            data-initial-focus
          />
        </label>
        <button
          className="button"
          onClick={() =>
            copyValue(
              issued.token,
              'Copied. Store it in the adapter’s protected secret store, not in source code or reports.',
            )
          }
        >
          <Copy size={15} />
          Copy credential to protected storage
        </button>
        <div className="integration-kit">
          <div className="eyebrow">ADAPTER CONNECTION KIT</div>
          <p>
            The feed is ready for a customer-controlled local adapter. This handoff does not open a
            remote connection or validate the upstream system.
          </p>
          <label>
            Report endpoint
            <div className="copy-field">
              <code>{endpoint}</code>
              <button
                className="icon-button"
                aria-label="Copy report endpoint"
                onClick={() =>
                  copyValue(endpoint, 'Endpoint copied. Keep the feed token out of logs and URLs.')
                }
              >
                <Copy size={14} />
              </button>
            </div>
          </label>
          <label>
            JSON body template
            <textarea
              className="adapter-template"
              readOnly
              value={template}
              aria-label="JSON body template"
            />
          </label>
          <button
            className="button"
            onClick={() =>
              copyValue(
                template,
                'JSON template copied. Replace the stable ID and operational fields.',
              )
            }
          >
            <Copy size={14} /> Copy JSON template
          </button>
          <dl className="integration-kit-facts">
            <div>
              <dt>Method</dt>
              <dd>POST · application/json</dd>
            </div>
            <div>
              <dt>Authentication</dt>
              <dd>Authorization: Bearer token</dd>
            </div>
            <div>
              <dt>Retry rule</dt>
              <dd>Reuse the same externalId for idempotent retries</dd>
            </div>
          </dl>
        </div>
        {message && (
          <p className="credential-message" role="status">
            {message}
          </p>
        )}
        <p className="modal-description">
          Forgetting it does not disable the feed. Revoke this registration and create a new one if
          the credential is lost. Closing dismisses it from this interface; server issuance may
          still have succeeded if a network response is lost.
        </p>
        <label className="consent-label">
          <input
            type="checkbox"
            checked={saved}
            onChange={(event) => setSaved(event.target.checked)}
          />
          <span>
            I have stored the credential securely, or will revoke the feed if it is not needed.
          </span>
        </label>
        <div className="modal-actions">
          <button className="button primary" disabled={!saved} onClick={onClose}>
            Finish credential setup
          </button>
        </div>
      </div>
    </Modal>
  )
}
