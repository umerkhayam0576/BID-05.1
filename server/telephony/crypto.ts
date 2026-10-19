import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

/**
 * Provider secrets (webhook signing keys) are encrypted at rest with AES-256-GCM.
 * INTEGRATION_ENCRYPTION_KEY must be 32 bytes, base64 or 64 hex characters. If it is not
 * configured, secrets cannot be stored at all: we never fall back to plaintext.
 */
function encryptionKey(): Buffer | null {
  const raw = process.env.INTEGRATION_ENCRYPTION_KEY?.trim()
  if (!raw) return null
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64')
  return key.length === 32 ? key : null
}

export const secretStorageAvailable = () => encryptionKey() !== null

export function encryptSecret(plain: string): string {
  const key = encryptionKey()
  if (!key) throw new Error('INTEGRATION_ENCRYPTION_KEY is not configured')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join(':')
}

export function decryptSecret(stored: string): string {
  const key = encryptionKey()
  if (!key) throw new Error('INTEGRATION_ENCRYPTION_KEY is not configured')
  const [version, iv, tag, body] = stored.split(':')
  if (version !== 'v1' || !iv || !tag || !body) throw new Error('Unsupported secret format')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'))
  decipher.setAuthTag(Buffer.from(tag, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8')
}

export const newWebhookToken = () => randomBytes(32).toString('base64url')
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')
