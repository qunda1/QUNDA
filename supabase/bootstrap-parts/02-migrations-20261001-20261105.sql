-- QUNDA clean-project bootstrap part 2 of 12: Migrations 20261001 through 20261105.

-- Run one file at a time in numeric order. If a part fails, stop before running later parts.



begin;

-- ===============================================================================================================
-- supabase/migrations/20261001_milkyway_dm_core.sql
-- ===============================================================================================================
-- MilkyWay DM core: direct messages, groups, calls, per-user message hiding ("Delete for me") and message editing.
-- Idempotent. It sorts before every other DM/group migration on purpose: they alter these tables, so a database that never
-- ran milkyway/dm-groups-calls-v25.sql failed with "Could not find the table 'public.mw_dm_group_members' in the schema cache".

create table if not exists public.mw_messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references auth.users(id) on delete cascade,
  receiver_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 12000),
  created_at timestamptz not null default now(),
  check (sender_id <> receiver_id)
);
alter table public.mw_messages add column if not exists read_at timestamptz;
alter table public.mw_messages add column if not exists edited_at timestamptz;
alter table public.mw_messages add column if not exists encryption_version integer not null default 0;
alter table public.mw_messages enable row level security;
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'mw_messages' and cmd = 'SELECT') then
    create policy mw_messages_read on public.mw_messages for select to authenticated using (sender_id = auth.uid() or receiver_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'mw_messages' and cmd = 'INSERT') then
    create policy mw_messages_send on public.mw_messages for insert to authenticated with check (sender_id = auth.uid());
  end if;
end $$;
grant select, insert on public.mw_messages to authenticated;
create index if not exists mw_messages_pair_idx on public.mw_messages (sender_id, receiver_id, created_at desc);
create index if not exists mw_messages_receiver_idx on public.mw_messages (receiver_id, created_at desc);

