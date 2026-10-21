import { File, Paths } from 'expo-file-system'
import * as Sharing from 'expo-sharing'

/** A name that is safe to use as a file on the phone: no folders and no odd characters. */
export function localName(name: string): string {
  const cleaned = (name.split(/[\\/]/).pop() ?? '').replace(/[^\w.\- ]+/g, '_').replace(/^\.+/, '').trim().slice(0, 100)
  return cleaned || 'file'
}

/** Saves downloaded bytes in the app's private cache and opens the phone's share sheet, so the person can open, save or send the file. */
export async function saveAndShare(name: string, bytes: Uint8Array, mimeType?: string): Promise<'shared' | 'saved'> {
  const file = new File(Paths.cache, localName(name))
  if (file.exists) file.delete()
  file.create()
  file.write(bytes)
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(file.uri, { dialogTitle: name, ...(mimeType ? { mimeType } : {}) })
    return 'shared'
  }
  return 'saved'
}
