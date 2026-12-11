@NOW.md

# SCALO Portal

Static portal: `index.html`, `sw.js`, two PNGs. Edge functions are `supabase/functions`. After function edits run `node --experimental-strip-types --test supabase/functions/_shared/security.test.ts`.

## Do not
- Edit DNS, delete `CNAME`, or deploy Supabase unless Tim asks.
- Add `.nojekyll`. That would publish `supabase/` and the setup docs.
- Add a script `Content-Security-Policy`. The page is inline JS plus `gstatic.com`, `cdnjs.cloudflare.com`, `cdn.jsdelivr.net`, and `fonts.googleapis.com`. Framing only: `X-Frame-Options: DENY` and `frame-ancestors 'none'`.
- Set `Cross-Origin-Opener-Policy` or `Cross-Origin-Embedder-Policy`. Those break Firebase popup auth and the CDN scripts.

## Hosts
GitHub Pages runs Jekyll and does not publish `_headers`. Cloudflare Pages reads `_headers` from `dist/` after `sh scripts/export-site.sh`. Vercel reads `vercel.json`. Publish `dist`, not the repo root, or `supabase/` goes public.
