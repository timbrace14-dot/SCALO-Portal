// Supabase Edge Function: scrape-inspo
// Scrapes top 4 reels from each user's inspiration creators and stores in Firebase.
// Triggered weekly (Monday 8am) via pg_cron or manually from the client.
//
// Auth model:
//   - Internal path: service-role bearer, CRON_SECRET / CRON_KEY, or an admin Supabase JWT.
//     May scrape every student, or the uid in the body.
//   - Student path: Firebase ID token in `idToken` (the portal Refresh button). Only that
//     user's creators are scraped, with a 7-day cooldown.
//
// Required env vars:
//   APIFY_API_TOKEN
//   FIREBASE_DATABASE_URL   — e.g. https://your-project.firebaseio.com
//   FIREBASE_WEB_API_KEY    — verifies the student ID token
// Optional RTDB auth (needed once database.rules.json is published):
//   FIREBASE_DATABASE_SECRET or FIREBASE_SERVICE_KEY (base64 service account JSON)

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { firebaseFetch } from '../_shared/firebase.ts'
import { bearerFrom, isAdminSupabaseJwt, isPrivilegedCaller, readEnv } from '../_shared/security.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// Helper: get current ISO week key like "2026_W14"
function getWeekKey(date = new Date()) {
  const d = new Date(date)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7))
  const jan4 = new Date(d.getFullYear(), 0, 4)
  const week = Math.ceil((((d.getTime() - jan4.getTime()) / 86400000) + jan4.getDay() + 1) / 7)
  return `${d.getFullYear()}_W${String(week).padStart(2, '0')}`
}

const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

async function verifyFirebaseIdToken(idToken: string, apiKey: string): Promise<string> {
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    },
  )
  if (!res.ok) throw new Error('Invalid auth token')
  const data = await res.json()
  const verified = data?.users?.[0]?.localId
  if (!verified) throw new Error('Invalid auth token')
  return verified
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)

  try {
    const APIFY_TOKEN = Deno.env.get('APIFY_API_TOKEN')
    const FB_URL = Deno.env.get('FIREBASE_DATABASE_URL')
    const FB_API_KEY = Deno.env.get('FIREBASE_WEB_API_KEY')
    if (!APIFY_TOKEN) throw new Error('APIFY_API_TOKEN not configured')
    if (!FB_URL) throw new Error('FIREBASE_DATABASE_URL not configured')

    const authEnv = readEnv([
      'CRON_SECRET',
      'CRON_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
      'SUPABASE_ANON_KEY',
      'SUPABASE_URL',
    ])
    const internal = await isPrivilegedCaller(req.headers, authEnv)
    const body = await req.json().catch(() => ({} as { uid?: string; idToken?: string }))

    // Students send idToken from the portal. Check that before the admin JWT lookup
    // so a normal refresh does not depend on GoTrue.
    let uid: string | null = null
    let stampCooldownFor: string | null = null
    if (internal) {
      uid = body.uid || null
    } else if (body.idToken) {
      if (!FB_API_KEY) throw new Error('FIREBASE_WEB_API_KEY not configured')
      let verifiedUid: string
      try {
        verifiedUid = await verifyFirebaseIdToken(body.idToken, FB_API_KEY)
      } catch {
        return jsonResponse({ error: 'Invalid auth token' }, 401)
      }
      if (body.uid && body.uid !== verifiedUid) {
        return jsonResponse({ error: 'Cannot scrape another user' }, 403)
      }
      uid = verifiedUid
      stampCooldownFor = verifiedUid

      const lastRes = await firebaseFetch(FB_URL, `portal/social_profiles/${verifiedUid}/lastInspoScrapedAt`)
      const last = lastRes.ok ? await lastRes.json() : null
      if (typeof last === 'number' && Date.now() - last < COOLDOWN_MS) {
        const nextAt = last + COOLDOWN_MS
        const daysLeft = Math.ceil((nextAt - Date.now()) / 86400000)
        return jsonResponse({
          error: 'Cooldown',
          message: `You can refresh once a week. Try again in ${daysLeft} day${daysLeft === 1 ? '' : 's'}.`,
          nextAvailableAt: nextAt,
        }, 429)
      }
    } else if (await isAdminSupabaseJwt(bearerFrom(req.headers), authEnv)) {
      uid = body.uid || null
    } else {
      return jsonResponse({ error: 'Authentication required' }, 401)
    }

    const weekKey = getWeekKey()

    // Get inspo creators from Firebase. Students are already pinned to their own uid.
    const creatorsRes = await firebaseFetch(
      FB_URL,
      uid ? `portal/inspo_creators/${uid}` : 'portal/inspo_creators',
    )
    const creatorsData = await creatorsRes.json()

    if (!creatorsData) {
      return new Response(JSON.stringify({ message: 'No inspo creators configured' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // Normalize: if single user, wrap in { uid: data }
    const allUsers = uid ? { [uid]: creatorsData } : creatorsData
    const results: any[] = []

    for (const [userId, creators] of Object.entries(allUsers)) {
      if (!creators || typeof creators !== 'object') continue
      const creatorEntries = Object.entries(creators as Record<string, any>)
      const weekVideos: Record<string, any> = {}

      for (const [, creator] of creatorEntries) {
        const handle = (creator as any).handle
        if (!handle) continue

        try {
          // Scrape top 4 reels for this creator
          const runRes = await fetch(
            `https://api.apify.com/v2/acts/apify~instagram-reel-scraper/run-sync-get-dataset-items?token=${APIFY_TOKEN}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                username: [handle.replace('@', '')],
                resultsLimit: 4,
              }),
            }
          )

          if (!runRes.ok) {
            results.push({ userId, handle, error: await runRes.text() })
            continue
          }

          const reels = await runRes.json()

          for (const reel of reels.slice(0, 4)) {
            const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20)
            weekVideos[id] = {
              creatorHandle: handle,
              caption: (reel.caption || '').slice(0, 300),
              views: reel.videoViewCount || reel.playCount || 0,
              likes: reel.likesCount || 0,
              comments: reel.commentsCount || 0,
              link: reel.url || '',
              thumbnail: reel.displayUrl || reel.thumbnailUrl || '',
              whyItWorks: '', // Can be filled by admin later
            }
          }

          results.push({ userId, handle, count: Math.min(reels.length, 4) })
        } catch (e) {
          results.push({ userId, handle, error: (e as Error).message })
        }
      }

      // Save to Firebase under the current week
      if (Object.keys(weekVideos).length > 0) {
        const saveRes = await firebaseFetch(
          FB_URL,
          `portal/inspo_videos/${userId}/${weekKey}`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(weekVideos),
          },
        )
        if (saveRes.ok && stampCooldownFor === userId) {
          await firebaseFetch(FB_URL, `portal/social_profiles/${userId}/lastInspoScrapedAt`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Date.now()),
          })
        }
        if (!saveRes.ok) {
          results.push({ userId, error: `Firebase save failed: ${saveRes.status}` })
        }
      }
    }

    return new Response(JSON.stringify({ success: true, weekKey, results }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
