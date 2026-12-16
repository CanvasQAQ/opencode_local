const { contextBridge, ipcRenderer } = require('electron')
const invoke = (action, data) => ipcRenderer.invoke('local', action, data)
contextBridge.exposeInMainWorld('desktop', {
  read: () => invoke('read'),
  connect: (data) => invoke('connect', data),
  disconnect: () => invoke('disconnect'),
  forget: (id) => invoke('forget', id),
  workspace: (data) => invoke('workspace', data),
  download: (directory, file) => invoke('download', { directory, file }),
  previewImage: (directory, file) => invoke('previewImage', { directory, file }),
  checkImage: (dataUrl) => invoke('checkImage', dataUrl),
  saveImage: (filename, dataUrl) => invoke('saveImage', { filename, dataUrl }),
  approvalRules: (data) => invoke('approvalRules', data),
  theme: (value) => invoke('theme', value),
  status: (fn) => {
    const listener = (_, value) => fn(value)
    ipcRenderer.on('status', listener)
    return () => ipcRenderer.removeListener('status', listener)
  },
})
