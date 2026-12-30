import { createRoot } from 'react-dom/client'
import { useState, useEffect, useSyncExternalStore } from 'react'
import './openchamber.css'
import './style.css'
import { createWorkbench } from './workbench'
import Workspace from './Workspace'
import Connect from './Connect'
import { ConnectionLogDialog } from './ConnectionLog'
import ConnectionTest from './ConnectionTest'
import Settings, { SettingsDialog } from './Settings'
import TitleBar from './TitleBar'
import ProjectPicker from './ProjectPicker'
import { Plugins, ProjectApprovals } from './Plugins'
import { FeedbackProvider } from './Feedback'

const desktop = window.desktop
function App() {
  const [desk] = useState(() => createWorkbench(desktop))
  const [collapsed, collapse] = useState(false)
  useSyncExternalStore(desk.subscribe, desk.version)
  useEffect(desk.init, [desk])
  useEffect(() => {
    function settings(e) {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key === ',' &&
        !e.isComposing &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        desk.showSettings()
      }
    }
    addEventListener('keydown', settings)
    return () => removeEventListener('keydown', settings)
  }, [desk])
  const { active, theme } = desk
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
    desk.theme = theme
    desk.changed()
    desktop.theme(theme)
  }
  if (!desk.ready) return <TitleBar />
  return (
    <>
      <TitleBar>{!active && <Settings desk={desk} compact />}</TitleBar>
      {active && <Workspace key={active.id} host={active} {...{ collapsed, collapse }} />}
      <ProjectApprovals desk={desk} />
      {desk.settings && !desk.adding && <SettingsDialog desk={desk} onTheme={onTheme} />}
      {desk.picker && !desk.adding && desk.hosts.has(desk.picker) && (
        <ProjectPicker desk={desk} host={desk.hosts.get(desk.picker)} />
      )}
      {(!active || desk.adding) && (
        <Connect
          desk={desk}
          selected={desk.hosts.get(desk.adding)?.profile}
          phase={desk.phase}
          error={desk.error}
          clearError={() => {
            desk.error = ''
            desk.changed()
          }}
          onConnect={desk.connect}
          onService={desk.service}
          onCancel={desk.cancel}
        />
      )}
      {desk.log !== null && <ConnectionLogDialog desk={desk} />}
      {desk.testTarget && <ConnectionTest desk={desk} target={desk.testTarget} />}
    </>
  )
}
createRoot(document.getElementById('root')).render(
  <Plugins>
    <FeedbackProvider>
      <App />
    </FeedbackProvider>
  </Plugins>,
)
