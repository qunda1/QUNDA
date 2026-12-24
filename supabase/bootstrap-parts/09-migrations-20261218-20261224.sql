-- QUNDA clean-project bootstrap part 9 of 12: Migrations 20261218 through 20261224.

-- Run one file at a time in numeric order. If a part fails, stop before running later parts.



begin;

-- ===============================================================================================================
-- supabase/migrations/20261218_milkyway_post_delete_profile_search.sql
-- ===============================================================================================================
alter table public.mw_profiles
  add column if not exists username text,
  add column if not exists display_name text,
  add column if not exists avatar_url text,
  add column if not exists cover_url text,
  add column if not exists bio text,
  add column if not exists is_private boolean not null default false,
  add column if not exists username_auto_generated boolean not null default false,
  add column if not exists username_updated_at timestamptz;

alter table public.mw_profiles enable row level security;

grant select (id, username, display_name, avatar_url, cover_url, bio) on table public.mw_profiles to anon, authenticated;
grant insert (id, username, display_name, avatar_url, cover_url, bio) on table public.mw_profiles to authenticated;
grant update (username, display_name, avatar_url, cover_url, bio) on table public.mw_profiles to authenticated;
grant insert (username_auto_generated, username_updated_at) on table public.mw_profiles to authenticated;
grant update (username_auto_generated, username_updated_at) on table public.mw_profiles to authenticated;

do $$
declare
  profile_column text;
begin
  foreach profile_column in array array['username_auto_generated', 'username_updated_at', 'role', 'status', 'interests', 'is_admin', 'allow_messages'] loop
    if exists (
      select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = 'mw_profiles' and c.column_name = profile_column
    ) then
      execute format('grant select (%I) on table public.mw_profiles to authenticated', profile_column);
    end if;
  end loop;

  if exists (
    select 1 from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = 'mw_profiles' and c.column_name = 'full_name'
  ) then
    execute 'grant select (full_name) on table public.mw_profiles to anon, authenticated';
  end if;
end;
$$;

drop policy if exists mw_profiles_public_search on public.mw_profiles;
create policy mw_profiles_public_search
on public.mw_profiles
for select
to anon, authenticated
using (
  coalesce(is_private, false) = false
  or id::text = (select auth.uid())::text
);

drop policy if exists mw_profiles_insert_self on public.mw_profiles;
create policy mw_profiles_insert_self
on public.mw_profiles
for insert
to authenticated
with check (id::text = (select auth.uid())::text);

drop policy if exists mw_profiles_update_self on public.mw_profiles;
create policy mw_profiles_update_self
on public.mw_profiles
for update
to authenticated
using (id::text = (select auth.uid())::text)
with check (id::text = (select auth.uid())::text);

grant select, delete on table public.mw_posts to authenticated;
alter table public.mw_posts enable row level security;

drop policy if exists mw_posts_delete on public.mw_posts;
create policy mw_posts_delete
on public.mw_posts
for delete
to authenticated
using (author_id::text = (select auth.uid())::text);

create or replace function public.mw_cleanup_post_children()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if pg_catalog.to_regclass('public.mw_signals') is not null then
    execute 'delete from public.mw_signals where post_id = $1' using old.id;
  end if;
  if pg_catalog.to_regclass('public.mw_saves') is not null then
    execute 'delete from public.mw_saves where post_id = $1' using old.id;
  end if;
  if pg_catalog.to_regclass('public.mw_echoes') is not null then
    execute 'delete from public.mw_echoes where post_id = $1' using old.id;
  end if;
  if pg_catalog.to_regclass('public.mw_post_files') is not null then
    execute 'delete from public.mw_post_files where post_id = $1' using old.id;
  end if;
  if pg_catalog.to_regclass('public.mw_post_watermarks') is not null then
    execute 'delete from public.mw_post_watermarks where post_id = $1' using old.id;
  end if;
  return old;
end;
$$;

