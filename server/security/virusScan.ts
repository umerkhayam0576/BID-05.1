import { createReadStream } from 'node:fs'
import net from 'node:net'

/**
 * Antivirus for uploaded files, using a ClamAV daemon (clamd) over its INSTREAM protocol.
 *
 * - VIRUS_SCAN=required  every upload must be scanned; if the scanner cannot be reached the upload is refused (fails closed).
 * - VIRUS_SCAN=off       no scanning (development, tests).
 * - Not set              required in production, off elsewhere. Production refuses to start without CLAMAV_HOST unless VIRUS_SCAN=off.
 * - CLAMAV_HOST / CLAMAV_PORT (default 3310), CLAMAV_TIMEOUT_MS (default 60000).
 * Note for the clamd side: `StreamMaxLength` in clamd.conf must be at least as large as the biggest upload you accept (DELIVERABLE_MAX_FILE_BYTES),
 * otherwise bigger files are refused as "could not be checked".
 */
export class InfectedFileError extends Error {
  constructor(public signature: string) { super(`This file was blocked because it contains a virus (${signature}). Nothing was saved.`) }
}
export class ScannerUnavailableError extends Error {
  constructor(detail: string) { super(`The file could not be checked for viruses right now, so it was not saved. Please try again shortly. (${detail})`) }
}

export type ScanMode = 'off' | 'required'

export function scanMode(): ScanMode {
  const setting = process.env.VIRUS_SCAN?.trim().toLowerCase()
  if (setting === 'off') return 'off'
  if (setting === 'required' || setting === 'on') return 'required'
  return process.env.NODE_ENV === 'production' ? 'required' : 'off'
}

/** Called at start-up in production so a missing scanner is found at deploy time, not at the first upload. */
export function validateScanConfiguration(): void {
  if (scanMode() === 'required' && !process.env.CLAMAV_HOST?.trim()) {
    throw new Error('Uploads must be virus-scanned: set CLAMAV_HOST (and CLAMAV_PORT) to a ClamAV daemon, or set VIRUS_SCAN=off to accept the risk.')
  }
}

function endpoint() {
  const host = process.env.CLAMAV_HOST?.trim()
  if (!host) throw new ScannerUnavailableError('no scanner is configured')
  const port = Number(process.env.CLAMAV_PORT || 3310)
  const timeoutMs = Number(process.env.CLAMAV_TIMEOUT_MS || 60_000)
  return { host, port, timeoutMs }
}

/** Sends the bytes to clamd and reads its one-line verdict. */
function scanStream(source: AsyncIterable<Buffer | Uint8Array>): Promise<void> {
  const { host, port, timeoutMs } = endpoint()
  return new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host, port })
    let answer = ''
    let finished = false
    const done = (error?: Error) => {
      if (finished) return
      finished = true
      socket.destroy()
      error ? reject(error) : resolve()
    }
    socket.setTimeout(timeoutMs, () => done(new ScannerUnavailableError('the scanner took too long')))
    socket.on('error', (error) => done(new ScannerUnavailableError(error.message)))
    socket.on('data', (chunk) => { answer += chunk.toString('utf8') })
    socket.on('close', () => {
      const verdict = answer.replace(/\0/g, '').trim()
      if (/\bOK$/.test(verdict)) return done()
      const found = /:\s*(.+?)\s+FOUND$/.exec(verdict)
      if (found) return done(new InfectedFileError(found[1]))
      done(new ScannerUnavailableError(verdict ? verdict.slice(0, 120) : 'no answer from the scanner'))
    })
    socket.on('connect', () => {
      void (async () => {
        try {
          socket.write('zINSTREAM\0')
          for await (const chunk of source) {
            const data = Buffer.from(chunk)
            for (let offset = 0; offset < data.length; offset += 65_536) {
              const piece = data.subarray(offset, offset + 65_536)
              const length = Buffer.alloc(4)
              length.writeUInt32BE(piece.length)
              if (!socket.write(Buffer.concat([length, piece]))) await new Promise<void>((ok) => socket.once('drain', () => ok()))
            }
          }
          socket.write(Buffer.alloc(4)) // zero length ends the stream
        } catch (error) {
          done(new ScannerUnavailableError(error instanceof Error ? error.message : 'could not send the file'))
        }
      })()
    })
  })
}

/** Scans a file on disk. Does nothing when scanning is off. Throws InfectedFileError or ScannerUnavailableError. */
export async function scanFile(filePath: string): Promise<void> {
  if (scanMode() === 'off') return
  await scanStream(createReadStream(filePath))
}

/** Scans bytes already in memory (profile photos). */
export async function scanBytes(bytes: Buffer): Promise<void> {
  if (scanMode() === 'off') return
  await scanStream((async function* () { yield bytes })())
}
