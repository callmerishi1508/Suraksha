import React, { useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { Notice } from '../components/ui.jsx'
import './desktop-setup.css'

export function DesktopSetup({ onComplete }) {
  const [fields, setFields] = useState({
    organization: '',
    name: '',
    email: '',
    password: '',
    confirmPassword: '',
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  function change(key, value) {
    setFields((current) => ({ ...current, [key]: value }))
  }
  async function submit(event) {
    event.preventDefault()
    if (busy) return
    if (fields.password !== fields.confirmPassword) {
      setError('Passwords must match.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await window.surakshaDesktop.setupNewInstallation(fields)
      setFields((current) => ({ ...current, password: '', confirmPassword: '' }))
      if (!result?.ok)
        setError(result?.message || 'Local setup is unavailable. Check the selected installation.')
      else onComplete()
    } catch {
      setFields((current) => ({ ...current, password: '', confirmPassword: '' }))
      setError('Unable to complete local setup. No account or password was reset.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      onSubmit={submit}
      className="form-stack desktop-setup"
      aria-label="Create local administrator"
    >
      {error && <Notice>{error}</Notice>}
      <p className="field-help">
        Create your administrator for this selected local installation. No default password, sample
        sites or camera connections are added.
      </p>
      <label>
        Organization name
        <input
          value={fields.organization}
          onChange={(event) => change('organization', event.target.value)}
          required
          minLength={2}
          maxLength={100}
          autoComplete="organization"
          disabled={busy}
        />
      </label>
      <label>
        Administrator name
        <input
          value={fields.name}
          onChange={(event) => change('name', event.target.value)}
          required
          minLength={2}
          maxLength={100}
          autoComplete="name"
          disabled={busy}
        />
      </label>
      <label>
        Administrator email
        <input
          type="email"
          value={fields.email}
          onChange={(event) => change('email', event.target.value)}
          required
          maxLength={254}
          autoComplete="username"
          disabled={busy}
        />
      </label>
      <label>
        Create password
        <input
          type="password"
          value={fields.password}
          onChange={(event) => change('password', event.target.value)}
          required
          minLength={12}
          maxLength={1024}
          autoComplete="new-password"
          disabled={busy}
        />
      </label>
      <label>
        Confirm password
        <input
          type="password"
          value={fields.confirmPassword}
          onChange={(event) => change('confirmPassword', event.target.value)}
          required
          minLength={12}
          maxLength={1024}
          autoComplete="new-password"
          disabled={busy}
        />
      </label>
      <p className="field-help">
        Use at least 12 characters, at most 1024 UTF-8 bytes. Keep your password and installation
        backups private.
      </p>
      <button className="button primary full" disabled={busy}>
        {busy ? 'Creating administrator…' : 'Create local administrator'}
        <ArrowRight size={16} />
      </button>
    </form>
  )
}
