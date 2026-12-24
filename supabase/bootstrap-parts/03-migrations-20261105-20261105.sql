-- QUNDA clean-project bootstrap part 3 of 12: Migrations 20261105 through 20261105.

-- Run one file at a time in numeric order. If a part fails, stop before running later parts.



begin;

-- ===============================================================================================================
-- supabase/migrations/20261105_milkyway_api_groups.sql
-- ===============================================================================================================
-- MilkyWay group chats: settings, roles, removal/blocking, leave and delete.
-- Idempotent. All functions check auth.uid() themselves and are executable by authenticated users only.
alter table public.mw_dm_groups add column if not exists caption text not null default '';
alter table public.mw_dm_groups add column if not exists description text not null default '';

create table if not exists public.mw_dm_group_blocks (
  group_id uuid not null references public.mw_dm_groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  blocked_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key(group_id, user_id)
);
alter table public.mw_dm_group_blocks enable row level security;
drop policy if exists mw_dm_group_blocks_read on public.mw_dm_group_blocks;
create policy mw_dm_group_blocks_read on public.mw_dm_group_blocks for select to authenticated
  using (public.mw_dm_is_group_admin(mw_dm_group_blocks.group_id, auth.uid()));

-- Creates a group, makes the caller admin and adds the initial members in one transaction.
create or replace function public.mw_group_create(p_name text, p_caption text, p_description text, p_members uuid[])
returns uuid language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); gid uuid; n text := btrim(coalesce(p_name, ''));
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if char_length(n) < 1 or char_length(n) > 70 then raise exception 'Group name must be 1-70 characters.' using errcode = '22023'; end if;
  insert into public.mw_dm_groups(name, caption, description, created_by)
    values (n, left(btrim(coalesce(p_caption, '')), 120), left(btrim(coalesce(p_description, '')), 1000), me)
    returning id into gid;
  insert into public.mw_dm_group_members(group_id, user_id, role) values (gid, me, 'admin');
  insert into public.mw_dm_group_members(group_id, user_id, role)
    select gid, u.id, 'member' from auth.users u
    where u.id = any(coalesce(p_members, '{}'::uuid[])) and u.id <> me
      and not exists (select 1 from public.mw_blocks b where (b.blocker_id = me and b.blocked_id = u.id) or (b.blocker_id = u.id and b.blocked_id = me))
    limit 255
    on conflict do nothing;
  return gid;
end $$;

create or replace function public.mw_group_update(p_group uuid, p_name text, p_caption text, p_description text)
returns void language plpgsql security definer set search_path = public as $$
declare n text := btrim(coalesce(p_name, ''));
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if not public.mw_dm_is_group_admin(p_group, auth.uid()) then raise exception 'Only admins can edit the group.' using errcode = '42501'; end if;
  if char_length(n) < 1 or char_length(n) > 70 then raise exception 'Group name must be 1-70 characters.' using errcode = '22023'; end if;
  update public.mw_dm_groups set name = n, caption = left(btrim(coalesce(p_caption, '')), 120), description = left(btrim(coalesce(p_description, '')), 1000)
    where id = p_group;
end $$;

-- Returns the number of people actually added (blocked, already-member and mw_blocks pairs are skipped).
create or replace function public.mw_group_add_members(p_group uuid, p_users uuid[])
returns integer language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); room integer; added integer := 0;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if not public.mw_dm_is_group_admin(p_group, me) then raise exception 'Only admins can add members.' using errcode = '42501'; end if;
  select 256 - count(*) into room from public.mw_dm_group_members where group_id = p_group;
  if room <= 0 then raise exception 'This group is full.' using errcode = '22023'; end if;
  with ins as (
    insert into public.mw_dm_group_members(group_id, user_id, role)
    select p_group, u.id, 'member' from auth.users u
    where u.id = any(coalesce(p_users, '{}'::uuid[]))
      and not exists (select 1 from public.mw_dm_group_blocks g where g.group_id = p_group and g.user_id = u.id)
      and not exists (select 1 from public.mw_blocks b where (b.blocker_id = me and b.blocked_id = u.id) or (b.blocker_id = u.id and b.blocked_id = me))
    limit room
    on conflict do nothing
    returning 1)
  select count(*) into added from ins;
  return added;
end $$;

