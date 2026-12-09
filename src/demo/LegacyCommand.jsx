import React, { useEffect, useMemo, useState } from 'react'
// Archived design study. Synthetic fixtures only; not imported by the application.
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  Bell,
  BrainCircuit,
  Building2,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Command,
  CreditCard,
  Crosshair,
  Database,
  Eye,
  FileSearch,
  Fingerprint,
  Gauge,
  GitBranch,
  Grid2X2,
  KeyRound,
  Layers3,
  LogOut,
  Map,
  Menu,
  MessageSquareText,
  MoreHorizontal,
  PanelRight,
  Play,
  Plus,
  Radio,
  Search,
  Server,
  Settings2,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Target,
  Timer,
  UserPlus,
  Users,
  Video,
  Wifi,
  X,
  Zap,
} from 'lucide-react'
import './legacy.css'

const situations = [
  {
    id: 'SIT-2041',
    type: 'RESTRICTED ZONE ACTIVITY',
    title: 'North perimeter / Zone R2',
    summary: 'A person-like entity crossed the restricted boundary and remained inside beyond the configured dwell window.',
    priority: 'HIGH',
    tone: 'amber',
    time: '01:21:14',
    age: '02m 18s',
    cameras: ['CAM-041', 'CAM-043'],
    entities: ['P-014', 'O-021'],
    signals: ['Zone crossing', 'Dwell exceeded', 'No access event'],
    confidence: '0.86',
    status: 'ACTIVE',
  },
  {
    id: 'SIT-2038',
    type: 'POSSIBLE UNATTENDED OBJECT',
    title: 'Loading bay / Dock 04',
    summary: 'A package-like object has remained stationary after the associated person departed the scene.',
    priority: 'MEDIUM',
    tone: 'blue',
    time: '01:18:42',
    age: '04m 50s',
    cameras: ['CAM-012', 'CAM-014'],
    entities: ['P-009', 'O-017'],
    signals: ['Object placed', 'Owner departed', 'Persistence 03:12'],
    confidence: '0.78',
    status: 'REVIEW',
  },
  {
    id: 'SIT-2035',
    type: 'ACTIVITY DEVIATION',
    title: 'Assembly floor / Gate C',
    summary: 'Current movement volume is materially above the weekday baseline for this shift window.',
    priority: 'MEDIUM',
    tone: 'cyan',
    time: '01:14:08',
    age: '09m 24s',
    cameras: ['CAM-007', 'CAM-008'],
    entities: ['ZONE-C'],
    signals: ['Occupancy +42%', 'Flow direction changed'],
    confidence: '0.71',
    status: 'INVESTIGATE',
  },
  {
    id: 'SIT-2029',
    type: 'VISIBILITY GAP',
    title: 'South service road / CAM-031',
    summary: 'The camera stream is unavailable. Recording state is unknown; coverage is currently reduced.',
    priority: 'LOW',
    tone: 'steel',
    time: '01:06:31',
    age: '16m 58s',
    cameras: ['CAM-031'],
    entities: [],
    signals: ['Frame age rising', 'Connection timeout'],
    confidence: '—',
    status: 'DEGRADED',
  },
]

const cameras = [
  { id: 'CAM-041', name: 'North gate', scene: 'gate', state: 'SITUATION', tag: 'SIT-2041', people: '03', age: '41 ms', accent: 'amber' },
  { id: 'CAM-043', name: 'North corridor', scene: 'corridor', state: 'TRACKING', tag: 'P-014', people: '01', age: '38 ms', accent: 'cyan' },
  { id: 'CAM-012', name: 'Loading bay', scene: 'loading', state: 'REVIEW', tag: 'SIT-2038', people: '02', age: '56 ms', accent: 'blue' },
  { id: 'CAM-007', name: 'Assembly floor', scene: 'floor', state: 'NORMAL', tag: '', people: '18', age: '43 ms', accent: 'green' },
  { id: 'CAM-031', name: 'South service road', scene: 'road', state: 'GAP', tag: 'OFFLINE', people: '—', age: '16m', accent: 'steel' },
  { id: 'CAM-018', name: 'Staff entrance', scene: 'entrance', state: 'NORMAL', tag: '', people: '07', age: '39 ms', accent: 'green' },
]

const evidence = [
  { type: 'RAW', label: 'CAM-041 / 01:21:14–01:21:42', detail: 'Original video segment', color: 'fact' },
  { type: 'DERIVED', label: 'Track T-041 / Zone R2', detail: 'Boundary crossing + dwell', color: 'derived' },
  { type: 'INFERENCE', label: 'Possible continuity / 0.87', detail: 'CAM-041 → CAM-043', color: 'inference' },
]

const initialSites = [
  {
    id: 'northstar-a',
    name: 'Northstar Logistics / A',
    organization: 'Northstar Logistics',
    workspace: 'Operations / India West',
    region: 'Pune, Maharashtra',
    status: 'Operational',
    tone: 'green',
    camerasOnline: 47,
    camerasTotal: 48,
    activeSituations: 4,
    setup: 86,
    storage: '82% free',
    lastSync: '01:23:32',
    focus: 'North perimeter',
    description: 'Primary logistics and assembly site with the local gateway connected.',
  },
  {
    id: 'pinebridge-b',
    name: 'Pinebridge Distribution / B',
    organization: 'Northstar Logistics',
    workspace: 'Operations / India West',
    region: 'Nashik, Maharashtra',
    status: 'Setup',
    tone: 'blue',
    camerasOnline: 0,
    camerasTotal: 12,
    activeSituations: 0,
    setup: 42,
    storage: 'Not connected',
    lastSync: '—',
    focus: 'Connect first gateway',
    description: 'New site awaiting its first local camera gateway and zone configuration.',
  },
  {
    id: 'bharat-forge-c',
    name: 'Bharat Forge / C',
    organization: 'Northstar Logistics',
    workspace: 'Operations / India West',
    region: 'Aurangabad, Maharashtra',
    status: 'Degraded',
    tone: 'amber',
    camerasOnline: 14,
    camerasTotal: 16,
    activeSituations: 1,
    setup: 74,
    storage: '64% free',
    lastSync: '01:22:48',
    focus: '2 visibility gaps',
    description: 'Pilot site with two streams unavailable and one rule in shadow mode.',
  },
]

const workspaceMembers = [
  { initials: 'AK', name: 'Arjun Kapoor', email: 'arjun.kapoor@northstar.example', role: 'Workspace admin', scope: 'All sites', status: 'Active', tone: 'green' },
  { initials: 'NS', name: 'Neha Shah', email: 'neha.shah@northstar.example', role: 'Security supervisor', scope: 'Northstar / A, Bharat Forge / C', status: 'Active', tone: 'green' },
  { initials: 'RM', name: 'Rohan Mehta', email: 'rohan.mehta@northstar.example', role: 'Investigator', scope: 'Northstar / A', status: 'Active', tone: 'green' },
  { initials: 'PD', name: 'Priya Deshmukh', email: 'priya.deshmukh@northstar.example', role: 'Operator', scope: 'Northstar / A', status: 'Invited', tone: 'amber' },
]

const activationSteps = [
  { number: '01', label: 'Workspace profile', detail: 'Organization and region confirmed', status: 'DONE' },
  { number: '02', label: 'Invite operating team', detail: 'Add supervisors, investigators, and operators', status: 'NEXT' },
  { number: '03', label: 'Connect a site gateway', detail: 'Keep streams and evidence on the local network', status: 'NEXT' },
  { number: '04', label: 'Define zones and policies', detail: 'Configure the first review-only workflow', status: 'READY' },
  { number: '05', label: 'Run a shadow-mode review', detail: 'Measure alert volume before activation', status: 'LOCKED' },
]

