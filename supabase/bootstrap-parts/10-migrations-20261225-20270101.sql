-- QUNDA clean-project bootstrap part 10 of 12: Migrations 20261225 through 20270101.

-- Run one file at a time in numeric order. If a part fails, stop before running later parts.



begin;

-- ===============================================================================================================
-- supabase/migrations/20261225_milkyway_orbit_social_schema.sql
-- ===============================================================================================================
-- Repair the Orbit comments, likes and saved-post tables used by the web and API clients.

create extension if not exists pgcrypto;

create table if not exists public.mw_echoes (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.mw_posts(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  author_name text not null default 'MilkyWay',
  body text not null default '',
  created_at timestamptz not null default now()
);
alter table public.mw_echoes add column if not exists id uuid default gen_random_uuid();
alter table public.mw_echoes add column if not exists post_id uuid references public.mw_posts(id) on delete cascade;
alter table public.mw_echoes add column if not exists user_id uuid default auth.uid() references auth.users(id) on delete cascade;
alter table public.mw_echoes add column if not exists author_name text not null default 'MilkyWay';
alter table public.mw_echoes add column if not exists body text not null default '';
alter table public.mw_echoes add column if not exists created_at timestamptz not null default now();
update public.mw_echoes set id = gen_random_uuid() where id is null;
with duplicates as (
  select ctid, row_number() over (partition by id order by created_at nulls last, ctid) as duplicate_number
  from public.mw_echoes
  where id is not null
)
update public.mw_echoes as echo
set id = gen_random_uuid()
from duplicates
where echo.ctid = duplicates.ctid and duplicates.duplicate_number > 1;
alter table public.mw_echoes alter column id set default gen_random_uuid();
alter table public.mw_echoes alter column id set not null;
create unique index if not exists mw_echoes_id_key on public.mw_echoes (id);
create index if not exists mw_echoes_post_created_idx on public.mw_echoes (post_id, created_at desc);

create table if not exists public.mw_signals (
  post_id uuid not null references public.mw_posts(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null default 'light',
  created_at timestamptz not null default now()
);
alter table public.mw_signals add column if not exists post_id uuid references public.mw_posts(id) on delete cascade;
alter table public.mw_signals add column if not exists user_id uuid default auth.uid() references auth.users(id) on delete cascade;
alter table public.mw_signals add column if not exists kind text not null default 'light';
alter table public.mw_signals add column if not exists created_at timestamptz not null default now();
delete from public.mw_signals as older
using public.mw_signals as newer
where older.ctid < newer.ctid
  and older.post_id = newer.post_id
  and older.user_id = newer.user_id
  and older.kind = newer.kind;
create unique index if not exists mw_signals_post_user_kind_key on public.mw_signals (post_id, user_id, kind);
create index if not exists mw_signals_post_kind_idx on public.mw_signals (post_id, kind);

create table if not exists public.mw_saves (
  post_id uuid not null references public.mw_posts(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.mw_saves add column if not exists post_id uuid references public.mw_posts(id) on delete cascade;
alter table public.mw_saves add column if not exists user_id uuid default auth.uid() references auth.users(id) on delete cascade;
alter table public.mw_saves add column if not exists created_at timestamptz not null default now();
delete from public.mw_saves as older
using public.mw_saves as newer
where older.ctid < newer.ctid
  and older.post_id = newer.post_id
  and older.user_id = newer.user_id;
create unique index if not exists mw_saves_post_user_key on public.mw_saves (post_id, user_id);
create index if not exists mw_saves_user_idx on public.mw_saves (user_id, created_at desc);

do $$
declare existing_policy record;
begin
  for existing_policy in
    select tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('mw_echoes', 'mw_signals', 'mw_saves')
  loop
    execute format('drop policy if exists %I on public.%I', existing_policy.policyname, existing_policy.tablename);
  end loop;
end
$$;

alter table public.mw_echoes enable row level security;
create policy mw_echoes_select_visible on public.mw_echoes
  for select to anon, authenticated
  using (exists (select 1 from public.mw_posts p where p.id = mw_echoes.post_id));
create policy mw_echoes_insert_own on public.mw_echoes
  for insert to authenticated
  with check (
    user_id::text = (select auth.uid())::text
    and exists (select 1 from public.mw_posts p where p.id = mw_echoes.post_id)
  );
grant select on public.mw_echoes to anon, authenticated;
grant insert on public.mw_echoes to authenticated;

alter table public.mw_signals enable row level security;
create policy mw_signals_select_visible on public.mw_signals
  for select to anon, authenticated
  using (exists (select 1 from public.mw_posts p where p.id = mw_signals.post_id));
create policy mw_signals_insert_own on public.mw_signals
  for insert to authenticated
  with check (
    user_id::text = (select auth.uid())::text
    and exists (select 1 from public.mw_posts p where p.id = mw_signals.post_id)
  );
create policy mw_signals_delete_own on public.mw_signals
  for delete to authenticated
  using (user_id::text = (select auth.uid())::text);
grant select on public.mw_signals to anon, authenticated;
grant insert, delete on public.mw_signals to authenticated;

alter table public.mw_saves enable row level security;
create policy mw_saves_select_own on public.mw_saves
  for select to authenticated using (user_id::text = (select auth.uid())::text);
create policy mw_saves_insert_own on public.mw_saves
  for insert to authenticated with check (user_id::text = (select auth.uid())::text);
create policy mw_saves_update_own on public.mw_saves
  for update to authenticated
  using (user_id::text = (select auth.uid())::text)
  with check (user_id::text = (select auth.uid())::text);
create policy mw_saves_delete_own on public.mw_saves
  for delete to authenticated using (user_id::text = (select auth.uid())::text);
revoke all on public.mw_saves from anon;
grant select, insert, update, delete on public.mw_saves to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261226_milkyway_echoes_edit_signals_user_id.sql
-- ===============================================================================================================
alter table public.mw_signals
  add column if not exists user_id uuid default auth.uid() references auth.users(id) on delete cascade;
alter table public.mw_signals
  alter column user_id set default auth.uid();

alter table public.mw_echoes enable row level security;
drop policy if exists mw_echoes_update_own on public.mw_echoes;
create policy mw_echoes_update_own on public.mw_echoes
  for update to authenticated
  using (user_id::text = (select auth.uid())::text)
  with check (user_id::text = (select auth.uid())::text);
drop policy if exists mw_echoes_delete_own on public.mw_echoes;
create policy mw_echoes_delete_own on public.mw_echoes
  for delete to authenticated
  using (user_id::text = (select auth.uid())::text);
grant update (body), delete on public.mw_echoes to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261226_milkyway_post_delete_uuid_fix.sql
-- ===============================================================================================================
-- Make post ownership comparison UUID-to-UUID. This prevents text = uuid operator errors.
drop policy if exists mw_posts_delete on public.mw_posts;
create policy mw_posts_delete
on public.mw_posts
for delete
to authenticated
using (author_id = (select auth.uid()));

-- Legacy schemas may have child post_id columns stored as text. Cast the filter value
-- to the actual column type instead of allowing PostgreSQL to compare text with uuid.
create or replace function public.mw_cleanup_post_children()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  table_name text;
  column_type text;
begin
  foreach table_name in array array[
    'mw_signals', 'mw_saves', 'mw_echoes', 'mw_post_files',
    'mw_post_watermarks', 'mw_post_audience', 'mw_post_extras',
    'mw_comment_extras', 'mw_reposts', 'mw_post_notifications',
    'mw_post_views', 'mw_creator_pins', 'mw_echoes'
  ] loop
    if pg_catalog.to_regclass('public.' || table_name) is not null
      and pg_catalog.to_regclass('public.' || table_name)::oid is not null
    then
      select pg_catalog.format_type(a.atttypid, a.atttypmod)
      into column_type
      from pg_catalog.pg_attribute a
      where a.attrelid = ('public.' || table_name)::regclass
        and a.attname = 'post_id'
        and a.attnum > 0
        and not a.attisdropped;

      if column_type is not null then
        if column_type in ('text', 'character varying', 'character') then
          execute 'delete from public.' || table_name || ' where post_id = $1::text' using old.id;
        elsif column_type = 'uuid' then
          execute 'delete from public.' || table_name || ' where post_id = $1' using old.id;
        else
          execute 'delete from public.' || table_name
            || ' where post_id::text = $1::text' using old.id;
        end if;
      end if;
    end if;
  end loop;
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
-- supabase/migrations/20261227_milkyway_delete_post_rpc_uuid_fix.sql
-- ===============================================================================================================
-- Direct UUID-to-UUID delete policy. The text/uuid mismatch is avoided rather than cast implicitly.
drop policy if exists mw_posts_delete on public.mw_posts;
create policy mw_posts_delete
on public.mw_posts
for delete
to authenticated
using (author_id = auth.uid());

-- Owner-only RPC gives the app one exact uuid signature and avoids ambiguous PostgREST delete filters.
create or replace function public.mw_delete_post(p_post uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end;

  delete from public.mw_posts
  where id = p_post
    and author_id = auth.uid();

  return found;
end;
$$;

revoke all on function public.mw_delete_post(uuid) from public, anon;
grant execute on function public.mw_delete_post(uuid) to authenticated;

-- Hardening for installations where a legacy trigger compared text and uuid dynamically.
create or replace function public.mw_cleanup_post_children()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  child_table text;
  child_type text;
begin
  foreach child_table in array array[
    'mw_signals', 'mw_saves', 'mw_echoes', 'mw_post_files',
    'mw_post_watermarks', 'mw_post_audience', 'mw_post_extras',
    'mw_comment_extras', 'mw_reposts', 'mw_post_notifications',
    'mw_post_views', 'mw_creator_pins'
  ] loop
    if pg_catalog.to_regclass('public.' || child_table) is not null then
      select pg_catalog.format_type(attribute.atttypid, attribute.atttypmod)
      into child_type
      from pg_catalog.pg_attribute attribute
      where attribute.attrelid = ('public.' || child_table)::regclass
        and attribute.attname = 'post_id'
        and attribute.attnum > 0
        and not attribute.attisdropped;

      if child_type is not null then
        if child_type in ('text', 'character varying', 'character') then
          execute 'delete from public.' || child_table || ' where post_id = $1::text' using old.id;
        elsif child_type = 'uuid' then
          execute 'delete from public.' || child_table || ' where post_id = $1::uuid' using old.id;
        else
          execute 'delete from public.' || child_table || ' where post_id::text = $1::text' using old.id;
        end if;
      end if;
    end if;
  end loop;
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
-- supabase/migrations/20261227_milkyway_signals_sender_id.sql
-- ===============================================================================================================
alter table public.mw_signals
  add column if not exists sender_id uuid references auth.users(id) on delete cascade;
alter table public.mw_signals
  alter column sender_id set default auth.uid();

update public.mw_signals
set sender_id = user_id
where sender_id is null;

alter table public.mw_signals
  alter column sender_id set not null;

drop policy if exists mw_signals_insert_own on public.mw_signals;
create policy mw_signals_insert_own on public.mw_signals
  for insert to authenticated
  with check (
    sender_id::text = (select auth.uid())::text
    and user_id::text = (select auth.uid())::text
    and exists (select 1 from public.mw_posts p where p.id = mw_signals.post_id)
  );
grant insert on public.mw_signals to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261227_milkyway_upsert_conflict_keys.sql
-- ===============================================================================================================
do $$
begin
  if not exists (
    select 1
    from pg_index as index_info
    join pg_attribute as follower_column
      on follower_column.attrelid = index_info.indrelid
      and follower_column.attname = 'follower_id'
      and not follower_column.attisdropped
    join pg_attribute as following_column
      on following_column.attrelid = index_info.indrelid
      and following_column.attname = 'following_id'
      and not following_column.attisdropped
    where index_info.indrelid = 'public.mw_follows'::regclass
      and index_info.indisunique
      and index_info.indisvalid
      and index_info.indpred is null
      and index_info.indnkeyatts = 2
      and (
        (index_info.indkey[0] = follower_column.attnum and index_info.indkey[1] = following_column.attnum)
        or (index_info.indkey[0] = following_column.attnum and index_info.indkey[1] = follower_column.attnum)
      )
  ) then
    create unique index mw_follows_pair_upsert_key on public.mw_follows (follower_id, following_id);
  end if;

  if not exists (
    select 1
    from pg_index as index_info
    join pg_attribute as column_info
      on column_info.attrelid = index_info.indrelid
      and column_info.attname = 'id'
      and not column_info.attisdropped
    where index_info.indrelid = 'public.mw_profiles'::regclass
      and index_info.indisunique
      and index_info.indisvalid
      and index_info.indpred is null
      and index_info.indnkeyatts = 1
      and index_info.indkey[0] = column_info.attnum
  ) then
    create unique index mw_profiles_id_upsert_key on public.mw_profiles (id);
  end if;
end
$$;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261228_milkyway_signup_phone_claim.sql
-- ===============================================================================================================
-- Claim required signup phone numbers privately and reject duplicates atomically.

create or replace function public.mw_claim_signup_phone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  metadata jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  raw_phone text;
  digits text;
begin
  raw_phone := coalesce(
    nullif(btrim(metadata->>'mw_phone'), ''),
    nullif(btrim(metadata->>'whatsapp_phone'), '')
  );
  digits := regexp_replace(coalesce(raw_phone, ''), '\D', '', 'g');

  if raw_phone is null or raw_phone !~ '^\+?[1-9][0-9]{7,14}$' then
    raise exception 'MW_PHONE_INVALID' using errcode = '22023';
  end if;
  if nullif(metadata->>'phone_digits', '') is not null
    and regexp_replace(metadata->>'phone_digits', '\D', '', 'g') <> digits then
    raise exception 'MW_PHONE_INVALID' using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.mw_account_private account
    where account.phone_digits = digits
      and account.user_id <> new.id
    union all
    select 1
    from auth.users existing
    where existing.id <> new.id
      and (
        regexp_replace(coalesce(existing.phone, ''), '\D', '', 'g') = digits
        or regexp_replace(coalesce(existing.raw_user_meta_data->>'phone_digits', ''), '\D', '', 'g') = digits
        or regexp_replace(coalesce(existing.raw_user_meta_data->>'mw_phone', ''), '\D', '', 'g') = digits
        or regexp_replace(coalesce(existing.raw_user_meta_data->>'whatsapp_phone', ''), '\D', '', 'g') = digits
      )
  ) then
    raise exception 'MW_PHONE_ALREADY_REGISTERED'
      using errcode = '23505', constraint = 'mw_account_private_phone_idx';
  end if;

  insert into public.mw_account_private (user_id, phone, phone_digits, updated_at)
  values (new.id, '+' || digits, digits, now())
  on conflict (user_id) do update set
    phone = excluded.phone,
    phone_digits = excluded.phone_digits,
    updated_at = excluded.updated_at;
  return new;
end;
$$;

revoke all on function public.mw_claim_signup_phone() from public, anon, authenticated;
drop trigger if exists mw_claim_signup_phone on auth.users;
create trigger mw_claim_signup_phone
  after insert on auth.users
  for each row execute function public.mw_claim_signup_phone();

-- ===============================================================================================================
-- supabase/migrations/20261229_milkyway_post_video_storage_limit.sql
-- ===============================================================================================================
notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261230_milkyway_group_create_rpc_table_fix.sql
-- ===============================================================================================================
alter table public.mw_dm_groups
  add column if not exists caption text not null default '',
  add column if not exists description text not null default '',
  add column if not exists avatar_url text not null default '',
  add column if not exists join_mode text not null default 'invite_only',
  add column if not exists members_can_invite boolean not null default true;

alter table public.mw_dm_group_members
  add column if not exists join_status text not null default 'active',
  add column if not exists invited_by uuid references auth.users(id) on delete set null;

create or replace function public.mw_group_create_advanced(
  p_name text, p_caption text, p_description text, p_avatar_url text,
  p_join_mode text, p_members_can_invite boolean, p_members uuid[]
) returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  gid uuid;
  group_name text := btrim(coalesce(p_name, ''));
  mode text := coalesce(p_join_mode, 'invite_only');
  avatar text := btrim(coalesce(p_avatar_url, ''));
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if char_length(group_name) < 1 or char_length(group_name) > 70 then
    raise exception 'Group name must be 1-70 characters.' using errcode = '22023';
  end if;
  if mode not in ('open', 'request_approval', 'invite_only') then
    raise exception 'Invalid join mode.' using errcode = '22023';
  end if;
  if avatar <> '' and avatar !~* '^https://[^[:space:]]+$' then
    raise exception 'Group avatar must be an HTTPS URL.' using errcode = '22023';
  end if;
  insert into public.mw_dm_groups(name, caption, description, avatar_url, join_mode, members_can_invite, created_by)
  values (
    group_name, left(btrim(coalesce(p_caption, '')), 120),
    left(btrim(coalesce(p_description, '')), 1000), avatar, mode,
    coalesce(p_members_can_invite, true), me
  ) returning id into gid;
  insert into public.mw_dm_group_members(group_id, user_id, role, join_status)
    values (gid, me, 'admin', 'active');
  insert into public.mw_dm_group_members(group_id, user_id, role, join_status, invited_by)
    select gid, u.id, 'member',
      case when mode = 'invite_only' then 'invited' else 'active' end, me
    from auth.users u
    where u.id = any(coalesce(p_members, '{}'::uuid[])) and u.id <> me
      and not exists (
        select 1 from public.mw_blocks b
        where (b.blocker_id = me and b.blocked_id = u.id)
           or (b.blocker_id = u.id and b.blocked_id = me)
      )
    limit 255
    on conflict do nothing;
  return gid;
end $$;

revoke all on function public.mw_group_create_advanced(text, text, text, text, text, boolean, uuid[]) from public, anon;
grant execute on function public.mw_group_create_advanced(text, text, text, text, text, boolean, uuid[]) to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261231_milkyway_group_create_list_sync.sql
-- ===============================================================================================================
-- Keep the advanced group RPC aligned with the tables used by the group list and chat APIs.

alter table public.mw_dm_groups
  add column if not exists caption text not null default '',
  add column if not exists description text not null default '',
  add column if not exists avatar_url text not null default '',
  add column if not exists join_mode text not null default 'invite_only',
  add column if not exists members_can_invite boolean not null default true;

alter table public.mw_dm_group_members
  add column if not exists join_status text not null default 'active',
  add column if not exists invited_by uuid references auth.users(id) on delete set null;

create or replace function public.mw_group_create_advanced(
  p_name text, p_caption text, p_description text, p_avatar_url text,
  p_join_mode text, p_members_can_invite boolean, p_members uuid[]
) returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  gid uuid;
  group_name text := btrim(coalesce(p_name, ''));
  mode text := coalesce(p_join_mode, 'invite_only');
  avatar text := btrim(coalesce(p_avatar_url, ''));
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if char_length(group_name) < 1 or char_length(group_name) > 70 then
    raise exception 'Group name must be 1-70 characters.' using errcode = '22023';
  end if;
  if mode not in ('open', 'request_approval', 'invite_only') then
    raise exception 'Invalid join mode.' using errcode = '22023';
  end if;
  if avatar <> '' and avatar !~* '^https://[^[:space:]]+$' then
    raise exception 'Group avatar must be an HTTPS URL.' using errcode = '22023';
  end if;

  insert into public.mw_dm_groups (
    name, caption, description, avatar_url, join_mode, members_can_invite, created_by
  )
  values (
    group_name, left(btrim(coalesce(p_caption, '')), 120),
    left(btrim(coalesce(p_description, '')), 1000), avatar, mode,
    coalesce(p_members_can_invite, true), me
  )
  returning id into gid;

  insert into public.mw_dm_group_members (group_id, user_id, role, join_status)
  values (gid, me, 'admin', 'active')
  on conflict (group_id, user_id) do update
    set role = 'admin', join_status = 'active', invited_by = null;

  insert into public.mw_dm_group_members (group_id, user_id, role, join_status, invited_by)
  select gid, u.id, 'member',
    case when mode = 'invite_only' then 'invited' else 'active' end, me
  from auth.users u
  where u.id = any(coalesce(p_members, '{}'::uuid[]))
    and u.id <> me
    and not exists (
      select 1 from public.mw_blocks b
      where (b.blocker_id = me and b.blocked_id = u.id)
         or (b.blocker_id = u.id and b.blocked_id = me)
    )
  limit 255
  on conflict do nothing;

  return gid;
end
$$;

revoke all on function public.mw_group_create_advanced(
  text, text, text, text, text, boolean, uuid[]
) from public, anon;
grant execute on function public.mw_group_create_advanced(
  text, text, text, text, text, boolean, uuid[]
) to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20270101_milkyway_group_creator_leave.sql
-- ===============================================================================================================
create or replace function public.mw_group_leave(p_group uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  group_exists boolean;
  is_member boolean;
  was_admin boolean;
  was_creator boolean;
  successor uuid;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;

  select exists (
    select 1 from public.mw_dm_groups where id = p_group
  ), exists (
    select 1 from public.mw_dm_groups where id = p_group and created_by = me
  ) into group_exists, was_creator;
  if not group_exists then raise exception 'Group not found.' using errcode = 'P0002'; end if;

  select exists (
    select 1 from public.mw_dm_group_members
    where group_id = p_group and user_id = me
      and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
  ), exists (
    select 1 from public.mw_dm_group_members
    where group_id = p_group and user_id = me
      and role in ('admin', 'co_admin', 'owner')
      and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
  ) into is_member, was_admin;

  if not is_member and not was_creator then
    raise exception 'You are not in this group.' using errcode = '42501';
  end if;

  delete from public.mw_dm_group_members where group_id = p_group and user_id = me;

  if was_creator then
    select user_id into successor
    from public.mw_dm_group_members
    where group_id = p_group
      and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
    order by case when role in ('admin', 'co_admin', 'owner') then 0 else 1 end, joined_at, user_id
    limit 1;
  elsif was_admin and not exists (
    select 1 from public.mw_dm_group_members
    where group_id = p_group
      and join_status in ('active', 'approved')
      and role in ('admin', 'owner')
  ) then
    select user_id into successor
    from public.mw_dm_group_members
    where group_id = p_group
      and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
    order by joined_at, user_id
    limit 1;
  end if;

  if successor is not null then
    update public.mw_dm_group_members set role = 'admin'
    where group_id = p_group and user_id = successor;
    if was_creator then
      update public.mw_dm_groups set created_by = successor where id = p_group;
    end if;
  end if;

  if not exists (
    select 1 from public.mw_dm_group_members
    where group_id = p_group
      and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
  ) then
    delete from public.mw_dm_groups where id = p_group;
  end if;
end
$$;

revoke all on function public.mw_group_leave(uuid) from public, anon;
grant execute on function public.mw_group_leave(uuid) to authenticated;

notify pgrst, 'reload schema';

commit;

notify pgrst, 'reload schema';