create or replace function public.mw_group_set_role(p_group uuid, p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); creator uuid;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if p_role not in ('admin', 'member') then raise exception 'Invalid role.' using errcode = '22023'; end if;
  if not public.mw_dm_is_group_admin(p_group, me) then raise exception 'Only admins can change roles.' using errcode = '42501'; end if;
  select created_by into creator from public.mw_dm_groups where id = p_group;
  if p_role = 'member' and p_user = creator and me <> creator then raise exception 'The creator cannot be demoted.' using errcode = '42501'; end if;
  if p_role = 'member' and p_user = me and not exists (select 1 from public.mw_dm_group_members where group_id = p_group and user_id <> me and role = 'admin') then
    raise exception 'Promote another admin first.' using errcode = '22023';
  end if;
  update public.mw_dm_group_members set role = p_role where group_id = p_group and user_id = p_user;
  if not found then raise exception 'Not a member.' using errcode = '22023'; end if;
end $$;

create or replace function public.mw_group_remove_member(p_group uuid, p_user uuid, p_block boolean)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); creator uuid;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if not public.mw_dm_is_group_admin(p_group, me) then raise exception 'Only admins can remove members.' using errcode = '42501'; end if;
  if p_user = me then raise exception 'Use leave instead.' using errcode = '22023'; end if;
  select created_by into creator from public.mw_dm_groups where id = p_group;
  if p_user = creator then raise exception 'The creator cannot be removed.' using errcode = '42501'; end if;
  delete from public.mw_dm_group_members where group_id = p_group and user_id = p_user;
  if coalesce(p_block, false) then
    insert into public.mw_dm_group_blocks(group_id, user_id, blocked_by) values (p_group, p_user, me) on conflict do nothing;
  end if;
end $$;

create or replace function public.mw_group_unblock(p_group uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if not public.mw_dm_is_group_admin(p_group, auth.uid()) then raise exception 'Only admins can unblock.' using errcode = '42501'; end if;
  delete from public.mw_dm_group_blocks where group_id = p_group and user_id = p_user;
end $$;

-- Leaves the group; if the last admin leaves, the longest-standing member is promoted. An empty group is deleted.
create or replace function public.mw_group_leave(p_group uuid)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); was_admin boolean; successor uuid;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  select role = 'admin' into was_admin from public.mw_dm_group_members where group_id = p_group and user_id = me;
  if was_admin is null then raise exception 'You are not in this group.' using errcode = '42501'; end if;
  delete from public.mw_dm_group_members where group_id = p_group and user_id = me;
  if was_admin and not exists (select 1 from public.mw_dm_group_members where group_id = p_group and role = 'admin') then
    select user_id into successor from public.mw_dm_group_members where group_id = p_group order by joined_at, user_id limit 1;
    if successor is not null then
      update public.mw_dm_group_members set role = 'admin' where group_id = p_group and user_id = successor;
    end if;
  end if;
  if not exists (select 1 from public.mw_dm_group_members where group_id = p_group) then
    delete from public.mw_dm_groups where id = p_group;
  end if;
end $$;

create or replace function public.mw_group_delete(p_group uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if not (public.mw_dm_is_group_admin(p_group, auth.uid()) or exists (select 1 from public.mw_dm_groups where id = p_group and created_by = auth.uid())) then
    raise exception 'Only admins can delete the group.' using errcode = '42501';
  end if;
  delete from public.mw_dm_groups where id = p_group;
end $$;

revoke all on function public.mw_group_create(text, text, text, uuid[]) from public, anon;
revoke all on function public.mw_group_update(uuid, text, text, text) from public, anon;
revoke all on function public.mw_group_add_members(uuid, uuid[]) from public, anon;
revoke all on function public.mw_group_set_role(uuid, uuid, text) from public, anon;
revoke all on function public.mw_group_remove_member(uuid, uuid, boolean) from public, anon;
revoke all on function public.mw_group_unblock(uuid, uuid) from public, anon;
revoke all on function public.mw_group_leave(uuid) from public, anon;
revoke all on function public.mw_group_delete(uuid) from public, anon;
grant execute on function public.mw_group_create(text, text, text, uuid[]) to authenticated;
grant execute on function public.mw_group_update(uuid, text, text, text) to authenticated;
grant execute on function public.mw_group_add_members(uuid, uuid[]) to authenticated;
grant execute on function public.mw_group_set_role(uuid, uuid, text) to authenticated;
grant execute on function public.mw_group_remove_member(uuid, uuid, boolean) to authenticated;
grant execute on function public.mw_group_unblock(uuid, uuid) to authenticated;
grant execute on function public.mw_group_leave(uuid) to authenticated;
grant execute on function public.mw_group_delete(uuid) to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261105_milkyway_api_notifications.sql
-- ===============================================================================================================
create table if not exists public.mw_notification_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  live_enabled boolean not null default true,
  sound_enabled boolean not null default true,
  language text not null default 'en' check (char_length(language) between 2 and 12),
  updated_at timestamptz not null default now()
);

