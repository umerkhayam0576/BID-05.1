/** Browser pop-ups for new notices: off until the person turns them on here, and only if the browser allows them. The choice is kept in this browser only. */
const KEY = 'bidexact_desktop_alerts'

export function desktopAlertsOn(): boolean {
  try {
    return typeof Notification !== 'undefined' && Notification.permission === 'granted' && localStorage.getItem(KEY) === 'on'
  } catch { return false }
}

export async function setDesktopAlerts(on: boolean): Promise<{ on: boolean; message?: string }> {
  try {
    if (!on) { localStorage.setItem(KEY, 'off'); return { on: false } }
    if (typeof Notification === 'undefined') return { on: false, message: 'This browser cannot show pop-up alerts.' }
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
    if (permission !== 'granted') return { on: false, message: 'Your browser blocked alerts. Allow notifications for this site in the browser settings, then try again.' }
    localStorage.setItem(KEY, 'on')
    return { on: true }
  } catch { return { on: false, message: 'Could not change this setting.' } }
}

/** Shows a pop-up if alerts are on. The text is the notice's own headline; nothing else is added. */
export function showDesktopAlert(title: string, body: string, tag: string) {
  try { if (desktopAlertsOn()) new Notification(title, { body, tag }) } catch { /* the bell and toast still show it */ }
}
