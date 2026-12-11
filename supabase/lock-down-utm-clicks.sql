-- ============================================================
-- Lock down utm_clicks so anon cannot SELECT every row.
-- ============================================================
-- This table is not created in SCALO-Portal. It was created from
-- scalo-landing-page/utm-tracking-schema.sql, which grants anon INSERT
-- (the waitlist / join page tracks visits with the anon key) and also
-- grants anon SELECT ("anon read pageviews") so the Business OS link
-- tracker can read with the anon key.
--
-- Run once in the Supabase SQL editor for project kadgzthwuzzjwxxcbgzi.
-- Anon INSERT is kept. Authenticated SELECT is kept.
-- Anon and public SELECT policies are removed.
--
-- After this, the Business OS Link Tracker stops loading visits until it
-- reads utm_clicks with a logged-in Supabase session (role authenticated)
-- or the service role. Pageview inserts from the public landing page
-- keep working.
-- ============================================================

do $$
declare
  r record;
begin
  if to_regclass('public.utm_clicks') is null then
    raise notice 'public.utm_clicks does not exist; nothing to lock down';
    return;
  end if;

  execute 'alter table public.utm_clicks enable row level security';
  execute 'drop policy if exists "anon read pageviews" on public.utm_clicks';

  for r in
    select policyname
    from pg_policies
    where schemaname = 'public'
      and tablename = 'utm_clicks'
      and cmd = 'SELECT'
      and (roles && array['anon', 'public']::name[])
  loop
    execute format('drop policy %I on public.utm_clicks', r.policyname);
  end loop;

  execute 'revoke select on table public.utm_clicks from anon';
  execute 'revoke select on table public.utm_clicks from public';

  execute 'drop policy if exists "anon insert pageviews" on public.utm_clicks';
  execute 'create policy "anon insert pageviews" on public.utm_clicks for insert to anon with check (true)';

  execute 'drop policy if exists "authenticated read pageviews" on public.utm_clicks';
  execute 'create policy "authenticated read pageviews" on public.utm_clicks for select to authenticated using (true)';

  execute 'grant insert on table public.utm_clicks to anon';
  execute 'grant select on table public.utm_clicks to authenticated';
end $$;
