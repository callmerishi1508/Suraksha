import React, { useEffect, useState } from 'react'
import {
  AlertTriangle,
  Building2,
  Camera,
  Cable,
  CheckCircle2,
  Crosshair,
  FileSearch,
  FlaskConical,
  Gauge,
  Images,
  Monitor,
  LogOut,
  BrainCircuit,
  Radio,
  Settings2,
  ShieldCheck,
  Siren,
  Search,
  WifiOff,
} from 'lucide-react'
import { Brand, Loading, Notice } from '../components/ui.jsx'
import { Access } from '../features/Access.jsx'
import { Administration } from '../features/Administration.jsx'
import { Cameras } from '../features/Cameras.jsx'
import { CameraWall } from '../features/CameraWall.jsx'
import { Captures } from '../features/Captures.jsx'
import { Command } from '../features/Command.jsx'
import { Integrations } from '../features/Integrations.jsx'
import { Incidents } from '../features/Incidents.jsx'
import { Models } from '../features/Models.jsx'
import { Prototype } from '../features/Prototype.jsx'
import { System } from '../features/System.jsx'
import { Sites, SiteWorkspace } from '../features/Sites.jsx'
import { formatTime, request } from '../lib/api.js'

const routes = [
  { name: 'Sites', label: 'Site registry', icon: Building2, group: 'WORKSPACE' },
  { name: 'Command', label: 'Command', icon: Crosshair, group: 'OPERATIONS' },
  { name: 'Wall', label: 'Camera wall', icon: Monitor },
  { name: 'Cameras', label: 'Cameras', icon: Camera },
  { name: 'Captures', label: 'Captures', icon: Images },
  { name: 'Analysis', label: 'Analysis lab', icon: FlaskConical },
  { name: 'Incidents', label: 'Incidents', icon: Siren },
  { name: 'Situations', label: 'Situations', icon: Siren },
  { name: 'Investigate', label: 'Investigate', icon: FileSearch },
  { name: 'Evidence', label: 'Evidence', icon: ShieldCheck },
  { name: 'Models', label: 'Model management', icon: BrainCircuit, group: 'INTELLIGENCE' },
  { name: 'Integrations', label: 'Integrations', icon: Cable, group: 'INTEROPERABILITY' },
  { name: 'System', label: 'System', icon: Gauge, group: 'GOVERNANCE' },
  { name: 'Administration', label: 'Administration', icon: Settings2 },
]
function readRoute() {
  return (
    routes.find((route) => `#${route.name.toLowerCase()}` === window.location.hash.split('?')[0])
      ?.name || (typeof window.surakshaDesktop?.desktopInfo === 'function' ? 'Wall' : 'Sites')
  )
}

function readSelection() {
  const params = new URLSearchParams(window.location.hash.split('?')[1] || '')
  return { incidentId: params.get('incident') || '', runId: params.get('run') || '' }
}

export default function App() {
  const [state, setState] = useState({ phase: 'loading', step: 'service' })
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setState({ phase: 'loading', step: 'service' })
    async function restore() {
      try {
        const session = await request('/session', { signal: controller.signal })
        if (!session.authenticated) {
          if (!controller.signal.aborted)
            setState({ phase: 'access', setupRequired: session.setupRequired })
          return
        }
        if (!controller.signal.aborted) setState({ phase: 'loading', step: 'workspace' })
        const data = await request('/workspace', { signal: controller.signal })
        if (!controller.signal.aborted) setState({ phase: 'ready', session, data })
      } catch (error) {
        if (!controller.signal.aborted) setState({ phase: 'error', error: error.message })
      }
    }
    restore()
    return () => controller.abort()
  }, [revision])
  useEffect(() => {
    const expired = () => setRevision((v) => v + 1)
    window.addEventListener('suraksha:session-expired', expired)
    return () => window.removeEventListener('suraksha:session-expired', expired)
  }, [])
  const retry = () => setRevision((v) => v + 1)
  if (state.phase === 'loading') return <StartupDiagnostics step={state.step} />
  if (state.phase === 'error')
    return (
      <main className="boot-screen">
        <Brand />
        <Notice>{state.error}</Notice>
        <p>
          Start the local service with <code>npm run dev:api</code>. No demonstration data is
          substituted when the service is unavailable.
        </p>
        <button className="button primary" onClick={retry}>
          Retry connection
        </button>
      </main>
    )
  if (state.phase === 'access')
    return <Access setupRequired={state.setupRequired} onAuthenticated={retry} onRetry={retry} />
  return (
    <Workspace
      key={state.data.workspace.id}
      initialData={state.data}
      session={state.session}
      onSignedOut={retry}
    />
  )
}

