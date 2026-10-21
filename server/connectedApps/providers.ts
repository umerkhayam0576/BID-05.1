/**
 * Google and Microsoft sign-in details and the smallest permissions each feature needs.
 *
 *  - "email" lets the app SEND email as the person. It cannot read their mailbox (Gmail "send" only; Microsoft "Mail.Send" only).
 *  - "files" lets the app save reports to the person's Google Drive or OneDrive. It can only see files the app itself created
 *    (Google "drive.file"; Microsoft "Files.ReadWrite.AppFolder", the app's own folder), never the rest of their storage.
 */
export type Provider = 'google' | 'microsoft'
export type Feature = 'email' | 'files'
export const PROVIDERS: Provider[] = ['google', 'microsoft']
export const FEATURES: Feature[] = ['email', 'files']

const SCOPES: Record<Provider, { base: string[]; email: string[]; files: string[] }> = {
  google: {
    base: ['openid', 'email'],
    email: ['https://www.googleapis.com/auth/gmail.send'],
    files: ['https://www.googleapis.com/auth/drive.file'],
  },
  microsoft: {
    base: ['openid', 'email', 'offline_access', 'User.Read'],
    email: ['Mail.Send'],
    files: ['Files.ReadWrite.AppFolder'],
  },
}

export function scopesFor(provider: Provider, features: Feature[]): string[] {
  const s = SCOPES[provider]
  return [...new Set([...s.base, ...features.flatMap((f) => s[f])])]
}

export function featuresFromScopes(provider: Provider, granted: string): Feature[] {
  const have = new Set(granted.split(/[\s,]+/).filter(Boolean))
  return FEATURES.filter((f) => SCOPES[provider][f].every((scope) => have.has(scope)))
}

/** Endpoints. For tests only, a base address can stand in for the real providers; it is ignored in production. */
function fake(): string | null {
  return process.env.NODE_ENV !== 'production' && process.env.CONNECTED_APPS_FAKE_BASE ? process.env.CONNECTED_APPS_FAKE_BASE.replace(/\/+$/, '') : null
}

export function endpoints(provider: Provider) {
  const base = fake()
  if (provider === 'google') {
    return {
      authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
      token: base ? `${base}/google/token` : 'https://oauth2.googleapis.com/token',
      revoke: base ? `${base}/google/revoke` : 'https://oauth2.googleapis.com/revoke',
      profile: base ? `${base}/google/userinfo` : 'https://openidconnect.googleapis.com/v1/userinfo',
      api: base ? `${base}/google/api` : 'https://www.googleapis.com',
      sheets: base ? `${base}/google/sheets` : 'https://sheets.googleapis.com',
    }
  }
  return {
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: base ? `${base}/microsoft/token` : 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    revoke: null,
    profile: base ? `${base}/microsoft/me` : 'https://graph.microsoft.com/v1.0/me',
    api: base ? `${base}/microsoft/graph` : 'https://graph.microsoft.com/v1.0',
    sheets: null,
  }
}

export function credentials(provider: Provider): { clientId: string; clientSecret: string } | null {
  const id = process.env[provider === 'google' ? 'GOOGLE_OAUTH_CLIENT_ID' : 'MICROSOFT_OAUTH_CLIENT_ID']?.trim()
  const secret = process.env[provider === 'google' ? 'GOOGLE_OAUTH_CLIENT_SECRET' : 'MICROSOFT_OAUTH_CLIENT_SECRET']?.trim()
  return id && secret ? { clientId: id, clientSecret: secret } : null
}

export const providerConfigured = (provider: Provider) => credentials(provider) !== null

/** The address the provider sends the person back to after they agree. It is this server's own, never one the app supplies. */
export function callbackUrl(): string {
  const base = (process.env.APP_URL || '').replace(/\/+$/, '')
  return `${base}/api/connected-apps/oauth/callback`
}