create table if not exists public.mw_dm_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 70),
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists public.mw_dm_group_members (
  group_id uuid not null references public.mw_dm_groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('admin', 'member')),
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create table if not exists public.mw_dm_group_messages (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.mw_dm_groups(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
alter table public.mw_dm_group_messages add column if not exists edited_at timestamptz;
create table if not exists public.mw_dm_calls (
  id uuid primary key default gen_random_uuid(),
  caller_id uuid not null references auth.users(id) on delete cascade,
  callee_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'ringing' check (status in ('ringing', 'accepted', 'ended', 'declined')),
  offer jsonb, answer jsonb,
  created_at timestamptz not null default now(), ended_at timestamptz,
  check (caller_id <> callee_id)
);
create table if not exists public.mw_dm_call_signals (
  id uuid primary key default gen_random_uuid(),
  call_id uuid not null references public.mw_dm_calls(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('candidate')),
  payload jsonb not null, created_at timestamptz not null default now()
);
-- "Delete for me": the row stays for the other person, and is filtered out of this user's view only.
create table if not exists public.mw_message_hides (
  user_id uuid not null references auth.users(id) on delete cascade,
  message_id uuid not null,
  scope text not null default 'dm' check (scope in ('dm', 'group')),
  created_at timestamptz not null default now(),
  primary key (user_id, message_id)
);

create or replace function public.mw_dm_is_group_member(gid uuid, uid uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.mw_dm_group_members where group_id = gid and user_id = uid)
$$;
create or replace function public.mw_dm_is_group_admin(gid uuid, uid uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.mw_dm_group_members where group_id = gid and user_id = uid and role = 'admin')
$$;
revoke all on function public.mw_dm_is_group_member(uuid, uuid) from public;
revoke all on function public.mw_dm_is_group_admin(uuid, uuid) from public;
grant execute on function public.mw_dm_is_group_member(uuid, uuid) to authenticated;
grant execute on function public.mw_dm_is_group_admin(uuid, uuid) to authenticated;

-- Edits go through a function because direct UPDATE on mw_messages is limited to read_at.
create or replace function public.mw_message_edit(p_id uuid, p_group boolean, p_body text) returns void language plpgsql security definer set search_path = public as $$
declare
  v_body text := btrim(coalesce(p_body, ''));
  v_rows integer;
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if char_length(v_body) < 1 or char_length(v_body) > (case when p_group then 4000 else 12000 end) then
    raise exception 'Message length is not allowed.' using errcode = '22023';
  end if;
  if p_group then
    update public.mw_dm_group_messages set body = v_body, edited_at = now() where id = p_id and sender_id = auth.uid();
  else
    update public.mw_messages set body = v_body, edited_at = now() where id = p_id and sender_id = auth.uid();
  end if;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then raise exception 'Message not found or not yours to edit.' using errcode = 'P0002'; end if;
end $$;
revoke all on function public.mw_message_edit(uuid, boolean, text) from public, anon;
grant execute on function public.mw_message_edit(uuid, boolean, text) to authenticated;

alter table public.mw_dm_groups enable row level security;
alter table public.mw_dm_group_members enable row level security;
alter table public.mw_dm_group_messages enable row level security;
alter table public.mw_dm_calls enable row level security;
alter table public.mw_dm_call_signals enable row level security;
alter table public.mw_message_hides enable row level security;

drop policy if exists mw_dm_groups_read on public.mw_dm_groups;
create policy mw_dm_groups_read on public.mw_dm_groups for select to authenticated using (created_by = auth.uid() or public.mw_dm_is_group_member(mw_dm_groups.id, auth.uid()));
drop policy if exists mw_dm_groups_create on public.mw_dm_groups;
create policy mw_dm_groups_create on public.mw_dm_groups for insert to authenticated with check (created_by = auth.uid());
drop policy if exists mw_dm_members_read on public.mw_dm_group_members;
create policy mw_dm_members_read on public.mw_dm_group_members for select to authenticated using (public.mw_dm_is_group_member(mw_dm_group_members.group_id, auth.uid()));
drop policy if exists mw_dm_members_add on public.mw_dm_group_members;
create policy mw_dm_members_add on public.mw_dm_group_members for insert to authenticated with check (user_id = auth.uid() or public.mw_dm_is_group_admin(mw_dm_group_members.group_id, auth.uid()));
drop policy if exists mw_dm_group_messages_read on public.mw_dm_group_messages;
create policy mw_dm_group_messages_read on public.mw_dm_group_messages for select to authenticated using (public.mw_dm_is_group_member(mw_dm_group_messages.group_id, auth.uid()));
drop policy if exists mw_dm_group_messages_send on public.mw_dm_group_messages;
create policy mw_dm_group_messages_send on public.mw_dm_group_messages for insert to authenticated with check (sender_id = auth.uid() and public.mw_dm_is_group_member(mw_dm_group_messages.group_id, auth.uid()));
drop policy if exists mw_dm_group_messages_delete on public.mw_dm_group_messages;
create policy mw_dm_group_messages_delete on public.mw_dm_group_messages for delete to authenticated using (sender_id = auth.uid());
drop policy if exists mw_dm_calls_read on public.mw_dm_calls;
create policy mw_dm_calls_read on public.mw_dm_calls for select to authenticated using (caller_id = auth.uid() or callee_id = auth.uid());
drop policy if exists mw_dm_calls_create on public.mw_dm_calls;
create policy mw_dm_calls_create on public.mw_dm_calls for insert to authenticated with check (caller_id = auth.uid());
drop policy if exists mw_dm_calls_update on public.mw_dm_calls;
create policy mw_dm_calls_update on public.mw_dm_calls for update to authenticated using (caller_id = auth.uid() or callee_id = auth.uid()) with check (caller_id = auth.uid() or callee_id = auth.uid());
drop policy if exists mw_dm_signals_read on public.mw_dm_call_signals;
create policy mw_dm_signals_read on public.mw_dm_call_signals for select to authenticated using (exists (select 1 from public.mw_dm_calls c where c.id = call_id and (c.caller_id = auth.uid() or c.callee_id = auth.uid())));
drop policy if exists mw_dm_signals_send on public.mw_dm_call_signals;
create policy mw_dm_signals_send on public.mw_dm_call_signals for insert to authenticated with check (sender_id = auth.uid() and exists (select 1 from public.mw_dm_calls c where c.id = call_id and (c.caller_id = auth.uid() or c.callee_id = auth.uid())));
drop policy if exists mw_message_hides_own on public.mw_message_hides;
create policy mw_message_hides_own on public.mw_message_hides for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

grant select, insert, update, delete on public.mw_dm_groups, public.mw_dm_group_members, public.mw_dm_group_messages, public.mw_dm_calls, public.mw_dm_call_signals to authenticated;
grant select, insert, delete on public.mw_message_hides to authenticated;

create index if not exists mw_dm_group_messages_timeline_idx on public.mw_dm_group_messages (group_id, created_at desc);
create index if not exists mw_dm_group_members_user_idx on public.mw_dm_group_members (user_id);
create index if not exists mw_dm_calls_incoming_idx on public.mw_dm_calls (callee_id, status, created_at desc);
create index if not exists mw_message_hides_user_idx on public.mw_message_hides (user_id, created_at desc);

do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['mw_messages', 'mw_dm_group_messages', 'mw_dm_calls'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261011_milkyway_message_column_permissions.sql
-- ===============================================================================================================
revoke update on public.mw_messages from anon, authenticated;
grant update (read_at) on public.mw_messages to authenticated;
drop policy if exists mw_messages_update_read on public.mw_messages;
create policy mw_messages_update_read on public.mw_messages
for update to authenticated
using (receiver_id = auth.uid())
with check (receiver_id = auth.uid());
notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261012_milkyway_admin_access.sql
-- ===============================================================================================================
create or replace function public.mw_is_admin()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select auth.uid() is not null and (
    coalesce(auth.jwt()->'app_metadata'->'authorization'->'roles', auth.jwt()->'app_metadata'->'roles', '[]'::jsonb) @> '["admin"]'::jsonb
    or exists (
      select 1 from auth.users
      where id = auth.uid()
        and email_confirmed_at is not null
        and lower(email) = 'masiyatunda@gmail.com'
    )
  );
$$;

revoke all on function public.mw_is_admin() from public;
grant execute on function public.mw_is_admin() to authenticated;

create or replace function public.mw_guard_profile_privileges()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user in ('postgres', 'supabase_admin', 'service_role')
    or auth.role() = 'service_role'
    or public.mw_is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if coalesce((to_jsonb(new)->>'is_admin')::boolean, false)
      or coalesce((to_jsonb(new)->>'verified')::boolean, false) then
      raise exception 'Administrator-managed profile fields cannot be assigned by this account.';
    end if;
  elsif to_jsonb(new)->'is_admin' is distinct from to_jsonb(old)->'is_admin'
    or to_jsonb(new)->'verified' is distinct from to_jsonb(old)->'verified' then
    raise exception 'Administrator-managed profile fields cannot be changed by this account.';
  end if;
  return new;
end;
$$;

drop trigger if exists mw_guard_profile_privileges on public.mw_profiles;
create trigger mw_guard_profile_privileges
before insert or update on public.mw_profiles
for each row execute function public.mw_guard_profile_privileges();

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261012_milkyway_privacy_enforcement.sql
-- ===============================================================================================================
create or replace function public.mw_dm_contact_allowed(sender uuid, receiver uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select sender = auth.uid() and sender <> receiver
    and exists (
      select 1 from public.mw_profiles profile where profile.id = sender
        and not coalesce((to_jsonb(profile)->>'is_banned')::boolean, false)
        and (to_jsonb(profile)->>'suspended_until' is null
          or (to_jsonb(profile)->>'suspended_until')::timestamptz <= now())
    )
    and exists (
      select 1 from public.mw_profiles profile where profile.id = receiver
        and coalesce(to_jsonb(profile)->>'allow_messages', 'everyone') <> 'nobody'
        and (coalesce(to_jsonb(profile)->>'allow_messages', 'everyone') = 'everyone'
          or exists(select 1 from public.mw_follows follow where follow.follower_id = sender and follow.following_id = receiver))
    )
    and not exists (
      select 1 from public.mw_blocks block where
        (block.blocker_id = sender and block.blocked_id = receiver)
        or (block.blocker_id = receiver and block.blocked_id = sender)
    );
$$;
revoke all on function public.mw_dm_contact_allowed(uuid, uuid) from public;
grant execute on function public.mw_dm_contact_allowed(uuid, uuid) to authenticated;
drop policy if exists mw_messages_send on public.mw_messages;
create policy mw_messages_send on public.mw_messages for insert to authenticated
with check(sender_id = auth.uid() and public.mw_dm_contact_allowed(sender_id, receiver_id));

create or replace function public.mw_profile_posts_visible(owner_id text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.mw_profiles profile where profile.id::text = owner_id
      and (profile.id = auth.uid() or not coalesce((to_jsonb(profile)->>'is_private')::boolean, false)
        or exists(select 1 from public.mw_follows follow where follow.follower_id = auth.uid() and follow.following_id = profile.id))
      and not exists(select 1 from public.mw_blocks block where
        (block.blocker_id = auth.uid() and block.blocked_id = profile.id)
        or (block.blocker_id = profile.id and block.blocked_id = auth.uid()))
  );
$$;
revoke all on function public.mw_profile_posts_visible(text) from public;
grant execute on function public.mw_profile_posts_visible(text) to anon, authenticated;
drop policy if exists mw_posts_read on public.mw_posts;
create policy mw_posts_read on public.mw_posts for select to anon, authenticated
using(public.mw_profile_posts_visible(author_id::text));

create or replace function public.mw_privacy_capabilities()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'profileVisibility', auth.uid() is not null
      and exists(select 1 from information_schema.columns where table_schema = 'public' and table_name = 'mw_profiles' and column_name = 'is_private')
      and exists(select 1 from pg_catalog.pg_policies where schemaname = 'public' and tablename = 'mw_posts' and policyname = 'mw_posts_read'),
    'messagePrivacy', auth.uid() is not null
      and exists(select 1 from information_schema.columns where table_schema = 'public' and table_name = 'mw_profiles' and column_name = 'allow_messages')
      and exists(select 1 from pg_catalog.pg_policies where schemaname = 'public' and tablename = 'mw_messages' and policyname = 'mw_messages_send'),
    'blocking', auth.uid() is not null
      and exists(select 1 from pg_catalog.pg_policies where schemaname = 'public' and tablename = 'mw_messages' and policyname = 'mw_messages_send')
  );
$$;
revoke all on function public.mw_privacy_capabilities() from public;
grant execute on function public.mw_privacy_capabilities() to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261012_milkyway_sender_message_deletion.sql
-- ===============================================================================================================
grant delete on public.mw_messages to authenticated;
drop policy if exists mw_messages_delete_sender on public.mw_messages;
create policy mw_messages_delete_sender on public.mw_messages
for delete to authenticated using (sender_id = auth.uid());

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261013_milkyway_live_notification_recipients.sql
-- ===============================================================================================================
create or replace function public.mw_live_notification_recipients(host_id uuid, after_id uuid default null)
returns table(recipient_id uuid)
language sql stable security definer set search_path = ''
as $$
  select follow.follower_id
  from public.mw_follows follow
  join public.mw_profiles recipient on recipient.id = follow.follower_id
  join public.mw_profiles host on host.id = follow.following_id
  where host_id = auth.uid() and follow.following_id = host_id
    and (after_id is null or follow.follower_id > after_id)
    and follow.follower_id <> host_id
    and coalesce(to_jsonb(recipient)->>'live_notifications', 'true') <> 'false'
    and coalesce(to_jsonb(recipient)->>'is_banned', 'false') <> 'true'
    and coalesce(to_jsonb(host)->>'is_banned', 'false') <> 'true'
    and not exists (
      select 1 from public.mw_blocks block
      where (block.blocker_id = host_id and block.blocked_id = follow.follower_id)
         or (block.blocker_id = follow.follower_id and block.blocked_id = host_id)
    )
  order by follow.follower_id
  limit 500;
$$;
revoke all on function public.mw_live_notification_recipients(uuid, uuid) from public;
grant execute on function public.mw_live_notification_recipients(uuid, uuid) to authenticated;

-- ===============================================================================================================
-- supabase/migrations/20261015_milkyway_post_owner_access.sql
-- ===============================================================================================================
-- MilkyWay: owners always see their own posts; only owners can edit or delete them.
-- Run once in the Supabase dashboard → SQL Editor (project fqruvgmwvxfqghuamdcq). Safe to run again.

-- Gallery self-view fix: mw_profile_posts_visible() needs a matching mw_profiles row, so an owner whose profile row was
-- missing, renamed or blocked by a stale check could not read their own posts. The author now always reads their own rows,
-- and everyone else still goes through the private-account / block rules.
drop policy if exists mw_posts_read on public.mw_posts;
create policy mw_posts_read on public.mw_posts for select to anon, authenticated
using ((auth.uid() is not null and author_id::text = auth.uid()::text) or public.mw_profile_posts_visible(author_id::text));

-- Edit: only the author, and only while the account is not banned or suspended.
drop policy if exists mw_posts_update on public.mw_posts;
create policy mw_posts_update on public.mw_posts for update to authenticated
using (author_id::text = auth.uid()::text and exists (
  select 1 from public.mw_profiles p where p.id::text = auth.uid()::text
    and not coalesce((to_jsonb(p)->>'is_banned')::boolean, false)
    and (to_jsonb(p)->>'suspended_until' is null or (to_jsonb(p)->>'suspended_until')::timestamptz <= now())))
with check (author_id::text = auth.uid()::text);

-- Delete: only the author.
drop policy if exists mw_posts_delete on public.mw_posts;
create policy mw_posts_delete on public.mw_posts for delete to authenticated
using (author_id::text = auth.uid()::text);

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261020_milkyway_follows_binding.sql
-- ===============================================================================================================
-- MilkyWay Follow / Following: bind public.follows to the app's follow rows.
-- Follows are stored in public.mw_follows (follower_id, following_id). Where no table named follows exists, this adds
-- public.follows as a view over mw_follows, so .from('follows') reads, inserts and deletes the same rows. The view runs
-- with the caller's rights (security_invoker), so mw_follows' row level security still applies: anyone can read
-- follows, and a signed-in user can only add or remove their own follow, never follow themselves.
-- Inserts through the view still fire the follow notification trigger on mw_follows.
do $$
begin
  if to_regclass('public.follows') is null then
    create view public.follows with (security_invoker = true) as
      select * from public.mw_follows;
  end if;
end $$;

-- Where follows is its own table, give it the same rules as mw_follows.
do $$
begin
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public' and c.relname = 'follows' and c.relkind = 'r') then
    alter table public.follows enable row level security;
    drop policy if exists follows_read on public.follows;
    create policy follows_read on public.follows for select using (true);
    drop policy if exists follows_insert on public.follows;
    create policy follows_insert on public.follows for insert to authenticated
      with check (follower_id = auth.uid() and follower_id <> following_id);
    drop policy if exists follows_delete on public.follows;
    create policy follows_delete on public.follows for delete to authenticated using (follower_id = auth.uid());
  end if;
end $$;

grant select on public.follows to anon, authenticated;
grant insert, delete on public.follows to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261025_milkyway_rate_limit_rpc_hardening.sql
-- ===============================================================================================================
-- MilkyWay Stage 2 security hardening.
-- These functions are defined in the existing SQL bundles. Guard each revoke so
-- this migration is safe on projects where an optional bundle has not been applied.
DO $$
BEGIN
  IF to_regprocedure('public.mw_rate_limit(text,integer,integer)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.mw_rate_limit(text, integer, integer) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.mw_rate_limit(text, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.mw_rate_limit(text, integer, integer) FROM authenticated;
  END IF;

  IF to_regprocedure('public.mw_is_admin()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.mw_is_admin() FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.mw_is_admin() FROM anon;
    GRANT EXECUTE ON FUNCTION public.mw_is_admin() TO authenticated;
  END IF;
END $$;

-- ===============================================================================================================
-- supabase/migrations/20261104_milkyway_live_session_schema_compat.sql
-- ===============================================================================================================
alter table if exists public.mw_video_live_sessions add column if not exists host_name text;
alter table if exists public.mw_video_live_sessions add column if not exists is_live boolean;

do $$
begin
  if to_regclass('public.mw_video_live_sessions') is not null then
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'mw_video_live_sessions' and column_name = 'status'
    ) then
      execute 'update public.mw_video_live_sessions set is_live = (lower(status::text) = ''live'')';
    end if;
    update public.mw_video_live_sessions set is_live = false where is_live is null;
    alter table public.mw_video_live_sessions alter column is_live set default false;
    alter table public.mw_video_live_sessions alter column is_live set not null;
  end if;
end
$$;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261105_milkyway_api_account.sql
-- ===============================================================================================================
-- MilkyWay account API (api/milkyway-account.js): preferences, private account details, suspensions and appeals,
-- advertising, story views, post watermarks and live-history archiving.
-- Idempotent. Every function checks auth.uid() itself; administrator checks use public.mw_is_admin().

create extension if not exists pgcrypto;

-- Profile columns used by the privacy settings (already present on most projects).
alter table if exists public.mw_profiles add column if not exists is_private boolean not null default false;
alter table if exists public.mw_profiles add column if not exists allow_messages text not null default 'everyone';
alter table if exists public.mw_profiles add column if not exists notify_follow boolean not null default true;
alter table if exists public.mw_profiles add column if not exists is_banned boolean not null default false;

-- ---------------------------------------------------------------------------
-- Preferences
-- ---------------------------------------------------------------------------
create table if not exists public.mw_user_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  notify_echo boolean not null default true,
  notify_signal boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table public.mw_user_preferences enable row level security;
drop policy if exists mw_user_preferences_owner on public.mw_user_preferences;
create policy mw_user_preferences_owner on public.mw_user_preferences for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create or replace function public.mw_get_preferences()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); result jsonb;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  select jsonb_build_object(
    'isPrivate', coalesce(p.is_private, false),
    'allowMessages', coalesce(p.allow_messages, 'everyone'),
    'notifyFollow', coalesce(p.notify_follow, true),
    'notifyEcho', coalesce(u.notify_echo, true),
    'notifySignal', coalesce(u.notify_signal, true))
  into result
  from (select me as id) m
  left join public.mw_profiles p on p.id = m.id
  left join public.mw_user_preferences u on u.user_id = m.id;
  return result;
end $$;

create or replace function public.mw_set_preferences(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); rule text; result jsonb;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  p := coalesce(p, '{}'::jsonb);
  rule := p->>'allowMessages';
  if rule is not null and rule not in ('everyone', 'followers', 'nobody') then
    raise exception 'Invalid message setting.' using errcode = '22023';
  end if;
  insert into public.mw_profiles(id) values (me) on conflict (id) do nothing;
  update public.mw_profiles set
    is_private = coalesce((p->>'isPrivate')::boolean, is_private),
    allow_messages = coalesce(rule, allow_messages),
    notify_follow = coalesce((p->>'notifyFollow')::boolean, notify_follow)
  where id = me;
  insert into public.mw_user_preferences(user_id, notify_echo, notify_signal)
  values (me, coalesce((p->>'notifyEcho')::boolean, true), coalesce((p->>'notifySignal')::boolean, true))
  on conflict (user_id) do update set
    notify_echo = coalesce((p->>'notifyEcho')::boolean, public.mw_user_preferences.notify_echo),
    notify_signal = coalesce((p->>'notifySignal')::boolean, public.mw_user_preferences.notify_signal),
    updated_at = now();
  result := public.mw_get_preferences();
  -- Mirror to the account metadata, which the client falls back to when this endpoint is unavailable.
  begin
    update auth.users
    set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('mw_preferences', result)
    where id = me;
  exception when others then null;
  end;
  return result;
end $$;

-- Public privacy flags for a list of accounts (no signed-in user needed).
create or replace function public.mw_privacy_flags(p_ids uuid[])
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(p.id::text, jsonb_build_object(
    'private', coalesce(p.is_private, false),
    'messages', coalesce(p.allow_messages, 'everyone'),
    'receipts', true)), '{}'::jsonb)
  from public.mw_profiles p
  where p.id = any(coalesce(p_ids, '{}'::uuid[]));
$$;

-- ---------------------------------------------------------------------------
-- Private account details: phone, country, date of birth, gender
-- ---------------------------------------------------------------------------
create table if not exists public.mw_account_private (
  user_id uuid primary key references auth.users(id) on delete cascade,
  phone text,
  phone_digits text,
  country text check (country is null or country ~ '^[A-Z]{2}$'),
  birth_date date,
  gender text check (gender is null or gender in ('male', 'female', 'other')),
  updated_at timestamptz not null default now()
);
create unique index if not exists mw_account_private_phone_idx on public.mw_account_private(phone_digits) where phone_digits is not null;
alter table public.mw_account_private enable row level security;
drop policy if exists mw_account_private_owner on public.mw_account_private;
create policy mw_account_private_owner on public.mw_account_private for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Exact lookup only: numbers are never listed. Matches the full digits, or the last nine digits for local formats.
create or replace function public.mw_find_accounts_by_phone(p_digits text)
returns uuid[] language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); d text := regexp_replace(coalesce(p_digits, ''), '\D', '', 'g'); found uuid[];
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if length(d) < 8 or length(d) > 15 then return '{}'::uuid[]; end if;
  select coalesce(array_agg(a.user_id), '{}'::uuid[]) into found from (
    select ap.user_id from public.mw_account_private ap
    where ap.phone_digits is not null and ap.user_id <> me
      and (ap.phone_digits = d or (length(d) >= 9 and length(ap.phone_digits) >= 9 and right(ap.phone_digits, 9) = right(d, 9)))
      and not exists (select 1 from public.mw_blocks b
        where (b.blocker_id = me and b.blocked_id = ap.user_id) or (b.blocker_id = ap.user_id and b.blocked_id = me))
    limit 5) a;
  return found;
end $$;

-- ---------------------------------------------------------------------------
-- Suspensions and appeals
-- ---------------------------------------------------------------------------
create table if not exists public.mw_suspensions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  reason text not null default '',
  suspended_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.mw_suspensions enable row level security;
drop policy if exists mw_suspensions_read on public.mw_suspensions;
create policy mw_suspensions_read on public.mw_suspensions for select to authenticated
  using (user_id = auth.uid() or public.mw_is_admin());

create table if not exists public.mw_suspension_appeals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  message text not null check (char_length(message) between 1 and 1000),
  reason text not null default '',
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  admin_note text not null default '',
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id) on delete set null
);
create index if not exists mw_suspension_appeals_user_idx on public.mw_suspension_appeals(user_id, created_at desc);
create index if not exists mw_suspension_appeals_status_idx on public.mw_suspension_appeals(status, created_at desc);
create unique index if not exists mw_suspension_appeals_one_pending_idx on public.mw_suspension_appeals(user_id) where status = 'pending';
alter table public.mw_suspension_appeals enable row level security;
drop policy if exists mw_suspension_appeals_read on public.mw_suspension_appeals;
create policy mw_suspension_appeals_read on public.mw_suspension_appeals for select to authenticated
  using (user_id = auth.uid() or public.mw_is_admin());

