/** Certificate fingerprints from the build settings: base64 SHA-256 public-key hashes, 44 characters each. Anything else is ignored, never trusted. */
export function parsePins(raw: string | undefined): string[] {
  return (raw ?? '').split(',').map((p) => p.trim()).filter((p) => /^[A-Za-z0-9+/]{43}=$/.test(p))
}
