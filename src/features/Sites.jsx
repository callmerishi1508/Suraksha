import React, { useState } from 'react'
import {
  ArrowUpRight,
  Building2,
  Check,
  MapPin,
  Plus,
  Search,
  Server,
  ShieldCheck,
} from 'lucide-react'
import { EmptyState, Modal, Notice, PageHeading, Panel, TextLink } from '../components/ui.jsx'
import { formatTime } from '../lib/api.js'

export function Sites({ data, activeSite, onSelect, onCreate, onNavigate }) {
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const sites = data.sites.filter((site) =>
    `${site.name} ${site.region}`
      .toLocaleLowerCase('en-IN')
      .includes(query.trim().toLocaleLowerCase('en-IN')),
  )
  const canCreate = data.user.role === 'admin'
  return (
    <div className="page-stack">
      <PageHeading
        eyebrow="ORGANIZATION / SITE REGISTRY"
        title="Your operational footprint"
        description="One workspace. Explicit site boundaries. A clear path from registered location to verified visibility."
      >
        {canCreate && (
          <button className="button primary" onClick={() => setCreating(true)}>
            <Plus size={16} />
            Register site
          </button>
        )}
      </PageHeading>
      <div className="context-band">
        <div>
          <span className="eyebrow muted">ORGANIZATION</span>
          <strong>{data.organization.name}</strong>
          <span>{data.workspace.name}</span>
        </div>
        <dl>
          <div>
            <dt>Registered sites</dt>
            <dd>{data.sites.length}</dd>
          </div>
          <div>
            <dt>Deployment</dt>
            <dd>Local workstation</dd>
          </div>
          <div>
            <dt>Video processing</dt>
            <dd className="attention-text">Preview only · no inference</dd>
          </div>
        </dl>
      </div>
      <div className="registry-layout">
        <Panel
          title="Site registry"
          kicker="CUSTOMER RECORDS"
          action={<span className="subtle-label">{data.sites.length} registered</span>}
        >
          <div className="registry-toolbar">
            <Search size={17} />
            <input
              aria-label="Search sites"
              placeholder="Search by site or region"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button className="text-link" onClick={() => setQuery('')}>
                Clear
              </button>
            )}
          </div>
          {sites.length ? (
            <div className="table-wrap">
              <table className="registry-table">
                <thead>
                  <tr>
                    <th scope="col">Site / region</th>
                    <th scope="col">Visibility</th>
                    <th scope="col">Registered</th>
                    <th scope="col">
                      <span className="sr-only">Open site</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sites.map((site) => (
                    <tr key={site.id} className={site.id === activeSite?.id ? 'selected-row' : ''}>
                      <td>
                        <button className="site-name" onClick={() => onSelect(site.id)}>
                          <Building2 size={18} />
                          <span>
                            <strong>{site.name}</strong>
                            <small>{site.region}</small>
                          </span>
                        </button>
                      </td>
                      <td>
                        <span className="state-tag">
                          <span />
                          Not connected
                        </span>
                      </td>
                      <td>
                        <time dateTime={site.createdAt}>{formatTime(site.createdAt)} IST</time>
                      </td>
                      <td>
                        <button
                          className="icon-button"
                          aria-label={`Open ${site.name}`}
                          onClick={() => onSelect(site.id)}
                        >
                          <ArrowUpRight size={16} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              icon={Building2}
              title={query ? 'No matching sites' : 'Register the first place you protect'}
            >
              <p>
                {query
                  ? 'Try a different name or region. No records have been changed.'
                  : 'Start with a warehouse, industrial campus, or another authorized location. Registering a site does not connect a camera or activate monitoring.'}
              </p>
            </EmptyState>
          )}
          <div className="panel-foot">
            <ShieldCheck size={14} />
            <span>
              Records are saved by the local service. Site registration is recorded in the audit
              history.
            </span>
          </div>
        </Panel>
        <aside className="side-note">
          <div className="eyebrow">COMMISSIONING STANDARD</div>
          <h2>Trust before activation.</h2>
          <ol className="readiness-list">
            <li>
              <span>01</span>
              <div>
                <strong>Establish the site</strong>
                <p>Name the location and confirm who owns its operation.</p>
                <small>{data.sites.length ? 'REGISTRY AVAILABLE' : 'START HERE'}</small>
              </div>
            </li>
            <li>
              <span>02</span>
              <div>
                <strong>Verify a local view</strong>
                <p>Register a camera source and inspect browser-delivered frames.</p>
                <small>LOCAL PREVIEW AVAILABLE IN CAMERAS</small>
              </div>
            </li>
            <li>
              <span>03</span>
              <div>
                <strong>Validate the workflow</strong>
                <p>Evaluate policies in shadow mode before raising operational alerts.</p>
                <small>REQUIRES MEASURED CV PIPELINE</small>
              </div>
            </li>
          </ol>
          <TextLink onClick={() => onNavigate('Administration')}>
            Review deployment boundaries
          </TextLink>
        </aside>
      </div>
      {creating && (
        <CreateSite
          onClose={() => setCreating(false)}
          onCreate={onCreate}
          workspaceName={data.workspace.name}
        />
      )}
    </div>
  )
}

