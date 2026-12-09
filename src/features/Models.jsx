import React, { useEffect, useState } from 'react'
import { BrainCircuit, FlaskConical, Gauge, ShieldCheck } from 'lucide-react'
import { EmptyState, Loading, Notice, PageHeading, Panel } from '../components/ui.jsx'
import { formatTime, request } from '../lib/api.js'

export function Models({ site, onNavigate }) {
  const [state, setState] = useState({ loading: !!site, health: null, error: '' })
  useEffect(() => {
    if (!site) return undefined
    const controller = new AbortController()
    setState({ loading: true, health: null, error: '' })
    request(`/sites/${site.id}/health`, { signal: controller.signal })
      .then((health) => {
        if (!controller.signal.aborted) setState({ loading: false, health, error: '' })
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setState({ loading: false, health: null, error: error.message })
      })
    return () => controller.abort()
  }, [site])
  const intelligence = state.health?.intelligence
  return (
    <div className="page-stack model-workspace">
      <PageHeading
        eyebrow={`INTELLIGENCE / ${site?.name || 'SELECT A SITE'}`}
        title="Model management"
        description="Register, evaluate and explain intelligence providers without confusing a configured contract with an active semantic model."
      />
      <Notice kind="info">
        SURAKSHA keeps semantic detection behind model provenance, bounded output, measured runtime
        receipts and human review. Detection and tracking remain distinct from identity, intent or
        danger decisions.
      </Notice>
      {!site ? (
        <Panel title="Select an authorized site">
          <EmptyState
            icon={BrainCircuit}
            title="Model readiness is site-scoped"
            action={
              <button className="button" onClick={() => onNavigate('Sites')}>
                Open site registry
              </button>
            }
          />
        </Panel>
      ) : state.loading ? (
        <Loading label="Reading intelligence readiness…" />
      ) : state.error ? (
        <Notice>{state.error}</Notice>
      ) : (
        intelligence && (
          <>
            <div className="model-status-grid">
              <ModelCard
                icon={Gauge}
                title="Operational detector"
                status="ACTIVE / DETERMINISTIC"
                tone="active"
                detail={`${state.health.analysis.detector} · current bounded production workflow`}
              />
              <ModelCard
                icon={BrainCircuit}
                title="Semantic model"
                status={intelligence.semanticModel.status.replaceAll('_', ' ').toUpperCase()}
                tone={intelligence.semanticModel.status === 'available' ? 'active' : 'pending'}
                detail={
                  intelligence.semanticModel.status === 'available'
                    ? `${intelligence.semanticModel.model.modelId} · verified local artifact · site evaluation still required`
                    : 'No verified local semantic artifact is available to the analysis worker.'
                }
              />
              <ModelCard
                icon={FlaskConical}
                title="Local simulator"
                status={intelligence.simulator.status.toUpperCase()}
                tone="simulated"
                detail={`${intelligence.simulator.version} · workflow and schema fixtures only`}
              />
              <ModelCard
                icon={ShieldCheck}
                title="Evaluation contract"
                status={intelligence.evaluation.status.toUpperCase()}
                tone="active"
                detail={`${intelligence.evaluation.metrics.join(' · ')} · no pilot accuracy claim`}
              />
            </div>
            <Panel
              title="Provider-neutral model contract"
              kicker="REGISTRY / PROVENANCE / UNCERTAINTY"
            >
              <div className="panel-body">
                <dl className="detail-list model-facts">
                  <div>
                    <dt>Contract version</dt>
                    <dd className="mono">{intelligence.contractVersion}</dd>
                  </div>
                  <div>
                    <dt>Readiness measured</dt>
                    <dd>{formatTime(state.health.checkedAt)} IST</dd>
                  </div>
                  <div>
                    <dt>Required model record</dt>
                    <dd>
                      Provider, version, artifact hash, license review, capabilities and failure
                      modes
                    </dd>
                  </div>
                  <div>
                    <dt>Promotion state</dt>
                    <dd>
                      {intelligence.semanticModel.model?.status?.toUpperCase() || 'NOT CONFIGURED'}{' '}
                      · registration does not authorize production promotion
                    </dd>
                  </div>
                  <div>
                    <dt>Required evaluation record</dt>
                    <dd>
                      Dataset/version, ground truth, operating conditions, resource metrics and
                      uncertainty
                    </dd>
                  </div>
                </dl>
              </div>
              <div className="panel-foot">
                A registered model is not automatically cleared for operations. Every emitted
                inference must retain its model descriptor, uncertainty and supporting provenance.
              </div>
            </Panel>
            <Panel title="Next model gate" kicker="CONTROLLED EVALUATION">
              <div className="panel-body model-gate">
                <div>
                  <div className="eyebrow">LICENSE-CLEARED SEMANTIC SLICE</div>
                  <h2>One local person/object detector with honest uncertainty.</h2>
                  <p>
                    Select a lawful model, record its license evidence and hash, run it against an
                    authorized representative set, measure precision/recall/IoU/latency/resource
                    behavior, and keep the output behind human review before promoting it.
                  </p>
                </div>
                <button className="button" onClick={() => onNavigate('Administration')}>
                  Review capability gates
                </button>
              </div>
            </Panel>
          </>
        )
      )}
    </div>
  )
}

function ModelCard({ icon: Icon, title, status, tone, detail }) {
  return (
    <article className={`model-card ${tone}`}>
      <Icon size={20} strokeWidth={1.4} />
      <div className="eyebrow muted">{status}</div>
      <h2>{title}</h2>
      <p>{detail}</p>
    </article>
  )
}
