import 'dotenv/config'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { decryptFile } from '../server/backups/backup'

/**
 * Turns an encrypted backup file (.enc) back into the plain file, for a restore.
 *
 *   npm run backup:decrypt -- database.dump.enc            ->  database.dump
 *   npm run backup:decrypt -- files.tar.gz.enc files.tar.gz
 *
 * Needs BACKUP_ENCRYPTION_KEY (the same key the server used). Never overwrites a file that already exists.
 * Then restore the database into a NEW, empty database (never over the live one):
 *   pg_restore --no-owner --dbname "postgresql://user:password@host/newdb" database.dump
 */
async function main() {
  const [input, output] = process.argv.slice(2)
  if (!input) { console.error('Usage: backup:decrypt <file.enc> [output file]'); process.exit(1) }
  const raw = process.env.BACKUP_ENCRYPTION_KEY?.trim()
  if (!raw) { console.error('BACKUP_ENCRYPTION_KEY is not set. Set it to the key the server used for its backups.'); process.exit(1) }
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64')
  if (key.length !== 32) { console.error('BACKUP_ENCRYPTION_KEY must be 32 bytes (base64 or 64 hex characters).'); process.exit(1) }
  if (!existsSync(input)) { console.error(`Cannot find ${input}`); process.exit(1) }
  const target = output ?? input.replace(/\.enc$/, '')
  if (target === input) { console.error('Give an output file name: the input does not end in .enc'); process.exit(1) }
  if (existsSync(target)) { console.error(`${target} already exists; choose another name or remove it first.`); process.exit(1) }
  try {
    await decryptFile(input, target, key)
    console.log(`Decrypted to ${path.resolve(target)}`)
  } catch (error) {
    console.error(`Could not decrypt: ${error instanceof Error ? error.message : error}. Is this the right key, and is the file complete?`)
    process.exit(1)
  }
}
main()
