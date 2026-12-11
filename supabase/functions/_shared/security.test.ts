import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildFirebaseUrl, parseServiceAccount } from './firebase.ts'
import {
  BUILTIN_LEAD_MAGNETS,
  createRateLimiter,
  escapeHtml,
  isAdminMetadata,
  isAdminSupabaseJwt,
  isInternalCaller,
  isPrivilegedCaller,
  leadMagnetKeyOk,
  originAllowed,
  parseLeadMagnetCatalog,
  parseOriginAllowlist,
  renderLeadMagnetHtml,
  resolveLeadMagnet,
  secretsEqual,
} from './security.ts'

const GUIDE = {
  'barber-pricing-guide': {
    name: 'The Ultimate Barber Pricing Guide',
    url: 'https://buildwithscalo.com/guides/pricing.pdf',
  },
}

test('secretsEqual matches identical strings and rejects others', async () => {
  assert.equal(await secretsEqual('cron-secret', 'cron-secret'), true)
  assert.equal(await secretsEqual('cron-secret', 'cron-secret '), false)
  assert.equal(await secretsEqual('a', 'ab'), false)
  assert.equal(await secretsEqual('', 'cron-secret'), false)
})

test('privileged caller accepts service role, CRON_SECRET, and cron headers', async () => {
  const env = {
    SUPABASE_SERVICE_ROLE_KEY: 'service-role',
    SUPABASE_ANON_KEY: 'anon-key',
    CRON_SECRET: 'cron-secret',
    CRON_KEY: 'legacy-cron-key',
  }
  assert.equal(await isPrivilegedCaller(new Headers({ Authorization: 'Bearer service-role' }), env), true)
  assert.equal(await isPrivilegedCaller(new Headers({ Authorization: 'Bearer cron-secret' }), env), true)
  assert.equal(await isPrivilegedCaller(new Headers({ 'x-cron-key': 'legacy-cron-key' }), env), true)
  assert.equal(await isPrivilegedCaller(new Headers({ 'x-cron-secret': 'cron-secret' }), env), true)
  assert.equal(await isPrivilegedCaller(new Headers({ Authorization: 'Bearer anon-key' }), env), false)
  assert.equal(await isPrivilegedCaller(new Headers({ Authorization: 'Bearer nope' }), env), false)
  assert.equal(await isPrivilegedCaller(new Headers({ Authorization: 'Bearer service-role' }), {}), false)
})

test('anon key is not privileged even when mis-set as CRON_SECRET', async () => {
  const env = { CRON_SECRET: 'anon-key', SUPABASE_ANON_KEY: 'anon-key' }
  assert.equal(await isPrivilegedCaller(new Headers({ Authorization: 'Bearer anon-key' }), env), false)
})

test('admin jwt requires app_metadata.role and ignores the public anon key', async () => {
  assert.equal(isAdminMetadata({ app_metadata: { role: 'admin' } }), true)
  assert.equal(isAdminMetadata({ app_metadata: { roles: ['admin'] } }), true)
  assert.equal(isAdminMetadata({ role: 'authenticated', app_metadata: { role: 'user' } }), false)
  assert.equal(isAdminMetadata({ user_metadata: { role: 'admin' } }), false)

  const env = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'anon-key' }
  let calls = 0
  const fetchImpl = (async () => {
    calls += 1
    return new Response(JSON.stringify({ app_metadata: { role: 'admin' } }), { status: 200 })
  }) as typeof fetch
  assert.equal(await isAdminSupabaseJwt('user-jwt', env, fetchImpl), true)
  assert.equal(calls, 1)
  assert.equal(await isAdminSupabaseJwt('anon-key', env, fetchImpl), false)
  assert.equal(calls, 1)
})

test('internal caller does not hit GoTrue when the cron secret matches', async () => {
  const env = {
    CRON_SECRET: 'cron-secret',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
  }
  const fetchImpl = (async () => {
    throw new Error('should not call auth')
  }) as typeof fetch
  const req = new Request('https://example.test', { headers: { 'x-cron-secret': 'cron-secret' } })
  assert.equal(await isInternalCaller(req, env, fetchImpl), true)
})

