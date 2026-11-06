import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { InfectedFileError, ScannerUnavailableError, scanFile, validateScanConfiguration } from '../security/virusScan'

const MAX_POSTGRES_INTEGER = 2_147_483_647
const DEFAULT_MAX_FILE_BYTES = 512 * 1024 * 1024
const DEFAULT_WORKSPACE_QUOTA_BYTES = 5 * 1024 * 1024 * 1024
/** Everyday business files. The standard list for a company that has not chosen its own. */
const GENERAL_EXTENSIONS = [
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.rtf', '.csv', '.txt', '.xml', '.json',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.tif', '.tiff', '.bmp', '.zip', '.7z',
]
/** Drawing and model files, for engineering and construction work. Part of the standard list so existing companies keep working; any company can drop them. */
const ENGINEERING_EXTENSIONS = ['.dwg', '.dxf', '.rvt', '.rfa', '.ifc', '.tekla', '.ifczip']
const DEFAULT_EXTENSIONS = [...GENERAL_EXTENSIONS, ...ENGINEERING_EXTENSIONS]

/** Ready-made groups a company can add with one click when choosing its file types. */
export const EXTENSION_PRESETS: Record<string, { label: string; extensions: string[] }> = {
  documents: { label: 'Documents and spreadsheets', extensions: ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.rtf', '.csv', '.txt'] },
  images: { label: 'Images', extensions: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.tif', '.tiff', '.bmp'] },
  archives: { label: 'Archives', extensions: ['.zip', '.7z'] },
  data: { label: 'Data files', extensions: ['.csv', '.xml', '.json'] },
  engineering: { label: 'Drawings and models (CAD, BIM)', extensions: ENGINEERING_EXTENSIONS },
}

/** Never accepted, whatever a company chooses: programs, scripts and pages a browser would run. */
export const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.msi', '.bat', '.cmd', '.com', '.scr', '.pif', '.dll', '.sys', '.jar', '.apk', '.app', '.bin', '.sh', '.bash', '.ps1', '.psm1', '.vbs', '.vbe', '.wsf', '.js', '.mjs', '.cjs',
  '.html', '.htm', '.xhtml', '.svg', '.php', '.phtml', '.asp', '.aspx', '.jsp', '.py', '.rb', '.pl', '.lnk', '.reg', '.hta', '.cpl', '.iso', '.dmg',
])

export const defaultExtensions = (): string[] => [...DEFAULT_EXTENSIONS]

/** Checks and cleans a company's chosen list. Throws InvalidFileError with a message fit to show the person. */
export function normalizeExtensionList(input: unknown): string[] {
  if (!Array.isArray(input)) throw new InvalidFileError('File types must be a list of extensions')
  const cleaned = Array.from(new Set(input.map((value) => (typeof value === 'string' ? value.trim().toLowerCase() : '')).filter(Boolean).map((value) => (value.startsWith('.') ? value : `.${value}`))))
  if (cleaned.length === 0) throw new InvalidFileError('Choose at least one file type')
  if (cleaned.length > 80) throw new InvalidFileError('At most 80 file types')
  for (const extension of cleaned) {
    if (!/^\.[a-z0-9]{1,12}$/.test(extension)) throw new InvalidFileError(`"${extension}" is not a valid file extension`)
    if (BLOCKED_EXTENSIONS.has(extension)) throw new InvalidFileError(`${extension} files can never be accepted: they can run programs or scripts`)
  }
  return cleaned.sort()
}

export class FileTooLargeError extends Error {}
export class InvalidFileError extends Error {}
export class StorageConfigurationError extends Error {}

function positiveLimit(name: string, fallback: number, ceiling = Number.MAX_SAFE_INTEGER): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > ceiling) {
    throw new StorageConfigurationError(`${name} must be a positive integer no greater than ${ceiling}`)
  }
  return parsed
}

export function maxFileBytes(): number {
  return positiveLimit('DELIVERABLE_MAX_FILE_BYTES', DEFAULT_MAX_FILE_BYTES, MAX_POSTGRES_INTEGER)
}

export function workspaceQuotaBytes(): number {
  return positiveLimit('DELIVERABLE_WORKSPACE_QUOTA_BYTES', DEFAULT_WORKSPACE_QUOTA_BYTES)
}

function allowedExtensions(): Set<string> {
  const configured = process.env.DELIVERABLE_ALLOWED_EXTENSIONS
  const values = configured ? configured.split(',') : DEFAULT_EXTENSIONS
  const extensions = values.map((value) => value.trim().toLowerCase()).filter(Boolean)
  if (extensions.some((value) => !/^\.[a-z0-9]{1,12}$/.test(value))) {
    throw new StorageConfigurationError('DELIVERABLE_ALLOWED_EXTENSIONS must be a comma-separated list of extensions such as .pdf,.dwg')
  }
  return new Set(extensions)
}

