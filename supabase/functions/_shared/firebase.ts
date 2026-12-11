// Authenticated Firebase RTDB REST. When neither secret is set, the URL is unchanged
// so current behavior stays until FIREBASE_DATABASE_SECRET or FIREBASE_SERVICE_KEY is configured.
// A database secret or service-account access token bypasses RTDB rules, which is what
// these server jobs need once database.rules.json (auth required) is published.

import { envGet } from './security.ts'

export type FirebaseCredential = { type: 'auth' | 'access_token'; value: string } | null

let cachedToken: { token: string; exp: number } | null = null

export function buildFirebaseUrl(dbUrl: string, path: string, credential: FirebaseCredential): string {
  const base = dbUrl.replace(/\/$/, '')
  const clean = path.replace(/^\//, '').replace(/\.json$/, '')
  const url = `${base}/${clean}.json`
  if (!credential?.value) return url
  const key = credential.type === 'auth' ? 'auth' : 'access_token'
  return `${url}?${key}=${encodeURIComponent(credential.value)}`
}

export function parseServiceAccount(raw: string | undefined): { client_email: string; private_key: string } | null {
  if (!raw || !raw.trim()) return null
  const trimmed = raw.trim()
  let jsonText = trimmed
  if (!trimmed.startsWith('{')) {
    try {
      jsonText = atob(trimmed)
    } catch {
      throw new Error('FIREBASE_SERVICE_KEY is set but is not valid base64 JSON')
    }
  }
  let parsed: { client_email?: unknown; private_key?: unknown }
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    throw new Error('FIREBASE_SERVICE_KEY is set but is not valid JSON')
  }
  if (typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string') {
    throw new Error('FIREBASE_SERVICE_KEY is missing client_email or private_key')
  }
  return { client_email: parsed.client_email, private_key: parsed.private_key }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function pemToPkcs8(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s/g, '')
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

async function serviceAccountAccessToken(): Promise<string | null> {
  const account = parseServiceAccount(envGet('FIREBASE_SERVICE_KEY'))
  if (!account) return null
  const now = Math.floor(Date.now() / 1000)
  if (cachedToken && cachedToken.exp > now + 30) return cachedToken.token

  const header = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })))
  const payload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({
    iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  })))
  const unsigned = `${header}.${payload}`
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToPkcs8(account.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(unsigned),
  )
  const assertion = `${unsigned}.${bytesToBase64Url(new Uint8Array(signature))}`
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.access_token) {
    console.error('Firebase token exchange failed', res.status)
    throw new Error('Firebase service account token exchange failed')
  }
  const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600
  cachedToken = { token: data.access_token, exp: now + expiresIn }
  return data.access_token
}

export async function firebaseCredential(): Promise<FirebaseCredential> {
  const secret = (envGet('FIREBASE_DATABASE_SECRET') || '').trim()
  if (secret) return { type: 'auth', value: secret }
  // A bad or unused FIREBASE_SERVICE_KEY must not take down jobs that already
  // read the database without a credential. Log it and keep the old URL.
  try {
    const token = await serviceAccountAccessToken()
    if (token) return { type: 'access_token', value: token }
  } catch (err) {
    console.error('Firebase RTDB auth unavailable:', (err as Error).message)
  }
  return null
}

export async function firebaseFetch(dbUrl: string, path: string, init?: RequestInit): Promise<Response> {
  const url = buildFirebaseUrl(dbUrl, path, await firebaseCredential())
  return fetch(url, init)
}