create or replace function public.mw_account_status()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); s public.mw_suspensions%rowtype; a public.mw_suspension_appeals%rowtype;
  is_suspended boolean; has_appeal boolean;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  select * into s from public.mw_suspensions where user_id = me;
  is_suspended := found;
  select * into a from public.mw_suspension_appeals where user_id = me order by created_at desc limit 1;
  has_appeal := found;
  return jsonb_build_object(
    'suspended', is_suspended,
    'reason', case when is_suspended then s.reason else '' end,
    'owner', public.mw_is_admin(),
    'appeal', case when is_suspended and has_appeal and a.created_at >= s.created_at
      then jsonb_build_object('status', a.status, 'adminNote', a.admin_note) else null end);
end $$;

create or replace function public.mw_submit_appeal(p_message text)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); m text := btrim(coalesce(p_message, '')); reason_text text;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if char_length(m) < 1 or char_length(m) > 1000 then raise exception 'Write your appeal (up to 1000 characters).' using errcode = '22023'; end if;
  select reason into reason_text from public.mw_suspensions where user_id = me;
  if not found then raise exception 'This account is not suspended.' using errcode = '22023'; end if;
  if exists (select 1 from public.mw_suspension_appeals where user_id = me and status = 'pending') then
    raise exception 'Your appeal is already waiting for review.' using errcode = '22023';
  end if;
  insert into public.mw_suspension_appeals(user_id, message, reason) values (me, m, coalesce(reason_text, ''));
