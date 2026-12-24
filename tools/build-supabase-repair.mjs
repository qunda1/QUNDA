// Builds an idempotent repair script for older databases and a clean-project bootstrap from the
// code-audited baseline plus migrations.
//
// Why it is needed: the live project still has an older table layout (for example mw_message_hides.owner_id instead
// of user_id, mw_dm_calls without callee_id/offer/answer/ended_at, no wallet tables), and the files in
// supabase/migrations were never applied. Those files use `create table if not exists`, which skips existing tables,
// so on their own they would stop at the first column the old tables lack.
//
// The script, inside one transaction (all or nothing):
//   1. renames/sets aside legacy shapes that cannot be patched in place,
//   2. adds every missing column of every table the migrations define (nullable when the old rows cannot fill it),
//      plus the unique indexes that upserts (`on conflict`) rely on,
//   3. copies data from legacy columns into the new ones and relaxes NOT NULL on legacy columns the app no longer writes,
//   4. runs all migrations in order (their own begin/commit removed),
//   5. locks direct messages away from the anonymous role and reloads the PostgREST schema cache.
//
// Usage: node tools/build-supabase-repair.mjs   → generates the repair, clean bootstrap, and schema SQL files.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'supabase', 'migrations');
// Needs a webhook secret filled in by hand and the pg_net extension; apply it separately when push relay is wanted.
const SKIP = new Set(['20261016_milkyway_fcm_event_relay.sql']);
const files = readdirSync(dir).filter(name => name.endsWith('.sql') && !SKIP.has(name)).sort();

const quote = value => `'${String(value).replace(/'/g, "''")}'`;

