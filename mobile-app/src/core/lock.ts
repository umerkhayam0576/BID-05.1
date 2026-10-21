/**
 * When the app asks for fingerprint, face or passcode again. The app locks itself when it has been out of sight for longer than the company's
 * limit (default two minutes), so a phone left on a table or handed to someone does not expose company data. Time is handed in so this can be tested.
 */
export class LockController {
  private leftAt: number | null = null
  private locked = true

  constructor(private readonly idleLockMs: () => number, private readonly now: () => number = Date.now) {}

  get isLocked() { return this.locked }

  /** The person has proved who they are. */
  unlock() { this.locked = false; this.leftAt = null }

  /** The app went to the background (or the phone was locked). */
  background() { if (!this.locked && this.leftAt === null) this.leftAt = this.now() }

  /** The app came back. Returns true if it must now ask again. */
  foreground(): boolean {
    if (this.locked) return true
    if (this.leftAt !== null && this.now() - this.leftAt >= this.idleLockMs()) this.locked = true
    this.leftAt = null
    return this.locked
  }

  /** Lock straight away (for example from the menu, or after too many wrong tries). */
  lockNow() { this.locked = true; this.leftAt = null }
}

/** Dotted version numbers: 1.2.10 is newer than 1.2.9. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}