revoke all on function public.mw_cleanup_post_children() from public, anon, authenticated;
drop trigger if exists mw_posts_cleanup_children on public.mw_posts;
create trigger mw_posts_cleanup_children
before delete on public.mw_posts
for each row execute function public.mw_cleanup_post_children();

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261219_milkyway_dm_privacy_calls_groups.sql
-- ===============================================================================================================
-- Profiles are created asynchronously for some auth providers. Missing profile rows use
-- the same default as a newly created profile instead of blocking every direct message.
create or replace function public.mw_dm_contact_allowed(sender uuid, receiver uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select sender = auth.uid()
    and sender <> receiver
    and not exists (
      select 1
      from public.mw_profiles profile
      where profile.id = sender
        and (
          coalesce((to_jsonb(profile)->>'is_banned')::boolean, false)
          or (
            to_jsonb(profile)->>'suspended_until' is not null
            and (to_jsonb(profile)->>'suspended_until')::timestamptz > now()
          )
        )
    )
    and coalesce((
      select to_jsonb(profile)->>'allow_messages'
      from public.mw_profiles profile
      where profile.id = receiver
    ), 'everyone') <> 'nobody'
    and (
      coalesce((
        select to_jsonb(profile)->>'allow_messages'
        from public.mw_profiles profile
        where profile.id = receiver
      ), 'everyone') = 'everyone'
      or (
        coalesce((
          select to_jsonb(profile)->>'allow_messages'
          from public.mw_profiles profile
          where profile.id = receiver
        ), 'everyone') = 'followers'
        and exists (
          select 1 from public.mw_follows follow
          where follow.follower_id = sender and follow.following_id = receiver
        )
      )
    )
    and not exists (
      select 1 from public.mw_blocks block
      where (block.blocker_id = sender and block.blocked_id = receiver)
        or (block.blocker_id = receiver and block.blocked_id = sender)
    );
$$;
revoke all on function public.mw_dm_contact_allowed(uuid, uuid) from public, anon;
grant execute on function public.mw_dm_contact_allowed(uuid, uuid) to authenticated;

drop policy if exists mw_messages_send on public.mw_messages;
create policy mw_messages_send on public.mw_messages for insert to authenticated
  with check (sender_id = auth.uid() and public.mw_dm_contact_allowed(sender_id, receiver_id));

-- These fields are queried and written by the advanced group-management RPCs.
alter table public.mw_dm_groups
  add column if not exists caption text not null default '',
  add column if not exists description text not null default '';

-- Keep call creation tied to the verified caller JWT; either participant can read/update a call.
alter table public.mw_dm_calls enable row level security;
drop policy if exists mw_dm_calls_read on public.mw_dm_calls;
create policy mw_dm_calls_read on public.mw_dm_calls
  for select to authenticated
  using (caller_id = auth.uid() or callee_id = auth.uid());
drop policy if exists mw_dm_calls_create on public.mw_dm_calls;
create policy mw_dm_calls_create on public.mw_dm_calls
  for insert to authenticated
  with check (caller_id = auth.uid() and callee_id <> auth.uid());
drop policy if exists mw_dm_calls_update on public.mw_dm_calls;
create policy mw_dm_calls_update on public.mw_dm_calls
  for update to authenticated
  using (caller_id = auth.uid() or callee_id = auth.uid())
  with check (caller_id = auth.uid() or callee_id = auth.uid());
grant select, insert on public.mw_dm_calls to authenticated;
revoke update on public.mw_dm_calls from authenticated;
grant update (status, answer, ended_at) on public.mw_dm_calls to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261220_milkyway_dm_privacy_metadata_fallback.sql
-- ===============================================================================================================
-- The account API mirrors message preferences into Auth metadata when preference RPCs
-- are unavailable. Use that saved choice before the profile default so the UI and RLS agree.
create or replace function public.mw_dm_contact_allowed(sender uuid, receiver uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  with receiver_rule as (
    select case
      when to_regprocedure('public.mw_get_preferences()') is null then coalesce(
        (
          select account.raw_user_meta_data #>> '{mw_preferences,allowMessages}'
          from auth.users account
          where account.id = receiver
            and account.raw_user_meta_data #>> '{mw_preferences,allowMessages}' in ('everyone', 'followers', 'nobody')
        ),
        (
          select to_jsonb(profile)->>'allow_messages'
          from public.mw_profiles profile
          where profile.id = receiver
        ),
        'everyone'
      )
      else coalesce(
        (
          select to_jsonb(profile)->>'allow_messages'
          from public.mw_profiles profile
          where profile.id = receiver
        ),
        'everyone'
      )
    end as allow_messages
  )
  select sender = auth.uid()
    and sender <> receiver
    and not exists (
      select 1
      from public.mw_profiles profile
      where profile.id = sender
        and (
          coalesce((to_jsonb(profile)->>'is_banned')::boolean, false)
          or (
            to_jsonb(profile)->>'suspended_until' is not null
            and (to_jsonb(profile)->>'suspended_until')::timestamptz > now()
          )
        )
    )
    and (
      receiver_rule.allow_messages = 'everyone'
      or (
        receiver_rule.allow_messages = 'followers'
        and exists (
          select 1 from public.mw_follows follow
          where follow.follower_id = sender and follow.following_id = receiver
        )
      )
    )
    and not exists (
      select 1 from public.mw_blocks block
      where (block.blocker_id = sender and block.blocked_id = receiver)
        or (block.blocker_id = receiver and block.blocked_id = sender)
    )
  from receiver_rule;
$$;
revoke all on function public.mw_dm_contact_allowed(uuid, uuid) from public, anon;
grant execute on function public.mw_dm_contact_allowed(uuid, uuid) to authenticated;

drop policy if exists mw_messages_send on public.mw_messages;
create policy mw_messages_send on public.mw_messages for insert to authenticated
  with check (sender_id = auth.uid() and public.mw_dm_contact_allowed(sender_id, receiver_id));

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261221_milkyway_live_members_table_repair.sql
-- ===============================================================================================================
-- Restore the LIVE member table when an earlier migration was not applied, and
-- keep its indexes, permissions, policies, and realtime publication aligned.

create table if not exists public.mw_live_room_members (
  room_id uuid,
  room_name text not null,
  user_id uuid not null,
  name text not null default 'MilkyWay user',
  avatar text not null default '',
  state text not null default 'viewer' check (state in ('viewer', 'pending', 'speaker')),
  host_muted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (room_name, user_id)
);

alter table public.mw_live_room_members
  add column if not exists room_id uuid,
  add column if not exists room_name text,
  add column if not exists user_id uuid,
  add column if not exists name text not null default 'MilkyWay user',
  add column if not exists avatar text not null default '',
  add column if not exists state text,
  add column if not exists host_muted boolean not null default false,
  add column if not exists updated_at timestamptz;

update public.mw_live_room_members as member
set room_name = session.room_name
from public.mw_video_live_sessions as session
where nullif(member.room_name, '') is null
  and member.room_id = session.id;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'mw_live_room_members'
      and column_name = 'role'
  ) and exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'mw_live_room_members'
      and column_name = 'status'
  ) then
    execute 'update public.mw_live_room_members
      set state = case
        when lower(coalesce("status"::text, '''')) in (''viewer'', ''pending'', ''speaker'')
          then lower("status"::text)
        when lower(coalesce("role"::text, '''')) in (''viewer'', ''pending'', ''speaker'')
          then lower("role"::text)
        else ''viewer''
      end
      where state is null or state not in (''viewer'', ''pending'', ''speaker'')
        or (state = ''viewer'' and (
          lower(coalesce("status"::text, '''')) in (''pending'', ''speaker'')
          or lower(coalesce("role"::text, '''')) in (''pending'', ''speaker'')
        ))';
  else
    update public.mw_live_room_members
    set state = 'viewer'
    where state is null;
  end if;
end;
$$;

do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'mw_live_room_members'
      and column_name = 'created_at'
  ) then
    execute 'update public.mw_live_room_members
      set updated_at = coalesce(updated_at, created_at::timestamptz, now())
      where updated_at is null';
  else
    update public.mw_live_room_members
    set updated_at = now()
    where updated_at is null;
  end if;
end;
$$;

alter table public.mw_live_room_members
  alter column updated_at set default now(),
  alter column updated_at set not null,
  alter column name set default 'MilkyWay user',
  alter column name set not null,
  alter column avatar set default '',
  alter column avatar set not null,
  alter column state set default 'viewer',
  alter column state set not null,
  alter column host_muted set default false,
  alter column host_muted set not null;

delete from public.mw_live_room_members as member
using (
  select ctid,
         row_number() over (
           partition by coalesce(room_name, room_id::text), user_id
           order by updated_at desc nulls last, ctid desc
         ) as row_number
  from public.mw_live_room_members
) as duplicate
where member.ctid = duplicate.ctid
  and duplicate.row_number > 1;

create unique index if not exists mw_live_room_members_room_user_uidx
  on public.mw_live_room_members (room_name, user_id);
create index if not exists mw_live_room_members_updated_idx
  on public.mw_live_room_members (room_name, updated_at desc);

create or replace function public.mw_is_live_host(room text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.mw_video_live_sessions as session
    where session.room_name = room
      and session.host_id = auth.uid()
  );
$$;

revoke all on function public.mw_is_live_host(text) from public, anon, authenticated;
grant execute on function public.mw_is_live_host(text) to authenticated;

create or replace function public.mw_live_room_is_active(room text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.mw_video_live_sessions as session
    where session.room_name = room
      and session.is_live is true
  );
$$;

revoke all on function public.mw_live_room_is_active(text) from public, anon, authenticated;
grant execute on function public.mw_live_room_is_active(text) to authenticated;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.mw_live_room_members'::regclass
      and conname = 'mw_live_room_members_state_check'
  ) then
    alter table public.mw_live_room_members
      add constraint mw_live_room_members_state_check
      check (state in ('viewer', 'pending', 'speaker'));
  end if;
end;
$$;

alter table public.mw_live_room_members enable row level security;
revoke all on public.mw_live_room_members from public, anon;
grant select, insert, update, delete on public.mw_live_room_members to authenticated;

drop policy if exists mw_live_members_read on public.mw_live_room_members;
create policy mw_live_members_read on public.mw_live_room_members
  for select to authenticated
  using (public.mw_live_room_is_active(room_name));

drop policy if exists mw_live_members_self on public.mw_live_room_members;
drop policy if exists mw_live_members_self_insert on public.mw_live_room_members;
create policy mw_live_members_self_insert on public.mw_live_room_members
  for insert to authenticated
  with check (
    public.mw_live_room_is_active(room_name)
    and user_id = (select auth.uid())
    and state in ('viewer', 'pending')
    and host_muted = false
  );

drop policy if exists mw_live_members_self_update on public.mw_live_room_members;
create policy mw_live_members_self_update on public.mw_live_room_members
  for update to authenticated
  using (
    public.mw_live_room_is_active(room_name)
    and user_id = (select auth.uid())
  )
  with check (
    public.mw_live_room_is_active(room_name)
    and user_id = (select auth.uid())
    and state in ('viewer', 'pending')
    and host_muted = false
  );

drop policy if exists mw_live_members_host on public.mw_live_room_members;
drop policy if exists mw_live_members_host_update on public.mw_live_room_members;
create policy mw_live_members_host_update on public.mw_live_room_members
  for update to authenticated
  using (
    public.mw_live_room_is_active(room_name)
    and public.mw_is_live_host(room_name)
  )
  with check (
    public.mw_live_room_is_active(room_name)
    and public.mw_is_live_host(room_name)
  );

drop policy if exists mw_live_members_self_delete on public.mw_live_room_members;
create policy mw_live_members_self_delete on public.mw_live_room_members
  for delete to authenticated
  using (
    public.mw_live_room_is_active(room_name)
    and user_id = (select auth.uid())
  );

drop policy if exists mw_live_members_host_delete on public.mw_live_room_members;
create policy mw_live_members_host_delete on public.mw_live_room_members
  for delete to authenticated
  using (
    public.mw_live_room_is_active(room_name)
    and public.mw_is_live_host(room_name)
  );

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'mw_live_room_members'
    ) then
    alter publication supabase_realtime add table public.mw_live_room_members;
  end if;
end;
$$;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261222_milkyway_live_room_settings_columns.sql
-- ===============================================================================================================
-- Align multi-guest settings with the live session while preserving the JSON settings used by older clients.

create table if not exists public.mw_live_room_settings (
  room_name text primary key,
  room_id uuid,
  host_id uuid not null,
  settings jsonb not null default '{}'::jsonb,
  guest_layout integer not null default 9,
  auto_accept_requests boolean not null default false,
  who_can_join text not null default 'followers',
  updated_at timestamptz not null default now()
);

alter table public.mw_live_room_settings
  add column if not exists room_name text,
  add column if not exists room_id uuid,
  add column if not exists host_id uuid,
  add column if not exists settings jsonb not null default '{}'::jsonb,
  add column if not exists guest_layout integer,
  add column if not exists auto_accept_requests boolean,
  add column if not exists who_can_join text,
  add column if not exists updated_at timestamptz not null default now();

drop policy if exists mw_live_settings_read on public.mw_live_room_settings;
drop policy if exists mw_live_settings_host on public.mw_live_room_settings;

alter table public.mw_live_room_settings
  alter column room_id drop default,
  alter column host_id drop default,
  alter column guest_layout drop default,
  alter column auto_accept_requests drop default,
  alter column who_can_join drop default,
  alter column room_id drop not null,
  alter column host_id drop not null;

alter table public.mw_live_room_settings
  alter column room_id type uuid using case
    when coalesce(room_id::text, '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then room_id::text::uuid
    else null
  end,
  alter column host_id type uuid using case
    when coalesce(host_id::text, '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then host_id::text::uuid
    else null
  end,
  alter column guest_layout type integer using case
    when coalesce(guest_layout::text, '') ~ '^[0-9]{1,9}$'
      then greatest(2, least(9, guest_layout::text::integer))
    else 9
  end,
  alter column auto_accept_requests type boolean using
    lower(coalesce(auto_accept_requests::text, '')) in ('true', 't', 'yes', '1'),
  alter column who_can_join type text using who_can_join::text;

update public.mw_live_room_settings as room_settings
set room_name = session.room_name,
    host_id = coalesce(room_settings.host_id, session.host_id),
    room_id = coalesce(room_settings.room_id, session.id)
from public.mw_video_live_sessions as session
where room_settings.room_id = session.id
  and room_settings.room_name is null;

update public.mw_live_room_settings as room_settings
set room_id = coalesce(room_settings.room_id, session.id),
    host_id = coalesce(room_settings.host_id, session.host_id)
from public.mw_video_live_sessions as session
where room_settings.room_name = session.room_name;

do $$
begin
  if exists (
    select 1
    from public.mw_live_room_settings
    where host_id is null
  ) then
    raise notice 'Some settings rows have no matching live session; host_id remains nullable for those legacy rows.';
  else
    alter table public.mw_live_room_settings
      alter column host_id set not null;
  end if;
end
$$;

update public.mw_live_room_settings
set settings = coalesce(settings, '{}'::jsonb),
    guest_layout = case
      when coalesce(settings ->> 'layout', '') ~ '^[0-9]{1,9}$'
        then greatest(2, least(9, (settings ->> 'layout')::integer))
      else coalesce(guest_layout, 9)
    end,
    auto_accept_requests = case
      when coalesce(settings ->> 'autoAcceptRequests', settings ->> 'auto_accept_requests') in ('true', 'false')
        then coalesce(settings ->> 'autoAcceptRequests', settings ->> 'auto_accept_requests') = 'true'
      when settings ? 'admission'
        then settings ->> 'admission' = 'open'
      else coalesce(auto_accept_requests, false)
    end,
    who_can_join = case
      when coalesce(settings ->> 'whoCanJoin', settings ->> 'who_can_join') in ('everyone', 'followers', 'friends', 'gifters')
        then coalesce(settings ->> 'whoCanJoin', settings ->> 'who_can_join')
      when settings ->> 'admission' = 'open'
        then 'everyone'
      when who_can_join in ('everyone', 'followers', 'friends', 'gifters')
        then who_can_join
      else 'followers'
    end,
    updated_at = coalesce(updated_at, now());

update public.mw_live_room_settings
set settings = jsonb_set(
  jsonb_set(
    jsonb_set(
      jsonb_set(coalesce(settings, '{}'::jsonb), '{layout}', to_jsonb(guest_layout)),
      '{autoAcceptRequests}', to_jsonb(auto_accept_requests)
    ),
    '{whoCanJoin}', to_jsonb(who_can_join)
  ),
  '{admission}',
  to_jsonb(case
    when auto_accept_requests then 'open'
    when settings ->> 'admission' = 'broadcast' then 'broadcast'
    else 'approval'
  end)
);

alter table public.mw_live_room_settings
  alter column settings set default '{}'::jsonb,
  alter column settings set not null,
  alter column guest_layout set default 9,
  alter column guest_layout set not null,
  alter column auto_accept_requests set default false,
  alter column auto_accept_requests set not null,
  alter column who_can_join set default 'followers',
  alter column who_can_join set not null,
  alter column updated_at set default now(),
  alter column updated_at set not null;

with duplicate_rows as (
  select ctid,
         row_number() over (partition by room_name order by updated_at desc nulls last, ctid desc) as row_number
  from public.mw_live_room_settings
  where room_name is not null
)
delete from public.mw_live_room_settings as room_settings
using duplicate_rows
where room_settings.ctid = duplicate_rows.ctid
  and duplicate_rows.row_number > 1;

create unique index if not exists mw_live_room_settings_room_name_key
  on public.mw_live_room_settings (room_name);
create index if not exists mw_live_room_settings_room_id_idx
  on public.mw_live_room_settings (room_id);

create or replace function public.mw_is_live_host(room text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.mw_video_live_sessions as session
    where session.room_name = room and session.host_id = auth.uid()
  );
$$;
grant execute on function public.mw_is_live_host(text) to authenticated;

alter table public.mw_live_room_settings enable row level security;
drop policy if exists mw_live_settings_read on public.mw_live_room_settings;
create policy mw_live_settings_read on public.mw_live_room_settings
  for select to authenticated using (true);
drop policy if exists mw_live_settings_host on public.mw_live_room_settings;
create policy mw_live_settings_host on public.mw_live_room_settings
  for all to authenticated
  using (public.mw_is_live_host(room_name))
  with check (public.mw_is_live_host(room_name) and host_id = auth.uid());
revoke all on public.mw_live_room_settings from anon;
grant select, insert, update, delete on public.mw_live_room_settings to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261223_milkyway_dm_delete_for_everyone.sql
-- ===============================================================================================================
-- Delete a direct message through an authenticated, ownership-checked RPC instead of relying on
-- PostgREST DELETE representation behavior and legacy nullable view_once values.

alter table public.mw_messages
  add column if not exists view_once boolean not null default false;

update public.mw_messages
set view_once = false
where view_once is null;

alter table public.mw_messages
  alter column view_once set default false,
  alter column view_once set not null;

drop policy if exists mw_messages_delete_sender on public.mw_messages;
create policy mw_messages_delete_sender on public.mw_messages
  for delete to authenticated
  using (sender_id = auth.uid() and coalesce(view_once, false) = false);

grant delete on public.mw_messages to authenticated;

create or replace function public.mw_message_delete_for_everyone(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  deleted_id uuid;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '28000';
  end if;
  if p_id is null then
    raise exception 'Invalid message ID.' using errcode = '22023';
  end if;

  delete from public.mw_messages as message
  where message.id = p_id
    and message.sender_id = me
    and coalesce(message.view_once, false) = false
  returning message.id into deleted_id;

  if deleted_id is not null then
    return true;
  end if;

  if exists (
    select 1
    from public.mw_messages as message
    where message.id = p_id
      and message.sender_id = me
      and coalesce(message.view_once, false)
  ) then
    raise exception 'View-once messages cannot be deleted for everyone.' using errcode = '42501';
  end if;

  raise exception 'Message not found or not yours to delete.' using errcode = 'P0002';
end
$$;

revoke all on function public.mw_message_delete_for_everyone(uuid) from public, anon;
grant execute on function public.mw_message_delete_for_everyone(uuid) to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261224_milkyway_walkie_transmissions.sql
-- ===============================================================================================================
alter table public.mw_messages
  add column if not exists message_type text not null default 'text',
  add column if not exists media_url text not null default '',
  add column if not exists media_type text not null default '',
  add column if not exists media_metadata jsonb not null default '{}'::jsonb,
  add column if not exists duration integer not null default 0;

alter table public.mw_dm_group_messages
  add column if not exists message_type text not null default 'text',
  add column if not exists media_url text not null default '',
  add column if not exists media_type text not null default '',
  add column if not exists media_metadata jsonb not null default '{}'::jsonb,
  add column if not exists duration integer not null default 0;

update public.mw_messages
set message_type = coalesce(message_type, 'text'),
    media_url = coalesce(media_url, ''),
    media_type = coalesce(media_type, ''),
    media_metadata = coalesce(media_metadata, '{}'::jsonb),
    duration = greatest(coalesce(duration, 0), 0)
where message_type is null
   or media_url is null
   or media_type is null
   or media_metadata is null
   or duration is null
   or duration < 0;

update public.mw_dm_group_messages
set message_type = coalesce(message_type, 'text'),
    media_url = coalesce(media_url, ''),
    media_type = coalesce(media_type, ''),
    media_metadata = coalesce(media_metadata, '{}'::jsonb),
    duration = greatest(coalesce(duration, 0), 0)
where message_type is null
   or media_url is null
   or media_type is null
   or media_metadata is null
   or duration is null
   or duration < 0;

alter table public.mw_messages
  alter column message_type set default 'text',
  alter column message_type set not null,
  alter column media_url set default '',
  alter column media_url set not null,
  alter column media_type set default '',
  alter column media_type set not null,
  alter column media_metadata set default '{}'::jsonb,
  alter column media_metadata set not null,
  alter column duration set default 0,
  alter column duration set not null;

alter table public.mw_dm_group_messages
  alter column message_type set default 'text',
  alter column message_type set not null,
  alter column media_url set default '',
  alter column media_url set not null,
  alter column media_type set default '',
  alter column media_type set not null,
  alter column media_metadata set default '{}'::jsonb,
  alter column media_metadata set not null,
  alter column duration set default 0,
  alter column duration set not null;

create index if not exists mw_messages_walkie_history_idx
  on public.mw_messages (sender_id, receiver_id, created_at desc)
  where message_type = 'voice_note' and view_once = false;

create index if not exists mw_dm_group_messages_walkie_history_idx
  on public.mw_dm_group_messages (group_id, created_at desc)
  where message_type = 'voice_note';

do $$
begin
  if exists (
    select 1 from pg_publication
    where pubname = 'supabase_realtime'
  ) then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'mw_messages'
    ) then
      alter publication supabase_realtime add table public.mw_messages;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'mw_dm_group_messages'
    ) then
      alter publication supabase_realtime add table public.mw_dm_group_messages;
    end if;
  end if;
end
$$;

notify pgrst, 'reload schema';

commit;

notify pgrst, 'reload schema';