const BASE_SCHEMA = `
-- Code-audited baseline objects missing CREATE TABLE definitions in the migration directory.
-- These contracts are inferred from current application reads/writes; review before applying to a populated database.
create extension if not exists pgcrypto;

create or replace function public.q_schema_touch_updated_at()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create table if not exists public.mw_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  username text,
  bio text not null default '',
  role text,
  status text,
  interests text[],
  avatar_url text,
  cover_url text,
  is_private boolean not null default false,
  allow_messages text not null default 'everyone',
  notify_follow boolean not null default true,
  is_banned boolean not null default false,
  suspended_until timestamptz,
  is_admin boolean not null default false,
  verified boolean not null default false,
  username_auto_generated boolean not null default false,
  username_updated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.mw_posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references auth.users(id) on delete cascade,
  author_name text not null default '',
  caption text,
  media_url text,
  media_type text,
  media_items jsonb not null default '[]'::jsonb,
  media_preview_items jsonb not null default '[]'::jsonb,
  audio_url text,
  slideshow_style text not null default 'default',
  storage_path text,
  scheduled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.mw_echoes (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.mw_posts(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  author_name text not null default 'MilkyWay',
  body text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.mw_signals (
  post_id uuid not null references public.mw_posts(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null default 'light',
  created_at timestamptz not null default now()
);

create table if not exists public.mw_saves (
  post_id uuid not null references public.mw_posts(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.mw_follows (
  follower_id uuid not null references auth.users(id) on delete cascade,
  following_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, following_id),
  constraint mw_follows_not_self check (follower_id <> following_id)
);

create table if not exists public.mw_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  constraint mw_blocks_not_self check (blocker_id <> blocked_id)
);

create table if not exists public.mw_video_live_sessions (
  id uuid primary key default gen_random_uuid(),
  room_name text not null unique,
  host_id uuid not null references auth.users(id) on delete cascade,
  host_name text not null default '',
  title text not null default '',
  scope text not null default 'public',
  is_live boolean not null default false,
  status text not null default 'ended',
  started_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Backward-compatible public group tables used only when the mw_dm_* API tables are unavailable.
create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  caption text not null default '',
  description text not null default '',
  avatar_url text,
  created_by uuid not null references auth.users(id) on delete cascade,
  join_mode text not null default 'open',
  members_can_invite boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.group_members (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member',
  join_status text not null default 'active',
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  title text not null default '',
  title_en text,
  title_sw text,
  description text,
  description_en text,
  description_sw text,
  category text not null default '',
  media_url text,
  media_type text not null default 'image',
  storage_path text,
  published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.news (
  id uuid primary key default gen_random_uuid(),
  title text not null default '',
  title_en text,
  title_sw text,
  category text not null default '',
  excerpt_en text,
  excerpt_sw text,
  body_en text,
  body_sw text,
  cover_url text,
  media_type text not null default 'image',
  published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.leaders (
  id uuid primary key default gen_random_uuid(),
  name text not null default '',
  name_en text,
  name_sw text,
  title text not null default '',
  title_en text,
  title_sw text,
  bio text,
  bio_en text,
  bio_sw text,
  photo_url text,
  sort_order integer not null default 0,
  published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.artist_profiles (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  category text not null default '',
  email text,
  phone text,
  location text,
  bio text,
  photo_url text,
  verified boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.arts_gallery (
  id uuid primary key default gen_random_uuid(),
  title_en text not null default '',
  title_sw text not null default '',
  description_en text not null default '',
  description_sw text not null default '',
  category text not null default '',
  artist_id uuid references public.artist_profiles(id) on delete set null,
  media_url text,
  media_type text not null default 'image',
  published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.site_media (
  id uuid primary key default gen_random_uuid(),
  title_en text not null default '',
  title_sw text not null default '',
  description_en text not null default '',
  description_sw text not null default '',
  category text not null default '',
  media_url text,
  media_type text not null default 'image',
  published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.careers (
  id uuid primary key default gen_random_uuid(),
  title text not null default '',
  department text not null default '',
  location text not null default '',
  employment_type text not null default '',
  description text not null default '',
  requirements text not null default '',
  published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.job_applications (
  id uuid primary key default gen_random_uuid(),
  career_id uuid references public.careers(id) on delete set null,
  full_name text not null,
  email text not null,
  phone text not null default '',
  cover_note text not null default '',
  cv_url text,
  status text not null default 'new',
  created_at timestamptz not null default now()
);

create table if not exists public.visitor_events (
  id bigint generated by default as identity primary key,
  session_id text not null,
  event_type text not null,
  path text not null default '',
  content_id text,
  referrer text,
  language text,
  user_agent text,
  created_at timestamptz not null default now()
);

create table if not exists public.job_requests (
  id uuid primary key default gen_random_uuid(),
  request_code text not null unique default ('REQ-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))),
  full_name text not null,
  company_name text,
  phone text not null default '',
  email text not null,
  service text not null default '',
  location text not null default '',
  description text not null default '',
  language text not null default 'sw',
  user_id uuid references auth.users(id) on delete set null,
  attachment_url text,
  attachment_path text,
  status text not null default 'new',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id text not null,
  name text,
  phone text,
  message text not null,
  is_from_admin boolean not null default false,
  is_read boolean not null default false,
  context text not null default 'general',
  language text not null default 'sw',
  artist_id uuid references public.artist_profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.customer_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  company_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.customer_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id text not null,
  customer_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid references public.job_requests(id) on delete set null,
  message text not null,
  is_from_admin boolean not null default false,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.customer_quotes (
  id uuid primary key default gen_random_uuid(),
  quote_number text not null unique,
  customer_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid references public.job_requests(id) on delete set null,
  status text not null default 'draft',
  currency text not null default 'TZS',
  subtotal numeric(14,2) not null default 0,
  tax numeric(14,2) not null default 0,
  total numeric(14,2) not null default 0,
  valid_until date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.project_updates (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.job_requests(id) on delete cascade,
  status text not null default 'in_progress',
  title text not null default '',
  description text not null default '',
  progress integer not null default 0 check (progress between 0 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.customer_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null,
  title text not null,
  body text not null default '',
  link text,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  admin_email text,
  action text not null,
  details text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists mw_posts_author_created_idx on public.mw_posts (author_id, created_at desc);
create index if not exists mw_posts_created_idx on public.mw_posts (created_at desc);
create index if not exists mw_posts_scheduled_idx on public.mw_posts (scheduled_at) where scheduled_at is not null;
create index if not exists mw_follows_following_idx on public.mw_follows (following_id, created_at desc);
create index if not exists mw_blocks_blocked_idx on public.mw_blocks (blocked_id);
create index if not exists mw_video_live_sessions_live_idx on public.mw_video_live_sessions (is_live, started_at desc);
create index if not exists groups_creator_created_idx on public.groups (created_by, created_at desc);
create index if not exists group_members_user_idx on public.group_members (user_id, joined_at desc);
create index if not exists posts_published_created_idx on public.posts (published, created_at desc);
create index if not exists news_published_created_idx on public.news (published, created_at desc);
create index if not exists leaders_published_order_idx on public.leaders (published, sort_order);
create index if not exists artist_profiles_active_name_idx on public.artist_profiles (active, name);
create index if not exists arts_gallery_published_created_idx on public.arts_gallery (published, created_at desc);
create index if not exists site_media_published_created_idx on public.site_media (published, created_at desc);
create index if not exists careers_published_created_idx on public.careers (published, created_at desc);
create index if not exists job_applications_career_created_idx on public.job_applications (career_id, created_at desc);
create index if not exists visitor_events_created_idx on public.visitor_events (created_at desc);
create index if not exists visitor_events_session_created_idx on public.visitor_events (session_id, created_at desc);
create index if not exists job_requests_user_created_idx on public.job_requests (user_id, created_at desc);
create index if not exists job_requests_status_created_idx on public.job_requests (status, created_at desc);
create index if not exists chat_messages_thread_created_idx on public.chat_messages (thread_id, created_at);
create index if not exists customer_messages_thread_created_idx on public.customer_messages (thread_id, created_at);
create index if not exists customer_messages_customer_created_idx on public.customer_messages (customer_id, created_at desc);
create index if not exists customer_quotes_customer_created_idx on public.customer_quotes (customer_id, created_at desc);
create index if not exists project_updates_request_created_idx on public.project_updates (request_id, created_at desc);
create index if not exists customer_notifications_user_created_idx on public.customer_notifications (user_id, created_at desc);

alter table public.mw_profiles enable row level security;
alter table public.mw_posts enable row level security;
alter table public.mw_follows enable row level security;
alter table public.mw_blocks enable row level security;
alter table public.mw_video_live_sessions enable row level security;
alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.posts enable row level security;
alter table public.news enable row level security;
alter table public.leaders enable row level security;
alter table public.artist_profiles enable row level security;
alter table public.arts_gallery enable row level security;
alter table public.site_media enable row level security;
alter table public.careers enable row level security;
alter table public.job_applications enable row level security;
alter table public.visitor_events enable row level security;
alter table public.job_requests enable row level security;
alter table public.chat_messages enable row level security;
alter table public.customer_profiles enable row level security;
alter table public.customer_messages enable row level security;
alter table public.customer_quotes enable row level security;
alter table public.project_updates enable row level security;
alter table public.customer_notifications enable row level security;
alter table public.admin_audit_logs enable row level security;

grant select on public.mw_profiles to anon;
grant select, insert, update on public.mw_profiles to authenticated;
grant select on public.mw_posts to anon;
grant select, insert, update, delete on public.mw_posts to authenticated;
grant select on public.mw_follows to anon, authenticated;
grant insert, delete on public.mw_follows to authenticated;
grant select, insert, delete on public.mw_blocks to authenticated;
grant select on public.mw_video_live_sessions to anon;
grant select, insert, update, delete on public.mw_video_live_sessions to authenticated;
grant select, insert, update, delete on public.groups, public.group_members to authenticated;
grant select on public.posts, public.news, public.leaders, public.arts_gallery, public.site_media, public.careers to anon, authenticated;
grant insert, update, delete on public.posts, public.news, public.leaders, public.artist_profiles,
  public.arts_gallery, public.site_media, public.careers, public.job_applications,
  public.visitor_events, public.job_requests, public.chat_messages,
  public.customer_profiles, public.customer_messages, public.customer_quotes,
  public.project_updates, public.customer_notifications, public.admin_audit_logs to authenticated;
grant select on public.artist_profiles, public.job_applications, public.visitor_events,
  public.job_requests, public.chat_messages, public.customer_profiles, public.customer_messages,
  public.customer_quotes, public.project_updates, public.customer_notifications,
  public.admin_audit_logs to authenticated;
grant insert on public.job_applications, public.visitor_events, public.job_requests, public.chat_messages to anon;
grant insert on public.job_applications, public.visitor_events, public.job_requests, public.chat_messages to authenticated;
grant update on public.job_requests, public.chat_messages, public.customer_profiles,
  public.customer_notifications to authenticated;

create or replace function public.q_public_group_is_admin(p_group uuid, p_user uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.groups g where g.id = p_group and g.created_by = p_user
  ) or exists (
    select 1 from public.group_members member
    where member.group_id = p_group and member.user_id = p_user
      and lower(member.role) in ('admin', 'co_admin', 'owner')
      and lower(member.join_status) in ('active', 'approved')
  );
$$;
revoke all on function public.q_public_group_is_admin(uuid, uuid) from public;
grant execute on function public.q_public_group_is_admin(uuid, uuid) to authenticated;

do $$
declare target_table text;
begin
  foreach target_table in array array[
    'mw_profiles', 'mw_posts', 'mw_video_live_sessions', 'groups', 'posts', 'news', 'leaders',
    'groups', 'artist_profiles', 'arts_gallery', 'site_media', 'careers', 'job_applications',
    'visitor_events', 'job_requests', 'chat_messages', 'customer_profiles',
    'customer_messages', 'customer_quotes', 'project_updates', 'customer_notifications',
    'admin_audit_logs'
  ] loop
    execute format('drop trigger if exists q_schema_touch_updated_at on public.%I', target_table);
    if exists (
      select 1 from information_schema.columns as c
      where c.table_schema = 'public' and c.table_name = target_table
        and c.column_name = 'updated_at'
    ) then
      execute format('create trigger q_schema_touch_updated_at before update on public.%I for each row execute function public.q_schema_touch_updated_at()', target_table);
    end if;
  end loop;
end;
$$;
`;

