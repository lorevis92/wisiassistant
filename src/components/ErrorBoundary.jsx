import { Component } from 'react'

/**
 * A screen that breaks shows a message and a way out instead of a blank page; the rest of the app keeps working.
 * resetKey: when it changes (another page, other settings) the screen is tried again.
 */
export default class ErrorBoundary extends Component {
  state = { error: null, key: undefined }
  static getDerivedStateFromError(error) { return { error } }
  static getDerivedStateFromProps(props, state) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null
  }
  componentDidCatch(error, info) { console.error('screen error', error, info?.componentStack) }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="callout danger" role="alert" style={{ margin: 16 }}>
        <b>Questa schermata non si è caricata.</b> {this.props.hint || 'Ricarica la pagina; se si ripete, segnalacelo.'}
        <div style={{ marginTop: 10 }}><button type="button" className="btn sm" onClick={() => window.location.reload()}>Ricarica</button></div>
      </div>
    )
  }
}
