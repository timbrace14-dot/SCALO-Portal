import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

function cfHeaders(text) {
  const headers = {}
  for (const line of text.split('\n')) {
    if (!line.startsWith(' ') && !line.startsWith('\t')) continue
    const trimmed = line.trim()
    const splitAt = trimmed.indexOf(':')
    if (splitAt === -1) continue
    headers[trimmed.slice(0, splitAt).trim()] = trimmed.slice(splitAt + 1).trim()
  }
  return headers
}

const EXPECTED = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
}

test('context files stay inside the size budget', () => {
  assert.ok(statSync(root + 'NOW.md').size < 1536, 'NOW.md must be under 1.5 KB')
  assert.ok(statSync(root + 'CLAUDE.md').size < 2048, 'CLAUDE.md must be under 2 KB')
  assert.match(readFileSync(root + 'CLAUDE.md', 'utf8'), /^@NOW\.md\n/)
  const config = readFileSync(root + '_config.yml', 'utf8')
  for (const name of ['NOW.md', 'CLAUDE.md', 'vercel.json', 'scripts', 'supabase', 'CNAME']) {
    const listed = new RegExp('^\\s*- ' + name.replaceAll('.', '\\.') + '\\s*$', 'm').test(config)
    assert.equal(listed, name !== 'CNAME', name + ' exclude')
  }
  assert.doesNotMatch(config, /^include:/m)
})

test('host headers match and settings JSON denies bulky reads', () => {
  const vercel = JSON.parse(readFileSync(root + 'vercel.json', 'utf8'))
  const settings = JSON.parse(readFileSync(root + '.claude/settings.json', 'utf8'))
  const fromFile = cfHeaders(readFileSync(root + '_headers', 'utf8'))
  assert.deepEqual(fromFile, EXPECTED)
  assert.equal(vercel.buildCommand, 'sh scripts/export-site.sh')
  assert.equal(vercel.outputDirectory, 'dist')
  const fromVercel = Object.fromEntries(vercel.headers[0].headers.map((row) => [row.key, row.value]))
  assert.deepEqual(fromVercel, EXPECTED)
  assert.equal(vercel.headers[0].source, '/(.*)')
  const deny = settings.permissions.deny
  assert.ok(Array.isArray(deny) && deny.length > 0)
  for (const rule of deny) assert.match(rule, /^Read\(/)
  assert.ok(deny.some((rule) => rule.includes('package-lock.json')))
  assert.ok(deny.some((rule) => rule.includes('.wrangler')))
  assert.ok(deny.some((rule) => rule.includes('supabase/.temp')))
  assert.ok(deny.some((rule) => rule.includes('supabase/supabase/.temp')))
  assert.equal(JSON.parse(readFileSync(root + '.claude/launch.json', 'utf8')).configurations[0].port, 8098)
})

test('export publishes only the static site', () => {
  execFileSync('sh', ['scripts/export-site.sh'], { cwd: root })
  assert.deepEqual(readdirSync(root + 'dist').sort(), [
    'SCALO copy.png',
    '_headers',
    'index.html',
    'scalo v3.png',
    'sw.js',
  ])
  assert.equal(readFileSync(root + 'dist/index.html').length, statSync(root + 'index.html').size)
  assert.equal(readFileSync(root + 'dist/_headers', 'utf8'), readFileSync(root + '_headers', 'utf8'))
})
