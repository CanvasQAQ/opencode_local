import { createRoot } from 'react-dom/client'
import { useState, useEffect } from 'react'
import './openchamber.css'
import './style.css'
import Workspace from './Workspace'
import Connect from './Connect'
import { Plugins } from './Plugins'
import { FeedbackProvider } from './Feedback'

const desktop = window.desktop
function App() {
  const [preferences, setPreferences] = useState(null)
  const [status, setStatus] = useState({ phase: 'idle' })
  const [active, activate] = useState(null)
  const [error, report] = useState('')
  const theme = preferences?.theme || 'system'
  async function onConnect(profile) {
    report('')
    const result = await desktop.connect(profile)
    if (result?.error) report(result.error)
  }
  useEffect(() => {
    function handle(s) {
      setStatus(s)
      if (s.phase === 'online') activate(s.profile)
      if (s.phase === 'idle' && s.error) report(s.error)
    }
    const off = desktop.status(handle)
    desktop.read().then((data) => {
      setPreferences(data)
      handle(data.state)
      const recent = data.profiles[0]
      if (data.state.phase === 'idle' && recent?.auto && !recent.stopped) onConnect(recent)
    })
    return off
  }, [])
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme:dark)')
    const update = () =>
      (document.documentElement.dataset.theme =
        theme === 'system' ? (mq.matches ? 'dark' : 'light') : theme)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [theme])
  function onTheme(theme) {
    setPreferences((p) => ({ ...p, theme }))
    desktop.theme(theme)
  }
  async function disconnect() {
    await desktop.disconnect()
    report('')
    activate(null)
    setPreferences(await desktop.read())
  }
  if (!preferences) return null
  return active ? (
    <Workspace
      key={active.id}
      status={status}
      profile={active}
      onService={(action, directory) => desktop.service({ action, id: active.id, directory })}
      {...{ onTheme, theme, onConnect, onDisconnect: disconnect }}
    />
  ) : (
    <Connect
      {...{
        profiles: preferences.profiles,
        phase: status.phase,
        error,
        clearError: () => report(''),
        onConnect,
        onService: async (action, profile) => {
          report('')
          const result = await desktop.service({ action, profile })
          if (result?.error) report(result.error)
          if (result?.stopped) setPreferences(await desktop.read())
          return result
        },
        theme,
        onTheme,
        onCancel: disconnect,
      }}
      onForget={async (id) => setPreferences(await desktop.forget(id))}
    />
  )
}
createRoot(document.getElementById('root')).render(
  <Plugins>
    <FeedbackProvider>
      <App />
    </FeedbackProvider>
  </Plugins>,
)
