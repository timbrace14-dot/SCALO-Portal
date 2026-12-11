#!/bin/sh
# Copy the GitHub Pages publish set into dist/ for Cloudflare Pages or Vercel.
# Does not copy CNAME (GitHub Pages reads that from the repo root), supabase/,
# setup docs, or design screenshots. Those stay off the new host.
set -eu
root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
out="$root/dist"
rm -rf "$out"
mkdir -p "$out"
cp "$root/index.html" "$root/sw.js" "$root/_headers" "$out/"
cp "$root/scalo v3.png" "$root/SCALO copy.png" "$out/"
