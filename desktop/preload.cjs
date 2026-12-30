const { contextBridge, ipcRenderer } = require('electron')
const invoke = (action, data) => ipcRenderer.invoke('local', action, data)
let transfer = 0
const subscribers = new Set()
const turns = new Map()
ipcRenderer.on('agent-event', (_, { runID, id, route, directory, sessionID }, event) => {
  const turn = turns.get(runID)
  const source = turn?.data
  if (
    source &&
    source.id === id &&
    source.route === route &&
    source.directory === directory &&
    source.sessionID === sessionID
  ) {
    if (event.type === 'end') turn.end()
    else turn.receive(event)
  }
})
ipcRenderer.on('reminder-click', (_, id, reply) => {
  for (const fn of subscribers) fn(id, reply)
})
contextBridge.exposeInMainWorld('desktop', {
  read: () => invoke('read'),
  connectionLog: () => invoke('connectionLog'),
  diagnose: async (data, progress) => {
    const listener = (_, id, report) => {
      if (id === data.id) progress(report)
    }
    ipcRenderer.on('connection-test-progress', listener)
    try {
      return await invoke('diagnose', data)
    } finally {
      ipcRenderer.removeListener('connection-test-progress', listener)
    }
  },
  cancelDiagnostic: (id) => invoke('cancelDiagnostic', id),
  requestTimeout: (route, request, durationMs) =>
    invoke('requestTimeout', { route, request, durationMs }),
  clearConnectionLog: () => invoke('clearConnectionLog'),
  onConnectionLog: (fn) => {
    const listener = () => fn()
    ipcRenderer.on('connection-log-changed', listener)
    return () => ipcRenderer.removeListener('connection-log-changed', listener)
  },
  connect: (data) => invoke('connect', data),
  disconnect: (id) => invoke('disconnect', id),
  cache: (data) => invoke('cache', data),
  agent: async (data, receive) => {
    if (!receive || data.action !== 'send') return invoke('agent', data)
    if (turns.has(data.runID)) return { error: '请勿重复发送' }
    const drained = new Promise((end) => turns.set(data.runID, { data, receive, end }))
    try {
      const [result] = await Promise.all([invoke('agent', data), drained])
      return result
    } finally {
      turns.delete(data.runID)
    }
  },
  watch: (data) => invoke('watch', data),
  events: (fn) => {
    const listener = (_, packet) => fn(packet)
    ipcRenderer.on('server-event', listener)
    return () => ipcRenderer.removeListener('server-event', listener)
  },
  service: (data) => invoke('service', data),
  forget: (id) => invoke('forget', id),
  workspace: (data) => invoke('workspace', data),
  preference: (data) => invoke('preference', data),
  download: async (directory, file, progress, route) => {
    const id = ++transfer
    const listener = (_, key, value) => {
      if (id === key) progress?.(value)
    }
    ipcRenderer.on('download-progress', listener)
    try {
      return await invoke('download', { directory, file, id, route })
    } finally {
      ipcRenderer.removeListener('download-progress', listener)
    }
  },
  revealDownload: (id) => invoke('revealDownload', id),
  remind: (id, kind, other = false, permission) =>
    invoke('remind', { id, kind, other, permission }),
  onReminder: (fn) => {
    subscribers.add(fn)
    return () => subscribers.delete(fn)
  },
  previewImage: (directory, file, route) => invoke('previewImage', { directory, file, route }),
  checkImage: (dataUrl) => invoke('checkImage', dataUrl),
  saveImage: (filename, dataUrl) => invoke('saveImage', { filename, dataUrl }),
  plugin: (data) => invoke('plugin', data),
  onPluginAccess: (fn) => {
    const listener = (_, event) => fn(event)
    ipcRenderer.on('plugin-access', listener)
    return () => ipcRenderer.removeListener('plugin-access', listener)
  },
  theme: (value) => invoke('theme', value),
  status: (fn) => {
    const listener = (_, value) => fn(value)
    ipcRenderer.on('status', listener)
    return () => ipcRenderer.removeListener('status', listener)
  },
})