create table if not exists public.mw_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null check (char_length(endpoint) between 10 and 2048),
  p256dh text not null check (char_length(p256dh) <= 256),
  auth text not null check (char_length(auth) <= 256),
  created_at timestamptz not null default now(),
  unique (user_id, endpoint)
);

create table if not exists public.mw_live_alerts (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references auth.users(id) on delete cascade,
  host_id uuid not null references auth.users(id) on delete cascade,
  room_name text not null,
  host_name text,
  title text,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (recipient_id, room_name)
);
create index if not exists mw_live_alerts_recipient_idx on public.mw_live_alerts (recipient_id, created_at desc);

alter table public.mw_notification_preferences enable row level security;
alter table public.mw_push_subscriptions enable row level security;
alter table public.mw_live_alerts enable row level security;

drop policy if exists mw_notification_preferences_owner on public.mw_notification_preferences;
create policy mw_notification_preferences_owner on public.mw_notification_preferences for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists mw_push_subscriptions_owner on public.mw_push_subscriptions;
create policy mw_push_subscriptions_owner on public.mw_push_subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists mw_live_alerts_read on public.mw_live_alerts;
create policy mw_live_alerts_read on public.mw_live_alerts for select to authenticated using (recipient_id = auth.uid());
drop policy if exists mw_live_alerts_mark_read on public.mw_live_alerts;
create policy mw_live_alerts_mark_read on public.mw_live_alerts for update to authenticated
  using (recipient_id = auth.uid()) with check (recipient_id = auth.uid());
drop policy if exists mw_live_alerts_delete on public.mw_live_alerts;
create policy mw_live_alerts_delete on public.mw_live_alerts for delete to authenticated using (recipient_id = auth.uid());

revoke all on public.mw_notification_preferences, public.mw_push_subscriptions, public.mw_live_alerts from anon, authenticated;
grant select, insert, update, delete on public.mw_notification_preferences, public.mw_push_subscriptions to authenticated;
grant select, delete on public.mw_live_alerts to authenticated;
grant update (read_at) on public.mw_live_alerts to authenticated;

