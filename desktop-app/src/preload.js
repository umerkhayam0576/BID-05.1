'use strict'
const { contextBridge, ipcRenderer } = require('electron')

// The only things the page can ask of the desktop app. No file, process or system access is exposed.
contextBridge.exposeInMainWorld('bidexactDesktop', {
  isDesktopApp: true,
  platform: process.platform,
  retry: () => ipcRenderer.send('desktop:retry'),
  portal: () => ipcRenderer.invoke('desktop:portal'),
  connect: (text) => ipcRenderer.invoke('desktop:connect', typeof text === 'string' ? text.slice(0, 2000) : ''),
})