const CODE_AUDIT_TAIL = `
-- Application policies for the code-audited baseline objects.
drop policy if exists mw_follows_read on public.mw_follows;
create policy mw_follows_read on public.mw_follows for select to anon, authenticated using (true);
drop policy if exists mw_follows_insert_self on public.mw_follows;
create policy mw_follows_insert_self on public.mw_follows for insert to authenticated
with check (follower_id = (select auth.uid()) and follower_id <> following_id);
drop policy if exists mw_follows_delete_self on public.mw_follows;
create policy mw_follows_delete_self on public.mw_follows for delete to authenticated
using (follower_id = (select auth.uid()));

drop policy if exists mw_blocks_owner_read on public.mw_blocks;
create policy mw_blocks_owner_read on public.mw_blocks for select to authenticated
using (blocker_id = (select auth.uid()));
drop policy if exists mw_blocks_owner_insert on public.mw_blocks;
create policy mw_blocks_owner_insert on public.mw_blocks for insert to authenticated
with check (blocker_id = (select auth.uid()) and blocker_id <> blocked_id);
drop policy if exists mw_blocks_owner_delete on public.mw_blocks;
create policy mw_blocks_owner_delete on public.mw_blocks for delete to authenticated
using (blocker_id = (select auth.uid()));

drop policy if exists mw_video_live_sessions_public_read on public.mw_video_live_sessions;
create policy mw_video_live_sessions_public_read on public.mw_video_live_sessions for select to anon, authenticated
using (is_live or status = 'live' or host_id = (select auth.uid()));
drop policy if exists mw_video_live_sessions_host_insert on public.mw_video_live_sessions;
create policy mw_video_live_sessions_host_insert on public.mw_video_live_sessions for insert to authenticated
with check (host_id = (select auth.uid()));
drop policy if exists mw_video_live_sessions_host_update on public.mw_video_live_sessions;
create policy mw_video_live_sessions_host_update on public.mw_video_live_sessions for update to authenticated
using (host_id = (select auth.uid())) with check (host_id = (select auth.uid()));
drop policy if exists mw_video_live_sessions_host_delete on public.mw_video_live_sessions;
create policy mw_video_live_sessions_host_delete on public.mw_video_live_sessions for delete to authenticated
using (host_id = (select auth.uid()));
drop policy if exists mw_video_live_sessions_admin_all on public.mw_video_live_sessions;
create policy mw_video_live_sessions_admin_all on public.mw_video_live_sessions for all to authenticated
using (public.mw_is_admin()) with check (public.mw_is_admin());

drop policy if exists q_portfolio_admin_content_insert on storage.objects;
create policy q_portfolio_admin_content_insert on storage.objects for insert to authenticated
with check (
  bucket_id = 'portfolio'
  and public.mw_is_admin()
  and (storage.foldername(name))[1] in ('uploads', 'news', 'leaders', 'arts', 'site-media', 'artists')
);
drop policy if exists q_portfolio_admin_content_update on storage.objects;
create policy q_portfolio_admin_content_update on storage.objects for update to authenticated
using (
  bucket_id = 'portfolio'
  and public.mw_is_admin()
  and (storage.foldername(name))[1] in ('uploads', 'news', 'leaders', 'arts', 'site-media', 'artists')
)
with check (
  bucket_id = 'portfolio'
  and public.mw_is_admin()
  and (storage.foldername(name))[1] in ('uploads', 'news', 'leaders', 'arts', 'site-media', 'artists')
);
drop policy if exists q_portfolio_admin_content_delete on storage.objects;
create policy q_portfolio_admin_content_delete on storage.objects for delete to authenticated
using (
  bucket_id = 'portfolio'
  and public.mw_is_admin()
  and (storage.foldername(name))[1] in ('uploads', 'news', 'leaders', 'arts', 'site-media', 'artists', 'campaigns')
);

drop policy if exists groups_public_read on public.groups;
create policy groups_public_read on public.groups for select to authenticated
using (join_mode in ('open', 'request_approval') or created_by = (select auth.uid()));
drop policy if exists groups_owner_insert on public.groups;
create policy groups_owner_insert on public.groups for insert to authenticated
with check (created_by = (select auth.uid()));
drop policy if exists groups_admin_update on public.groups;
create policy groups_admin_update on public.groups for update to authenticated
using (public.q_public_group_is_admin(id, (select auth.uid())))
with check (public.q_public_group_is_admin(id, (select auth.uid())));
drop policy if exists groups_owner_delete on public.groups;
create policy groups_owner_delete on public.groups for delete to authenticated
using (created_by = (select auth.uid()) or public.q_public_group_is_admin(id, (select auth.uid())));

drop policy if exists group_members_visible_read on public.group_members;
create policy group_members_visible_read on public.group_members for select to authenticated
using (
  user_id = (select auth.uid())
  or public.q_public_group_is_admin(group_id, (select auth.uid()))
  or exists (select 1 from public.groups g where g.id = group_id and g.join_mode in ('open', 'request_approval'))
);
drop policy if exists group_members_insert_self_or_admin on public.group_members;
create policy group_members_insert_self_or_admin on public.group_members for insert to authenticated
with check (
  (
    user_id = (select auth.uid()) and role = 'member'
    and exists (
      select 1 from public.groups g where g.id = group_id
        and ((g.join_mode = 'open' and join_status = 'active')
          or (g.join_mode = 'request_approval' and join_status = 'pending'))
    )
  )
  or public.q_public_group_is_admin(group_id, (select auth.uid()))
);
drop policy if exists group_members_update_admin on public.group_members;
create policy group_members_update_admin on public.group_members for update to authenticated
using (public.q_public_group_is_admin(group_id, (select auth.uid())))
with check (public.q_public_group_is_admin(group_id, (select auth.uid())));
drop policy if exists group_members_delete_self_or_admin on public.group_members;
create policy group_members_delete_self_or_admin on public.group_members for delete to authenticated
using (user_id = (select auth.uid()) or public.q_public_group_is_admin(group_id, (select auth.uid())));

do $$
declare table_name text;
begin
  foreach table_name in array array['posts', 'news', 'leaders', 'arts_gallery', 'site_media', 'careers'] loop
    execute format('drop policy if exists q_public_published_read on public.%I', table_name);
    execute format('create policy q_public_published_read on public.%I for select to anon, authenticated using (published)', table_name);
  end loop;
  foreach table_name in array array[
    'posts', 'news', 'leaders', 'artist_profiles', 'arts_gallery', 'site_media', 'careers',
    'job_applications', 'visitor_events', 'job_requests', 'chat_messages',
    'customer_profiles', 'customer_messages', 'customer_quotes', 'project_updates',
    'customer_notifications', 'admin_audit_logs'
  ] loop
    execute format('drop policy if exists q_admin_all on public.%I', table_name);
    execute format('create policy q_admin_all on public.%I for all to authenticated using (public.mw_is_admin()) with check (public.mw_is_admin())', table_name);
  end loop;
end;
$$;

drop policy if exists job_applications_public_insert on public.job_applications;
create policy job_applications_public_insert on public.job_applications for insert to anon, authenticated
with check (status = 'new');
drop policy if exists visitor_events_public_insert on public.visitor_events;
create policy visitor_events_public_insert on public.visitor_events for insert to anon, authenticated
with check (length(session_id) between 1 and 200 and length(event_type) between 1 and 80);

drop policy if exists job_requests_public_insert on public.job_requests;
create policy job_requests_public_insert on public.job_requests for insert to anon, authenticated
with check (user_id is null or user_id = (select auth.uid()));
drop policy if exists job_requests_owner_read on public.job_requests;
create policy job_requests_owner_read on public.job_requests for select to authenticated
using (user_id = (select auth.uid()));

drop policy if exists chat_messages_public_insert on public.chat_messages;
create policy chat_messages_public_insert on public.chat_messages for insert to anon, authenticated
with check (not is_from_admin and length(message) between 1 and 10000);
-- Guest message reads are intentionally not granted: a client-supplied thread id is not an authorization credential.
-- The public chat widget needs a Worker/RPC that validates a per-thread capability before reading history.

drop policy if exists customer_profiles_owner_read on public.customer_profiles;
create policy customer_profiles_owner_read on public.customer_profiles for select to authenticated using (id = (select auth.uid()));
drop policy if exists customer_profiles_owner_insert on public.customer_profiles;
create policy customer_profiles_owner_insert on public.customer_profiles for insert to authenticated with check (id = (select auth.uid()));
drop policy if exists customer_profiles_owner_update on public.customer_profiles;
create policy customer_profiles_owner_update on public.customer_profiles for update to authenticated
using (id = (select auth.uid())) with check (id = (select auth.uid()));

drop policy if exists customer_messages_owner_read on public.customer_messages;
create policy customer_messages_owner_read on public.customer_messages for select to authenticated
using (customer_id = (select auth.uid()));
drop policy if exists customer_messages_owner_insert on public.customer_messages;
create policy customer_messages_owner_insert on public.customer_messages for insert to authenticated
with check (customer_id = (select auth.uid()) and not is_from_admin);

drop policy if exists customer_quotes_owner_read on public.customer_quotes;
create policy customer_quotes_owner_read on public.customer_quotes for select to authenticated
using (customer_id = (select auth.uid()));

drop policy if exists project_updates_owner_read on public.project_updates;
create policy project_updates_owner_read on public.project_updates for select to authenticated using (
  exists (select 1 from public.job_requests request
    where request.id = request_id and request.user_id = (select auth.uid()))
);

drop policy if exists customer_notifications_owner_read on public.customer_notifications;
create policy customer_notifications_owner_read on public.customer_notifications for select to authenticated
using (user_id = (select auth.uid()));
drop policy if exists customer_notifications_owner_update on public.customer_notifications;
create policy customer_notifications_owner_update on public.customer_notifications for update to authenticated
using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists customer_notifications_owner_delete on public.customer_notifications;
create policy customer_notifications_owner_delete on public.customer_notifications for delete to authenticated
using (user_id = (select auth.uid()));

create or replace function public.get_public_artist_profiles(p_artist_id uuid default null)
returns table (id uuid, name text, category text, location text, bio text, photo_url text, verified boolean)
language sql stable security definer set search_path = ''
as $$
  select artist.id, artist.name, artist.category, artist.location, artist.bio, artist.photo_url, artist.verified
  from public.artist_profiles artist
  where artist.active and (p_artist_id is null or artist.id = p_artist_id)
  order by artist.name
  limit 300;
$$;
revoke all on function public.get_public_artist_profiles(uuid) from public;
grant execute on function public.get_public_artist_profiles(uuid) to anon, authenticated;

-- Storage/media audit:
-- Media objects are stored in Cloudflare R2 through authenticated Worker endpoints, not Supabase Storage.
-- Bind R2_BUCKET for public media and R2_PRIVATE_BUCKET for private media; set MEDIA_URL to the public custom domain.
-- This clean bootstrap omits historical Supabase Storage bucket/policy statements from migrations.
-- Never place R2 access keys or service-role credentials in this SQL or client configuration.
-- artist_registrations and fcm_devices are in Netlify's separate database migrations, not Supabase tables.
-- Deprecated 20261016_milkyway_fcm_event_relay.sql is intentionally omitted; the later push-delivery migration uses Vault.
`;

