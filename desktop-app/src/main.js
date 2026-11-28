'use strict'
const { app, BrowserWindow, Menu, ipcMain, session, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { resolvePortalUrl, decide } = require('./urlPolicy')

/**
 * BidExact for the desktop: the company portal in its own window. It shows the live portal (so it is always the current version and the sign-in,
 * two-step codes and permissions behave exactly as in the browser), and adds a native window, desktop alerts and a friendly page when offline.
 * It is locked down: the page has no access to files or the system, only the portal's own address is shown here, and everything else opens in
 * the person's normal browser.
 */

const SMOKE = process.argv.includes('--smoke')
const readConfig = () => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app.config.json'), 'utf8')) } catch { return {} } }

let portalOrigin
try {
  portalOrigin = resolvePortalUrl(process.env.BIDEXACT_PORTAL_URL || readConfig().portalUrl || 'http://localhost:3000', { packaged: app.isPackaged })
} catch (error) {
  console.error(`[desktop] ${error.message}`)
  app.whenReady().then(() => { require('electron').dialog.showErrorBox('BidExact cannot start', error.message); app.exit(1) })
}

let win = null
const stateFile = () => path.join(app.getPath('userData'), 'window-state.json')
function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'))
    if ([s.width, s.height].every((n) => Number.isFinite(n) && n >= 600 && n <= 10000)) return s
  } catch { /* first run */ }
  return { width: 1360, height: 860 }
}
function saveState() {
  if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
  try { fs.writeFileSync(stateFile(), JSON.stringify({ ...win.getBounds(), maximized: win.isMaximized() })) } catch { /* not worth interrupting for */ }
}

const showOffline = () => { if (win && !win.isDestroyed()) win.loadFile(path.join(__dirname, 'offline.html')) }
const loadPortal = () => { if (win && !win.isDestroyed()) win.loadURL(`${portalOrigin}/`).catch(() => showOffline()) }

function createWindow() {
  const state = loadState()
  win = new BrowserWindow({
    ...state, minWidth: 900, minHeight: 600, show: false, backgroundColor: '#0b1326', title: 'BidExact', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: true },
  })
  if (state.maximized) win.maximize()
  win.once('ready-to-show', () => win.show())
  win.on('resize', saveState); win.on('move', saveState); win.on('close', saveState)
  win.on('page-title-updated', (e, title) => { e.preventDefault(); win.setTitle(title && title !== 'BidExact' ? `${title} - BidExact` : 'BidExact') })

  // Only the portal is shown here; any other website opens in the normal browser, and odd schemes are dropped.
  const route = (url) => {
    const action = decide(url, portalOrigin)
    if (action === 'browser') shell.openExternal(url).catch(() => {})
    return action
  }
  win.webContents.setWindowOpenHandler(({ url }) => (route(url) === 'app' ? { action: 'allow' } : { action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('file:') && url.endsWith('offline.html')) return
    if (route(url) !== 'app') event.preventDefault()
  })
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => { if (isMainFrame && code !== -3 && !url.startsWith('file:')) showOffline() })

  if (SMOKE) {
    win.webContents.once('did-finish-load', async () => {
      const bridge = await win.webContents.executeJavaScript('typeof window.bidexactDesktop === "object" && window.bidexactDesktop.isDesktopApp === true && typeof require === "undefined" && typeof process === "undefined"')
      console.log(bridge ? 'SMOKE OK' : 'SMOKE FAILED: the page bridge is not as expected')
      app.exit(bridge ? 0 : 1)
    })
    win.loadFile(path.join(__dirname, 'offline.html'))
    return
  }
  loadPortal()
}

function buildMenu() {
  const mac = process.platform === 'darwin'
  const template = [
    ...(mac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [{ label: 'Open the portal in my browser', click: () => shell.openExternal(`${portalOrigin}/`) }, { type: 'separator' }, mac ? { role: 'close' } : { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => win && win.webContents.reload() },
      { label: 'Back', accelerator: 'Alt+Left', click: () => win && win.webContents.canGoBack() && win.webContents.goBack() },
      { label: 'Forward', accelerator: 'Alt+Right', click: () => win && win.webContents.canGoForward() && win.webContents.goForward() },
      { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

if (portalOrigin) {
  app.setAppUserModelId('com.bidexact.portal') // Windows needs this for desktop alerts to carry the app's name.
  if (!SMOKE && !app.requestSingleInstanceLock()) app.quit()
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })

  app.whenReady().then(() => {
    // The portal may show desktop alerts and copy to the clipboard; nothing else (camera, microphone, location...) is ever granted.
    const allowed = new Set(['notifications', 'clipboard-sanitized-write'])
    const fromPortal = (wc) => { try { return new URL(wc.getURL()).origin === portalOrigin } catch { return false } }
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => callback(allowed.has(permission) && fromPortal(wc)))
    session.defaultSession.setPermissionCheckHandler((wc, permission) => allowed.has(permission) && Boolean(wc) && fromPortal(wc))
    ipcMain.on('desktop:retry', loadPortal)
    ipcMain.handle('desktop:portal', () => portalOrigin)
    buildMenu()
    createWindow()
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
  })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
  app.on('web-contents-created', (_e, contents) => { contents.on('will-attach-webview', (event) => event.preventDefault()) })
}
