import { promises as fs } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { InvalidFileError, storeFile } from '../projects/fileStorage'
import { scanBytes, scanFile, scanMode, validateScanConfiguration } from './virusScan'

// The standard harmless antivirus test string. Real scanners flag it; the fake below does the same.
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'

/** A stand-in for clamd that speaks the real INSTREAM protocol. */
function fakeClamd(behaviour: 'normal' | 'error' | 'silent' = 'normal') {
  const server = net.createServer((socket) => {
    if (behaviour === 'silent') { socket.resume(); socket.on('error', () => undefined); return } // reads, never answers
    let buffer = Buffer.alloc(0)
    let started = false
    let collected = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      if (!started) {
        const end = buffer.indexOf(0)
        if (end < 0) return
        expect(buffer.subarray(0, end).toString()).toBe('zINSTREAM')
        buffer = buffer.subarray(end + 1)
        started = true
      }
      for (;;) {
        if (buffer.length < 4) return
        const length = buffer.readUInt32BE(0)
        if (length === 0) {
          const text = collected.toString('latin1')
          if (behaviour === 'error') socket.end('INSTREAM size limit exceeded. ERROR\0')
          else socket.end(text.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE') ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0')
          return
        }
        if (buffer.length < 4 + length) return
        collected = Buffer.concat([collected, buffer.subarray(4, 4 + length)])
        buffer = buffer.subarray(4 + length)
      }
    })
  })
  return new Promise<{ port: number; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as net.AddressInfo).port, close: () => new Promise((done) => server.close(() => done())) }))
  })
}

const saved = { ...process.env }
let root: string
beforeAll(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'scan-')) })
afterAll(async () => { await fs.rm(root, { recursive: true, force: true }) })
afterEach(() => { process.env = { ...saved } })

const configure = (port: number, extra: Record<string, string> = {}) => {
  process.env.VIRUS_SCAN = 'required'
  process.env.CLAMAV_HOST = '127.0.0.1'
  process.env.CLAMAV_PORT = String(port)
  process.env.FILE_STORAGE_ROOT = root
  Object.assign(process.env, extra)
}
const workspace = '11111111-2222-3333-4444-555555555555'

describe('virus scanning of uploads', () => {
  it('lets a clean file through and blocks an infected one', async () => {
    const clamd = await fakeClamd()
    configure(clamd.port)
    await expect(scanBytes(Buffer.from('just a drawing'))).resolves.toBeUndefined()
    await expect(scanBytes(Buffer.from(EICAR))).rejects.toThrow(/contains a virus \(Eicar-Test-Signature\)/)
    // big enough to be sent in many pieces
    await expect(scanBytes(Buffer.alloc(700_000, 'a'))).resolves.toBeUndefined()
    await clamd.close()
  })

  it('stores a clean upload, and an infected upload leaves nothing behind', async () => {
    const clamd = await fakeClamd()
    configure(clamd.port)
    const clean = await storeFile(workspace, Readable.from([Buffer.from('%PDF-1.4 fine')]), 1_000_000)
    expect(clean.sizeBytes).toBeGreaterThan(0)
    const before = await fs.readdir(path.join(root, workspace))
    await expect(storeFile(workspace, Readable.from([Buffer.from(EICAR)]), 1_000_000)).rejects.toBeInstanceOf(InvalidFileError)
    expect(await fs.readdir(path.join(root, workspace))).toEqual(before) // no stored file and no leftover temporary file
    await clamd.close()
  })

  it('refuses the upload when the scanner is unreachable, silent or confused (fails closed)', async () => {
    const gone = await fakeClamd()
    await gone.close() // the port is now closed, so connecting is refused at once
    configure(gone.port)
    await expect(storeFile(workspace, Readable.from([Buffer.from('data')]), 1_000)).rejects.toThrow(/could not be checked for viruses/)
    const silent = await fakeClamd('silent')
    configure(silent.port, { CLAMAV_TIMEOUT_MS: '300' })
    await expect(scanBytes(Buffer.from('data'))).rejects.toThrow(/took too long/)
    await silent.close()
    const confused = await fakeClamd('error')
    configure(confused.port)
    await expect(scanBytes(Buffer.from('data'))).rejects.toThrow(/could not be checked/)
    await confused.close()
  })

  it('is off in development, required in production, and production will not start without a scanner', () => {
    delete process.env.VIRUS_SCAN
    process.env.NODE_ENV = 'test'
    expect(scanMode()).toBe('off')
    process.env.NODE_ENV = 'production'
    expect(scanMode()).toBe('required')
    delete process.env.CLAMAV_HOST
    expect(() => validateScanConfiguration()).toThrow(/CLAMAV_HOST/)
    process.env.VIRUS_SCAN = 'off'
    expect(() => validateScanConfiguration()).not.toThrow()
    process.env.VIRUS_SCAN = 'required'
    process.env.CLAMAV_HOST = 'clamav.internal'
    expect(() => validateScanConfiguration()).not.toThrow()
  })

  it('does nothing when scanning is off', async () => {
    process.env.VIRUS_SCAN = 'off'
    await expect(scanBytes(Buffer.from(EICAR))).resolves.toBeUndefined()
    const file = path.join(root, 'plain.txt')
    await fs.writeFile(file, EICAR)
    await expect(scanFile(file)).resolves.toBeUndefined()
  })
})