// Splits "a, b (c, d), e" on top-level commas only.
function splitTop(body) {
  const parts = [];
  let depth = 0, current = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(current); current = ''; } else current += ch;
  }
  parts.push(current);
  return parts.map(part => part.replace(/--[^\n]*/g, '').trim()).filter(Boolean);
}

// Removes `check ( … )` with balanced parentheses.
function stripChecks(text) {
  let out = '', i = 0;
  const re = /\bcheck\s*\(/gi;
  let match;
  while ((match = re.exec(text))) {
    out += text.slice(i, match.index);
    let depth = 1, j = match.index + match[0].length;
    while (j < text.length && depth) { if (text[j] === '(') depth++; else if (text[j] === ')') depth--; j++; }
    i = j; re.lastIndex = j;
  }
  return (out + text.slice(i)).replace(/\s+/g, ' ').trim();
}

const tables = new Map(); // name → { columns: Map(name → { def, plain }), keys: [[cols]] }
for (const file of files) {
  const sql = readFileSync(join(dir, file), 'utf8');
  for (const match of sql.matchAll(/create table if not exists public\.(\w+)\s*\(([\s\S]*?)\n\);/gi)) {
    const [, table, body] = match;
    const entry = tables.get(table) || { columns: new Map(), keys: [] };
    tables.set(table, entry);
    for (const part of splitTop(body)) {
      const keyMatch = /^(?:constraint\s+\w+\s+)?(primary key|unique)\s*\(([^)]*)\)/i.exec(part);
      if (keyMatch) { entry.keys.push(keyMatch[2].split(',').map(col => col.trim())); continue; }
      if (/^(constraint|check|foreign|exclude)\b/i.test(part)) continue;
      const [name, ...rest] = part.split(/\s+/);
      let def = rest.join(' ');
      if (/\b(primary key|unique)\b/i.test(def)) entry.keys.push([name]);
      def = stripChecks(def.replace(/\bprimary key\b/gi, '').replace(/\bunique\b/gi, ''));
      if (!/\bdefault\b/i.test(def) && !/\bgenerated\b/i.test(def)) def = def.replace(/\bnot null\b/gi, '');
      def = def.replace(/\s+/g, ' ').trim();
      const plain = def.replace(/\breferences\s+[\w.]+\s*\([^)]*\)(\s+on\s+(delete|update)\s+(cascade|set null|restrict|no action))*/gi, '').replace(/\s+/g, ' ').trim();
      if (!entry.columns.has(name)) entry.columns.set(name, { def, plain });
    }
  }
}