end $$;

create or replace function public.mw_admin_users(p_offset integer, p_q text, p_suspended boolean)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); q text := nullif(btrim(coalesce(p_q, '')), ''); result jsonb;
begin
  if not public.mw_is_admin() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  if q is not null then q := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%'; end if;
  with base as (
    select p.id, p.display_name, p.username, p.avatar_url, p.created_at,
      s.reason, s.created_at as suspended_at, (s.user_id is not null) as suspended,
      exists (select 1 from public.mw_suspension_appeals a where a.user_id = p.id and a.status = 'pending') as appeal_pending
    from public.mw_profiles p
    left join public.mw_suspensions s on s.user_id = p.id
    where (q is null or p.display_name ilike q or p.username ilike q)
      and (not coalesce(p_suspended, false) or s.user_id is not null)
  ), page as (
    select * from base order by created_at desc, id offset greatest(coalesce(p_offset, 0), 0) limit 25
  )
  select jsonb_build_object(
    'total', (select count(*) from base),
    'suspendedTotal', (select count(*) from public.mw_suspensions),
    'users', coalesce((select jsonb_agg(jsonb_build_object(
      'id', id, 'name', display_name, 'username', username, 'avatar', avatar_url, 'createdAt', created_at,
      'status', case when suspended then 'suspended' else 'active' end,
      'reason', coalesce(reason, ''), 'suspendedAt', suspended_at,
      'self', id = me, 'appealPending', appeal_pending) order by created_at desc, id) from page), '[]'::jsonb))
  into result;
  return result;
