// Supabase Edge Function: send-lead-magnet
// Sends a branded email with a link to a free resource.
//
// Legitimate caller: lead-magnet-landing-pages/index.html
//   POST { email, leadMagnetName, resourceUrl } with no Authorization header.
//   The committed landing page CONFIG is still the placeholder
//   "The Ultimate Barber Pricing Guide" / https://your-link-to-resource.com/guide.pdf.
//   That host is not allowlisted. The name and URL in the email always come from
//   the server map (BUILTIN_LEAD_MAGNETS or LEAD_MAGNETS_JSON), keyed by slug or
//   by an exact name+url pair. Arbitrary URLs are rejected.
//
// Optional tightening (leave unset until the form sends them, or signups 401/403):
//   LEAD_MAGNET_KEY      — require header x-lead-magnet-key
//   LEAD_MAGNET_ORIGINS  — comma-separated Origin allowlist
//
// Required:
//   RESEND_API_KEY
//   LEAD_MAGNETS_JSON or an entry in BUILTIN_LEAD_MAGNETS before real signups work

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import {
  clientIp,
  createRateLimiter,
  leadMagnetKeyOk,
  loadLeadMagnetCatalog,
  originAllowed,
  parseOriginAllowlist,
  readEnv,
  renderLeadMagnetHtml,
  resolveLeadMagnet,
} from '../_shared/security.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-lead-magnet-key',
}

const allowEmail = createRateLimiter(5, 60 * 60 * 1000)
const allowIp = createRateLimiter(30, 60 * 60 * 1000)

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ success: false, error: 'Method not allowed.' }, 405)

  try {
    const env = readEnv(['RESEND_API_KEY', 'LEAD_MAGNETS_JSON', 'LEAD_MAGNET_KEY', 'LEAD_MAGNET_ORIGINS'])
    const RESEND_KEY = env.RESEND_API_KEY
    const FROM_EMAIL = 'Tim <tim@usescalo.com>'
    if (!RESEND_KEY) throw new Error('RESEND_API_KEY not configured')

    if (!(await leadMagnetKeyOk(req.headers, env))) {
      return json({ success: false, error: 'Unauthorized.' }, 401)
    }
    const origins = parseOriginAllowlist(env.LEAD_MAGNET_ORIGINS)
    if (!originAllowed(req.headers.get('Origin'), origins)) {
      return json({ success: false, error: 'Unauthorized.' }, 403)
    }

    const ip = clientIp(req.headers)
    if (!allowIp(ip)) {
      return json({ success: false, error: 'Too many requests. Please try again later.' }, 429)
    }

    const body = await req.json().catch(() => ({}))
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    if (!email || email.length > 254 || /\s/.test(email) || !email.includes('@') || !email.includes('.')) {
      return json({ success: false, error: 'Please enter a valid email address.' }, 400)
    }
    if (!allowEmail(email)) {
      return json({ success: false, error: 'Too many requests. Please try again later.' }, 429)
    }

    let catalog
    try {
      catalog = loadLeadMagnetCatalog(env)
    } catch (err) {
      console.error('Lead magnet catalog error:', (err as Error).message)
      return json({ success: false, error: 'Resource configuration is invalid.' }, 500)
    }

    const resource = resolveLeadMagnet(body, catalog)
    if (!resource.ok) return json({ success: false, error: resource.error }, 400)

    const emailRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${RESEND_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: FROM_EMAIL,
        to: email,
        subject: `Your Free Resource: ${resource.name}`,
        html: renderLeadMagnetHtml(resource.name, resource.url),
      }),
    })

    if (emailRes.ok) return json({ success: true })

    const errText = await emailRes.text()
    console.error('Resend error:', errText)
    let parsed: { name?: string; message?: string } = {}
    try { parsed = JSON.parse(errText) } catch { /* ignore */ }

    if (parsed?.name === 'validation_error' && errText.includes('to')) {
      return json({ success: false, error: 'That email address appears to be invalid. Please check and try again.' }, 400)
    }
    return json({ success: false, error: 'Failed to send email. Please try again.' }, 500)
  } catch (err) {
    console.error('Edge function error:', (err as Error).message)
    return json({ success: false, error: 'Something went wrong. Please try again.' }, 500)
  }
})