const out = [];
const add = (...lines) => out.push(...lines);

add(
  '-- MilkyWay Supabase schema repair. GENERATED by tools/build-supabase-repair.mjs from supabase/migrations — do not edit by hand.',
  '-- Safe to run more than once. Paste the whole file into Supabase → SQL Editor → Run. It runs as one transaction:',
  '-- if anything fails, nothing is changed. Notices starting with "MilkyWay repair" list steps that were skipped.',
  '',
  'begin;',
  '',
  '-- ---------------------------------------------------------------------------------------------------------------',
  '-- Helpers (dropped again at the end)',
  '-- ---------------------------------------------------------------------------------------------------------------',
  `create or replace function public.mw_repair_try(stmt text) returns void language plpgsql as $$
begin
  execute stmt;
exception when others then
  raise notice 'MilkyWay repair skipped: % (%)', stmt, sqlerrm;
end $$;`,
  `create or replace function public.mw_repair_has(t text, c text) returns boolean language sql stable as $$
  select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t and column_name = c)
$$;`,
  `create or replace function public.mw_repair_add(t text, c text, def text, plain text) returns void language plpgsql as $$
begin
  if to_regclass(format('public.%I', t)) is null or public.mw_repair_has(t, c) then return; end if;
  begin
    execute format('alter table public.%I add column %I %s', t, c, def);
  exception when others then
    -- usually a foreign key the old rows cannot satisfy: add the column without it
    perform public.mw_repair_try(format('alter table public.%I add column %I %s', t, c, plain));
  end;
end $$;`,
  `create or replace function public.mw_repair_key(t text, cols text[]) returns void language plpgsql as $$
begin
  if to_regclass(format('public.%I', t)) is null then return; end if;
  if exists (select 1 from unnest(cols) col where not public.mw_repair_has(t, col)) then return; end if;
  perform public.mw_repair_try(format('create unique index if not exists %I on public.%I (%s)',
    left('mw_repair_' || t || '_' || array_to_string(cols, '_') || '_key', 63), t,
    (select string_agg(format('%I', col), ', ') from unnest(cols) col)));
end $$;`,
  `create or replace function public.mw_repair_copy(t text, src text, dst text, force boolean default false) returns void language plpgsql as $$
declare kind text;
begin
  if not (public.mw_repair_has(t, src) and public.mw_repair_has(t, dst)) then return; end if;
  select format_type(a.atttypid, a.atttypmod) into kind from pg_attribute a where a.attrelid = to_regclass(format('public.%I', t)) and a.attname = dst;
  perform public.mw_repair_try(format('update public.%I set %I = %I::%s where (%s or %I is null) and %I is not null', t, dst, src, kind, force, dst, src));
end $$;`,
  `create or replace function public.mw_repair_relax(t text, keep text[]) returns void language plpgsql as $$
declare col text;
begin
  if to_regclass(format('public.%I', t)) is null then return; end if;
  for col in
    select a.attname from pg_attribute a
    where a.attrelid = to_regclass(format('public.%I', t)) and a.attnum > 0 and not a.attisdropped
      and a.attnotnull and not a.atthasdef and a.attidentity = '' and not (a.attname = any(keep))
  loop
    perform public.mw_repair_try(format('alter table public.%I alter column %I drop not null', t, col));
  end loop;
end $$;`,
  '',
  '-- ---------------------------------------------------------------------------------------------------------------',
  '-- 1. Legacy shapes',
  '-- ---------------------------------------------------------------------------------------------------------------',
  '-- "Delete for me" rows: owner_id → user_id (the API filters and upserts on user_id, message_id).',
  `do $$ begin
  if public.mw_repair_has('mw_message_hides', 'owner_id') and not public.mw_repair_has('mw_message_hides', 'user_id') then
    alter table public.mw_message_hides rename column owner_id to user_id;
  end if;
end $$;`,
  '-- The old wallet settings table is a key/value list; the wallet functions need the single-row layout. Keep the old one aside.',
  `do $$ begin
  if to_regclass('public.mw_wallet_settings') is not null and not public.mw_repair_has('mw_wallet_settings', 'id')
     and to_regclass('public.mw_wallet_settings_legacy') is null then
    alter table public.mw_wallet_settings rename to mw_wallet_settings_legacy;
  end if;
end $$;`,
  '-- Old call status rules may not allow accepted/declined.',
  `do $$ declare c record; begin
  for c in select conname from pg_constraint where conrelid = to_regclass('public.mw_dm_calls') and contype = 'c'
            and pg_get_constraintdef(oid) ilike '%status%' loop
    execute format('alter table public.mw_dm_calls drop constraint %I', c.conname);
  end loop;
end $$;`,
  '-- Direct messages were readable with the public key. Drop wide-open read policies so only the two people in a chat can read it.',
  `do $$ declare p record; begin
  for p in select policyname from pg_policies where schemaname = 'public' and tablename = 'mw_messages'
            and cmd in ('SELECT', 'ALL') and coalesce(qual, 'true') = 'true' loop
    execute format('drop policy %I on public.mw_messages', p.policyname);
  end loop;
end $$;`,
  '',
  '-- ---------------------------------------------------------------------------------------------------------------',
  '-- 2. Missing columns and upsert keys on tables that already exist',
  '-- ---------------------------------------------------------------------------------------------------------------',
);
for (const [table, { columns, keys }] of tables) {
  add(`-- ${table}`);
  for (const [name, { def, plain }] of columns) add(`select public.mw_repair_add(${quote(table)}, ${quote(name)}, ${quote(def)}, ${quote(plain)});`);
  for (const cols of keys) add(`select public.mw_repair_key(${quote(table)}, array[${cols.map(quote).join(', ')}]);`);
}
add(
  '-- The live-session table is provisioned separately from this migration set.',
  "select public.mw_repair_add('mw_video_live_sessions', 'host_name', 'text', 'text');",
  "select public.mw_repair_add('mw_video_live_sessions', 'is_live', 'boolean', 'boolean');",
);
add(
  '',
  '-- ---------------------------------------------------------------------------------------------------------------',
  '-- 3. Carry legacy data over and stop legacy NOT NULL columns from blocking new rows',
  '-- ---------------------------------------------------------------------------------------------------------------',
  "select public.mw_repair_copy('mw_message_hides', 'hidden_at', 'created_at', true);",
  "select public.mw_repair_copy('mw_dm_group_messages', 'message', 'body');",
  "select public.mw_repair_copy('mw_live_room_messages', 'message', 'body');",
  "select public.mw_repair_copy('mw_live_room_messages', 'room_id', 'room_name');",
  "select public.mw_repair_copy('mw_live_alerts', 'room', 'room_name');",
);
for (const [table, { columns }] of tables) add(`select public.mw_repair_relax(${quote(table)}, array[${[...columns.keys()].map(quote).join(', ')}]);`);
add('');