function CreateSite({ onClose, onCreate, workspaceName }) {
  const [name, setName] = useState('')
  const [region, setRegion] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event) {
    event.preventDefault()
    if (busy) return
    if (name.trim().length < 2 || region.trim().length < 2) {
      setError('Enter a site name and region with at least two characters each.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await onCreate({ name: name.trim(), region: region.trim() })
      onClose()
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="Register a site" onClose={onClose} busy={busy}>
      <form onSubmit={submit} className="form-stack">
        <p className="modal-description">
          Create a durable site record in <strong>{workspaceName}</strong>. This does not enable
          camera access or monitoring.
        </p>
        {error && <Notice>{error}</Notice>}
        <label>
          Site name
          <input
            data-initial-focus
            required
            minLength={2}
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={busy}
            placeholder="e.g. Pune distribution centre"
          />
        </label>
        <label>
          City / region
          <input
            required
            minLength={2}
            maxLength={120}
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            disabled={busy}
            placeholder="e.g. Pune, Maharashtra"
          />
        </label>
        <div className="form-annotation">
          <ShieldCheck size={16} />
          <span>Workspace ownership is assigned by the server, not by this form.</span>
        </div>
        <div className="modal-actions">
          <button type="button" className="button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? 'Saving record…' : 'Register site'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

const workflowCopy = {
  Command: ['Command', 'Current visibility, with its limits made explicit.'],
  Cameras: [
    'Camera sources',
    'Source registration, ingestion health, and coverage will appear here once the gateway is implemented.',
  ],
  Situations: ['Situations', 'Evidence-linked operational leads, scoped to this site.'],
  Investigate: [
    'Investigation',
    'Reconstruct events from linked observations and source evidence.',
  ],
  Evidence: [
    'Evidence',
    'Original media, derived artifacts, and their provenance—not unsupported conclusions.',
  ],
}

export function SiteWorkspace({ site, section, onNavigate }) {
  const [title, description] = workflowCopy[section] || workflowCopy.Command
  return (
    <div className="page-stack">
      <PageHeading
        eyebrow={`SITE / ${site?.name || 'NO SITE SELECTED'}`}
        title={title}
        description={description}
      >
        <button className="button" onClick={() => onNavigate('Sites')}>
          <Building2 size={15} />
          Site registry
        </button>
      </PageHeading>
      {!site ? (
        <Panel title="Choose your operational context">
          <EmptyState
            icon={MapPin}
            title="Select or register a site"
            action={
              <button className="button primary" onClick={() => onNavigate('Sites')}>
                Open site registry
              </button>
            }
          >
            <p>No site is selected. There is no global camera or incident feed.</p>
          </EmptyState>
        </Panel>
      ) : (
        <>
          <div className="visibility-notice">
            <Server size={22} />
            <div>
              <div className="eyebrow">VISIBILITY NOT ESTABLISHED</div>
              <h2>Persistent monitoring is not connected to {site.name}</h2>
              <p>
                An absence of observations is not evidence that a site is safe. Browser-local
                preview is available in Cameras; continuous recording and inference are not running.
              </p>
            </div>
            <span className="state-tag">Not commissioned</span>
          </div>
          <div className="registry-layout">
            <Panel kicker="SITE RECORD" title={site.name}>
              <dl className="detail-list">
                <div>
                  <dt>Region</dt>
                  <dd>{site.region}</dd>
                </div>
                <div>
                  <dt>Registered</dt>
                  <dd>{formatTime(site.createdAt)} IST</dd>
                </div>
                <div>
                  <dt>Site identifier</dt>
                  <dd className="mono">{site.id}</dd>
                </div>
                <div>
                  <dt>Source connectivity</dt>
                  <dd>Browser preview available · gateway not built</dd>
                </div>
                <div>
                  <dt>Recording / inference</dt>
                  <dd>Not running</dd>
                </div>
              </dl>
              <div className="panel-foot">
                <Check size={15} />
                <span>
                  Site and source registrations can be persisted. No synthetic observations are
                  loaded.
                </span>
              </div>
            </Panel>
            <aside className="side-note">
              <div className="eyebrow">NEXT ENGINEERING GATE</div>
              <h2>Verify a real local view.</h2>
              <p>
                Register a browser-camera source for this site, authorize access, and inspect frame
                delivery. Frames stay in the browser; they are not evidence or permanent monitoring.
              </p>
              <TextLink onClick={() => onNavigate('Cameras')}>Open camera sources</TextLink>
            </aside>
          </div>
        </>
      )}
    </div>
  )
}
