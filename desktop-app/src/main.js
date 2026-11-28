'use strict'
const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { resolvePortalUrl, decide } = require('./urlPolicy')

/**
 * Refay Management for the desktop: one app for every company. On first start the person connects it to their company's portal (by typing its address or
 * pasting the invitation link they were emailed) and signs in with their own email; what they see is decided by the portal, not by this app. It
 * shows the live portal, so it is always the current version and the same data as the website and the phone app.
 * It is locked down: the page has no access to files or the system, only the connected portal is shown here, and everything else opens in the
 * person's normal browser.
 */

const SMOKE = process.argv.includes('--smoke')
const CONNECT_PAGE = path.join(__dirname, 'connect.html')
const OFFLINE_PAGE = path.join(__dirname, 'offline.html')

let portalOrigin = null
let win = null

const dataFile = (name) => path.join(app.getPath('userData'), name)
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return {} } }
const writeJson = (file, value) => { try { fs.writeFileSync(file, JSON.stringify(value)) } catch { /* not worth interrupting for */ } }

/** The portal this computer is connected to: the one chosen in the app, else one set by the person who built or deployed it. */
function savedPortal() {
  const candidates = [process.env.BIDEXACT_PORTAL_URL, readJson(dataFile('server.json')).origin, readJson(path.join(__dirname, '..', 'app.config.json')).portalUrl]
  for (const candidate of candidates) {
    if (!candidate) continue
    try { return resolvePortalUrl(candidate).origin } catch { /* ignore a bad value and try the next */ }
  }
  return null
}

function loadState() {
  const s = readJson(dataFile('window-state.json'))
  return [s.width, s.height].every((n) => Number.isFinite(n) && n >= 600 && n <= 10000) ? s : { width: 1360, height: 860 }
}
function saveState() {
  if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
  writeJson(dataFile('window-state.json'), { ...win.getBounds(), maximized: win.isMaximized() })
}

const showConnect = () => { if (win && !win.isDestroyed()) win.loadFile(CONNECT_PAGE) }
const showOffline = () => { if (win && !win.isDestroyed()) win.loadFile(OFFLINE_PAGE) }
const loadPortal = (target) => {
  if (!win || win.isDestroyed()) return
  if (!portalOrigin) return showConnect()
  win.loadURL(target || `${portalOrigin}/`).catch(() => showOffline())
}

/** Checks that an address really is a Refay Management server before remembering it, so a typo never strands the person on a blank page. */
async function checkServer(origin) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetch(`${origin}/api/health`, { signal: controller.signal, redirect: 'error' })
    const body = await response.json().catch(() => null)
    return response.ok && body && body.service === 'bid-exact-erp'
  } catch { return false } finally { clearTimeout(timer) }
}

/** Only our own connect page may change which company the app is connected to; a page loaded from the internet never can. */
const fromConnectPage = (event) => { try { return event.senderFrame.url.startsWith('file:') && event.senderFrame.url.endsWith('connect.html') } catch { return false } }

async function connect(text) {
  let target
  try { target = resolvePortalUrl(text) } catch (error) { return { ok: false, error: error.message } }
  if (!(await checkServer(target.origin))) return { ok: false, error: 'Could not reach a Refay Management portal at that address. Check the spelling and your internet connection.' }
  portalOrigin = target.origin
  writeJson(dataFile('server.json'), { origin: portalOrigin })
  // An invitation link opens straight on the invitation (sign in or create the account for the invited email, then join the company).
  loadPortal(target.invite ? `${portalOrigin}/?invite=${encodeURIComponent(target.invite)}` : null)
  return { ok: true }
}

function createWindow() {
  const state = loadState()
  win = new BrowserWindow({
    ...state, minWidth: 900, minHeight: 600, show: false, backgroundColor: '#0b1326', title: 'Refay Management', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: true },
  })
  if (state.maximized) win.maximize()
  win.once('ready-to-show', () => win.show())
  win.on('resize', saveState); win.on('move', saveState); win.on('close', saveState)
  win.on('page-title-updated', (e, title) => { e.preventDefault(); win.setTitle(title && title !== 'Refay Management' ? `${title} - Refay Management` : 'Refay Management') })

  // Only the connected portal is shown here; any other website opens in the normal browser, and odd schemes are dropped.
  const route = (url) => {
    const action = decide(url, portalOrigin)
    if (action === 'browser') shell.openExternal(url).catch(() => {})
    return action
  }
  win.webContents.setWindowOpenHandler(({ url }) => (route(url) === 'app' ? { action: 'allow' } : { action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('file:') && (url.endsWith('connect.html') || url.endsWith('offline.html'))) return
    if (route(url) !== 'app') event.preventDefault()
  })
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => { if (isMainFrame && code !== -3 && !url.startsWith('file:')) showOffline() })

  if (SMOKE) {
    win.webContents.once('did-finish-load', async () => {
      const bridge = await win.webContents.executeJavaScript('typeof window.bidexactDesktop === "object" && window.bidexactDesktop.isDesktopApp === true && typeof window.bidexactDesktop.connect === "function" && typeof require === "undefined" && typeof process === "undefined"')
      console.log(bridge ? 'SMOKE OK' : 'SMOKE FAILED: the page bridge is not as expected')
      app.exit(bridge ? 0 : 1)
    })
    win.loadFile(CONNECT_PAGE)
    return
  }
  loadPortal()
}

function buildMenu() {
  const mac = process.platform === 'darwin'
  const template = [
    ...(mac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [
      { label: 'Open the portal in my browser', enabled: Boolean(portalOrigin), click: () => portalOrigin && shell.openExternal(`${portalOrigin}/`) },
      { label: 'Change company or server…', click: async () => {
        const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: ['Change', 'Cancel'], defaultId: 1, cancelId: 1, message: 'Connect this app to a different company portal?', detail: 'You will be signed out of this window\'s session when you connect to another portal.' })
        if (response === 0) { await session.defaultSession.clearStorageData(); portalOrigin = null; fs.rmSync(dataFile('server.json'), { force: true }); showConnect() }
      } },
      { type: 'separator' }, mac ? { role: 'close' } : { role: 'quit' },
    ] },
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

app.setAppUserModelId('com.bidexact.portal') // Windows needs this for desktop alerts to carry the app's name.
if (!SMOKE && !app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })

app.whenReady().then(() => {
  portalOrigin = savedPortal()
  // The portal may show desktop alerts and copy to the clipboard; nothing else (camera, microphone, location...) is ever granted.
  const allowed = new Set(['notifications', 'clipboard-sanitized-write'])
  const fromPortal = (wc) => { try { return Boolean(portalOrigin) && new URL(wc.getURL()).origin === portalOrigin } catch { return false } }
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => callback(allowed.has(permission) && fromPortal(wc)))
  session.defaultSession.setPermissionCheckHandler((wc, permission) => allowed.has(permission) && Boolean(wc) && fromPortal(wc))
  // Sign-in cookies are written to disk soon after they change, so a crash, a power cut or "End task" never signs the person out.
  let flushTimer = null
  session.defaultSession.cookies.on('changed', () => { clearTimeout(flushTimer); flushTimer = setTimeout(() => session.defaultSession.cookies.flushStore().catch(() => {}), 500) })
  ipcMain.on('desktop:retry', () => loadPortal())
  ipcMain.handle('desktop:portal', () => portalOrigin)
  ipcMain.handle('desktop:connect', (event, text) => (fromConnectPage(event) ? connect(text) : { ok: false, error: 'Not allowed' }))
  buildMenu()
  createWindow()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('web-contents-created', (_e, contents) => { contents.on('will-attach-webview', (event) => event.preventDefault()) })