end $$;

create or replace function public.mw_admin_suspend(p_user uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.mw_is_admin() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  if p_user is null or p_user = auth.uid() then raise exception 'You cannot suspend this account.' using errcode = '22023'; end if;
  if not exists (select 1 from auth.users where id = p_user) then raise exception 'Account not found.' using errcode = '22023'; end if;
  insert into public.mw_suspensions(user_id, reason, suspended_by)
  values (p_user, left(btrim(coalesce(p_reason, '')), 300), auth.uid())
  on conflict (user_id) do update set reason = excluded.reason, suspended_by = excluded.suspended_by, created_at = now();
  update public.mw_profiles set is_banned = true where id = p_user;
end $$;

create or replace function public.mw_admin_restore(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.mw_is_admin() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  delete from public.mw_suspensions where user_id = p_user;
  update public.mw_profiles set is_banned = false where id = p_user;
  update public.mw_suspension_appeals
    set status = 'approved', resolved_at = now(), resolved_by = auth.uid()
    where user_id = p_user and status = 'pending';
end $$;

create or replace function public.mw_admin_resolve_appeal(p_id uuid, p_decision text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare target uuid; note_text text := left(btrim(coalesce(p_note, '')), 500);
begin
  if not public.mw_is_admin() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  if p_decision not in ('approve', 'reject') then raise exception 'Invalid decision.' using errcode = '22023'; end if;
  select user_id into target from public.mw_suspension_appeals where id = p_id and status = 'pending';
  if not found then raise exception 'Appeal not found or already reviewed.' using errcode = '22023'; end if;
  if p_decision = 'approve' then
    delete from public.mw_suspensions where user_id = target;
    update public.mw_profiles set is_banned = false where id = target;
  end if;
  update public.mw_suspension_appeals
    set status = case when p_decision = 'approve' then 'approved' else 'rejected' end,
        admin_note = note_text, resolved_at = now(), resolved_by = auth.uid()
    where id = p_id;
end $$;

create or replace function public.mw_admin_appeals(p_status text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare wanted text := case when p_status in ('approved', 'rejected') then p_status else 'pending' end; result jsonb;
begin
  if not public.mw_is_admin() then raise exception 'Not allowed.' using errcode = '42501'; end if;
  select jsonb_build_object(
    'pendingTotal', (select count(*) from public.mw_suspension_appeals where status = 'pending'),
    'appeals', coalesce((select jsonb_agg(jsonb_build_object(
      'id', a.id, 'userId', a.user_id, 'name', p.display_name, 'username', p.username, 'status', a.status,
      'message', a.message, 'reason', a.reason, 'suspended', s.user_id is not null,
      'createdAt', a.created_at, 'resolvedAt', a.resolved_at, 'adminNote', a.admin_note) order by a.created_at desc)
      from (select * from public.mw_suspension_appeals where status = wanted order by created_at desc limit 100) a
      left join public.mw_profiles p on p.id = a.user_id
      left join public.mw_suspensions s on s.user_id = a.user_id), '[]'::jsonb))
  into result;
  return result;
end $$;

-- ---------------------------------------------------------------------------
-- Advertising
-- ---------------------------------------------------------------------------
create table if not exists public.mw_ad_campaigns (
  id uuid primary key default gen_random_uuid(),
  business text not null check (char_length(business) between 1 and 100),
  title text not null default '',
  description text not null default '',
  media_url text not null,
  media_type text not null default 'image' check (media_type in ('image', 'video')),
  destination text not null default '',
  cta_label text not null default '',
  audience text not null default 'all' check (audience in ('all', 'members')),
  frequency integer not null default 6 check (frequency between 3 and 20),
  dismiss_days integer not null default 7 check (dismiss_days between 1 and 365),
  status text not null default 'draft' check (status in ('draft', 'approved', 'paused')),
  placement text not null default 'feed' check (placement in ('feed', 'banner', 'video')),
  skip_after integer not null default 5 check (skip_after between 0 and 60),
  paid boolean not null default false,
  amount_paid numeric not null default 0 check (amount_paid >= 0),
  currency text not null default 'TZS',
  payment_ref text not null default '',
  starts_at timestamptz,
  ends_at timestamptz,
  target_languages text not null default '',
  target_countries text not null default '',
  impressions bigint not null default 0,
  clicks bigint not null default 0,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists mw_ad_campaigns_status_idx on public.mw_ad_campaigns(status, paid, created_at desc);
alter table public.mw_ad_campaigns enable row level security;
drop policy if exists mw_ad_campaigns_admin on public.mw_ad_campaigns;
create policy mw_ad_campaigns_admin on public.mw_ad_campaigns for all to authenticated
  using (public.mw_is_admin()) with check (public.mw_is_admin());
grant select, insert, update, delete on public.mw_ad_campaigns to authenticated;

create table if not exists public.mw_ad_dismissals (
  user_id uuid not null references auth.users(id) on delete cascade,
  campaign_id uuid not null references public.mw_ad_campaigns(id) on delete cascade,
  dismissed_until timestamptz not null,
  primary key (user_id, campaign_id)
);
alter table public.mw_ad_dismissals enable row level security;
drop policy if exists mw_ad_dismissals_owner on public.mw_ad_dismissals;
create policy mw_ad_dismissals_owner on public.mw_ad_dismissals for select to authenticated using (user_id = auth.uid());

-- Campaigns that are approved, paid and inside their schedule, for the viewer's language and country.
create or replace function public.mw_active_ads(p_lang text, p_country text)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id, 'business', c.business, 'title', c.title, 'description', c.description,
    'mediaUrl', c.media_url, 'mediaType', c.media_type, 'destination', c.destination, 'ctaLabel', c.cta_label,
    'audience', c.audience, 'frequency', c.frequency, 'dismissDays', c.dismiss_days, 'status', c.status,
    'placement', c.placement, 'skipAfter', c.skip_after, 'startsAt', c.starts_at, 'endsAt', c.ends_at)
    order by c.created_at desc), '[]'::jsonb)
  from (
    select * from public.mw_ad_campaigns c
    where c.status = 'approved' and c.paid
      and (c.starts_at is null or c.starts_at <= now())
      and (c.ends_at is null or c.ends_at > now())
      and (c.audience = 'all' or auth.uid() is not null)
      and (c.target_languages = '' or lower(coalesce(p_lang, '')) = any(string_to_array(lower(replace(c.target_languages, ' ', '')), ',')))
      and (c.target_countries = '' or upper(coalesce(p_country, '')) = any(string_to_array(upper(replace(c.target_countries, ' ', '')), ',')))
      and not exists (select 1 from public.mw_ad_dismissals d
        where d.user_id = auth.uid() and d.campaign_id = c.id and d.dismissed_until > now())
    order by c.created_at desc limit 20
  ) c;
$$;

create or replace function public.mw_ad_event(p_id uuid, p_type text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_type = 'impression' then
    update public.mw_ad_campaigns set impressions = impressions + 1 where id = p_id and status = 'approved' and paid;
  elsif p_type = 'click' then
    update public.mw_ad_campaigns set clicks = clicks + 1 where id = p_id and status = 'approved' and paid;
  else
    raise exception 'Invalid event.' using errcode = '22023';
  end if;
end $$;

create or replace function public.mw_dismiss_ad(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); days integer;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  select dismiss_days into days from public.mw_ad_campaigns where id = p_id;
  if not found then return; end if;
  insert into public.mw_ad_dismissals(user_id, campaign_id, dismissed_until)
  values (me, p_id, now() + make_interval(days => days))
  on conflict (user_id, campaign_id) do update set dismissed_until = excluded.dismissed_until;
end $$;

-- ---------------------------------------------------------------------------
-- Story views, post watermarks, live-history archive
-- ---------------------------------------------------------------------------
create table if not exists public.mw_story_views (
  user_id uuid not null references auth.users(id) on delete cascade,
  story_id uuid not null,
  viewed_at timestamptz not null default now(),
  primary key (user_id, story_id)
);
alter table public.mw_story_views enable row level security;
drop policy if exists mw_story_views_owner on public.mw_story_views;
create policy mw_story_views_owner on public.mw_story_views for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create table if not exists public.mw_post_watermarks (
  post_id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.mw_post_watermarks enable row level security;
drop policy if exists mw_post_watermarks_read on public.mw_post_watermarks;
create policy mw_post_watermarks_read on public.mw_post_watermarks for select to anon, authenticated using (true);
drop policy if exists mw_post_watermarks_insert on public.mw_post_watermarks;
create policy mw_post_watermarks_insert on public.mw_post_watermarks for insert to authenticated
  with check (owner_id = auth.uid() and exists (select 1 from public.mw_posts p where p.id = post_id and p.author_id::text = auth.uid()::text));
drop policy if exists mw_post_watermarks_delete on public.mw_post_watermarks;
create policy mw_post_watermarks_delete on public.mw_post_watermarks for delete to authenticated using (owner_id = auth.uid());

create table if not exists public.mw_live_history_archive (
  user_id uuid not null references auth.users(id) on delete cascade,
  source text not null check (source in ('audio', 'video')),
  session_id uuid not null,
  archived_at timestamptz not null default now(),
  primary key (user_id, source, session_id)
);
alter table public.mw_live_history_archive enable row level security;
drop policy if exists mw_live_history_archive_owner on public.mw_live_history_archive;
create policy mw_live_history_archive_owner on public.mw_live_history_archive for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Files the signed-in user uploaded (profile photos and message attachments).
-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function public.mw_get_preferences() from public;
revoke all on function public.mw_set_preferences(jsonb) from public;
revoke all on function public.mw_privacy_flags(uuid[]) from public;
revoke all on function public.mw_find_accounts_by_phone(text) from public;
revoke all on function public.mw_account_status() from public;
revoke all on function public.mw_submit_appeal(text) from public;
revoke all on function public.mw_admin_users(integer, text, boolean) from public;
revoke all on function public.mw_admin_suspend(uuid, text) from public;
revoke all on function public.mw_admin_restore(uuid) from public;
revoke all on function public.mw_admin_resolve_appeal(uuid, text, text) from public;
revoke all on function public.mw_admin_appeals(text) from public;
revoke all on function public.mw_active_ads(text, text) from public;
revoke all on function public.mw_ad_event(uuid, text) from public;
revoke all on function public.mw_dismiss_ad(uuid) from public;
grant execute on function public.mw_get_preferences() to authenticated;
grant execute on function public.mw_set_preferences(jsonb) to authenticated;
grant execute on function public.mw_privacy_flags(uuid[]) to anon, authenticated;
grant execute on function public.mw_find_accounts_by_phone(text) to authenticated;
grant execute on function public.mw_account_status() to authenticated;
grant execute on function public.mw_submit_appeal(text) to authenticated;
grant execute on function public.mw_admin_users(integer, text, boolean) to authenticated;
grant execute on function public.mw_admin_suspend(uuid, text) to authenticated;
grant execute on function public.mw_admin_restore(uuid) to authenticated;
grant execute on function public.mw_admin_resolve_appeal(uuid, text, text) to authenticated;
grant execute on function public.mw_admin_appeals(text) to authenticated;
grant execute on function public.mw_active_ads(text, text) to anon, authenticated;
grant execute on function public.mw_ad_event(uuid, text) to anon, authenticated;
grant execute on function public.mw_dismiss_ad(uuid) to authenticated;
grant select, insert, update, delete on public.mw_user_preferences, public.mw_account_private, public.mw_story_views, public.mw_live_history_archive to authenticated;
grant select on public.mw_suspensions, public.mw_suspension_appeals, public.mw_ad_dismissals to authenticated;
grant select on public.mw_post_watermarks to anon;
grant select, insert, delete on public.mw_post_watermarks to authenticated;

notify pgrst, 'reload schema';

commit;

notify pgrst, 'reload schema';

