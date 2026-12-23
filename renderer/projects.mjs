import { leaf } from './api.mjs'
import { hostLabel } from './sessions.mjs'

export const projectKey = (p) => p.host.id + '\0' + p.directory
export function address(profile) {
  return [profile.alias, hostLabel(profile), profile.port && 'OpenCode ' + profile.port]
    .filter(Boolean)
    .join(' · ')
}

// Resolve collisions against the entire saved workspace, even if a filter
// hides one of the projects or its machine is currently asleep.
export function projectLabels(projects) {
  const groups = new Map()
  for (const p of projects) {
    const name = leaf(p.directory)
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name).push(p)
  }
  return projects.map((project) => {
    const { directory, host } = project
    const name = leaf(directory)
    const group = groups.get(name)
    const profile = host.profile
    const short = (p) => p.alias || p.host
    const peers = group.filter((p) => p.host !== host).map((p) => p.host.profile)
    const same = group.filter((p) => p !== project && p.host === host)
    let detail = ''
    if (group.length > 1) {
      detail = short(profile)
      if (peers.some((p) => short(p) === detail)) {
        detail = hostLabel(profile)
        if (peers.some((p) => hostLabel(p) === detail)) detail += ' · ' + profile.port
      }
      if (same.length) {
        const parent = (dir, n) => dir.split('/').slice(0, -1).slice(-n).join('/') || '/'
        let depth = 1
        while (
          depth < directory.split('/').length &&
          same.some((p) => parent(p.directory, depth) === parent(directory, depth))
        )
          depth++
        detail += ' · ' + parent(directory, depth)
      }
    }
    return { project, name, detail, address: address(profile) }
  })
}

export function orderedProjects(desk) {
  return desk.order
    .map((key) => {
      const [id, dir] = key.split('\0')
      return desk.hosts.get(id)?.projects.get(dir)
    })
    .filter(Boolean)
}