const situationContext = {
  'SIT-2041': {
    observed: 'Boundary crossing and extended dwell in a restricted zone.',
    inferred: 'Activity is unusual for this zone and time window.',
    uncertainty: 'Access event may be delayed. Continuity on CAM-043 is unconfirmed.',
    quality: 'Good',
    model: 'vision-0.4.2',
    evidence,
  },
  'SIT-2038': {
    observed: 'Package-like object remained stationary after the associated person departed.',
    inferred: 'Object persistence exceeds the configured review threshold.',
    uncertainty: 'Ownership and object contents are not established from video evidence.',
    quality: 'Good',
    model: 'vision-0.4.2',
    evidence: [
      { type: 'RAW', label: 'CAM-012 / 01:18:42–01:21:54', detail: 'Original video segment', color: 'fact' },
      { type: 'DERIVED', label: 'Track O-017 / Dock 04', detail: 'Stationarity + owner departure', color: 'derived' },
      { type: 'INFERENCE', label: 'Persistence / 0.78', detail: 'Review threshold exceeded', color: 'inference' },
    ],
  },
  'SIT-2035': {
    observed: 'Movement volume is above the weekday baseline for this shift window.',
    inferred: 'Activity deviation may be related to an unlogged operational change.',
    uncertainty: 'No intent or cause is established. Baseline coverage is incomplete.',
    quality: 'Moderate',
    model: 'baseline-0.2.1',
    evidence: [
      { type: 'RAW', label: 'CAM-007 / 00:58:00–01:21:00', detail: 'Original video segments', color: 'fact' },
      { type: 'DERIVED', label: 'Flow F-007 / Gate C', detail: 'Count vs weekday baseline', color: 'derived' },
      { type: 'INFERENCE', label: 'Deviation / 0.64', detail: 'Above expected movement band', color: 'inference' },
    ],
  },
  'SIT-2029': {
    observed: 'The last usable frame from CAM-031 is older than the configured freshness window.',
    inferred: 'Coverage is degraded; downstream conclusions may be incomplete.',
    uncertainty: 'No current visual observation is available while the stream is unavailable.',
    quality: 'Unavailable',
    model: 'ingestion-health-0.1.0',
    evidence: [
      { type: 'RAW', label: 'CAM-031 / 01:06:31', detail: 'Last available frame', color: 'fact' },
      { type: 'DERIVED', label: 'Frame age / 16m', detail: 'Freshness threshold exceeded', color: 'derived' },
    ],
  },
}

