export { NOTICE_CATEGORIES, categoryOf } from '../../../shared/notificationCategories'
export type { NoticeCategory } from '../../../shared/notificationCategories'

/** Today, Yesterday, or the date: the heading a notice sits under. */
export function dayHeading(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((start(now) - start(d)) / 86_400_000)
  if (diff <= 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  if (diff < 7) return 'Earlier this week'
  return 'Older'
}
