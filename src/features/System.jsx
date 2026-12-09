import React, { useEffect, useState } from 'react'
import { Activity, RefreshCw, ServerCog } from 'lucide-react'
import { EmptyState, Loading, Notice, PageHeading, Panel } from '../components/ui.jsx'
import { formatTime, request } from '../lib/api.js'
import './workstation.css'

const label = (value) => value?.replaceAll('_', ' ') || 'unavailable'

export function System({ site, onNavigate }) {
  const [state, setState] = useState({ loading: !!site, health: null, error: '' })
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!site) return
    const controller = new AbortController()
    let timer
    async function load() {
      if (controller.signal.aborted) return
      if (document.hidden) {
        timer = setTimeout(load, 5000)
        return
      }
      try {
        const health = await request(`/sites/${site.id}/health`, { signal: controller.signal })
        if (!controller.signal.aborted) setState({ loading: false, health, error: '' })
      } catch (error) {
        if (!controller.signal.aborted)
          setState({ loading: false, health: null, error: error.message })
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 5000)
      }
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [site, revision])
  const health = state.health
  return (
    <div className="page-stack system-workspace">
      <PageHeading
        eyebrow={`SYSTEM DIAGNOSTICS / ${site?.name || 'SELECT A SITE'}`}
        title="System visibility"
        description="Measured service conditions and visibility gaps. Registration, configured paths and a quiet queue do not prove camera coverage."
      >
        <button
          className="button"
          disabled={!site}
          onClick={() => setRevision((value) => value + 1)}
        >
          <RefreshCw size={14} /> Refresh diagnostics
        </button>
      </PageHeading>
      {!site ? (
        <Panel title="Select an authorized site">
          <EmptyState
            icon={ServerCog}
            title="Establish diagnostics scope"
            action={
              <button className="button" onClick={() => onNavigate('Sites')}>
                Open site registry
              </button>
            }
          />
        </Panel>
      ) : state.loading ? (
        <Loading label="Probing measured local services…" />
      ) : state.error ? (
        <Notice>
          {state.error} Previous health values are hidden because the current check failed.
        </Notice>
      ) : (
        health && (
          <>
            <div className="system-status-grid">
              <Status title="Overall measured state" value={health.status} />
              <Status title="Local service condition" value={health.service.status} />
              <Status title="Source visibility" value={health.visibility.status} />
            </div>
            <p className="field-help">
              Last measured: {formatTime(health.checkedAt)} IST · serial 5-second visible-tab checks
              · no source is connected by this page.
            </p>
            <div className="system-detail-grid">
              <Panel title="Processing services" kicker="MEASURED PROCESS / CONFIGURATION">
                <dl className="system-facts">
                  <Fact name="Saved-frame analyzer" value={health.analysis.workerState} />
                  <Fact
                    name="Analysis decoder path"
                    value={
                      health.decoder.analysisConfigured
                        ? 'Configured, verified at job admission'
                        : 'Not configured'
                    }
                  />
                  <Fact
                    name="RTSP preview decoder path"
                    value={
                      health.decoder.previewConfigured
                        ? 'Configured, verified at lease admission'
                        : 'Not configured'
                    }
                  />
                  <Fact name="Detector" value={health.analysis.detector} />
                  <Fact
                    name="Completed / incomplete runs"
                    value={`${health.analysis.completed} / ${health.analysis.incomplete}`}
                  />
                  <Fact
                    name="Semantic model / tracking"
                    value={
                      health.intelligence?.semanticModel?.status === 'not_configured'
                        ? 'Not configured · contracts and simulator available'
                        : 'Unavailable'
                    }
                  />
                </dl>
              </Panel>
              <Panel title="Storage and retention" kicker="ADMINISTRATOR WORKSPACE PROBE">
                {health.storage.status === 'not_exposed' ? (
                  <div className="panel-body">
                    <Notice kind="info">
                      Storage probe details require administrator permission.
                    </Notice>
                  </div>
                ) : (
                  <dl className="system-facts">
                    <Fact name="Storage status" value={health.storage.status} />
                    <Fact name="Filesystem worker" value={health.storage.worker.state} />
                    <Fact
                      name="Worker check"
                      value={
                        health.storage.worker.checkedAt
                          ? `${formatTime(health.storage.worker.checkedAt)} IST`
                          : 'Unmeasured'
                      }
                    />
                    <Fact name="Host space check" value={health.storage.volume.state} />
                    <Fact
                      name="Workspace stored / reserved bytes"
                      value={`${health.storage.workspace.storedBytes} / ${health.storage.workspace.reservedBytes}`}
                    />
                    <Fact
                      name="Workspace cleanup pending"
                      value={`${health.storage.workspace.pendingCleanupCaptures} captures`}
                    />
                    <Fact name="Retention sweep" value={health.storage.retention.result} />
                  </dl>
                )}
              </Panel>
            </div>
            <Panel
              title="Network source delivery"
              kicker="LEASE / DECODER RECEIPT · NOT SENSOR TIME"
            >
              {health.sources.statuses.length ? (
                <div className="table-scroll">
                  <table className="analysis-table">
                    <thead>
                      <tr>
                        <th>Source reference</th>
                        <th>Phase</th>
                        <th>Last receipt</th>
                        <th>Frame age</th>
                        <th>Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {health.sources.statuses.map((source) => (
                        <tr key={source.sourceId}>
                          <td>
                            <code>{source.sourceId}</code>
                          </td>
                          <td>{label(source.phase)}</td>
                          <td>
                            {source.lastFrameAt
                              ? `${formatTime(source.lastFrameAt)} IST`
                              : 'Unavailable'}
                          </td>
                          <td>
                            {source.frameAgeMs === null ? 'Unmeasured' : `${source.frameAgeMs} ms`}
                          </td>
                          <td>{label(source.reason)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="panel-body">
                  <p>
                    No network sources are registered. Browser-source freshness is measured only in
                    an explicitly opened browser preview.
                  </p>
                </div>
              )}
              <div className="panel-body">
                <button className="button" onClick={() => onNavigate('Wall')}>
                  <Activity size={14} /> Open authorized camera controls
                </button>
              </div>
            </Panel>
            {health.intelligence && (
              <Panel
                title="Intelligence readiness"
                kicker="PROVIDER-NEUTRAL CONTRACT / NO MODEL CLAIM"
              >
                <dl className="system-facts">
                  <Fact name="Contract" value={health.intelligence.contractVersion} />
                  <Fact name="Semantic model" value={health.intelligence.semanticModel.status} />
                  <Fact name="Local simulator" value={health.intelligence.simulator.status} />
                  <Fact
                    name="Evaluation primitives"
                    value={health.intelligence.evaluation.status}
                  />
                  <Fact name="Current operational detector" value={health.analysis.detector} />
                </dl>
                <div className="panel-foot">
                  A simulator exercises schemas and workflows only. No trained semantic model is
                  loaded, licensed, evaluated or used for operational decisions by this service.
                </div>
              </Panel>
            )}
            <Panel title="Attention and unmeasured conditions" kicker="EXPLICIT LIMITATIONS">
              <div className="panel-body">
                {health.reasons.length > 0 && (
                  <ul className="system-reasons">
                    {health.reasons.map((reason) => (
                      <li key={reason}>
                        <code>{reason}</code>
                      </li>
                    ))}
                  </ul>
                )}
                <ul className="incident-limits">
                  {health.limitations.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <button className="text-link" onClick={() => onNavigate('Administration')}>
                  Open storage recovery and recorded audit
                </button>
              </div>
            </Panel>
          </>
        )
      )}
    </div>
  )
}

function Status({ title, value }) {
  return (
    <div className={`system-status ${value}`}>
      <span>{title}</span>
      <strong>{label(value)}</strong>
    </div>
  )
}
function Fact({ name, value }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{label(String(value))}</dd>
    </div>
  )
}
