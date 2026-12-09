import React, { useState } from 'react'
import { ArrowRight, KeyRound, ShieldCheck } from 'lucide-react'
import { Brand, Notice } from '../components/ui.jsx'
import { request } from '../lib/api.js'
import { DesktopSetup } from './DesktopSetup.jsx'

export function Access({ setupRequired, onAuthenticated, onRetry }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const desktopSetup = typeof window.surakshaDesktop?.setupNewInstallation === 'function'
  async function signIn(event) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const session = await request('/login', {
        method: 'POST',
        body: { email: email.trim(), password },
      })
      setPassword('')
      onAuthenticated(session)
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="access-page">
      <section className="access-story">
        <Brand />
        <div className="access-thesis">
          <div className="eyebrow">OBSERVATION. CONTEXT. EVIDENCE.</div>
          <h1>
            Clarity when
            <br />
            it matters most.
          </h1>
          <p>
            An operational memory for the physical world. Built around evidence, human judgment, and
            the environments you protect.
          </p>
          <div className="evidence-spine" aria-label="Intelligence workflow">
            <span>Observe</span>
            <span>Understand</span>
            <span>Investigate</span>
          </div>
        </div>
        <div className="access-principle">
          <ShieldCheck size={18} />
          <span>
            Customer-controlled deployment.
            <br />
            <small>No external identity or video service is connected.</small>
          </span>
        </div>
      </section>
      <section className="access-entry" aria-labelledby="access-title">
        <div className="access-card">
          <KeyRound size={24} strokeWidth={1.4} />
          <div className="eyebrow">LOCAL CONTROL PLANE</div>
          <h2 id="access-title">
            {setupRequired ? 'Initialize your workspace' : 'Welcome to your workspace'}
          </h2>
          <p>
            {setupRequired
              ? 'The installation has no administrator yet. Provision the account from this workstation before signing in.'
              : 'Sign in with the account provisioned for this installation.'}
          </p>
          {setupRequired && desktopSetup ? (
            <DesktopSetup onComplete={onRetry} />
          ) : setupRequired ? (
            <>
              <div className="setup-command">
                <span>RUN IN THE PROJECT TERMINAL</span>
                <code>npm run setup</code>
              </div>
              <p className="field-help">
                Setup creates your organization and administrator. No sample sites, camera feeds, or
                incidents are added.
              </p>
              <button className="button primary full" onClick={onRetry}>
                Check setup status <ArrowRight size={16} />
              </button>
            </>
          ) : (
            <form onSubmit={signIn} className="form-stack">
              {error && <Notice>{error}</Notice>}
              <label>
                Email address
                <input
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  maxLength={254}
                  disabled={busy}
                />
              </label>
              <label>
                Password
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  maxLength={1024}
                  disabled={busy}
                />
              </label>
              <button className="button primary full" disabled={busy}>
                {busy ? 'Signing in…' : 'Sign in'}
                <ArrowRight size={16} />
              </button>
            </form>
          )}
          <div className="access-footnote">
            {desktopSetup
              ? 'Portable desktop · selected local installation'
              : 'Development installation · loopback access only'}
            <br />
            Not commissioned for operational security use.
          </div>
        </div>
      </section>
    </main>
  )
}