function StartupDiagnostics({ step }) {
  const steps = [
    ['service', 'LOCAL API HANDSHAKE', 'Checking the owned loopback service and session boundary.'],
    [
      'workspace',
      'WORKSPACE AUTHORIZATION',
      'Loading the authenticated organization and site scope.',
    ],
  ]
  const active = steps.findIndex(([id]) => id === step)
  return (
    <main className="boot-screen startup-diagnostics">
      <Brand />
      <div className="startup-card">
        <div className="eyebrow">STARTUP DIAGNOSTICS / NO SAMPLE DATA</div>
        <h1>Establishing local operations.</h1>
        <p>
          SURAKSHA will show the workstation only after the local service and authorized workspace
          respond.
        </p>
        <div className="startup-steps">
          {steps.map(([id, label, description], index) => (
            <div
              className={
                index === active
                  ? 'startup-step active'
                  : index < active
                    ? 'startup-step done'
                    : 'startup-step'
              }
              key={id}
            >
              <span>{index < active ? '✓' : String(index + 1).padStart(2, '0')}</span>
              <div>
                <strong>{label}</strong>
                <small>{description}</small>
              </div>
              <em>{index === active ? 'IN PROGRESS' : index < active ? 'RECEIVED' : 'WAITING'}</em>
            </div>
          ))}
        </div>
        <Loading label="Waiting for measured state…" />
      </div>
    </main>
  )
}

