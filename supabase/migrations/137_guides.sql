-- 137_guides.sql (safe to run twice)
--
-- Peter, 30 Nov 2026: "It would be great to be able to add info into them
-- rather than an external doc link then the AI could read these and advise!
-- Make this a much more robust guide and how to do things experience."
--
-- A guide is now a page written inside the CRM (markdown body), tied to a
-- module (the shared `features` pool), with an optional Google Doc link, a
-- draft or published state, who it is for, and a history of every edit.
-- The AI reads published guides to answer "how do I" questions.

create table if not exists public.guides (
  id           uuid primary key default gen_random_uuid(),
  feature_id   uuid references public.features(id) on delete set null,
  title        text not null,
  summary      text,
  body         text not null default '',
  external_url text,
  audience     text not null default 'staff' check (audience in ('staff', 'customer', 'both')),
  status       text not null default 'draft' check (status in ('draft', 'published')),
  tags         text[] not null default '{}',
  position     integer not null default 0,
  created_by   uuid references public.profiles(id) on delete set null,
  updated_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  search       tsvector generated always as (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(summary, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(body, '')), 'C')
  ) stored
);
create index if not exists guides_feature_idx on public.guides(feature_id);
create index if not exists guides_search_idx on public.guides using gin(search);

-- Every save keeps the version it replaced, so nothing written is ever lost.
create table if not exists public.guide_versions (
  id         uuid primary key default gen_random_uuid(),
  guide_id   uuid not null references public.guides(id) on delete cascade,
  title      text,
  summary    text,
  body       text,
  edited_by  uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists guide_versions_guide_idx on public.guide_versions(guide_id, created_at desc);

create or replace function public.guides_keep_version() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (old.title, coalesce(old.summary, ''), old.body) is distinct from (new.title, coalesce(new.summary, ''), new.body) then
    insert into public.guide_versions (guide_id, title, summary, body, edited_by, created_at)
    values (old.id, old.title, old.summary, old.body, old.updated_by, old.updated_at);
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists guides_keep_version on public.guides;
create trigger guides_keep_version before update on public.guides
  for each row execute function public.guides_keep_version();

-- Same rule as modules and board items: everyone signed in reads, editors and
-- the owner write.
alter table public.guides enable row level security;
alter table public.guide_versions enable row level security;
drop policy if exists guides_read on public.guides;
create policy guides_read on public.guides for select to authenticated using (true);
drop policy if exists guides_write on public.guides;
create policy guides_write on public.guides for all to authenticated
  using (public.current_user_role() = any (array['editor', 'owner']))
  with check (public.current_user_role() = any (array['editor', 'owner']));
drop policy if exists guide_versions_read on public.guide_versions;
create policy guide_versions_read on public.guide_versions for select to authenticated using (true);
-- Versions are written only by the trigger (security definer).

-- Move the guides already on the User Guides list (board items labelled
-- 'guide') across, keeping the Google Doc link, then take them off the board.
insert into public.guides (feature_id, title, external_url, status, position, created_by, updated_by, created_at)
select i.feature_id, i.title,
       substring(coalesce(i.description, '') from 'https?://\S+'),
       'published', coalesce(i.position, 0), i.created_by, i.created_by, i.created_at
  from public.backlog_items i
 where 'guide' = any(i.labels)
   and not exists (select 1 from public.guides g where g.title = i.title and g.feature_id is not distinct from i.feature_id);
delete from public.activity where item_id in (select id from public.backlog_items where 'guide' = any(labels));
delete from public.backlog_items where 'guide' = any(labels);

-- Check: the guides now on the list.
select g.title, f.name as module, g.status, g.external_url is not null as has_link
  from public.guides g left join public.features f on f.id = g.feature_id order by 2, 1;