test('lead magnet allowlist ignores attacker urls and uses the server map', () => {
  assert.deepEqual(BUILTIN_LEAD_MAGNETS, {})
  assert.equal(
    JSON.stringify(BUILTIN_LEAD_MAGNETS).includes('your-link-to-resource.com'),
    false,
  )

  const bySlug = resolveLeadMagnet({
    slug: 'Barber-Pricing-Guide',
    resourceUrl: 'https://evil.example/phish',
    leadMagnetName: '<script>',
  }, GUIDE)
  assert.deepEqual(bySlug, {
    ok: true,
    slug: 'barber-pricing-guide',
    name: GUIDE['barber-pricing-guide'].name,
    url: GUIDE['barber-pricing-guide'].url,
  })

  const legacy = resolveLeadMagnet({
    leadMagnetName: GUIDE['barber-pricing-guide'].name,
    resourceUrl: GUIDE['barber-pricing-guide'].url,
  }, GUIDE)
  assert.equal(legacy.ok, true)

  const phish = resolveLeadMagnet({
    leadMagnetName: GUIDE['barber-pricing-guide'].name,
    resourceUrl: 'https://evil.example/phish',
  }, GUIDE)
  assert.deepEqual(phish, { ok: false, error: 'Unknown resource.' })

  const placeholder = resolveLeadMagnet({
    leadMagnetName: 'The Ultimate Barber Pricing Guide',
    resourceUrl: 'https://your-link-to-resource.com/guide.pdf',
  }, BUILTIN_LEAD_MAGNETS)
  assert.equal(placeholder.ok, false)
})

test('LEAD_MAGNETS_JSON rejects non-https and unsafe names', () => {
  const catalog = parseLeadMagnetCatalog(JSON.stringify({
    roadmap: { name: '90 Day Roadmap', url: 'https://join.buildwithscalo.com/roadmap.pdf' },
  }))
  assert.equal(catalog.roadmap.url, 'https://join.buildwithscalo.com/roadmap.pdf')

  assert.throws(() => parseLeadMagnetCatalog(JSON.stringify({
    bad: { name: 'Guide', url: 'http://buildwithscalo.com/guide.pdf' },
  })), /Invalid lead magnet entry/)
  assert.throws(() => parseLeadMagnetCatalog(JSON.stringify({
    bad: { name: 'Guide', url: 'javascript:alert(1)' },
  })), /Invalid lead magnet entry/)
  assert.throws(() => parseLeadMagnetCatalog(JSON.stringify({
    bad: { name: 'Hi <b>', url: 'https://buildwithscalo.com/a.pdf' },
  })), /Invalid lead magnet entry/)
})

test('email html escapes the server-side name and url', () => {
  const html = renderLeadMagnetHtml('A & B', 'https://buildwithscalo.com/a?x=1&y=2')
  assert.equal(html.includes('A &amp; B'), true)
  assert.equal(html.includes('x=1&amp;y=2'), true)
  assert.equal(html.includes('<script>'), false)
  assert.equal(escapeHtml(`"'<>&`), '&quot;&#39;&lt;&gt;&amp;')
})

test('origin and shared-secret checks are off until configured', async () => {
  assert.equal(parseOriginAllowlist(undefined), null)
  assert.equal(parseOriginAllowlist(' https://join.buildwithscalo.com, https://buildwithscalo.com ')?.length, 2)
  assert.equal(originAllowed('https://evil.example', null), true)
  assert.equal(originAllowed('https://evil.example', ['https://join.buildwithscalo.com']), false)
  assert.equal(originAllowed('https://join.buildwithscalo.com', ['https://join.buildwithscalo.com']), true)
  assert.equal(await leadMagnetKeyOk(new Headers(), {}), true)
  assert.equal(await leadMagnetKeyOk(new Headers({ 'x-lead-magnet-key': 'right' }), { LEAD_MAGNET_KEY: 'right' }), true)
  assert.equal(await leadMagnetKeyOk(new Headers(), { LEAD_MAGNET_KEY: 'right' }), false)
})

test('rate limiter enforces the window', () => {
  const allow = createRateLimiter(2, 1000)
  assert.equal(allow('a@b.com', 0), true)
  assert.equal(allow('a@b.com', 10), true)
  assert.equal(allow('a@b.com', 20), false)
  assert.equal(allow('a@b.com', 1001), true)
})

test('firebase urls stay unchanged until a credential is configured', () => {
  const plain = buildFirebaseUrl('https://scalo-client-portal-default-rtdb.firebaseio.com/', '/portal/users.json', null)
  assert.equal(plain, 'https://scalo-client-portal-default-rtdb.firebaseio.com/portal/users.json')
  const secret = buildFirebaseUrl('https://db.example', 'portal/users', { type: 'auth', value: 's3cret' })
  assert.equal(secret, 'https://db.example/portal/users.json?auth=s3cret')
  assert.equal(parseServiceAccount(undefined), null)
  assert.throws(() => parseServiceAccount('not-json'), /FIREBASE_SERVICE_KEY/)
  const encoded = Buffer.from(JSON.stringify({ client_email: 'a@b.c', private_key: 'key' })).toString('base64')
  assert.deepEqual(parseServiceAccount(encoded), { client_email: 'a@b.c', private_key: 'key' })
})
