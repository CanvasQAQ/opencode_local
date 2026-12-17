import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import Select from './Select'
import { Puzzle, X, ChevronRight, Plus, ShieldCheck, Shield, ChevronDown } from 'lucide-react'
import { PluginManager } from './PluginManager'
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
  return { Controls: wrap(plugin.Controls), Action: wrap(plugin.Action), digest }
}

export function Plugins({ children }) {
  const [plugins, setPlugins] = useState([])
  const [extension, setExtension] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [visible, show] = useState(false)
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
    void manage({ action: 'status' })
  }, [])
  const close = () => show(false)
  return (
    <PluginContext.Provider
      value={{
        extension,
        plugins,
        bridge,
        preview,
        setProject,
        reloads,
        open: () => show(true),
        warning: !!(plugins.some((p) => p.problem) || error),
      }}
    >
      {extension && <link rel="stylesheet" href={'/plugin/' + extension.digest + '.css'} />}
      {children}
      {visible && (
        <PluginManager
          {...{ plugins, busy, error, manage, close, project }}
          serverDrafts={serverDrafts.current}
          openSettings={(p) => {
            close()
            bridge.current?.settings(p)
          }}
          openPalette={() => {
            close()
            bridge.current?.palette()
          }}
        />
      )}
    </PluginContext.Provider>
  )
}

export function PluginButton() {
  const { open, warning } = usePlugin()
  return (
    <button
      type="button"
      className="icon plugin-trigger"
      data-warning={warning}
      title="插件管理"
      aria-label="插件管理"
      onClick={open}
    >
      <Puzzle size={16} />
    </button>
  )
}
