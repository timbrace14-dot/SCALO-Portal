// Shared caller checks for SCALO edge functions.
// Web-standard only (no Deno imports) so the same file runs under Deno and node:test.

export type Env = Record<string, string | undefined>

export type LeadMagnet = { name: string; url: string }
export type LeadMagnetCatalog = Record<string, LeadMagnet>

export type LeadMagnetResolution =
  | { ok: true; slug: string; name: string; url: string }
  | { ok: false; error: string }

const SECRET_ENV_KEYS = ['CRON_SECRET', 'CRON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'] as const

// The only lead-magnet caller in git is lead-magnet-landing-pages/index.html.
// Its committed CONFIG still points at the placeholder host your-link-to-resource.com,
// which is not a SCALO property, so it is intentionally absent. Add real https
// resources here, or set LEAD_MAGNETS_JSON (same shape) before deploying.
export const BUILTIN_LEAD_MAGNETS: LeadMagnetCatalog = {}

export function envGet(name: string): string | undefined {
  const deno = (globalThis as { Deno?: { env?: { get?: (n: string) => string | undefined } } }).Deno
  if (typeof deno?.env?.get === 'function') {
    const value = deno.env.get(name)
    if (typeof value === 'string') return value
  }
  const proc = (globalThis as { process?: { env?: Env } }).process
  const value = proc?.env?.[name]
  return typeof value === 'string' ? value : undefined
}

export function readEnv(keys: readonly string[]): Env {
  const env: Env = {}
  for (const key of keys) env[key] = envGet(key)
  return env
}

export function bearerFrom(headers: Headers): string {
  const header = headers.get('Authorization') || headers.get('authorization') || ''
  return header.replace(/^Bearer\s+/i, '').trim()
}

export async function secretsEqual(a: string, b: string): Promise<boolean> {
  if (!a || !b) return false
  const enc = new TextEncoder()
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ])
  const ua = new Uint8Array(da)
  const ub = new Uint8Array(db)
  let diff = 0
  for (let i = 0; i < ua.length; i++) diff |= ua[i] ^ ub[i]
  return diff === 0
}

// Service-role bearer, CRON_SECRET / CRON_KEY bearer, or the x-cron-key / x-cron-secret headers.
// The anon key is never treated as privileged, even if a secret was mis-set to it.
export async function isPrivilegedCaller(headers: Headers, env: Env): Promise<boolean> {
  const anon = env.SUPABASE_ANON_KEY || ''
  const secrets = SECRET_ENV_KEYS
    .map((key) => (env[key] || '').trim())
    .filter((secret) => secret.length > 0 && secret !== anon)
  if (secrets.length === 0) return false

  const presented = [
    bearerFrom(headers),
    (headers.get('x-cron-key') || '').trim(),
    (headers.get('x-cron-secret') || '').trim(),
  ].filter((value) => value.length > 0 && value !== 'null' && value !== anon)

  for (const secret of secrets) {
    for (const got of presented) {
      if (await secretsEqual(secret, got)) return true
    }
  }
  return false
}

export function isAdminMetadata(user: unknown): boolean {
  if (!user || typeof user !== 'object') return false
  const meta = (user as { app_metadata?: unknown }).app_metadata
  if (!meta || typeof meta !== 'object') return false
  const role = (meta as { role?: unknown }).role
  if (role === 'admin') return true
  const roles = (meta as { roles?: unknown }).roles
  return Array.isArray(roles) && roles.includes('admin')
}

export async function isAdminSupabaseJwt(
  bearer: string,
  env: Env,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const url = (env.SUPABASE_URL || '').replace(/\/$/, '')
  const anon = env.SUPABASE_ANON_KEY || ''
  if (!url || !anon || !bearer) return false
  if (await secretsEqual(bearer, anon)) return false
  const res = await fetchImpl(`${url}/auth/v1/user`, {
    headers: { Authorization: `Bearer ${bearer}`, apikey: anon },
  })
  if (!res.ok) return false
  const user = await res.json()
  return isAdminMetadata(user)
}

export async function isInternalCaller(
  req: Request,
  env: Env = readEnv([
    'CRON_SECRET',
    'CRON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_ANON_KEY',
    'SUPABASE_URL',
  ]),
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (await isPrivilegedCaller(req.headers, env)) return true
  return isAdminSupabaseJwt(bearerFrom(req.headers), env, fetchImpl)
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&': return '&amp;'
      case '<': return '&lt;'
      case '>': return '&gt;'
      case '"': return '&quot;'
      default: return '&#39;'
    }
  })
}

export function isSafeResourceUrl(url: string): boolean {
  if (typeof url !== 'string') return false
  const trimmed = url.trim()
  if (!trimmed || trimmed.length > 2000) return false
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    if (!parsed.hostname || parsed.hostname === 'localhost') return false
    return true
  } catch {
    return false
  }
}

export function isSafeLeadMagnetName(name: string): boolean {
  if (typeof name !== 'string') return false
  const trimmed = name.trim()
  if (trimmed.length < 1 || trimmed.length > 120) return false
  return !/[\r\n<>]/.test(trimmed)
}

export function isSafeSlug(slug: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length <= 64
}

