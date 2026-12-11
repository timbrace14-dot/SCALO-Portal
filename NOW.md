# NOW

Verified 2026-12-11, `main` `2192368`.

## Live
Pages site, Cloudflare-proxied (`server: cloudflare`, `x-github-request-id`). mtime 13:18:53Z. `CNAME`=`portal.buildwithscalo.com`. Origin `timbrace14-dot.github.io`.

Files: `index.html`, `sw.js`, `scalo v3.png`, `SCALO copy.png`. Else 404. In-page `currentPage`. Worker `/sw.js`. Hidden: `supabase/`, `GMAIL-SETUP.md`, `database.rules.json`, design shots. No `.nojekyll`.

## PR #1
Merged. Server-side lead magnet. Internal functions reject the anon key (service role, `CRON_SECRET`/`CRON_KEY`, admin JWT). Price coach: Firebase ID token. Inspo sends `idToken`.

## Still manual
`supabase/DEPLOYMENT-GUIDE.md` and PR #1. Set `CRON_SECRET`, `FIREBASE_WEB_API_KEY`, `LEAD_MAGNETS_JSON`. RTDB: `FIREBASE_DATABASE_SECRET` or `FIREBASE_SERVICE_KEY` before rules. Optional: `LEAD_MAGNET_KEY`, `LEAD_MAGNET_ORIGINS`. Then `supabase/lock-down-utm-clicks.sql` and cron SQL (`kadgzthwuzzjwxxcbgzi`). `scrape-inspo` deploy is safe.

## Cutover
1. Connect repo to Cloudflare Pages (`sh scripts/export-site.sh`, output `dist`). No custom domain yet.
2. Verify `*.pages.dev`: `/`, `/sw.js`, favicon, 404, `_headers`. `/supabase/` 404s.
3. Update `portal.buildwithscalo.com` DNS CNAME to `<project>.pages.dev`. Keep git `CNAME`.
4. Confirm live TLS: valid cert, portal loads, no `x-github-request-id`.
5. Flip the GitHub repo private only after step 4 (free Pages stops).

Do not edit DNS. Vercel: same steps, `vercel.json`, CNAME `cname.vercel-dns.com`.
