import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { createPortal } from 'react-dom'
import { cliEngine } from '../desktop/engines.cjs'
import { Button } from '@/components/ui/button'
import Select from './Select'
import { HostAccessDialog } from './HostAccess'
import { X, ChevronRight, Plus, ShieldCheck, Shield, ChevronDown } from 'lucide-react'
import './plugins.css'

const PluginContext = createContext(null)
export const usePlugin = () => useContext(PluginContext)
const host = {
  React,
  Button,
  Select,
  X,
  ChevronRight,
  Plus,
  ShieldCheck,
  Shield,
  ChevronDown,
  createPortal,
}

// A broken extension must leave the composer and manual permission card mounted.
class PluginBoundary extends React.Component {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch() {
    this.props.onFailure()
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

// The registry only serves enabled approval packages through this route.
async function nativeExtension(digest, onFailure) {
  const url = '/plugin/' + digest + '.js'
  const plugin = (await import(url)).default(host)
  function wrap(Component) {
    if (typeof Component !== 'function') throw Error('插件接口不完整，请更新插件')
    return (props) => (
      <PluginBoundary onFailure={onFailure}>
        <Component {...props} />
      </PluginBoundary>
    )
  }
  // Controls owns the approval switch, pending checks and history. Keep its
  // portal target stable across toolbar unmounts, including for older packages.
  const slots = new WeakMap()
  let nextKey = 0
  function slot(api, create = true) {
    if (create && !slots.has(api)) {
      const target = document.createElement('div')
      target.style.display = 'contents'
      slots.set(api, {
        key: ++nextKey,
        target,
        pluginRef: { current: null },
        mount(parent) {
          parent.append(target)
          return () => target.remove()
        },
      })
    }
    return slots.get(api)
  }
  return { Controls: wrap(plugin.Controls), Action: wrap(plugin.Action), digest, slot }
}

const ProjectApproval = React.memo(function ProjectApproval({
  project,
  slot,
  extension,
  pinned,
  id,
  selectedID,
}) {
  useSyncExternalStore(project.subscribe, project.version)
  const { api, d, directory, host, online, reconcile, report, update } = project
  return createPortal(
    <extension.Controls
      {...{ api, d, directory, online, reconcile, report, update, id, pinned, selectedID }}
      profileID={host.id}
      attempts={host.attempts}
      pluginRef={slot.pluginRef}
      digest={extension.digest}
    />,
    slot.target,
  )
})

export function ProjectApprovals({ desk }) {
  const { extension, plugins } = usePlugin()
  if (!extension) return null
  const native = plugins.find((p) => p.digest === extension.digest)
  const pinned = native?.pins.includes('controls') || native?.api === 1
  const items = []
  for (const host of desk.hosts.values()) {
    for (const project of host.projects.values()) {
      const current = project.current()
      const id = cliEngine(current) ? null : current
      const selected = host.selected(project.directory)
      // Each verified project connection gets a fresh API object. Never reuse
      // an authorization across reconnects, removals or different SSH hosts.
      const slot = extension.slot(project.api, id !== null)
      if (!slot) continue
      items.push(
        <ProjectApproval
          key={slot.key}
          {...{ project, slot, extension, pinned, id }}
          selectedID={cliEngine(selected) ? '' : selected}
        />,
      )
    }
  }
  return items
}

export function Plugins({ children }) {
  const [plugins, setPlugins] = useState([])
  const [prompt, setPrompt] = useState(null)
  const [extension, setExtension] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [project, setProject] = useState(null)
  const bridge = useRef(null)
  const preview = useRef(null)
  const serverDrafts = useRef(new Map())
  const [reloads, setReloads] = useState({})
  async function manage(data) {
    setBusy(true)
    setError('')
    try {
      const list = await window.desktop.plugin(data)
      if (list?.error) throw Error(list.error)
      setPlugins(list)
      if (data.action === 'reload')
        setReloads((old) => ({ ...old, [data.id]: (old[data.id] || 0) + 1 }))
      const native = list.find((p) => p.runtime === 'native' && p.enabled && p.digest)
      if (native?.digest !== extension?.digest) {
        setExtension(null)
        if (native) {
          const fail = () => {
            setExtension(null)
            setError('插件运行异常，已恢复手动审批。请更新或卸载插件。')
          }
          setExtension(await nativeExtension(native.digest, fail))
        }
      }
      return true
    } catch (e) {
      setError(e.message)
      return false
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    const unsubscribe = window.desktop.onPluginAccess((event) => {
      if (event.type === 'prompt') setPrompt(event.prompt)
      if (event.type === 'close')
        setPrompt((current) => (current?.token === event.token ? null : current))
      if (event.type === 'grants') setPlugins(event.plugins)
    })
    void manage({ action: 'status' })
    return unsubscribe
  }, [])
  return (
    <PluginContext.Provider
      value={{
        extension,
        plugins,
        bridge,
        preview,
        setProject,
        reloads,
        manager: { plugins, busy, error, manage, project, serverDrafts: serverDrafts.current },
        warning: !!(plugins.some((p) => p.problem) || error),
      }}
    >
      {extension && <link rel="stylesheet" href={'/plugin/' + extension.digest + '.css'} />}
      {children}
      {prompt && (
        <HostAccessDialog
          key={prompt.token}
          prompt={prompt}
          answer={(approved) =>
            window.desktop.plugin({ action: 'host-answer', token: prompt.token, approved })
          }
        />
      )}
    </PluginContext.Provider>
  )
}