function App() {
  const [activeNav, setActiveNav] = useState('Command')
  const [selectedSituation, setSelectedSituation] = useState(situations[0])
  const [selectedCamera, setSelectedCamera] = useState(cameras[0])
  const [sites, setSites] = useState(initialSites)
  const [activeSite, setActiveSite] = useState(initialSites[0])
  const [filter, setFilter] = useState('ALL')
  const [isCommandOpen, setIsCommandOpen] = useState(false)
  const [isBriefingOpen, setIsBriefingOpen] = useState(false)
  const [isWorkspaceOpen, setIsWorkspaceOpen] = useState(false)
  const [isAccountOpen, setIsAccountOpen] = useState(false)
  const [acknowledgedIds, setAcknowledgedIds] = useState({})

  useEffect(() => {
    const handleKeyDown = (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setIsCommandOpen(true)
        setIsAccountOpen(false)
        setIsWorkspaceOpen(false)
      }
      if (event.key === 'Escape') {
        setIsCommandOpen(false)
        setIsBriefingOpen(false)
        setIsWorkspaceOpen(false)
        setIsAccountOpen(false)
      }
      if (isCommandOpen && event.target.tagName !== 'INPUT') {
        const quickAction = { '1': 'Situations', '2': 'Investigate', '3': 'Map', '4': 'System' }[event.key]
        if (quickAction) {
          setActiveNav(quickAction)
          setIsCommandOpen(false)
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isCommandOpen])

  const navigateTo = (destination) => {
    setActiveNav(destination)
    setIsCommandOpen(false)
    setIsWorkspaceOpen(false)
    setIsAccountOpen(false)
  }

  const selectSite = (site) => {
    setActiveSite(site)
    setSelectedSituation(situations[0])
    setSelectedCamera(cameras[0])
    setIsWorkspaceOpen(false)
    setIsAccountOpen(false)
    setActiveNav('Command')
  }

  const createSite = (siteName, region) => {
    const newSite = {
      id: `site-${Date.now()}`,
      name: siteName,
      organization: activeSite.organization,
      workspace: activeSite.workspace,
      region,
      status: 'Setup',
      tone: 'blue',
      camerasOnline: 0,
      camerasTotal: 0,
      activeSituations: 0,
      setup: 18,
      storage: 'Not connected',
      lastSync: '—',
      focus: 'Connect first gateway',
      description: 'New site created in the local simulation workspace. Connect a gateway to begin.',
    }
    setSites((current) => [...current, newSite])
    setActiveSite(newSite)
    setActiveNav('Command')
  }

  const filteredSituations = useMemo(() => {
    if (filter === 'ALL') return situations
    return situations.filter((item) => item.priority === filter || item.status === filter)
  }, [filter])

  const handleSituation = (situation) => {
    setSelectedSituation(situation)
  }

  return (
    <div className="app-shell">
      <Sidebar activeNav={activeNav} activeSite={activeSite} setActiveNav={setActiveNav} setIsCommandOpen={setIsCommandOpen} onNavigate={navigateTo} />
      <div className="app-frame">
        <Topbar activeSite={activeSite} sites={sites} setIsCommandOpen={setIsCommandOpen} setIsBriefingOpen={setIsBriefingOpen} isWorkspaceOpen={isWorkspaceOpen} setIsWorkspaceOpen={setIsWorkspaceOpen} isAccountOpen={isAccountOpen} setIsAccountOpen={setIsAccountOpen} onSelectSite={selectSite} onNavigate={navigateTo} />
        <main className="main-content">
          {activeNav === 'Command' ? activeSite.id === initialSites[0].id ? <>
          <div className="page-heading">
            <div>
              <div className="eyebrow"><span className="eyebrow-mark" /> SURAKSHA / OPERATIONS</div>
              <h1>Command</h1>
              <p>Current site picture, prioritized situations, and system visibility.</p>
            </div>
            <div className="heading-actions">
              <button className="ghost-button" onClick={() => setIsBriefingOpen(true)}><MessageSquareText size={15} /> Shift brief</button>
              <button className="primary-button" onClick={() => setIsCommandOpen(true)}><Command size={15} /> Command palette <span className="key-hint">⌘ K</span></button>
            </div>
          </div>

          <div className="mission-strip">
            <div className="mission-main">
              <div className="live-orb"><span /></div>
              <div>
                <div className="micro-label">SITE SITUATION</div>
                <strong>One active situation requires attention</strong>
              </div>
            </div>
            <div className="mission-items">
              <div><span>FOCUS</span><b>North perimeter</b></div>
              <div><span>LAST CHANGE</span><b>02m 18s ago</b></div>
              <div><span>VISIBILITY</span><b className="success-text"><i /> 47 / 48 online</b></div>
            </div>
          </div>

          <div className="content-grid">
            <section className="primary-column">
              <section className="panel situation-panel">
                <div className="panel-header">
                  <div>
                    <div className="section-kicker">ATTENTION QUEUE</div>
                    <h2>Situations</h2>
                  </div>
                  <div className="queue-controls">
                    {['ALL', 'HIGH', 'MEDIUM', 'DEGRADED'].map((item) => (
                      <button key={item} className={`filter-button ${filter === item ? 'active' : ''}`} onClick={() => setFilter(item)}>{item}</button>
                    ))}
                  </div>
                </div>
                <div className="queue-meta"><span>{filteredSituations.length} of {situations.length} situations</span><span className="dot-separator" /> <span>sorted by operational priority</span></div>
                <div className="situation-list">
                  {filteredSituations.map((situation) => (
                    <SituationRow key={situation.id} situation={situation} selected={selectedSituation.id === situation.id} onClick={() => handleSituation(situation)} />
                  ))}
                  {filteredSituations.length === 0 && <div className="empty-state"><Search size={20} /><span>No situations in this view.</span></div>}
                </div>
              </section>

              <CameraWall cameras={cameras} selectedCamera={selectedCamera} setSelectedCamera={setSelectedCamera} />
            </section>

            <aside className="secondary-column">
              <SituationDetail situation={selectedSituation} acknowledged={Boolean(acknowledgedIds[selectedSituation.id])} setAcknowledged={(value) => setAcknowledgedIds((current) => ({ ...current, [selectedSituation.id]: value }))} onNavigate={navigateTo} />
              <SystemHealth />
            </aside>
          </div>
          </> : <SiteActivationView site={activeSite} onNavigate={navigateTo} />
          : <WorkspaceRouter activeNav={activeNav} activeSite={activeSite} sites={sites} selectedSituation={selectedSituation} selectedCamera={selectedCamera} setSelectedCamera={setSelectedCamera} onNavigate={navigateTo} onSelectSite={selectSite} onSelectSituation={handleSituation} onCreateSite={createSite} />}
        </main>
        <footer className="app-footer">
          <div><span className="footer-dot" /> SIMULATION / LOCAL WORKSTATION</div>
          <div className="footer-right"><span>All values are demonstration data</span><span className="dot-separator" /><span>Last sync 01:23:32</span></div>
        </footer>
      </div>
      {isCommandOpen && <CommandPalette close={() => setIsCommandOpen(false)} onNavigate={navigateTo} />}
      {isBriefingOpen && <ShiftBrief close={() => setIsBriefingOpen(false)} />}
    </div>
  )
}

function WorkspaceRouter({ activeNav, activeSite, sites, selectedSituation, selectedCamera, setSelectedCamera, onNavigate, onSelectSite, onSelectSituation, onCreateSite }) {
  if (activeNav === 'Investigate') {
    return <InvestigationWorkspace situation={selectedSituation} onNavigate={onNavigate} />
  }

  if (activeNav === 'Live') {
    return <LiveWorkspace selectedCamera={selectedCamera} setSelectedCamera={setSelectedCamera} onNavigate={onNavigate} />
  }

  if (activeNav === 'Situations') {
    return <SituationsWorkspace selectedSituation={selectedSituation} onSelectSituation={onSelectSituation} onNavigate={onNavigate} />
  }

  if (activeNav === 'Sites') {
    return <SitesPortfolio sites={sites} activeSite={activeSite} onSelectSite={onSelectSite} onNavigate={onNavigate} onCreateSite={onCreateSite} />
  }

  if (activeNav === 'Administration') {
    return <AdministrationWorkspace activeSite={activeSite} sites={sites} onNavigate={onNavigate} />
  }

  const copy = {
    Situations: ['Situations', 'Review the active queue, dispositions, and unresolved operational leads.', 'The situation queue is ready. Select an item to inspect its evidence chain.'],
    Entities: ['Entities', 'Persistent visual memory across people, objects, vehicles, cameras, and zones.', 'Entity history will appear here once the local observation store is connected.'],
    Map: ['Operational map', 'Spatial context for cameras, zones, situations, and response units.', 'The site topology is prepared for camera and zone geometry.'],
    Evidence: ['Evidence', 'Raw, derived, inferred, and interpreted artifacts with provenance.', 'No evidence package is open. Choose an incident or investigation to begin.'],
    Cameras: ['Cameras', 'Stream health, coverage, calibration, and camera topology.', 'Camera inventory is available in local simulation mode.'],
    System: ['System visibility', 'Ingestion, vision services, storage, and coverage state.', 'All demonstration services are local and explicitly marked as simulation.'],
    Models: ['Models', 'Model versions, validation status, latency, and deployment history.', 'No production model registry is connected yet.'],
  }
  const [title, description, message] = copy[activeNav] || copy.Situations

  return <WorkspacePlaceholder title={title} description={description} message={message} onNavigate={onNavigate} />
}

function SiteActivationView({ site, onNavigate }) {
  return <div className="workspace-page activation-page">
    <WorkspaceHeader eyebrow="SURAKSHA / SITE ACTIVATION" title={site.name} description="This customer site is part of the workspace, but its local intelligence layer is not connected yet." actions={<><button className="ghost-button" onClick={() => onNavigate('Sites')}><Building2 size={15} /> Site portfolio</button><button className="primary-button" onClick={() => onNavigate('Administration')}><Settings2 size={15} /> Workspace setup</button></>} />
    <div className="activation-hero panel"><div className="activation-hero-mark"><Server size={22} /></div><div><div className="section-kicker">SITE STATUS / {site.status.toUpperCase()}</div><h2>Connect the first local gateway</h2><p>{site.description} No camera or situation data is shown for this site until a source is explicitly connected.</p></div><div className="activation-hero-progress"><strong>{site.setup}%</strong><span>setup complete</span></div></div>
    <div className="activation-layout"><ActivationChecklist /><section className="panel activation-notes"><div className="panel-header compact"><div><div className="section-kicker">DEPLOYMENT BOUNDARY</div><h2>Ready for a controlled pilot</h2></div><Shield size={17} className="muted-icon" /></div><div className="activation-note-list"><div><span className="activation-note-index">01</span><p><strong>Local-first by default.</strong> Streams, evidence, and operator activity stay on the site workstation in this simulation.</p></div><div><span className="activation-note-index">02</span><p><strong>Shadow mode first.</strong> Configure review-only rules and measure alert volume before activating notifications.</p></div><div><span className="activation-note-index">03</span><p><strong>Human decision support.</strong> The workspace will label facts, inferences, and uncertainty instead of declaring intent.</p></div></div><button className="primary-button full" onClick={() => onNavigate('Administration')}><KeyRound size={15} /> Review deployment controls</button></section></div>
  </div>
}

function SitesPortfolio({ sites, activeSite, onSelectSite, onNavigate, onCreateSite }) {
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [isAddOpen, setIsAddOpen] = useState(false)
  const visibleSites = sites.filter((site) => {
    const matchesQuery = `${site.name} ${site.region} ${site.workspace}`.toLowerCase().includes(query.toLowerCase())
    const matchesStatus = statusFilter === 'ALL' || site.status.toUpperCase() === statusFilter
    return matchesQuery && matchesStatus
  })

  return <div className="workspace-page sites-page">
    <WorkspaceHeader eyebrow="SURAKSHA / CUSTOMER WORKSPACE" title="Site portfolio" description="Manage the physical environments connected to this organization without mixing customer context or evidence boundaries." actions={<><button className="ghost-button" onClick={() => onNavigate('Administration')}><Settings2 size={15} /> Administration</button><button className="primary-button" onClick={() => setIsAddOpen(true)}><Plus size={15} /> Add site</button></>} />
    <div className="portfolio-summary"><div><span className="micro-label">ORGANIZATION</span><strong>Northstar Logistics</strong><p>Operations / India West <span className="dot-separator" /> India-first pilot workspace</p></div><div className="portfolio-summary-stats"><div><span>SITES</span><b>{sites.length} / 5</b></div><div><span>CONNECTED CAMERAS</span><b>61 / 76</b></div><div><span>PLAN</span><b>Founding pilot</b></div></div></div>
    <section className="panel portfolio-panel"><div className="portfolio-toolbar"><div className="portfolio-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search sites, regions, workspaces" /></div><div className="portfolio-filters">{['ALL', 'OPERATIONAL', 'DEGRADED', 'SETUP'].map((filter) => <button key={filter} className={`filter-button ${statusFilter === filter ? 'active' : ''}`} onClick={() => setStatusFilter(filter)}>{filter}</button>)}</div></div><div className="site-card-grid">{visibleSites.map((site) => <SiteCard key={site.id} site={site} active={site.id === activeSite.id} onSelect={() => onSelectSite(site)} />)}{visibleSites.length === 0 && <div className="portfolio-empty"><Search size={18} /><span>No sites match this view.</span></div>}</div></section>
    <div className="portfolio-onboarding"><div className="portfolio-onboarding-icon"><Sparkles size={17} /></div><div><strong>Activation is intentionally staged</strong><p>Invite the operating team, connect one gateway, then run the first policy in shadow mode before production alerts.</p></div><button className="text-button" onClick={() => onNavigate('Administration')}>Open setup plan <ArrowUpRight size={14} /></button></div>
    {isAddOpen && <SiteCreationDialog close={() => setIsAddOpen(false)} onCreate={(name, region) => { onCreateSite(name, region); setIsAddOpen(false) }} />}
  </div>
}

function SiteCard({ site, active, onSelect }) {
  const statusClass = site.status.toLowerCase()
  return <button className={`site-card ${active ? 'active' : ''}`} onClick={onSelect}><div className="site-card-top"><div className="site-card-icon"><Building2 size={17} /></div><span className={`site-status ${statusClass}`}><i /> {site.status}</span></div><div className="site-card-title"><strong>{site.name}</strong><span>{site.region}</span></div><p>{site.description}</p><div className="site-card-metrics"><div><span>CAMERAS</span><b>{site.camerasOnline} / {site.camerasTotal}</b></div><div><span>SITUATIONS</span><b>{site.activeSituations}</b></div><div><span>SETUP</span><b>{site.setup}%</b></div></div><div className="site-card-progress"><span style={{ width: `${site.setup}%` }} /></div><div className="site-card-foot"><span className="mono">{site.lastSync === '—' ? 'NOT SYNCED' : `SYNC ${site.lastSync}`}</span><span>{site.focus}</span><ChevronRight size={14} /></div></button>
}

function SiteCreationDialog({ close, onCreate }) {
  const [name, setName] = useState('')
  const [region, setRegion] = useState('')
  const canCreate = name.trim() && region.trim()
  return <div className="overlay" onMouseDown={close}><div className="site-dialog" onMouseDown={(event) => event.stopPropagation()}><div className="brief-head"><div><div className="section-kicker">CUSTOMER WORKSPACE / NEW SITE</div><h2>Add a site</h2></div><button className="icon-button subtle" onClick={close} aria-label="Close add site dialog"><X size={17} /></button></div><p className="site-dialog-copy">Create the site record first. Streams and evidence remain disconnected until a local gateway is configured.</p><label className="field-label">SITE NAME<input value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Northstar Logistics / B" autoFocus /></label><label className="field-label">REGION<input value={region} onChange={(event) => setRegion(event.target.value)} placeholder="e.g. Bengaluru, Karnataka" /></label><div className="brief-actions"><button className="ghost-button" onClick={close}>Cancel</button><button className="primary-button" disabled={!canCreate} onClick={() => onCreate(name.trim(), region.trim())}><Plus size={15} /> Create site record</button></div></div></div>
}

function ActivationChecklist() {
  return <section className="panel activation-checklist"><div className="panel-header compact"><div><div className="section-kicker">ACTIVATION PATH</div><h2>Bring one site online safely</h2></div><span className="activation-count">1 / 5</span></div><div className="activation-step-list">{activationSteps.map((step) => <div key={step.number} className={`activation-step ${step.status.toLowerCase()}`}><span className="activation-step-number">{step.status === 'DONE' ? <Check size={12} /> : step.number}</span><div><strong>{step.label}</strong><p>{step.detail}</p></div><span className="activation-step-status">{step.status}</span></div>)}</div></section>
}

function AdministrationWorkspace({ activeSite, sites, onNavigate }) {
  const [activeTab, setActiveTab] = useState('overview')
  const [inviteSent, setInviteSent] = useState(false)
  const tabs = [{ id: 'overview', label: 'Workspace overview', icon: Building2 }, { id: 'members', label: 'Members & roles', icon: Users }, { id: 'integrations', label: 'Integrations', icon: PlugIcon }, { id: 'audit', label: 'Audit history', icon: Shield }]
  return <div className="workspace-page admin-page">
    <WorkspaceHeader eyebrow="SURAKSHA / ADMINISTRATION" title="Workspace administration" description="Control organization context, site access, deployment boundaries, and plan usage from one customer-owned surface." actions={<><button className="ghost-button" onClick={() => onNavigate('Sites')}><Building2 size={15} /> Site portfolio</button><button className="primary-button" onClick={() => setInviteSent(true)}><UserPlus size={15} /> Invite teammate</button></>} />
    <div className="admin-context-strip"><div><span className="micro-label">ORGANIZATION</span><strong>Northstar Logistics</strong><span>Operations / India West</span></div><div><span className="micro-label">ACTIVE SITE</span><strong>{activeSite.name}</strong><span>{activeSite.region}</span></div><div><span className="micro-label">ROLE</span><strong>Workspace admin</strong><span>All sites · local simulation</span></div></div>
    {inviteSent && <div className="admin-notice"><Check size={15} /><span>Invitation staged for the local simulation. Connect an identity provider to send real invitations.</span><button className="icon-button" onClick={() => setInviteSent(false)} aria-label="Dismiss invitation notice"><X size={15} /></button></div>}
    <div className="admin-tabs" role="tablist">{tabs.map(({ id, label, icon: Icon }) => <button key={id} className={`admin-tab ${activeTab === id ? 'active' : ''}`} role="tab" aria-selected={activeTab === id} onClick={() => setActiveTab(id)}><Icon size={15} />{label}</button>)}</div>
    {activeTab === 'overview' && <div className="admin-layout"><div className="admin-main"><section className="panel admin-profile-panel"><div className="panel-header compact"><div><div className="section-kicker">TENANT PROFILE</div><h2>Northstar Logistics</h2></div><span className="profile-code mono">ORG-NSTAR-001</span></div><div className="profile-grid"><Fact label="WORKSPACE" value="Operations / India West" /><Fact label="REGION" value="India · IST" /><Fact label="DEPLOYMENT" value="Local-first / workstation" /><Fact label="DATA MODE" value="Simulation only" /><Fact label="RETENTION" value="30 days · configurable" /><Fact label="IDENTITY" value="Closed galleries only" /></div></section><ActivationChecklist /></div><aside className="admin-side"><UsagePlanCard sites={sites} /><section className="panel admin-boundary-panel"><div className="panel-header compact"><div><div className="section-kicker">ACTIVE SITE BOUNDARY</div><h2>{activeSite.name}</h2></div><Server size={16} className="muted-icon" /></div><div className="boundary-list"><span><i className="boundary-dot green" /> {activeSite.camerasOnline} / {activeSite.camerasTotal} camera sources</span><span><i className="boundary-dot cyan" /> Evidence remains local</span><span><i className="boundary-dot amber" /> Rules start in shadow mode</span></div><button className="ghost-button full" onClick={() => onNavigate('Sites')}><Building2 size={15} /> Manage site portfolio</button></section></aside></div>}
    {activeTab === 'members' && <MembersPanel inviteSent={inviteSent} setInviteSent={setInviteSent} />}
    {activeTab === 'integrations' && <IntegrationsPanel />}
    {activeTab === 'audit' && <AuditPanel />}
  </div>
}

function UsagePlanCard({ sites }) {
  return <section className="panel usage-panel"><div className="panel-header compact"><div><div className="section-kicker">PLAN & CAPACITY</div><h2>Founding pilot</h2></div><CreditCard size={16} className="muted-icon" /></div><div className="usage-renewal"><span>Evaluation workspace</span><strong>Review before pilot launch</strong></div><UsageMeter label="Sites" value={`${sites.length} / 5`} percentage={(sites.length / 5) * 100} /><UsageMeter label="Seats" value="4 / 10" percentage={40} /><UsageMeter label="Evidence storage" value="18 GB / 100 GB" percentage={18} /><div className="usage-foot"><span>Usage is demonstration data</span><button className="text-button">Contact sales <ArrowUpRight size={13} /></button></div></section>
}

function UsageMeter({ label, value, percentage }) {
  return <div className="usage-meter"><div><span>{label}</span><b>{value}</b></div><div className="usage-track"><span style={{ width: `${Math.min(100, percentage)}%` }} /></div></div>
}

function MembersPanel({ inviteSent, setInviteSent }) {
  return <div className="admin-single-panel"><section className="panel members-panel"><div className="panel-header"><div><div className="section-kicker">ACCESS CONTROL</div><h2>Members & roles</h2></div><button className="primary-button" onClick={() => setInviteSent(true)}><UserPlus size={15} /> Invite member</button></div><div className="member-table">{workspaceMembers.map((member) => <div className="member-row" key={member.email}><div className="member-avatar">{member.initials}</div><div className="member-identity"><strong>{member.name}</strong><span>{member.email}</span></div><div className="member-role"><strong>{member.role}</strong><span>{member.scope}</span></div><span className={`member-status ${member.tone}`}><i />{member.status}</span><button className="icon-button subtle" aria-label={`Open actions for ${member.name}`}><MoreHorizontal size={16} /></button></div>)}</div><div className="panel-inline-note"><Shield size={15} /><span>Role scope is site-aware. Identity, evidence export, and policy changes are recorded in the audit history.</span></div>{inviteSent && <div className="member-invite-state"><Check size={15} /><span>Invite staged. Connect SSO/SCIM or an identity provider before sending real email.</span></div>}</section></div>
}

function IntegrationsPanel() {
  const integrations = [{ icon: Server, name: 'Local camera gateway', detail: 'RTSP / ONVIF adapter on the customer network', status: 'READY FOR SETUP', tone: 'blue' }, { icon: Shield, name: 'Identity provider', detail: 'SAML / OIDC / SCIM for enterprise access', status: 'NOT CONNECTED', tone: 'steel' }, { icon: KeyRound, name: 'API access', detail: 'Scoped keys for approved site and evidence workflows', status: 'CONTROLLED PREVIEW', tone: 'amber' }]
  return <div className="admin-single-panel"><section className="panel integration-panel"><div className="panel-header"><div><div className="section-kicker">SYSTEM CONNECTIONS</div><h2>Integrations</h2></div><span className="mono panel-meta">LOCAL-FIRST</span></div><div className="integration-list">{integrations.map(({ icon: Icon, name, detail, status, tone }) => <div className="integration-row" key={name}><div className="integration-icon"><Icon size={17} /></div><div><strong>{name}</strong><p>{detail}</p></div><span className={`integration-status ${tone}`}>{status}</span><button className="ghost-button">Review <ArrowUpRight size={13} /></button></div>)}</div><div className="panel-inline-note"><Shield size={15} /><span>No integration uploads data in this simulation. Production connections require customer-owned credentials and explicit scope.</span></div></section></div>
}

function AuditPanel() {
  const entries = [{ time: '01:22:48', actor: 'Arjun Kapoor', action: 'Opened workspace administration', scope: 'Organization' }, { time: '01:18:04', actor: 'Neha Shah', action: 'Acknowledged SIT-2041', scope: 'Northstar Logistics / A' }, { time: '00:54:11', actor: 'Arjun Kapoor', action: 'Changed R2 policy to shadow mode', scope: 'Northstar Logistics / A' }, { time: 'Yesterday', actor: 'System', action: 'Detected visibility gap on CAM-031', scope: 'Northstar Logistics / A' }]
  return <div className="admin-single-panel"><section className="panel audit-panel"><div className="panel-header"><div><div className="section-kicker">GOVERNANCE / IMMUTABLE APPEND</div><h2>Audit history</h2></div><button className="ghost-button"><ArrowUpRight size={14} /> Export log</button></div><div className="audit-list">{entries.map((entry) => <div className="audit-row" key={`${entry.time}-${entry.action}`}><span className="audit-time mono">{entry.time}</span><div className="audit-node"><span /></div><div><strong>{entry.action}</strong><p>{entry.actor} <span className="dot-separator" /> {entry.scope}</p></div></div>)}</div><div className="panel-inline-note"><Shield size={15} /><span>Audit values are demonstration records. Production audit events should be append-only and exportable for review.</span></div></section></div>
}

function PlugIcon(props) {
  return <Activity {...props} />
}

function SituationsWorkspace({ selectedSituation, onSelectSituation, onNavigate }) {
  const [filter, setFilter] = useState('ALL')
  const [acknowledgedIds, setAcknowledgedIds] = useState({})
  const filteredSituations = filter === 'ALL' ? situations : situations.filter((item) => item.priority === filter || item.status === filter)
  return <div className="workspace-page situations-page"><WorkspaceHeader eyebrow="SURAKSHA / SITUATION REVIEW" title="Situations" description="One canonical queue for operational leads, human disposition, and the evidence needed to decide what happens next." actions={<><button className="ghost-button" onClick={() => onNavigate('Command')}><Crosshair size={15} /> Command</button><button className="primary-button" onClick={() => onNavigate('Investigate')}><FileSearch size={15} /> Open investigation</button></>} /><div className="situations-layout"><section className="panel situation-panel"><div className="panel-header"><div><div className="section-kicker">ATTENTION QUEUE</div><h2>All site situations</h2></div><div className="queue-controls">{['ALL', 'HIGH', 'MEDIUM', 'DEGRADED'].map((item) => <button key={item} className={`filter-button ${filter === item ? 'active' : ''}`} onClick={() => setFilter(item)}>{item}</button>)}</div></div><div className="queue-meta"><span>{filteredSituations.length} of {situations.length} situations</span><span className="dot-separator" /><span>site-scoped / {selectedSituation.id} selected</span></div><div className="situation-list">{filteredSituations.map((situation) => <SituationRow key={situation.id} situation={situation} selected={selectedSituation.id === situation.id} onClick={() => onSelectSituation(situation)} />)}</div></section><aside className="situation-review-side"><SituationDetail situation={selectedSituation} acknowledged={Boolean(acknowledgedIds[selectedSituation.id])} setAcknowledged={(value) => setAcknowledgedIds((current) => ({ ...current, [selectedSituation.id]: value }))} onNavigate={onNavigate} /><SystemHealth /></aside></div></div>
}

function WorkspaceHeader({ eyebrow, title, description, actions }) {
  return <div className="workspace-heading"><div><div className="eyebrow"><span className="eyebrow-mark" /> {eyebrow}</div><h1>{title}</h1><p>{description}</p></div><div className="heading-actions">{actions}</div></div>
}

function WorkspacePlaceholder({ title, description, message, onNavigate }) {
  return <div className="workspace-page"><WorkspaceHeader eyebrow={`SURAKSHA / ${title.toUpperCase()}`} title={title} description={description} actions={<button className="primary-button" onClick={() => onNavigate('Investigate')}><FileSearch size={15} /> Open investigation</button>} /><section className="panel workspace-empty"><div className="workspace-empty-mark"><Layers3 size={23} /></div><div className="section-kicker">WORKSPACE READY</div><h2>{message}</h2><p>This surface is intentionally quiet until a real local data source is connected. Simulation state remains visible so it cannot be mistaken for production telemetry.</p><button className="ghost-button" onClick={() => onNavigate('Command')}><Crosshair size={15} /> Return to command</button></section></div>
}

function InvestigationWorkspace({ situation, onNavigate }) {
  const [activeEvent, setActiveEvent] = useState('zone')
  const context = situationContext[situation.id] || situationContext['SIT-2041']
  const linkedCameras = situation.cameras.length ? situation.cameras : ['CAM-031']
  const viewCameras = [...linkedCameras, ...cameras.map((camera) => camera.id)].filter((cameraId, index, list) => list.indexOf(cameraId) === index).slice(0, 3)
  const cameraName = (cameraId) => cameras.find((camera) => camera.id === cameraId)?.name || 'Related context'

  const events = [
    { id: 'entry', time: '01:18:02', title: 'Observation', detail: 'Person-like entity detected on CAM-041', tone: 'fact' },
    { id: 'track', time: '01:18:05', title: 'Track created', detail: 'T-041 quality: good', tone: 'derived' },
    { id: 'zone', time: '01:20:21', title: 'Zone crossing', detail: 'Restricted boundary R2 crossed', tone: 'fact' },
    { id: 'object', time: '01:20:43', title: 'Object interaction', detail: 'Possible interaction with O-021', tone: 'inference' },
    { id: 'persistence', time: '01:21:14', title: 'Situation correlated', detail: 'Persistent object after departure', tone: 'inference' },
  ]

  return <div className="workspace-page investigation-page">
    <WorkspaceHeader eyebrow="SURAKSHA / RECONSTRUCTION" title="Investigation" description="Reconstruct one situation across time, cameras, entities, and evidence." actions={<><button className="ghost-button" onClick={() => onNavigate('Command')}><Crosshair size={15} /> Command</button><button className="primary-button"><ShieldCheck size={15} /> Export case</button></>} />
    <div className="case-banner"><div><div className="section-kicker">OPEN CASE / {situation.id}</div><h2>{situation.type.toLowerCase().replace(/\b\w/g, (char) => char.toUpperCase())}</h2><p>{situation.title} <span className="dot-separator" /> Sequence reconstructed from 14 observations across {viewCameras.length} cameras.</p></div><div className="case-banner-meta"><StatusPill tone={situation.tone} label={situation.priority} /><span className="mono">01:18:02 — 01:22:06 IST</span></div></div>
    <div className="investigation-layout">
      <section className="investigation-main">
        <div className="panel synchronized-panel"><div className="panel-header"><div><div className="section-kicker">SYNCHRONIZED VIEW</div><h2>Camera evidence</h2></div><div className="sync-controls"><span className="sync-live"><i /> SYNCED</span><button className="icon-button subtle" aria-label="Playback controls"><Play size={15} /></button><button className="icon-button subtle" aria-label="Timeline settings"><SlidersHorizontal size={15} /></button></div></div><div className="evidence-camera-grid"><InvestigationVideo camera={viewCameras[0]} label={cameraName(viewCameras[0])} state="PRIMARY SOURCE" selected={activeEvent === 'entry'} onClick={() => setActiveEvent('entry')} /><InvestigationVideo camera={viewCameras[1] || viewCameras[0]} label={cameraName(viewCameras[1] || viewCameras[0])} state="RELATED VIEW" selected={activeEvent === 'track'} onClick={() => setActiveEvent('track')} /><InvestigationVideo camera={viewCameras[2] || viewCameras[0]} label={cameraName(viewCameras[2] || viewCameras[0])} state="RELATED CONTEXT" selected={activeEvent === 'object'} onClick={() => setActiveEvent('object')} /></div><div className="video-controls"><span className="mono">01:20:21.442</span><div className="playback-line"><span /><i /></div><span className="mono">1×</span><button className="text-button">Jump to live <ArrowUpRight size={14} /></button></div></div>
        <div className="panel reconstruction-panel"><div className="panel-header"><div><div className="section-kicker">MASTER TIMELINE</div><h2>Sequence reconstruction</h2></div><span className="timeline-count">{events.length} linked events</span></div><div className="event-timeline">{events.map((event) => <button key={event.id} className={`timeline-event ${activeEvent === event.id ? 'active' : ''}`} onClick={() => setActiveEvent(event.id)}><div className="timeline-time mono">{event.time}</div><div className={`timeline-node ${event.tone}`}><span /></div><div className="timeline-copy"><strong>{event.title}</strong><p>{event.detail}</p></div></button>)}</div></div>
      </section>
      <aside className="investigation-inspector">
        <section className="panel inspector-panel"><div className="panel-header compact"><div><div className="section-kicker">SELECTED EVENT</div><h2>{events.find((event) => event.id === activeEvent)?.title || 'Sequence'}</h2></div><span className="inspector-anchor"><Target size={15} /></span></div><div className="inspector-body"><div className="inspector-time mono">{events.find((event) => event.id === activeEvent)?.time || '01:21:14'} IST</div><p>{events.find((event) => event.id === activeEvent)?.detail || 'Select a timeline event to inspect its source and interpretation.'}</p><div className="inspector-divider" /><div className="block-title"><span className="block-rule" /> SUPPORTING SIGNALS</div><div className="support-list"><span><i className="fact-dot" /> Observed on source video</span><span><i className="derived-dot" /> Track and geometry available</span><span><i className="uncertain-dot" /> Continuity remains unconfirmed</span></div></div></section>
        <section className="panel relationship-panel"><div className="panel-header compact"><div><div className="section-kicker">RELATIONSHIP VIEW</div><h2>Situation graph</h2></div><GitBranch size={16} className="muted-icon" /></div><div className="relationship-graph"><div className="graph-node primary"><Fingerprint size={15} /><span>{situation.entities[0] || '—'}</span><small>entity</small></div><div className="graph-line line-a" /><div className="graph-node secondary top"><Camera size={14} /><span>{viewCameras[0]}</span><small>observed</small></div><div className="graph-node secondary bottom"><Target size={14} /><span>{situation.title.split(' / ')[1] || 'SITE CONTEXT'}</span><small>context</small></div><div className="graph-line line-b" /><div className="graph-node object"><Layers3 size={14} /><span>{situation.entities[1] || '—'}</span><small>related</small></div></div></section>
        <section className="panel inspector-evidence"><div className="panel-header compact"><div><div className="section-kicker">PROVENANCE</div><h2>Evidence chain</h2></div><ShieldCheck size={16} className="muted-icon" /></div><div className="inspector-evidence-list">{context.evidence.map((item) => <button key={item.label} className="inspector-evidence-row" onClick={() => setActiveEvent(item.color === 'fact' ? 'entry' : item.color === 'derived' ? 'track' : 'object')}><span className={`evidence-type ${item.color}`}>{item.type}</span><span><strong>{item.label}</strong><small>{item.detail}</small></span><ArrowUpRight size={13} /></button>)}</div></section>
      </aside>
    </div>
  </div>
}

function InvestigationVideo({ camera, label, state, selected, onClick }) {
  return <button className={`investigation-video ${selected ? 'selected' : ''}`} onClick={onClick}><div className="investigation-scene"><div className="scene-grid" /><div className="investigation-hud"><span className="mono">{camera}</span><span>{state}</span></div><div className="investigation-subject"><div className="subject-box"><span>P-014</span></div><div className="subject-trace" /></div><div className="investigation-time mono">01:20:21</div></div><div className="investigation-video-meta"><strong>{camera}</strong><span>{label}</span><ArrowUpRight size={13} /></div></button>
}

function LiveWorkspace({ selectedCamera, setSelectedCamera, onNavigate }) {
  return <div className="workspace-page live-page"><WorkspaceHeader eyebrow="SURAKSHA / LIVE SURFACE" title="Live" description="Attention-ranked camera surface with model state and immediate context." actions={<button className="ghost-button" onClick={() => onNavigate('Command')}><Crosshair size={15} /> Command</button>} /><div className="live-layout"><section className="panel live-hero-panel"><div className="panel-header"><div><div className="section-kicker">HERO CAMERA</div><h2>{selectedCamera.id} / {selectedCamera.name}</h2></div><span className="live-indicator"><i /> {selectedCamera.state}</span></div><div className="live-hero-scene scene-gate"><div className="scene-grid" /><div className="camera-scanline" /><div className="track-box box-one"><span>P-014</span></div><div className="track-box box-two"><span>O-021</span></div><div className="trajectory-line" /><div className="camera-overlay"><span className="camera-state amber"><i /> LIVE</span><span className="mono camera-timestamp">01:23:32</span></div><div className="live-hero-bottom"><span>DETECTIONS <b>03</b></span><span>TRACKS <b>02</b></span><span>ACTIVE EVENTS <b className="amber-text">01</b></span></div></div></section><aside className="live-side"><section className="panel live-state-panel"><div className="panel-header compact"><div><div className="section-kicker">MODEL STATE</div><h2>Vision services</h2></div><BrainCircuit size={16} className="muted-icon" /></div><div className="model-row"><span>Detection</span><b>Operational</b></div><div className="model-row"><span>Tracking</span><b>Operational</b></div><div className="model-row"><span>Pose</span><b className="muted-status">Unavailable</b></div><div className="model-row"><span>Re-ID</span><b className="amber-text">Unconfirmed</b></div><button className="ghost-button full" onClick={() => onNavigate('Investigate')}><FileSearch size={15} /> Investigate this view</button></section><section className="panel live-camera-list"><div className="panel-header compact"><div><div className="section-kicker">CAMERA SELECTOR</div><h2>Nearby views</h2></div></div>{cameras.slice(0, 4).map((camera) => <button key={camera.id} className={`nearby-camera ${camera.id === selectedCamera.id ? 'active' : ''}`} onClick={() => setSelectedCamera(camera)}><span className={`nearby-dot ${camera.accent}`} /><span><strong>{camera.id}</strong><small>{camera.name}</small></span><span className="mono">{camera.age}</span></button>)}</section></aside></div></div>
}

function Sidebar({ activeNav, activeSite, setActiveNav, setIsCommandOpen, onNavigate }) {
  const primary = [
    { label: 'Command', icon: Crosshair },
    { label: 'Live', icon: Video },
    { label: 'Situations', icon: AlertCircle, count: activeSite.activeSituations },
    { label: 'Investigate', icon: FileSearch },
    { label: 'Entities', icon: Fingerprint },
    { label: 'Map', icon: Map },
    { label: 'Evidence', icon: ShieldCheck },
  ]

  return (
    <aside className="sidebar">
      <div className="brand-lockup" aria-label="SURAKSHA home">
        <div className="brand-mark"><span>S</span></div>
        <div className="brand-name">SURAKSHA</div>
      </div>
      <button className="sidebar-command" aria-label="Open command palette" onClick={() => setIsCommandOpen(true)}><Command size={17} /><span>⌘K</span></button>
      <nav className="side-nav" aria-label="Primary">
        <div className="nav-label">OPERATIONS</div>
        {primary.map(({ label, icon: Icon, count }) => (
          <button key={label} className={`nav-item ${activeNav === label ? 'active' : ''}`} aria-current={activeNav === label ? 'page' : undefined} aria-label={label} onClick={() => setActiveNav(label)}>
            <Icon size={17} strokeWidth={1.7} />
            <span>{label}</span>
            {count && <em>{count}</em>}
          </button>
        ))}
      </nav>
      <div className="side-divider" />
      <nav className="side-nav side-nav-secondary" aria-label="Workspace and administration">
        <div className="nav-label">WORKSPACE</div>
        <button className={`nav-item ${activeNav === 'Sites' ? 'active' : ''}`} aria-current={activeNav === 'Sites' ? 'page' : undefined} onClick={() => setActiveNav('Sites')}><Building2 size={17} strokeWidth={1.7} /><span>Sites</span><em>{initialSites.length}</em></button>
        <button className={`nav-item ${activeNav === 'Cameras' ? 'active' : ''}`} aria-current={activeNav === 'Cameras' ? 'page' : undefined} onClick={() => setActiveNav('Cameras')}><Camera size={17} strokeWidth={1.7} /><span>Cameras</span></button>
        <button className={`nav-item ${activeNav === 'System' ? 'active' : ''}`} aria-current={activeNav === 'System' ? 'page' : undefined} onClick={() => setActiveNav('System')}><Gauge size={17} strokeWidth={1.7} /><span>System</span></button>
        <button className={`nav-item ${activeNav === 'Models' ? 'active' : ''}`} aria-current={activeNav === 'Models' ? 'page' : undefined} onClick={() => setActiveNav('Models')}><BrainCircuit size={17} strokeWidth={1.7} /><span>Models</span></button>
        <button className={`nav-item ${activeNav === 'Administration' ? 'active' : ''}`} aria-current={activeNav === 'Administration' ? 'page' : undefined} onClick={() => setActiveNav('Administration')}><Settings2 size={17} strokeWidth={1.7} /><span>Administration</span></button>
      </nav>
      <div className="sidebar-bottom">
        <button className="icon-button" aria-label="Open workspace help" onClick={() => onNavigate('Administration')}><CircleHelp size={17} /></button>
        <button className="icon-button" aria-label="Open administration" onClick={() => onNavigate('Administration')}><Settings2 size={17} /></button>
        <button className="operator-avatar" aria-label="Open account menu" onClick={() => onNavigate('Administration')}>AK</button>
      </div>
    </aside>
  )
}

function Topbar({ activeSite, sites, setIsCommandOpen, setIsBriefingOpen, isWorkspaceOpen, setIsWorkspaceOpen, isAccountOpen, setIsAccountOpen, onSelectSite, onNavigate }) {
  return (
    <header className="topbar">
      <div className="site-selector-wrap">
        <button className="site-selector" onClick={() => { setIsWorkspaceOpen((open) => !open); setIsAccountOpen(false) }} aria-expanded={isWorkspaceOpen} aria-label="Switch organization, workspace, or site">
          <div className="site-pin"><Layers3 size={15} /></div>
          <div><span className="micro-label">ACTIVE SITE</span><strong>{activeSite.name}</strong></div>
          <ChevronDown size={15} className={`muted-icon ${isWorkspaceOpen ? 'rotated' : ''}`} />
        </button>
        {isWorkspaceOpen && <WorkspaceSwitcher activeSite={activeSite} sites={sites} onSelectSite={onSelectSite} onNavigate={onNavigate} />}
      </div>
      <div className="topbar-center">
        <div className="simulation-badge"><span className="simulation-dot" /> SIMULATION</div>
        <span className="topbar-separator" />
        <span className="mono topbar-time">01:23:32 <small>IST</small></span>
      </div>
      <div className="topbar-actions">
        <button className="topbar-search" onClick={() => setIsCommandOpen(true)}><Search size={15} /><span>Search situations, entities, evidence</span><kbd>⌘ K</kbd></button>
        <button className="top-icon" aria-label="Open shift brief" onClick={() => setIsBriefingOpen(true)}><Bell size={17} /><i className="notification-dot" /></button>
        <div className="account-menu-wrap"><button className="topbar-user" onClick={() => { setIsAccountOpen((open) => !open); setIsWorkspaceOpen(false) }} aria-expanded={isAccountOpen}><div className="operator-avatar small">AK</div><div><strong>Analyst</strong><span>Control room · admin</span></div><ChevronDown size={14} className={`muted-icon ${isAccountOpen ? 'rotated' : ''}`} /></button>{isAccountOpen && <AccountMenu onNavigate={onNavigate} close={() => setIsAccountOpen(false)} />}</div>
      </div>
    </header>
  )
}

function WorkspaceSwitcher({ activeSite, sites, onSelectSite, onNavigate }) {
  return <div className="workspace-switcher" role="dialog" aria-label="Workspace switcher"><div className="switcher-heading"><div><div className="section-kicker">CUSTOMER CONTEXT</div><strong>Northstar Logistics</strong><span>Operations / India West</span></div><span className="workspace-plan">PILOT</span></div><div className="switcher-rule" /><div className="switcher-label">SITES</div>{sites.map((site) => <button key={site.id} className={`switcher-site ${site.id === activeSite.id ? 'active' : ''}`} onClick={() => onSelectSite(site)}><span className={`switcher-status ${site.tone}`}><i /></span><span><strong>{site.name}</strong><small>{site.region}</small></span><span className="switcher-site-state">{site.status}</span>{site.id === activeSite.id && <Check size={14} />}</button>)}<button className="switcher-action" onClick={() => onNavigate('Sites')}><Plus size={14} /><span>Add or manage sites</span><ChevronRight size={14} /></button><div className="switcher-foot"><Shield size={13} /><span>Site context scopes camera, evidence, and operator access.</span></div></div>
}

function AccountMenu({ onNavigate, close }) {
  return <div className="account-menu" role="menu"><div className="account-menu-head"><div className="operator-avatar">AK</div><div><strong>Arjun Kapoor</strong><span>Workspace admin</span></div></div><div className="account-menu-plan"><div><span>FOUNDING PILOT</span><strong>3 sites · 4 seats</strong></div><CreditCard size={15} /></div><button onClick={() => { onNavigate('Administration'); close() }}><Settings2 size={15} /><span>Workspace administration</span><ChevronRight size={14} /></button><button onClick={() => { onNavigate('Sites'); close() }}><Building2 size={15} /><span>Site portfolio</span><ChevronRight size={14} /></button><button onClick={close}><LogOut size={15} /><span>Sign out</span><ChevronRight size={14} /></button><div className="account-menu-foot">LOCAL SIMULATION / AUTH PROVIDER NOT CONNECTED</div></div>
}

function SituationRow({ situation, selected, onClick }) {
  return (
    <button className={`situation-row ${selected ? 'selected' : ''}`} onClick={onClick}>
      <div className={`priority-rail ${situation.tone}`} />
      <div className="situation-row-main">
        <div className="situation-topline"><StatusPill tone={situation.tone} label={situation.priority} /><span className="situation-type">{situation.type}</span><span className="mono situation-time">{situation.time}</span></div>
        <strong className="situation-title">{situation.title}</strong>
        <p>{situation.summary}</p>
        <div className="signal-list">{situation.signals.map((signal) => <span key={signal}><i />{signal}</span>)}</div>
      </div>
      <div className="situation-row-end"><span className={`state-label ${situation.status.toLowerCase()}`}>{situation.status}</span><ArrowUpRight size={16} /></div>
    </button>
  )
}

function StatusPill({ tone, label }) {
  return <span className={`status-pill ${tone}`}><span />{label}</span>
}

function SituationDetail({ situation, acknowledged, setAcknowledged, onNavigate }) {
  const context = situationContext[situation.id] || situationContext['SIT-2041']
  const numericConfidence = Number.parseFloat(situation.confidence)
  const hasConfidence = Number.isFinite(numericConfidence)

  return (
    <section className="panel detail-panel">
      <div className="detail-header">
        <div><div className="section-kicker">SELECTED SITUATION</div><span className="mono detail-id">{situation.id}</span></div>
        <button className="icon-button subtle" aria-label="More situation actions"><MoreHorizontal size={17} /></button>
      </div>
      <div className="detail-priority-row"><StatusPill tone={situation.tone} label={situation.priority} /><span className={`detail-state ${situation.status.toLowerCase()}`}><i /> {situation.status}</span></div>
      <h2>{situation.type.toLowerCase().replace(/\b\w/g, (char) => char.toUpperCase())}</h2>
      <p className="detail-summary">{situation.summary}</p>
      <div className="detail-facts">
        <Fact label="LOCATION" value={situation.title} />
        <Fact label="FIRST OBSERVED" value={`${situation.time} · ${situation.age} ago`} mono />
        <Fact label="CAMERAS" value={situation.cameras.join('  /  ')} mono />
      </div>
      <div className="explanation-block">
        <div className="block-title"><span className="block-rule" /> WHY SURAKSHA RAISED THIS</div>
        <div className="explanation-item fact"><span className="explanation-marker" /><div><strong>Observed facts</strong><p>{context.observed}</p></div></div>
        <div className="explanation-item inference"><span className="explanation-marker" /><div><strong>System inference</strong><p>{context.inferred}</p></div></div>
        <div className="explanation-item uncertain"><span className="explanation-marker" /><div><strong>Uncertainty</strong><p>{context.uncertainty}</p></div></div>
      </div>
      <div className="confidence-block">
        <div><span className="block-title">SIGNAL CONFIDENCE</span><strong>{hasConfidence ? situation.confidence : '—'}</strong></div>
        {hasConfidence ? <div className="confidence-track"><span style={{ width: `${numericConfidence * 100}%` }} /></div> : <div className="confidence-unavailable">No calibrated confidence available for this health signal.</div>}
        <div className="confidence-meta"><span>Evidence quality: <b>{context.quality}</b></span><span>Model: <b>{context.model}</b></span></div>
      </div>
      <div className="detail-evidence"><div className="block-title"><span className="block-rule" /> EVIDENCE CHAIN</div>{context.evidence.map((item) => <EvidenceRow key={item.label} item={item} />)}</div>
      <div className="detail-actions">
        <button className={`primary-button full ${acknowledged ? 'acknowledged' : ''}`} onClick={() => setAcknowledged(true)}>{acknowledged ? <><Check size={15} /> Acknowledged</> : <><ShieldCheck size={15} /> Acknowledge situation</>}</button>
        <button className="ghost-button full" onClick={() => onNavigate('Investigate')}><FileSearch size={15} /> Open investigation</button>
      </div>
    </section>
  )
}

function Fact({ label, value, mono = false }) {
  return <div className="fact-row"><span>{label}</span><strong className={mono ? 'mono' : ''}>{value}</strong></div>
}

function EvidenceRow({ item }) {
  return <div className="evidence-row"><div className={`evidence-type ${item.color}`}>{item.type}</div><div><strong>{item.label}</strong><span>{item.detail}</span></div><ArrowUpRight size={14} /></div>
}

function SystemHealth() {
  const health = [
    { icon: Radio, label: 'Ingestion', state: 'Operational', value: '47 / 48 streams', tone: 'green' },
    { icon: BrainCircuit, label: 'Vision services', state: 'Operational', value: 'Detection · tracking', tone: 'green' },
    { icon: Database, label: 'Evidence store', state: 'Operational', value: 'Local · 82% free', tone: 'green' },
    { icon: Wifi, label: 'Coverage', state: 'Degraded', value: 'CAM-031 unavailable', tone: 'amber' },
  ]
  return <section className="panel health-panel"><div className="panel-header compact"><div><div className="section-kicker">SYSTEM VISIBILITY</div><h2>Operational</h2></div><span className="health-orb"><span /></span></div><div className="health-list">{health.map(({ icon: Icon, label, state, value, tone }) => <div className="health-row" key={label}><div className="health-icon"><Icon size={15} /></div><div><strong>{label}</strong><span>{value}</span></div><div className={`health-state ${tone}`}><i />{state}</div></div>)}</div><div className="health-foot"><span>Last health check</span><strong className="mono">01:23:29</strong></div></section>
}

function CameraWall({ cameras, selectedCamera, setSelectedCamera }) {
  return <section className="panel camera-panel"><div className="panel-header"><div><div className="section-kicker">LIVE SURFACE</div><h2>Camera wall</h2></div><div className="camera-tools"><span className="live-indicator"><i /> 47 online</span><button className="icon-button subtle" aria-label="Camera wall layout"><Grid2X2 size={16} /></button><button className="icon-button subtle" aria-label="Camera wall filters"><SlidersHorizontal size={16} /></button></div></div><div className="camera-grid">{cameras.map((camera) => <CameraTile key={camera.id} camera={camera} selected={selectedCamera.id === camera.id} onClick={() => setSelectedCamera(camera)} />)}</div><div className="camera-panel-footer"><span><span className="legend-box amber" /> Attention</span><span><span className="legend-box cyan" /> Machine activity</span><span><span className="legend-box muted" /> Quiet / normal</span><button className="text-button">Open all cameras <ArrowUpRight size={14} /></button></div></section>
}

function CameraTile({ camera, selected, onClick }) {
  return <button className={`camera-tile ${selected ? 'selected' : ''}`} onClick={onClick}><div className={`camera-scene scene-${camera.scene}`}><div className="scene-grid" /><div className="camera-scanline" />{camera.state === 'SITUATION' && <><div className="track-box box-one"><span>P-014</span></div><div className="track-box box-two"><span>O-021</span></div><div className="trajectory-line" /></>}{camera.state === 'TRACKING' && <div className="track-box box-three"><span>P-014</span></div>}{camera.state === 'REVIEW' && <div className="track-box box-four"><span>O-017</span></div>}{camera.state === 'GAP' && <div className="visibility-gap"><Wifi size={17} /><span>VISIBILITY GAP</span><small>Last frame 01:06:31</small></div>}<div className="camera-overlay"><span className={`camera-state ${camera.accent}`}><i /> {camera.state}</span><span className="mono camera-timestamp">01:23:32</span></div></div><div className="camera-meta"><div><strong>{camera.id}</strong><span>{camera.name}</span></div><div className="camera-meta-right"><span className="mono">{camera.people} <small>ppl</small></span><span className="mono frame-age">{camera.age}</span><MoreHorizontal size={15} /></div></div>{camera.tag && <div className={`camera-tag ${camera.accent}`}>{camera.tag}</div>}</button>
}

function CommandPalette({ close, onNavigate }) {
  return <div className="overlay" role="dialog" aria-modal="true" aria-label="Command palette" onMouseDown={close}><div className="command-palette" onMouseDown={(event) => event.stopPropagation()}><div className="palette-head"><Search size={18} /><input autoFocus placeholder="Search situations, entities, cameras, evidence..." /><kbd>ESC</kbd></div><div className="palette-section"><span className="palette-label">QUICK ACTIONS</span><button onClick={() => onNavigate('Situations')}><Crosshair size={16} /><span>Show critical situations</span><kbd>1</kbd></button><button onClick={() => onNavigate('Investigate')}><FileSearch size={16} /><span>Open investigation workspace</span><kbd>2</kbd></button><button onClick={() => onNavigate('Map')}><Map size={16} /><span>Open operational map</span><kbd>3</kbd></button><button onClick={() => onNavigate('System')}><Gauge size={16} /><span>Review system visibility</span><kbd>4</kbd></button></div><div className="palette-foot"><span><Command size={13} /> Navigate</span><span><ArrowUpRight size={13} /> Open</span><span><X size={13} /> Close</span></div></div></div>
}

function ShiftBrief({ close }) {
  return <div className="overlay" onMouseDown={close}><div className="brief-panel" onMouseDown={(event) => event.stopPropagation()}><div className="brief-head"><div><div className="section-kicker">CONTROL ROOM / HANDOFF</div><h2>Shift brief</h2></div><button className="icon-button subtle" onClick={close} aria-label="Close shift brief"><X size={17} /></button></div><div className="brief-summary"><div className="brief-summary-mark"><Sparkles size={19} /></div><div><strong>One active situation. One visibility gap.</strong><p>North perimeter requires acknowledgement. South service road is currently degraded.</p></div></div><div className="brief-list"><div><span className="brief-index">01</span><p><strong>SIT-2041</strong> is active at North perimeter. Review access-control context before escalation.</p></div><div><span className="brief-index">02</span><p><strong>CAM-031</strong> has been unavailable since 01:06:31. Coverage is reduced.</p></div><div><span className="brief-index">03</span><p>Three situations remain unresolved from the current shift window.</p></div></div><div className="brief-actions"><button className="ghost-button" onClick={close}>Close brief</button><button className="primary-button" onClick={close}><Check size={15} /> Mark reviewed</button></div></div></div>
}

export default App