export function safeFileName(value: string, allowedForCompany?: ReadonlySet<string>): string {
  const normalized = value.normalize('NFC').trim()
  if (!normalized || normalized.length > 255 || /[\u0000-\u001f\u007f]/.test(normalized)) throw new InvalidFileError('File name is invalid')
  if (normalized !== path.basename(normalized) || normalized.includes('/') || normalized.includes('\\') || normalized === '.' || normalized === '..') {
    throw new InvalidFileError('File name must not contain a path')
  }
  const extension = path.extname(normalized).toLowerCase()
  if (BLOCKED_EXTENSIONS.has(extension)) throw new InvalidFileError('This file type is not allowed')
  if (!(allowedForCompany ?? allowedExtensions()).has(extension)) throw new InvalidFileError(allowedForCompany ? `This company does not accept ${extension || 'files without an extension'} files. An administrator can change the accepted file types in the project settings` : 'This file type is not allowed')
  return normalized
}

export function mediaTypeForFileName(fileName: string): string {
  switch (path.extname(fileName).toLowerCase()) {
    case '.pdf': return 'application/pdf'
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.tif':
    case '.tiff': return 'image/tiff'
    case '.bmp': return 'image/bmp'
    case '.zip':
    case '.ifczip': return 'application/zip'
    case '.7z': return 'application/x-7z-compressed'
    case '.txt':
    case '.csv': return 'text/plain'
    case '.xml': return 'application/xml'
    case '.json': return 'application/json'
    default: return 'application/octet-stream'
  }
}

function storageRoot(): string {
  if (process.env.NODE_ENV === 'production' && !process.env.FILE_STORAGE_ROOT) {
    throw new StorageConfigurationError('FILE_STORAGE_ROOT must point to durable private storage in production')
  }
  const root = path.resolve(process.env.FILE_STORAGE_ROOT || path.join(process.cwd(), 'private-storage'))
  const publicRoots = [path.resolve(process.cwd(), 'uploads'), path.resolve(process.cwd(), 'dist')]
  const normalize = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
  const normalizedRoot = normalize(root)
  if (publicRoots.some((publicRoot) => {
    const normalizedPublicRoot = normalize(publicRoot)
    return normalizedRoot === normalizedPublicRoot || normalizedRoot.startsWith(`${normalizedPublicRoot}${path.sep}`)
  })) {
    throw new StorageConfigurationError('FILE_STORAGE_ROOT must not be inside a publicly served directory')
  }
  return root
}

function objectPath(storageRef: string): string {
  const match = /^([0-9a-f-]{36})\/([0-9a-f-]{36})$/i.exec(storageRef)
  if (!match) throw new StorageConfigurationError('Stored file reference is invalid')
  return path.join(storageRoot(), match[1], match[2])
}

export interface StoredFile {
  storageRef: string
  sizeBytes: number
  sha256: string
}

export interface StorageProvider {
  store(workspaceId: string, source: Readable, maximumBytes: number): Promise<StoredFile>
  open(storageRef: string): Promise<Readable>
  remove(storageRef: string): Promise<void>
}

/** Private filesystem adapter; object names are opaque and never sent to a client. */
const privateFileSystem: StorageProvider = {
  async store(workspaceId, source, maximumBytes) {
    if (!/^[0-9a-f-]{36}$/i.test(workspaceId)) throw new StorageConfigurationError('Workspace storage key is invalid')
    const storageRef = `${workspaceId}/${randomUUID()}`
    const finalPath = objectPath(storageRef)
    const temporaryPath = `${finalPath}.uploading`
    await fs.mkdir(path.dirname(finalPath), { recursive: true, mode: 0o700 })

    let sizeBytes = 0
    const hash = createHash('sha256')
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        sizeBytes += chunk.length
        if (sizeBytes > maximumBytes || sizeBytes > MAX_POSTGRES_INTEGER) {
          callback(new FileTooLargeError('File exceeds the configured upload limit'))
          return
        }
        hash.update(chunk)
        callback(null, chunk)
      },
    })

    try {
      await pipeline(source, meter, createWriteStream(temporaryPath, { flags: 'wx', mode: 0o600 }))
      if (sizeBytes === 0) throw new InvalidFileError('The uploaded file is empty')
      // Checked while it is still a temporary file: an infected or unchecked file never becomes a stored one.
      try { await scanFile(temporaryPath) } catch (error) {
        if (error instanceof InfectedFileError || error instanceof ScannerUnavailableError) throw new InvalidFileError(error.message)
        throw error
      }
      await fs.rename(temporaryPath, finalPath)
      return { storageRef, sizeBytes, sha256: hash.digest('hex') }
    } catch (error) {
      await fs.unlink(temporaryPath).catch((cleanupError: NodeJS.ErrnoException) => {
        if (cleanupError.code !== 'ENOENT') console.error('[projects] failed to clean incomplete upload:', cleanupError.message)
      })
      throw error
    }
  },

  async open(storageRef) {
    const handle = await fs.open(objectPath(storageRef), 'r')
    return handle.createReadStream({ autoClose: true })
  },

  async remove(storageRef) {
    await fs.unlink(objectPath(storageRef))
  },
}

export const storeFile = privateFileSystem.store.bind(privateFileSystem)
export const openStoredFile = privateFileSystem.open.bind(privateFileSystem)
export const removeStoredFile = privateFileSystem.remove.bind(privateFileSystem)

export function storageProviderName(): string {
  return 'private-filesystem'
}

export function validateStorageConfiguration(): void {
  storageRoot()
  maxFileBytes()
  workspaceQuotaBytes()
  allowedExtensions()
  validateScanConfiguration()
}
