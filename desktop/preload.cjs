const { contextBridge, ipcRenderer } = require('electron')
const invoke = (action, data) => ipcRenderer.invoke('local', action, data)
let transfer = 0
contextBridge.exposeInMainWorld('desktop', {
  read: () => invoke('read'),
  connect: (data) => invoke('connect', data),
  disconnect: () => invoke('disconnect'),
  service: (data) => invoke('service', data),
  forget: (id) => invoke('forget', id),
  workspace: (data) => invoke('workspace', data),
  download: async (directory, file, progress) => {
    const id = ++transfer
    const listener = (_, key, value) => {
      if (id === key) progress?.(value)
    }
    ipcRenderer.on('download-progress', listener)
    try {
      return await invoke('download', { directory, file, id })
    } finally {
      ipcRenderer.removeListener('download-progress', listener)
    }
  },
  revealDownload: (id) => invoke('revealDownload', id),
  remind: (id, kind, other = false, permission) => invoke('remind', { id, kind, other, permission }),
  onReminder: (fn) => {
    const listener = (_, id, reply) => fn(id, reply)
    ipcRenderer.on('reminder-click', listener)
    return () => ipcRenderer.removeListener('reminder-click', listener)
  },
  previewImage: (directory, file) => invoke('previewImage', { directory, file }),
  checkImage: (dataUrl) => invoke('checkImage', dataUrl),
  saveImage: (filename, dataUrl) => invoke('saveImage', { filename, dataUrl }),
  plugin: (data) => invoke('plugin', data),
  theme: (value) => invoke('theme', value),
  status: (fn) => {
    const listener = (_, value) => fn(value)
    ipcRenderer.on('status', listener)
    return () => ipcRenderer.removeListener('status', listener)
  },
})