export function parseLeadMagnetCatalog(json: string | undefined, base: LeadMagnetCatalog = {}): LeadMagnetCatalog {
  if (!json || !json.trim()) return { ...base }
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new Error('LEAD_MAGNETS_JSON is not valid JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('LEAD_MAGNETS_JSON must be an object keyed by slug')
  }
  const catalog: LeadMagnetCatalog = { ...base }
  for (const [slug, entry] of Object.entries(parsed as Record<string, unknown>)) {
    if (!isSafeSlug(slug)) throw new Error(`Invalid lead magnet slug: ${slug}`)
    const name = (entry as { name?: unknown })?.name
    const url = (entry as { url?: unknown })?.url
    if (typeof name !== 'string' || typeof url !== 'string' || !isSafeLeadMagnetName(name) || !isSafeResourceUrl(url)) {
      throw new Error(`Invalid lead magnet entry: ${slug}`)
    }
    catalog[slug] = { name: name.trim(), url: url.trim() }
  }
  return catalog
}

export function loadLeadMagnetCatalog(env: Env = readEnv(['LEAD_MAGNETS_JSON'])): LeadMagnetCatalog {
  return parseLeadMagnetCatalog(env.LEAD_MAGNETS_JSON, BUILTIN_LEAD_MAGNETS)
}

// Slug wins: the server map supplies the name and URL. A legacy body is accepted
// only when both fields exactly match one allowlisted pair.
export function resolveLeadMagnet(
  input: { slug?: unknown; leadMagnetName?: unknown; resourceUrl?: unknown },
  catalog: LeadMagnetCatalog,
): LeadMagnetResolution {
  const slug = typeof input.slug === 'string' ? input.slug.trim().toLowerCase() : ''
  if (slug) {
    if (!isSafeSlug(slug) || !catalog[slug]) return { ok: false, error: 'Unknown resource.' }
    const entry = catalog[slug]
    return { ok: true, slug, name: entry.name, url: entry.url }
  }

  const name = typeof input.leadMagnetName === 'string' ? input.leadMagnetName.trim() : ''
  const url = typeof input.resourceUrl === 'string' ? input.resourceUrl.trim() : ''
  if (!name || !url) return { ok: false, error: 'Missing resource configuration.' }

  for (const [key, entry] of Object.entries(catalog)) {
    if (entry.name === name && entry.url === url) {
      return { ok: true, slug: key, name: entry.name, url: entry.url }
    }
  }
  return { ok: false, error: 'Unknown resource.' }
}

export function parseOriginAllowlist(raw: string | undefined): string[] | null {
  if (!raw || !raw.trim()) return null
  const origins = raw.split(',').map((part) => part.trim()).filter(Boolean)
  return origins.length > 0 ? origins : null
}

export function originAllowed(origin: string | null, allowlist: string[] | null): boolean {
  if (!allowlist) return true
  if (!origin) return false
  return allowlist.includes(origin)
}

// Unset LEAD_MAGNET_KEY means the public form (which sends no header) is still accepted.
// Once the key is set, the form must send it in x-lead-magnet-key.
export async function leadMagnetKeyOk(headers: Headers, env: Env): Promise<boolean> {
  const expected = (env.LEAD_MAGNET_KEY || '').trim()
  if (!expected) return true
  const got = (headers.get('x-lead-magnet-key') || '').trim()
  return secretsEqual(expected, got)
}

export function createRateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>()
  return function allow(key: string, now = Date.now()): boolean {
    const recent = (hits.get(key) || []).filter((ts) => now - ts < windowMs)
    if (recent.length >= limit) {
      hits.set(key, recent)
      return false
    }
    recent.push(now)
    hits.set(key, recent)
    return true
  }
}

export function clientIp(headers: Headers): string {
  const cf = (headers.get('cf-connecting-ip') || '').trim()
  if (cf) return cf
  const forwarded = (headers.get('x-forwarded-for') || '').split(',')[0]?.trim()
  return forwarded || 'unknown'
}

export function renderLeadMagnetHtml(name: string, url: string): string {
  const safeName = escapeHtml(name)
  const safeUrl = escapeHtml(url)
  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Helvetica Neue',sans-serif;background:#0A0A0A;color:#fff;padding:0;margin:0;">
  <div style="max-width:600px;margin:0 auto;padding:40px 32px;">
    <div style="margin-bottom:32px;">
      <div style="font-size:24px;font-weight:800;letter-spacing:-0.03em;color:#fff;">SCALO</div>
    </div>
    <div style="font-size:18px;font-weight:700;color:#fff;margin-bottom:12px;">Your free resource is here.</div>
    <div style="font-size:15px;color:rgba(255,255,255,0.7);line-height:1.6;margin-bottom:28px;">
      Thanks for claiming <strong style="color:#fff;">${safeName}</strong>. Click the button below to access it right now.
    </div>
    <div style="margin-bottom:32px;">
      <a href="${safeUrl}" style="display:inline-block;padding:16px 32px;background:#B8E986;color:#000;font-size:14px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;text-decoration:none;border-radius:6px;">Access Your Free Resource</a>
    </div>
    <div style="font-size:13px;color:rgba(255,255,255,0.4);line-height:1.5;margin-bottom:32px;">
      If the button doesn't work, copy and paste this link into your browser:<br>
      <a href="${safeUrl}" style="color:#B8E986;word-break:break-all;">${safeUrl}</a>
    </div>
    <div style="padding-top:24px;border-top:1px solid rgba(255,255,255,0.08);font-size:12px;color:rgba(255,255,255,0.3);">Sent from SCALO</div>
  </div>
</body></html>`
}