-- Alerts are only ever created here, and only by the owner of a live room.
create or replace function public.mw_live_announce(p_room text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  live record;
  cursor_id uuid := null;
  batch_ids uuid[];
  added integer;
  total integer := 0;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  select s.host_id, s.host_name, s.title into live
  from public.mw_video_live_sessions s
  where s.room_name = p_room and s.host_id = me and s.is_live
  limit 1;
  if not found then raise exception 'Not allowed.' using errcode = '42501'; end if;
  loop
    select coalesce(array_agg(r.recipient_id order by r.recipient_id), '{}') into batch_ids
    from public.mw_live_notification_recipients(me, cursor_id) r;
    exit when coalesce(array_length(batch_ids, 1), 0) = 0;
    insert into public.mw_live_alerts (recipient_id, host_id, room_name, host_name, title)
    select t.id, me, p_room, live.host_name, live.title
    from unnest(batch_ids) as t(id)
    where coalesce((select pref.live_enabled from public.mw_notification_preferences pref where pref.user_id = t.id), true)
    on conflict (recipient_id, room_name) do nothing;
    get diagnostics added = row_count;
    total := total + added;
    cursor_id := batch_ids[array_length(batch_ids, 1)];
    exit when array_length(batch_ids, 1) < 500;
  end loop;
  return jsonb_build_object('complete', true, 'notified', total);
end;
$$;
revoke all on function public.mw_live_announce(text) from public;
grant execute on function public.mw_live_announce(text) to authenticated;

-- ===============================================================================================================
-- supabase/migrations/20261105_milkyway_api_social.sql
-- ===============================================================================================================
-- MilkyWay social + gallery API: post details, comment details, reposts, post audiences and documents.
-- Idempotent. Every function checks auth.uid() itself and is executable by the roles that need it only.
create extension if not exists pgcrypto;

-- Visibility of a post for the current caller: "only_me" and "followers" posts are gated by an audience row.
create table if not exists public.mw_post_audience (
  post_id uuid primary key references public.mw_posts(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  audience text not null check (audience in ('followers', 'only_me')),
  updated_at timestamptz not null default now()
);
alter table public.mw_post_audience enable row level security;
drop policy if exists mw_post_audience_owner_read on public.mw_post_audience;
create policy mw_post_audience_owner_read on public.mw_post_audience for select to authenticated using (owner_id = auth.uid());

create or replace function public.mw_post_visible(p_post uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select case a.audience
      when 'only_me' then auth.uid() is not null and a.owner_id = auth.uid()
      when 'followers' then auth.uid() is not null and (a.owner_id = auth.uid()
        or exists (select 1 from public.mw_follows f where f.follower_id = auth.uid() and f.following_id = a.owner_id))
      else true end
    from public.mw_post_audience a where a.post_id = p_post
  ), true)
$$;
grant execute on function public.mw_post_visible(uuid) to anon, authenticated;

-- Posts that are not visible to the caller disappear from every select, on top of the existing policies.
drop policy if exists mw_posts_audience_gate on public.mw_posts;
create policy mw_posts_audience_gate on public.mw_posts as restrictive for select using (public.mw_post_visible(id));

create or replace function public.mw_set_post_audience(p_post uuid, p_audience text)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if p_audience not in ('everyone', 'followers', 'only_me') then raise exception 'Invalid audience.' using errcode = '22023'; end if;
  if not exists (select 1 from public.mw_posts p where p.id = p_post and p.author_id::text = me::text) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if p_audience = 'everyone' then
    delete from public.mw_post_audience where post_id = p_post;
  else
    insert into public.mw_post_audience(post_id, owner_id, audience) values (p_post, me, p_audience)
    on conflict (post_id) do update set audience = excluded.audience, updated_at = now();
  end if;
end $$;
revoke all on function public.mw_set_post_audience(uuid, text) from public, anon;
grant execute on function public.mw_set_post_audience(uuid, text) to authenticated;

-- Audience rows for the given posts, with whether the caller may see each one.
create or replace function public.mw_post_audiences(p_ids uuid[])
returns table(post_id uuid, owner_id uuid, audience text, can_see boolean)
language sql stable security definer set search_path = public as $$
  select a.post_id, a.owner_id, a.audience, public.mw_post_visible(a.post_id)
  from public.mw_post_audience a where a.post_id = any(coalesce(p_ids, '{}'::uuid[])) limit 200
$$;
grant execute on function public.mw_post_audiences(uuid[]) to anon, authenticated;

create or replace function public.mw_owner_audiences(p_owner uuid)
returns table(post_id uuid, owner_id uuid, audience text, can_see boolean)
language sql stable security definer set search_path = public as $$
  select a.post_id, a.owner_id, a.audience, public.mw_post_visible(a.post_id)
  from public.mw_post_audience a where a.owner_id = p_owner order by a.updated_at desc limit 500
$$;
grant execute on function public.mw_owner_audiences(uuid) to anon, authenticated;

-- Extra photos, people tags and a place on a post.
create table if not exists public.mw_post_extras (
  post_id uuid primary key references public.mw_posts(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  location text not null default '' check (char_length(location) <= 120),
  tags jsonb not null default '[]'::jsonb,
  media jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.mw_post_extras enable row level security;
drop policy if exists mw_post_extras_read on public.mw_post_extras;
create policy mw_post_extras_read on public.mw_post_extras for select to anon, authenticated
  using (exists (select 1 from public.mw_posts p where p.id = mw_post_extras.post_id));
drop policy if exists mw_post_extras_insert on public.mw_post_extras;
create policy mw_post_extras_insert on public.mw_post_extras for insert to authenticated
  with check (owner_id = auth.uid() and exists (select 1 from public.mw_posts p where p.id = mw_post_extras.post_id and p.author_id::text = auth.uid()::text));
drop policy if exists mw_post_extras_update on public.mw_post_extras;
create policy mw_post_extras_update on public.mw_post_extras for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists mw_post_extras_delete on public.mw_post_extras;
create policy mw_post_extras_delete on public.mw_post_extras for delete to authenticated using (owner_id = auth.uid());
grant select on public.mw_post_extras to anon;
grant select, insert, update, delete on public.mw_post_extras to authenticated;

-- Replies, people tags and attachments on a comment.
create table if not exists public.mw_comment_extras (
  comment_id uuid primary key references public.mw_echoes(id) on delete cascade,
  post_id uuid not null references public.mw_posts(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  parent_id uuid references public.mw_echoes(id) on delete set null,
  tags jsonb not null default '[]'::jsonb,
  media jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists mw_comment_extras_post_idx on public.mw_comment_extras(post_id);
alter table public.mw_comment_extras enable row level security;
drop policy if exists mw_comment_extras_read on public.mw_comment_extras;
create policy mw_comment_extras_read on public.mw_comment_extras for select to anon, authenticated
  using (exists (select 1 from public.mw_posts p where p.id = mw_comment_extras.post_id));
drop policy if exists mw_comment_extras_insert on public.mw_comment_extras;
create policy mw_comment_extras_insert on public.mw_comment_extras for insert to authenticated
  with check (owner_id = auth.uid() and exists (select 1 from public.mw_echoes e where e.id = mw_comment_extras.comment_id and e.user_id::text = auth.uid()::text));
drop policy if exists mw_comment_extras_update on public.mw_comment_extras;
create policy mw_comment_extras_update on public.mw_comment_extras for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists mw_comment_extras_delete on public.mw_comment_extras;
create policy mw_comment_extras_delete on public.mw_comment_extras for delete to authenticated using (owner_id = auth.uid());
grant select on public.mw_comment_extras to anon;
grant select, insert, update, delete on public.mw_comment_extras to authenticated;

-- Reposts: a copy of the post in the reposter's feed, plus a pointer to the original.
create table if not exists public.mw_reposts (
  post_id uuid primary key references public.mw_posts(id) on delete cascade,
  original_post_id uuid not null references public.mw_posts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  original_author_id text,
  original_author_name text,
  created_at timestamptz not null default now(),
  unique (user_id, original_post_id)
);
alter table public.mw_reposts enable row level security;
drop policy if exists mw_reposts_read on public.mw_reposts;
create policy mw_reposts_read on public.mw_reposts for select to anon, authenticated
  using (exists (select 1 from public.mw_posts p where p.id = mw_reposts.post_id));
grant select on public.mw_reposts to anon, authenticated;

create or replace function public.mw_repost(p_post uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  src public.mw_posts%rowtype;
  link public.mw_reposts%rowtype;
  orig_id uuid; orig_author text; orig_name text; my_name text; nid uuid;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  select * into src from public.mw_posts where id = p_post;
  if not found or not public.mw_post_visible(src.id) then raise exception 'Post not found.' using errcode = '22023'; end if;
  if src.author_id::text = me::text then raise exception 'You cannot repost your own post.' using errcode = '22023'; end if;
  if exists (select 1 from public.mw_blocks b where (b.blocker_id = me and b.blocked_id::text = src.author_id::text) or (b.blocker_id::text = src.author_id::text and b.blocked_id = me)) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into link from public.mw_reposts where post_id = src.id;
  if found then orig_id := link.original_post_id; orig_author := link.original_author_id; orig_name := link.original_author_name;
  else
    orig_id := src.id; orig_author := src.author_id::text;
    select coalesce(nullif(p.username, ''), p.display_name) into orig_name from public.mw_profiles p where p.id::text = src.author_id::text;
    orig_name := coalesce(orig_name, src.author_name);
  end if;
  if exists (select 1 from public.mw_reposts r where r.user_id = me and r.original_post_id = orig_id) then
    raise exception 'Already reposted.' using errcode = '23505';
  end if;
  select display_name into my_name from public.mw_profiles where id = me;
  insert into public.mw_posts(author_id, author_name, caption, media_url, media_type)
    values (me, coalesce(my_name, 'Msafiri'), src.caption, src.media_url, src.media_type) returning id into nid;
  insert into public.mw_reposts(post_id, original_post_id, user_id, original_author_id, original_author_name)
    values (nid, orig_id, me, orig_author, left(coalesce(orig_name, ''), 120));
  return nid;
end $$;
revoke all on function public.mw_repost(uuid) from public, anon;
grant execute on function public.mw_repost(uuid) to authenticated;

-- Documents (pdf, office files, text) attached to posts. The files themselves live in a private storage bucket.
create table if not exists public.mw_post_files (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null,
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 180),
  size bigint not null default 0 check (size >= 0),
  mime text not null default 'application/octet-stream',
  key text not null unique,
  created_at timestamptz not null default now()
);
create index if not exists mw_post_files_post_idx on public.mw_post_files(post_id);
create index if not exists mw_post_files_owner_idx on public.mw_post_files(owner_id, created_at desc);
alter table public.mw_post_files enable row level security;
drop policy if exists mw_post_files_read on public.mw_post_files;
create policy mw_post_files_read on public.mw_post_files for select to anon, authenticated
  using (owner_id = auth.uid() or exists (select 1 from public.mw_posts p where p.id = mw_post_files.post_id));
drop policy if exists mw_post_files_insert on public.mw_post_files;
create policy mw_post_files_insert on public.mw_post_files for insert to authenticated
  with check (owner_id = auth.uid() and key like auth.uid()::text || '/%');
drop policy if exists mw_post_files_delete on public.mw_post_files;
create policy mw_post_files_delete on public.mw_post_files for delete to authenticated using (owner_id = auth.uid());
grant select on public.mw_post_files to anon;
grant select, insert, delete on public.mw_post_files to authenticated;



commit;

notify pgrst, 'reload schema';