for (const file of files) {
  const sql = readFileSync(join(dir, file), 'utf8').replace(/^\s*(begin|commit)\s*;\s*$/gim, '');
  add(
    '-- ===============================================================================================================',
    `-- supabase/migrations/${file}`,
    '-- ===============================================================================================================',
    sql.trim(),
    '',
  );
}

add(
  '-- ---------------------------------------------------------------------------------------------------------------',
  '-- 5. Final hardening and cleanup',
  '-- ---------------------------------------------------------------------------------------------------------------',
  'alter table public.mw_messages enable row level security;',
  'revoke all on public.mw_messages from anon;',
  'drop function if exists public.mw_repair_relax(text, text[]);',
  'drop function if exists public.mw_repair_copy(text, text, text, boolean);',
  'drop function if exists public.mw_repair_key(text, text[]);',
  'drop function if exists public.mw_repair_add(text, text, text, text);',
  'drop function if exists public.mw_repair_has(text, text);',
  'drop function if exists public.mw_repair_try(text);',
  '',
  'commit;',
  '',
  '-- Make the API see the new functions and columns right away (fixes "Could not find the function … in the schema cache").',
  "notify pgrst, 'reload schema';",
  '',
);

const target = join(root, 'supabase', 'milkyway-schema-repair.sql');
const bootstrapTarget = join(root, 'supabase', 'milkyway-new-project-bootstrap.sql');
const schemaTarget = join(root, 'supabase', 'schema.sql');
const sql = out.join('\n');
writeFileSync(target, sql);
const schemaFunctions = new Set([
  ...[...BASE_SCHEMA.matchAll(/create or replace function public\.(\w+)/gi)].map(match => match[1]),
  ...[...CODE_AUDIT_TAIL.matchAll(/create or replace function public\.(\w+)/gi)].map(match => match[1]),
]);
const schemaViews = new Set();
for (const file of files) {
  const migration = readFileSync(join(dir, file), 'utf8');
  for (const match of migration.matchAll(/create (?:or replace )?view public\.(\w+)/gi)) schemaViews.add(match[1]);
  for (const match of migration.matchAll(/create (?:or replace )?function public\.(\w+)/gi)) schemaFunctions.add(match[1]);
}
schemaFunctions.delete('mw_my_files');
const schemaTables = new Set([
  ...[...BASE_SCHEMA.matchAll(/create table if not exists public\.(\w+)/gi)].map(match => match[1]),
  ...tables.keys(),
]);
const inventoryList = (label, items) => [
  `-- ${label} (${items.length}):`,
  ...Array.from({ length: Math.ceil(items.length / 8) }, (_, index) =>
    `--   ${items.slice(index * 8, index * 8 + 8).join(', ')}`),
].join('\n');
const auditIndex = [
  '-- Exhaustive public-schema object-name inventory. Table column definitions and policies follow below.',
  inventoryList('Tables', [...schemaTables].sort()),
  inventoryList('Views', [...schemaViews].sort()),
  inventoryList('Functions/RPCs', [...schemaFunctions].sort()),
  '-- Media: Cloudflare R2 bindings (R2_BUCKET, R2_PRIVATE_BUCKET); no Supabase Storage buckets.',
].join('\n');
const migrationSections = files.map(file => {
  const migration = readFileSync(join(dir, file), 'utf8').replace(/^\s*(begin|commit)\s*;\s*$/gim, '').trim();
  return {
    file,
    sql: `-- ===============================================================================================================\n-- supabase/migrations/${file}\n-- ===============================================================================================================\n${migration}`,
  };
});
const finalSchemaSection = [
  CODE_AUDIT_TAIL.trim(),
  'alter table public.mw_messages enable row level security;',
  'revoke all on public.mw_messages from anon;',
].join('\n\n');
const generatedSchema = [
  '-- QUNDA complete Supabase schema. GENERATED by tools/build-supabase-repair.mjs from migrations and code-audited baseline contracts.',
  '-- Intended for a clean Supabase project. Baseline contracts are inferred from current application reads/writes; review before applying to populated data.',
  '-- Storage/R2 notes and the non-Supabase Netlify DB objects are documented at the end.',
  auditIndex,
  '',
  'begin;',
  BASE_SCHEMA.trim(),
  ...migrationSections.map(section => section.sql),
  finalSchemaSection,
  'commit;',
  "notify pgrst, 'reload schema';",
  '',
].join('\n\n');
const removeLegacyStorage = sql => sql
  .replace(/create\s+or\s+replace\s+function\s+public\.mw_my_files\(\)[\s\S]*?end\s+\$\$;\s*/gi, '')
  .replace(/(?:revoke|grant)\s+[^;]*?\bon\s+function\s+public\.mw_my_files\(\)[^;]*;\s*/gi, '')
  .replace(/-- Profile photos use the public portfolio bucket but are isolated to the signed-in user's avatar folder\./gi, '-- Profile media is served from R2 using configured media URLs.')
  .replace(/insert\s+into\s+storage\.buckets\b[\s\S]*?;\s*/gi, '')
  .replace(/drop\s+policy\s+if\s+exists\s+[^;]*?\bon\s+storage\.objects\s*;\s*/gi, '')
  .replace(/create\s+policy\s+[^;]*?\bon\s+storage\.objects\b[\s\S]*?;\s*/gi, '')
  .replace(/(?:grant|revoke)\s+[^;]*?\bon\s+table\s+storage\.objects\b[^;]*;\s*/gi, '');
const schema = removeLegacyStorage(generatedSchema);
const bootstrapPartsDir = join(root, 'supabase', 'bootstrap-parts');
mkdirSync(bootstrapPartsDir, { recursive: true });
for (const oldPart of readdirSync(bootstrapPartsDir).filter(name => /^\d{2}-.+\.sql$/.test(name))) {
  rmSync(join(bootstrapPartsDir, oldPart));
}
const maxPartLines = 950;
const migrationGroups = [];
let currentGroup = [];
let currentGroupLines = 0;
for (const section of migrationSections) {
  const sectionLines = section.sql.split('\n').length;
  if (currentGroup.length && currentGroupLines + sectionLines > maxPartLines) {
    migrationGroups.push(currentGroup);
    currentGroup = [];
    currentGroupLines = 0;
  }
  currentGroup.push(section);
  currentGroupLines += sectionLines;
}
if (currentGroup.length) migrationGroups.push(currentGroup);
const bootstrapParts = [
  { label: '01-baseline.sql', title: 'Baseline schema', sql: BASE_SCHEMA.trim() },
  ...migrationGroups.map((group, index) => {
    const first = group[0].file.slice(0, 8);
    const last = group[group.length - 1].file.slice(0, 8);
    return {
      label: `${String(index + 2).padStart(2, '0')}-migrations-${first}-${last}.sql`,
      title: `Migrations ${first} through ${last}`,
      sql: group.map(section => section.sql).join('\n\n'),
    };
  }),
  { label: '99-final-policies.sql', title: 'Final policies and hardening', sql: finalSchemaSection },
];
for (const [index, part] of bootstrapParts.entries()) {
  const partSql = removeLegacyStorage(part.sql);
  writeFileSync(join(bootstrapPartsDir, part.label), [
    `-- QUNDA clean-project bootstrap part ${index + 1} of ${bootstrapParts.length}: ${part.title}.`,
    '-- Run one file at a time in numeric order. If a part fails, stop before running later parts.',
    '',
    'begin;',
    partSql,
    'commit;',
    "notify pgrst, 'reload schema';",
    '',
  ].join('\n\n'));
}
writeFileSync(bootstrapTarget, schema);
writeFileSync(schemaTarget, schema);
console.log(`Wrote ${target}, ${bootstrapTarget}, ${schemaTarget}, and ${bootstrapParts.length} ordered bootstrap parts (${files.length} migrations).`);
