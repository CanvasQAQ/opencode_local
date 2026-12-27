import { Folder, Plus, Server } from 'lucide-react'
import { defaultEngine, engines } from '../desktop/engines.cjs'
import { orderedProjects, projectLabels } from './projects.mjs'
import { hostName } from './sessions.mjs'
import EngineIcon from './EngineIcon'
import Select from './Select'

const engineOptions = engines.map(({ value, label }) => ({
  value,
  label,
  icon: <EngineIcon engine={value} />,
}))
const plus = <Plus size={14} aria-hidden="true" />

export default function NewSession({ project, engine = defaultEngine, onEngine }) {
  const { host, directory } = project
  const { desk } = host
  const hosts = [...desk.hosts.values()]
  const projects = orderedProjects(desk).filter((p) => p.host === host)
  const machines = hosts.map((h) => {
    const { alias } = h.profile
    const name = hostName(h)
    const duplicate = alias && hosts.some((other) => other !== h && other.profile.alias === alias)
    return {
      value: h.id,
      label: duplicate ? alias + ' · ' + name : alias || name,
      detail: alias && !duplicate ? name : undefined,
    }
  })
  const folders = projectLabels(projects).map(({ project, name, detail }) => {
    const path = project.directory
    // Within a single host a qualified name means the basename is ambiguous.
    return detail ? { value: path, label: path } : { value: path, label: name, detail: path }
  })
  function selectHost(id) {
    if (id === 'add') return desk.openForm(true, engine.draft)
    const target = desk.hosts.get(id)
    const path = target.ctx.directory || target.ctx.projects[0]
    if (path) desk.select(target, path, engine.draft)
    else desk.pick(target, engine.draft)
  }
  return (
    <div className="newSessionTargets row">
      <Select
        label="会话主机"
        icon={<Server size={14} aria-hidden="true" />}
        value={host.id}
        options={[...machines, { value: 'add', label: '添加主机', icon: plus }]}
        searchable={machines.length > 6}
        onChange={selectHost}
      />
      <span className="dim" aria-hidden="true">
        /
      </span>
      <Select
        label="会话项目"
        icon={<Folder size={14} aria-hidden="true" />}
        value={directory}
        options={[...folders, { value: 'add', label: '添加项目', icon: plus }]}
        searchable={folders.length > 6}
        onChange={(path) => {
          if (path === 'add') desk.pick(host, engine.draft)
          else desk.select(host, path, engine.draft)
        }}
      />
      <Select
        label="会话引擎"
        className="enginePicker"
        value={engine.value}
        options={engineOptions}
        onChange={(value) => onEngine(engines.find((e) => e.value === value))}
      />
    </div>
  )
}
