-- QUNDA clean-project bootstrap part 1 of 12: Baseline schema.

-- Run one file at a time in numeric order. If a part fails, stop before running later parts.



begin;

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

commit;

notify pgrst, 'reload schema';