function Workspace({ initialData, session, onSignedOut }) {
  const [data, setData] = useState(initialData)
  const [route, setRoute] = useState(readRoute)
  const [selection, setSelection] = useState(readSelection)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const selectionKey = `suraksha:site:${data.workspace.id}`
  const [selectedId, setSelectedId] = useState(() => {
    try {
      const remembered = sessionStorage.getItem(selectionKey)
      return initialData.sites.some((site) => site.id === remembered)
        ? remembered
        : initialData.sites[0]?.id || ''
    } catch {
      return initialData.sites[0]?.id || ''
    }
  })
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [signingOut, setSigningOut] = useState(false)
  const activeSite = data.sites.find((site) => site.id === selectedId) || null
  useEffect(() => {
    const update = () => {
      setRoute(readRoute())
      setSelection(readSelection())
    }
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  useEffect(() => {
    document.title = `SURAKSHA / ${route}`
  }, [route])
  useEffect(() => {
    const keyboard = (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen(true)
      }
      if (event.key === 'Escape') setPaletteOpen(false)
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  }, [])
  useEffect(() => {
    try {
      sessionStorage.setItem(selectionKey, selectedId)
    } catch {
      /* Selection persistence is optional, never authentication. */
    }
  }, [selectionKey, selectedId])
  function navigate(destination, { incidentId, runId } = {}) {
    const params = new URLSearchParams()
    if (incidentId) params.set('incident', incidentId)
    if (runId) params.set('run', runId)
    window.location.hash = `${destination.toLowerCase()}${params.size ? `?${params}` : ''}`
    setRoute(destination)
    setSelection({ incidentId: incidentId || '', runId: runId || '' })
    setPaletteOpen(false)
    setNotice('')
  }
  function selectSite(id) {
    setSelectedId(id)
    navigate('Command')
  }
  async function createSite(body) {
    const { site } = await request('/sites', { method: 'POST', body, csrfToken: session.csrfToken })
    setData((current) => ({ ...current, sites: [...current.sites, site] }))
    setSelectedId(site.id)
    setNotice(`${site.name} registered. The record and its audit event have been saved locally.`)
  }
  async function signOut() {
    if (signingOut) return
    setSigningOut(true)
    setError('')
    try {
      await request('/logout', { method: 'POST', csrfToken: session.csrfToken })
      onSignedOut()
    } catch (error) {
      setError(error.message)
    } finally {
      setSigningOut(false)
    }
  }
  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main"
        onClick={(event) => {
          event.preventDefault()
          document.getElementById('main').focus()
        }}
      >
        Skip to content
      </a>
      <aside className="sidebar">
        <Brand />
        <div className="workspace-identity">
          <span className="eyebrow muted">AUTHORIZED WORKSPACE</span>
          <strong>{data.organization.name}</strong>
          <span>{data.workspace.name}</span>
        </div>
        <nav aria-label="Primary navigation">
          {routes.map(({ name, label, icon: Icon, group }) => (
            <React.Fragment key={name}>
              {group && <div className="nav-group">{group}</div>}
              <button
                title={label}
                aria-label={label}
                aria-current={route === name ? 'page' : undefined}
                onClick={() => navigate(name)}
              >
                <Icon size={18} strokeWidth={1.6} />
                <span>{label}</span>
                {name === 'Sites' && <small>{data.sites.length}</small>}
              </button>
            </React.Fragment>
          ))}
        </nav>
        <div className="deployment-label">
          <span />
          LOCAL INSTALLATION<small>Development · not commissioned</small>
        </div>
      </aside>
      <div className="app-frame">
        <header className="topbar">
          <label className="site-context">
            <span className="eyebrow muted">OPERATIONAL SCOPE</span>
            <select
              aria-label="Active site"
              value={selectedId}
              onChange={(e) => selectSite(e.target.value)}
            >
              <option value="">Select a site</option>
              {data.sites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </select>
          </label>
          <div className="topbar-tools">
            <button
              className="palette-trigger"
              aria-haspopup="dialog"
              aria-expanded={paletteOpen}
              onClick={() => setPaletteOpen(true)}
            >
              <Search size={14} />
              <span>Find a workspace surface</span>
              <kbd>⌘ K</kbd>
            </button>
            <ScopeTelemetry site={activeSite} onNavigate={() => navigate('System')} />
          </div>
          <div className="topbar-account">
            <span className="connection-label">
              <i />
              LOCAL SERVICE
            </span>
            <div className="account-identity">
              <strong>{data.user.name}</strong>
              <small>{data.user.role}</small>
            </div>
            <button
              className="icon-button"
              aria-label="Sign out"
              title="Sign out"
              onClick={signOut}
              disabled={signingOut}
            >
              <LogOut size={18} />
            </button>
          </div>
        </header>
        <main
          id="main"
          tabIndex={-1}
          className={`main-content ${route === 'Command' ? 'command-content' : ''}`}
        >
          {notice && <Notice kind="success">{notice}</Notice>}
          {error && <Notice>{error}</Notice>}
          {route === 'Sites' ? (
            <Sites
              data={data}
              activeSite={activeSite}
              onSelect={selectSite}
              onCreate={createSite}
              onNavigate={navigate}
            />
          ) : route === 'Command' ? (
            <Command
              key={activeSite?.id || 'none'}
              site={activeSite}
              user={data.user}
              csrfToken={session.csrfToken}
              onNavigate={navigate}
            />
          ) : route === 'Wall' ? (
            <CameraWall
              key={activeSite?.id || 'none'}
              site={activeSite}
              user={data.user}
              csrfToken={session.csrfToken}
              onNavigate={navigate}
              stopRequested={signingOut}
            />
          ) : route === 'Integrations' ? (
            <Integrations
              key={activeSite?.id || 'none'}
              site={activeSite}
              user={data.user}
              csrfToken={session.csrfToken}
              onNavigate={navigate}
            />
          ) : route === 'Cameras' ? (
            <Cameras
              key={activeSite?.id || 'none'}
              site={activeSite}
              user={data.user}
              csrfToken={session.csrfToken}
              onNavigate={navigate}
              stopRequested={signingOut}
            />
          ) : route === 'Captures' ? (
            <Captures
              key={activeSite?.id || 'none'}
              site={activeSite}
              user={data.user}
              csrfToken={session.csrfToken}
              onNavigate={navigate}
            />
          ) : route === 'Incidents' ? (
            <Incidents
              key={`${activeSite?.id || 'none'}:${selection.incidentId}`}
              site={activeSite}
              user={data.user}
              csrfToken={session.csrfToken}
              incidentId={selection.incidentId}
              onNavigate={navigate}
            />
          ) : route === 'System' ? (
            <System key={activeSite?.id || 'none'} site={activeSite} onNavigate={navigate} />
          ) : route === 'Models' ? (
            <Models key={activeSite?.id || 'none'} site={activeSite} onNavigate={navigate} />
          ) : ['Analysis', 'Situations', 'Investigate', 'Evidence'].includes(route) ? (
            <Prototype
              key={`${activeSite?.id || 'none'}:${selection.runId}`}
              site={activeSite}
              user={data.user}
              csrfToken={session.csrfToken}
              onNavigate={navigate}
              mode={route}
              runId={selection.runId}
            />
          ) : route === 'Administration' ? (
            <Administration data={data} onNavigate={navigate} />
          ) : (
            <SiteWorkspace
              key={`${activeSite?.id || 'none'}:${route}`}
              site={activeSite}
              section={route}
              onNavigate={navigate}
            />
          )}
        </main>
        <footer className="app-footer">
          <span>
            SURAKSHA <span className="footer-divider">/</span> LOCAL OPERATIONS SOFTWARE
          </span>
          <span>No recording or inference in the live wall · sampled saving is separate</span>
        </footer>
        {paletteOpen && (
          <CommandPalette onClose={() => setPaletteOpen(false)} onNavigate={navigate} />
        )}
      </div>
    </div>
  )
}

function ScopeTelemetry({ site, onNavigate }) {
  const [state, setState] = useState({ loading: !!site, health: null, error: '' })
  useEffect(() => {
    if (!site) {
      setState({ loading: false, health: null, error: '' })
      return undefined
    }
    setState({ loading: true, health: null, error: '' })
    const controller = new AbortController()
    let pending = false
    async function load() {
      if (pending || document.visibilityState === 'hidden') return
      pending = true
      try {
        const health = await request(`/sites/${site.id}/health`, { signal: controller.signal })
        if (!controller.signal.aborted) setState({ loading: false, health, error: '' })
      } catch (error) {
        if (!controller.signal.aborted)
          setState({ loading: false, health: null, error: error.message })
      } finally {
        pending = false
      }
    }
    void load()
    const timer = window.setInterval(load, 10000)
    const visible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    document.addEventListener('visibilitychange', visible)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [site])
  if (!site)
    return (
      <span className="scope-telemetry muted" title="Select a site to measure local status">
        <Radio size={12} /> NO SITE SCOPE
      </span>
    )
  const health = state.health
  const status = state.error
    ? 'unavailable'
    : health?.status || (state.loading ? 'checking' : 'not_measured')
  const label = state.error
    ? 'STATUS UNAVAILABLE'
    : status === 'checking'
      ? 'CHECKING STATUS'
      : status.replaceAll('_', ' ').toUpperCase()
  return (
    <button
      className={`scope-telemetry ${status}`}
      title={state.error || 'Measured local service, storage and source visibility'}
      onClick={onNavigate}
    >
      {status === 'operational' ? (
        <CheckCircle2 size={12} />
      ) : status === 'unavailable' ? (
        <WifiOff size={12} />
      ) : (
        <AlertTriangle size={12} />
      )}
      <span>{label}</span>
      {health?.checkedAt && <small>{formatTime(health.checkedAt)} IST</small>}
    </button>
  )
}

function CommandPalette({ onClose, onNavigate }) {
  const [query, setQuery] = useState('')
  const inputRef = React.useRef(null)
  useEffect(() => inputRef.current?.focus(), [])
  const normalized = query.trim().toLocaleLowerCase('en-IN')
  const entries = routes.filter((route) =>
    `${route.name} ${route.label} ${route.group || ''}`
      .toLocaleLowerCase('en-IN')
      .includes(normalized),
  )
  return (
    <div
      className="command-palette-layer"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Workspace navigation"
      >
        <header className="command-palette-header">
          <Search size={17} />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search command, cameras, incidents, evidence…"
            aria-label="Search workspace surfaces"
          />
          <kbd>ESC</kbd>
        </header>
        <div className="command-palette-results">
          {entries.length ? (
            entries.map((entry) => {
              const Icon = entry.icon
              return (
                <button
                  key={entry.name}
                  className="command-palette-entry"
                  aria-label={entry.label}
                  onClick={() => onNavigate(entry.name)}
                >
                  <Icon size={16} />
                  <span>
                    <strong>{entry.label}</strong>
                    <small>{entry.group || 'WORKSPACE'} · Open scoped workspace surface</small>
                  </span>
                  <span className="command-palette-arrow">↵</span>
                </button>
              )
            })
          ) : (
            <p className="command-palette-empty">No workspace surface matches “{query}”.</p>
          )}
        </div>
        <footer className="command-palette-footer">
          <span>
            <Search size={12} /> Search
          </span>
          <span>
            <kbd>↵</kbd> Open
          </span>
          <span>
            <kbd>ESC</kbd> Close
          </span>
        </footer>
      </section>
    </div>
  )
}
