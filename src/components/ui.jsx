import React, { useEffect, useRef } from 'react'
import { AlertCircle, ArrowRight, LoaderCircle, X } from 'lucide-react'

export function Brand() {
  return (
    <div className="brand">
      <span className="brand-symbol" aria-hidden="true">
        S
      </span>
      <span>
        SURAKSHA<small>PHYSICAL WORLD INTELLIGENCE</small>
      </span>
    </div>
  )
}

export function PageHeading({ eyebrow, title, description, children }) {
  return (
    <header className="page-heading">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {children && <div className="heading-actions">{children}</div>}
    </header>
  )
}

export function Panel({ title, kicker, children, action, className = '' }) {
  return (
    <section className={`panel ${className}`}>
      <header className="panel-heading">
        <div>
          {kicker && <div className="eyebrow muted">{kicker}</div>}
          <h2>{title}</h2>
        </div>
        {action}
      </header>
      {children}
    </section>
  )
}

export function Notice({ children, kind = 'error', action }) {
  return (
    <div className={`notice ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <AlertCircle size={17} aria-hidden="true" />
      <div>{children}</div>
      {action}
    </div>
  )
}

export function Loading({ label = 'Retrieving workspace records…' }) {
  return (
    <div className="loading-state" role="status">
      <LoaderCircle size={20} className="loading-icon" aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}

export function EmptyState({ icon: Icon, title, children, action }) {
  return (
    <div className="empty-state">
      {Icon && (
        <div className="empty-icon">
          <Icon size={26} strokeWidth={1.4} aria-hidden="true" />
        </div>
      )}
      <h2>{title}</h2>
      <div className="empty-copy">{children}</div>
      {action}
    </div>
  )
}

export function TextLink({ children, onClick }) {
  return (
    <button className="text-link" onClick={onClick}>
      {children}
      <ArrowRight size={14} aria-hidden="true" />
    </button>
  )
}

// Native modal provides focus containment, background inertness and Escape handling.
export function Modal({ title, children, onClose, busy = false }) {
  const ref = useRef(null)
  useEffect(() => {
    const opener = document.activeElement
    const dialog = ref.current
    dialog.showModal()
    dialog.querySelector('[data-initial-focus]')?.focus()
    return () => {
      dialog.close()
      opener?.focus()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby="modal-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
    >
      <header className="modal-heading">
        <div>
          <div className="eyebrow">WORKSPACE REGISTRY</div>
          <h2 id="modal-title">{title}</h2>
        </div>
        <button className="icon-button" disabled={busy} aria-label="Close dialog" onClick={onClose}>
          <X size={19} />
        </button>
      </header>
      {children}
    </dialog>
  )
}

export class ErrorBoundary extends React.Component {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <main className="boot-screen">
        <Brand />
        <Notice>The interface could not render. Your server records have not been changed.</Notice>
        <button className="button primary" onClick={() => window.location.reload()}>
          Reload application
        </button>
      </main>
    )
  }
}
