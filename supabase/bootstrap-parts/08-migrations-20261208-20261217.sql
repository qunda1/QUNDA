-- QUNDA clean-project bootstrap part 8 of 12: Migrations 20261208 through 20261217.

-- Run one file at a time in numeric order. If a part fails, stop before running later parts.



begin;

-- ===============================================================================================================
-- supabase/migrations/20261208_milkyway_dm_media_notes.sql
-- ===============================================================================================================
alter table public.mw_messages
  add column if not exists message_type text not null default 'text',
  add column if not exists media_url text not null default '',
  add column if not exists media_type text not null default '',
  add column if not exists media_metadata jsonb not null default '{}'::jsonb,
  add column if not exists view_once boolean not null default false,
  add column if not exists viewed_at timestamptz,
  add column if not exists viewed_by uuid references auth.users(id) on delete set null;

alter table public.mw_dm_group_messages
  add column if not exists message_type text not null default 'text',
  add column if not exists media_url text not null default '',
  add column if not exists media_type text not null default '',
  add column if not exists media_metadata jsonb not null default '{}'::jsonb,
  add column if not exists view_once boolean not null default false,
  add column if not exists viewed_at timestamptz,
  add column if not exists viewed_by uuid references auth.users(id) on delete set null;

alter table public.mw_messages drop constraint if exists mw_messages_message_type_check;
alter table public.mw_messages add constraint mw_messages_message_type_check
  check (message_type in ('text', 'image', 'video', 'voice_note', 'video_note', 'audio'));
alter table public.mw_dm_group_messages drop constraint if exists mw_dm_group_messages_message_type_check;
alter table public.mw_dm_group_messages add constraint mw_dm_group_messages_message_type_check
  check (message_type in ('text', 'image', 'video', 'voice_note', 'video_note', 'audio'));

create table if not exists public.mw_dm_ephemeral_payloads (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null unique,
  group_id uuid references public.mw_dm_groups(id) on delete cascade,
  body text not null default '',
  bucket text not null default '',
  object_path text not null default '',
  content_type text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  check ((bucket = '' and object_path = '' and content_type = '')
      or (bucket = 'mw-dm-ephemeral' and object_path <> '' and content_type <> ''))
);
alter table public.mw_dm_ephemeral_payloads enable row level security;
revoke all on public.mw_dm_ephemeral_payloads from public, anon, authenticated;

create or replace function public.mw_dm_ephemeral_media_allowed(p_bucket text, p_path text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select coalesce(auth.uid() is not null and p_bucket = 'mw-dm-ephemeral' and (
    exists (
      select 1 from public.mw_dm_ephemeral_payloads p
      join public.mw_messages m on m.id = p.message_id
      where p.bucket = p_bucket and p.object_path = p_path
        and p.group_id is null and m.viewed_by = auth.uid()
        and (m.sender_id = auth.uid() or m.receiver_id = auth.uid())
    )
    or exists (
      select 1 from public.mw_dm_ephemeral_payloads p
      join public.mw_dm_group_messages m on m.id = p.message_id and m.group_id = p.group_id
      where p.bucket = p_bucket and p.object_path = p_path
        and public.mw_dm_is_group_member(m.group_id, auth.uid())
        and m.viewed_by = auth.uid()
    )
  ), false)
$$;
revoke all on function public.mw_dm_ephemeral_media_allowed(text, text) from public, anon;
grant execute on function public.mw_dm_ephemeral_media_allowed(text, text) to authenticated;

drop policy if exists mw_messages_delete_sender on public.mw_messages;
create policy mw_messages_delete_sender on public.mw_messages for delete to authenticated
  using (sender_id = auth.uid() and not view_once);
drop policy if exists mw_dm_group_messages_delete on public.mw_dm_group_messages;
create policy mw_dm_group_messages_delete on public.mw_dm_group_messages for delete to authenticated
  using (sender_id = auth.uid() and not view_once);

create or replace function public.mw_message_send_once(
  p_receiver uuid, p_group uuid, p_id uuid, p_body text, p_type text,
  p_bucket text, p_path text, p_content_type text, p_metadata jsonb
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  text_body text := btrim(coalesce(p_body, ''));
  kind text := coalesce(p_type, 'text');
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if p_id is null then raise exception 'Invalid message ID.' using errcode = '22023'; end if;
  if kind not in ('text', 'image', 'video', 'voice_note', 'video_note', 'audio') then
    raise exception 'Invalid media type.' using errcode = '22023';
  end if;
  if length(text_body) > 12000 then raise exception 'Message is too long.' using errcode = '22023'; end if;
  if p_group is not null and length(text_body) > 4000 then raise exception 'Message is too long.' using errcode = '22023'; end if;
  if coalesce(p_bucket, '') <> '' and (
    p_bucket <> 'mw-dm-ephemeral'
    or coalesce(p_path, '') !~ ('^' || me::text || '/' || p_id::text || '\.[A-Za-z0-9]{1,10}$')
    or coalesce(p_content_type, '') !~ '^(image|video|audio)/[A-Za-z0-9.+-]+$'
  ) then raise exception 'Invalid private media upload.' using errcode = '22023'; end if;
  if kind = 'text' and text_body = '' then raise exception 'Write a message first.' using errcode = '22023'; end if;
  if kind <> 'text' and (coalesce(p_path, '') = '' or coalesce(p_bucket, '') = '') then
    raise exception 'Media is missing.' using errcode = '22023';
  end if;

  if p_group is null then
    if p_receiver is null or p_receiver = me then raise exception 'Invalid conversation.' using errcode = '22023'; end if;
    insert into public.mw_messages(
      id, sender_id, receiver_id, body, message_type, media_type, media_metadata, view_once
    ) values (
      p_id, me, p_receiver,
      case when kind = 'text' then 'View-once message' else 'View-once media' end,
      kind, coalesce(p_content_type, ''), coalesce(p_metadata, '{}'::jsonb), true
    );
    insert into public.mw_dm_ephemeral_payloads(message_id, body, bucket, object_path, content_type, metadata)
      values (p_id, text_body, coalesce(p_bucket, ''), coalesce(p_path, ''), coalesce(p_content_type, ''), coalesce(p_metadata, '{}'::jsonb));
  else
    if not public.mw_dm_is_group_member(p_group, me) then
      raise exception 'Join this group before sending messages.' using errcode = '42501';
    end if;
    insert into public.mw_dm_group_messages(
      id, group_id, sender_id, body, message_type, media_type, media_metadata, view_once
    ) values (
      p_id, p_group, me,
      case when kind = 'text' then 'View-once message' else 'View-once media' end,
      kind, coalesce(p_content_type, ''), coalesce(p_metadata, '{}'::jsonb), true
    );
    insert into public.mw_dm_ephemeral_payloads(message_id, group_id, body, bucket, object_path, content_type, metadata)
      values (p_id, p_group, text_body, coalesce(p_bucket, ''), coalesce(p_path, ''), coalesce(p_content_type, ''), coalesce(p_metadata, '{}'::jsonb));
  end if;
  return jsonb_build_object(
    'id', p_id, 'sender_id', me, 'receiver_id', p_receiver, 'group_id', p_group,
    'body', case when kind = 'text' then 'View-once message' else 'View-once media' end,
    'message_type', kind, 'media_type', coalesce(p_content_type, ''),
    'media_metadata', coalesce(p_metadata, '{}'::jsonb), 'view_once', true,
    'created_at', now()
  );
end $$;

create or replace function public.mw_message_consume_once(p_id uuid, p_group uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  message_row jsonb;
  payload_row jsonb;
  sender uuid;
  recipient uuid;
  viewed timestamptz;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if p_group is null then
    select to_jsonb(m), m.sender_id, m.receiver_id, m.viewed_at
      into message_row, sender, recipient, viewed
      from public.mw_messages m where m.id = p_id for update;
    if message_row is null or recipient <> me or sender = me then
      raise exception 'Message not found.' using errcode = 'P0002';
    end if;
  else
    if not public.mw_dm_is_group_member(p_group, me) then
      raise exception 'You are not a group member.' using errcode = '42501';
    end if;
    select to_jsonb(m), m.sender_id, null::uuid, m.viewed_at
      into message_row, sender, recipient, viewed
      from public.mw_dm_group_messages m
      where m.id = p_id and m.group_id = p_group for update;
    if message_row is null or sender = me then raise exception 'Message not found.' using errcode = 'P0002'; end if;
  end if;
  if not coalesce((message_row->>'view_once')::boolean, false) or viewed is not null then
    raise exception 'This message has already been viewed.' using errcode = 'P0002';
  end if;
  select to_jsonb(p) into payload_row from public.mw_dm_ephemeral_payloads p where p.message_id = p_id;
  if payload_row is null then raise exception 'This message is no longer available.' using errcode = 'P0002'; end if;
  if p_group is null then
    update public.mw_messages set viewed_at = now(), viewed_by = me where id = p_id;
  else
    update public.mw_dm_group_messages set viewed_at = now(), viewed_by = me where id = p_id and group_id = p_group;
  end if;
  return jsonb_build_object('message', message_row, 'payload', payload_row);
end $$;

create or replace function public.mw_message_complete_once(p_id uuid, p_group uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if p_group is null then
    if not exists (select 1 from public.mw_messages where id = p_id and viewed_by = me and view_once) then
      raise exception 'Message is no longer available.' using errcode = 'P0002';
    end if;
    delete from public.mw_dm_ephemeral_payloads where message_id = p_id;
    delete from public.mw_messages where id = p_id and viewed_by = me and view_once;
  else
    if not exists (
      select 1 from public.mw_dm_group_messages
      where id = p_id and group_id = p_group and viewed_by = me and view_once
    ) then raise exception 'Message is no longer available.' using errcode = 'P0002'; end if;
    delete from public.mw_dm_ephemeral_payloads where message_id = p_id and group_id = p_group;
    delete from public.mw_dm_group_messages where id = p_id and group_id = p_group and viewed_by = me and view_once;
  end if;
  if not found then raise exception 'Message is no longer available.' using errcode = 'P0002'; end if;
end $$;

create or replace function public.mw_message_release_once(p_id uuid, p_group uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if p_group is null then
    update public.mw_messages set viewed_at = null, viewed_by = null
      where id = p_id and viewed_by = me and view_once;
  else
    update public.mw_dm_group_messages set viewed_at = null, viewed_by = null
      where id = p_id and group_id = p_group and viewed_by = me and view_once;
  end if;
end $$;

revoke all on function public.mw_message_send_once(uuid, uuid, uuid, text, text, text, text, text, jsonb) from public, anon;
revoke all on function public.mw_dm_ephemeral_media_allowed(text, text) from public, anon;
revoke all on function public.mw_message_consume_once(uuid, uuid) from public, anon;
revoke all on function public.mw_message_complete_once(uuid, uuid) from public, anon;
revoke all on function public.mw_message_release_once(uuid, uuid) from public, anon;
grant execute on function public.mw_message_send_once(uuid, uuid, uuid, text, text, text, text, text, jsonb) to authenticated;
grant execute on function public.mw_dm_ephemeral_media_allowed(text, text) to authenticated;
grant execute on function public.mw_message_consume_once(uuid, uuid) to authenticated;
grant execute on function public.mw_message_complete_once(uuid, uuid) to authenticated;
grant execute on function public.mw_message_release_once(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261209_milkyway_watch_party.sql
-- ===============================================================================================================
-- Authorize private Watch Together Realtime channels only for current DM/group participants.

create or replace function public.mw_watch_party_channel_access(p_topic text, p_user uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  channel_parts text[] := string_to_array(coalesce(p_topic, ''), ':');
  conversation_id uuid;
  other_user uuid;
begin
  if p_user is null
    or channel_parts[1] <> 'mw-watch'
  then
    return false;
  end if;

  if channel_parts[2] = 'dm' then
    if array_length(channel_parts, 1) <> 4
      or channel_parts[3] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or channel_parts[4] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then
      return false;
    end if;
    conversation_id := channel_parts[3]::uuid;
    other_user := channel_parts[4]::uuid;
    if conversation_id >= other_user or p_user not in (conversation_id, other_user) then
      return false;
    end if;
    other_user := case when p_user = conversation_id then other_user else conversation_id end;
    return exists (
      select 1
      from public.mw_messages message
      where (message.sender_id = p_user and message.receiver_id = other_user)
        or (message.sender_id = other_user and message.receiver_id = p_user)
    );
  end if;
  if channel_parts[2] = 'group' then
    if array_length(channel_parts, 1) <> 3
      or channel_parts[3] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then
      return false;
    end if;
    conversation_id := channel_parts[3]::uuid;
    return public.mw_dm_is_group_member(conversation_id, p_user);
  end if;
  return false;
end
$$;

revoke all on function public.mw_watch_party_channel_access(text, uuid) from public, anon;
grant execute on function public.mw_watch_party_channel_access(text, uuid) to authenticated;

drop policy if exists mw_watch_party_read on realtime.messages;
create policy mw_watch_party_read on realtime.messages
  for select to authenticated
  using (public.mw_watch_party_channel_access(realtime.topic(), auth.uid()));

drop policy if exists mw_watch_party_write on realtime.messages;
create policy mw_watch_party_write on realtime.messages
  for insert to authenticated
  with check (public.mw_watch_party_channel_access(realtime.topic(), auth.uid()));

-- ===============================================================================================================
-- supabase/migrations/20261210_milkyway_group_walkie.sql
-- ===============================================================================================================
-- ===============================================================================================================
-- supabase/migrations/20261211_milkyway_group_approved_owner.sql
-- ===============================================================================================================
alter table public.mw_dm_group_members
  drop constraint if exists mw_dm_group_members_role_check,
  drop constraint if exists mw_dm_group_members_join_status_check;
alter table public.mw_dm_group_members
  add constraint mw_dm_group_members_role_check check (role in ('admin', 'co_admin', 'member', 'owner')),
  add constraint mw_dm_group_members_join_status_check check (join_status in ('active', 'approved', 'pending', 'invited'));

create or replace function public.mw_dm_is_group_member(gid uuid, uid uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select uid = auth.uid() and (
    exists (
      select 1 from public.mw_dm_group_members
      where group_id = gid and user_id = uid
        and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
    )
    or exists (
      select 1 from public.mw_dm_groups
      where id = gid and created_by = uid
    )
  )
$$;

create or replace function public.mw_dm_is_group_admin(gid uuid, uid uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select uid = auth.uid() and (
    exists (
      select 1 from public.mw_dm_group_members
      where group_id = gid and user_id = uid
        and (join_status in ('active', 'approved') or role in ('admin', 'co_admin', 'owner'))
        and role in ('admin', 'co_admin', 'owner')
    )
    or exists (
      select 1 from public.mw_dm_groups
      where id = gid and created_by = uid
    )
  )
$$;

create or replace function public.mw_group_set_role(p_group uuid, p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  creator uuid;
  target_role text;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if p_role not in ('admin', 'co_admin', 'member') then raise exception 'Invalid role.' using errcode = '22023'; end if;
  select created_by into creator from public.mw_dm_groups where id = p_group;
  if creator is null then raise exception 'Group not found.' using errcode = 'P0002'; end if;
  select role into target_role from public.mw_dm_group_members
    where group_id = p_group and user_id = p_user
      and (join_status in ('active', 'approved') or role in ('admin', 'owner'));
  if target_role is null then raise exception 'Not an active member.' using errcode = 'P0002'; end if;
  if p_role in ('admin', 'co_admin') or target_role in ('admin', 'co_admin', 'owner') then
    if me <> creator then raise exception 'Only the group creator can change administrator roles.' using errcode = '42501'; end if;
  elsif not public.mw_dm_is_group_admin(p_group, me) then
    raise exception 'Only admins can change member roles.' using errcode = '42501';
  end if;
  if p_user = creator and p_role <> 'admin' then raise exception 'The creator must remain the primary admin.' using errcode = '42501'; end if;
  update public.mw_dm_group_members set role = p_role where group_id = p_group and user_id = p_user;
end $$;

create or replace function public.mw_group_leave(p_group uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  was_admin boolean;
  was_creator boolean;
  successor uuid;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  select role in ('admin', 'co_admin', 'owner') into was_admin
    from public.mw_dm_group_members
    where group_id = p_group and user_id = me
      and (join_status in ('active', 'approved') or role in ('admin', 'owner'));
  if was_admin is null then raise exception 'You are not in this group.' using errcode = '42501'; end if;
  select created_by = me into was_creator from public.mw_dm_groups where id = p_group;
  delete from public.mw_dm_group_members where group_id = p_group and user_id = me;
  if was_admin and not exists (
    select 1 from public.mw_dm_group_members
    where group_id = p_group and join_status in ('active', 'approved') and role in ('admin', 'owner')
  ) then
    select user_id into successor from public.mw_dm_group_members
      where group_id = p_group and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
      order by joined_at, user_id limit 1;
    if successor is not null then
      update public.mw_dm_group_members set role = 'admin' where group_id = p_group and user_id = successor;
      if was_creator then
        update public.mw_dm_groups set created_by = successor where id = p_group;
      end if;
    end if;
  end if;
  if not exists (
    select 1 from public.mw_dm_group_members
    where group_id = p_group and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
  ) then
    delete from public.mw_dm_groups where id = p_group;
  end if;
end $$;

create or replace function public.mw_group_delete(p_group uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if not exists (
    select 1 from public.mw_dm_groups
    where id = p_group and created_by = me
  ) and not exists (
    select 1 from public.mw_dm_group_members
    where group_id = p_group and user_id = me
      and role in ('admin', 'owner')
      and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
  ) then
    raise exception 'Only group admins or the creator can delete the group.' using errcode = '42501';
  end if;
  delete from public.mw_dm_groups where id = p_group;
end $$;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261212_milkyway_group_message_moderation.sql
-- ===============================================================================================================
drop policy if exists mw_dm_group_messages_delete on public.mw_dm_group_messages;
create policy mw_dm_group_messages_delete on public.mw_dm_group_messages
  for delete to authenticated
  using (
    sender_id = auth.uid()
    or public.mw_dm_is_group_admin(group_id, auth.uid())
  );

create or replace function public.mw_group_delete(p_group uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if not exists (
    select 1 from public.mw_dm_groups
    where id = p_group and created_by = me
  ) and not exists (
    select 1 from public.mw_dm_group_members
    where group_id = p_group and user_id = me
      and role in ('admin', 'co_admin', 'owner')
      and (join_status in ('active', 'approved') or role in ('admin', 'co_admin', 'owner'))
  ) then
    raise exception 'Only group admins or the creator can delete the group.' using errcode = '42501';
  end if;
  delete from public.mw_dm_groups where id = p_group;
end $$;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261213_milkyway_dm_livekit_rooms.sql
-- ===============================================================================================================
-- Authorize cleanup for deterministic, participant-pair DM LiveKit rooms.

create or replace function public.mw_room_cleanup_enqueue(p_room_name text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  owner_allowed boolean := false;
  call_id uuid;
  room_users text[];
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if p_room_name ~* '^mw-(audio|video)-live-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' then
    select exists (
      select 1 from public.mw_video_live_sessions
      where room_name = p_room_name and host_id = me
    ) into owner_allowed;
  elsif p_room_name ~* '^mw-conversation-(audio|video)-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' then
    call_id := substring(p_room_name from '([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$')::uuid;
    select exists (
      select 1 from public.mw_dm_calls
      where id = call_id and (caller_id = me or callee_id = me)
    ) into owner_allowed;
  elsif p_room_name ~* '^dm-call-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' then
    room_users := regexp_match(
      p_room_name,
      '^dm-call-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$',
      'i'
    );
    select room_users[1]::uuid < room_users[2]::uuid and exists (
      select 1 from public.mw_dm_calls
      where (
        (caller_id = room_users[1]::uuid and callee_id = room_users[2]::uuid)
        or (caller_id = room_users[2]::uuid and callee_id = room_users[1]::uuid)
      )
      and (caller_id = me or callee_id = me)
    ) into owner_allowed;
  end if;
  if not owner_allowed then raise exception 'Not allowed to close this room.' using errcode = '42501'; end if;
  insert into public.mw_room_cleanup_queue(room_name, requested_by)
    values (p_room_name, me)
    on conflict (room_name) do update set
      requested_by = excluded.requested_by,
      requested_at = now(), next_attempt_at = now(), lease_id = null, lease_until = null, last_error = '';
end
$$;
revoke all on function public.mw_room_cleanup_enqueue(text) from public, anon;
grant execute on function public.mw_room_cleanup_enqueue(text) to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261214_milkyway_dm_message_push.sql
-- ===============================================================================================================
-- Send private, content-free push alerts for newly received direct messages.

create or replace function public.mw_push_delivery_relay()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  hook_secret text;
  payload jsonb;
begin
  select decrypted_secret into hook_secret
  from vault.decrypted_secrets
  where name = 'FCM_WEBHOOK_SECRET'
  limit 1;

  if coalesce(hook_secret, '') = '' then
    raise warning 'MilkyWay push relay skipped: FCM_WEBHOOK_SECRET is not stored in Supabase Vault.';
    return new;
  end if;

  if tg_table_name = 'mw_post_notifications' then
    payload := jsonb_build_object(
      'type', 'post',
      'record', jsonb_build_object(
        'recipient_id', new.recipient_id,
        'actor_name', new.actor_name,
        'post_id', new.post_id,
        'caption', new.caption
      )
    );
  elsif tg_table_name = 'mw_dm_calls' and new.status = 'ringing' then
    payload := jsonb_build_object(
      'type', 'call',
      'record', jsonb_build_object(
        'id', new.id,
        'caller_id', new.caller_id,
        'callee_id', new.callee_id,
        'status', new.status,
        'offer', new.offer,
        'created_at', new.created_at
      )
    );
  elsif tg_table_name = 'mw_messages' and new.sender_id <> new.receiver_id then
    payload := jsonb_build_object(
      'type', 'message',
      'record', jsonb_build_object(
        'sender_id', new.sender_id,
        'receiver_id', new.receiver_id
      )
    );
  else
    return new;
  end if;

  perform net.http_post(
    url := 'https://masiyatunda.com/api/fcm?action=event',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-webhook-secret', hook_secret
    ),
    body := payload
  );
  return new;
exception when others then
  raise warning 'MilkyWay push relay request failed: %', sqlerrm;
  return new;
end;
$$;
revoke all on function public.mw_push_delivery_relay() from public, anon, authenticated;

drop trigger if exists mw_messages_push on public.mw_messages;
create trigger mw_messages_push
  after insert on public.mw_messages
  for each row execute function public.mw_push_delivery_relay();

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261215_milkyway_notification_read_state.sql
-- ===============================================================================================================
alter table public.mw_post_notifications
  add column if not exists read_at timestamptz;

drop policy if exists mw_post_notifications_recipient_update on public.mw_post_notifications;
create policy mw_post_notifications_recipient_update on public.mw_post_notifications
  for update to authenticated
  using (recipient_id = auth.uid())
  with check (recipient_id = auth.uid());
grant update (read_at) on public.mw_post_notifications to authenticated;

create table if not exists public.mw_dm_group_reads (
  group_id uuid not null references public.mw_dm_groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
alter table public.mw_dm_group_reads enable row level security;
drop policy if exists mw_dm_group_reads_select_own on public.mw_dm_group_reads;
create policy mw_dm_group_reads_select_own on public.mw_dm_group_reads
  for select to authenticated using (user_id = auth.uid());
grant select on public.mw_dm_group_reads to authenticated;

create or replace function public.mw_dm_group_mark_read(p_group uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.mw_dm_group_members
    where group_id = p_group and user_id = auth.uid()
  ) then
    raise exception 'Group membership not found.';
  end if;
  insert into public.mw_dm_group_reads (group_id, user_id, read_at)
  values (p_group, auth.uid(), now())
  on conflict (group_id, user_id) do update set read_at = excluded.read_at;
end;
$$;
revoke all on function public.mw_dm_group_mark_read(uuid) from public, anon;
grant execute on function public.mw_dm_group_mark_read(uuid) to authenticated;

create or replace function public.mw_dm_call_notification_read(p_call uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.mw_dm_calls c
  set answer = coalesce(case when jsonb_typeof(c.answer) = 'object' then c.answer else '{}'::jsonb end, '{}'::jsonb)
    || jsonb_build_object(
      'notification_read_by',
      (case when jsonb_typeof(c.answer->'notification_read_by') = 'array'
        then c.answer->'notification_read_by' else '[]'::jsonb end)
        || jsonb_build_array(auth.uid()::text)
    )
  where c.id = p_call and c.callee_id = auth.uid();
  if not found then
    raise exception 'Call notification not found.';
  end if;
end;
$$;
revoke all on function public.mw_dm_call_notification_read(uuid) from public, anon;
grant execute on function public.mw_dm_call_notification_read(uuid) to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261216_milkyway_watch_party_dm_access.sql
-- ===============================================================================================================
create or replace function public.mw_watch_party_channel_access(p_topic text, p_user uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  channel_parts text[] := string_to_array(coalesce(p_topic, ''), ':');
  conversation_id uuid;
  other_user uuid;
begin
  if p_user is null
    or channel_parts[1] <> 'mw-watch'
  then
    return false;
  end if;

  if channel_parts[2] = 'dm' then
    if array_length(channel_parts, 1) <> 4
      or channel_parts[3] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or channel_parts[4] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then
      return false;
    end if;
    conversation_id := channel_parts[3]::uuid;
    other_user := channel_parts[4]::uuid;
    if conversation_id >= other_user or p_user not in (conversation_id, other_user) then
      return false;
    end if;
    other_user := case when p_user = conversation_id then other_user else conversation_id end;
    return exists (
      select 1
      from public.mw_messages message
      where (message.sender_id = p_user and message.receiver_id = other_user)
        or (message.sender_id = other_user and message.receiver_id = p_user)
    ) or public.mw_dm_contact_allowed(p_user, other_user);
  end if;
  if channel_parts[2] = 'group' then
    if array_length(channel_parts, 1) <> 3
      or channel_parts[3] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then
      return false;
    end if;
    conversation_id := channel_parts[3]::uuid;
    return public.mw_dm_is_group_member(conversation_id, p_user);
  end if;
  return false;
end
$$;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261217_milkyway_follow_notifications.sql
-- ===============================================================================================================
create table if not exists public.mw_follow_notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references auth.users(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  actor_name text not null default 'MilkyWay',
  created_at timestamptz not null default now(),
  check (recipient_id <> actor_id)
);
create index if not exists mw_follow_notifications_recipient_idx
  on public.mw_follow_notifications (recipient_id, created_at desc);

alter table public.mw_follow_notifications enable row level security;
drop policy if exists mw_follow_notifications_recipient_read on public.mw_follow_notifications;
create policy mw_follow_notifications_recipient_read on public.mw_follow_notifications
  for select to authenticated using (recipient_id = auth.uid());
revoke all on public.mw_follow_notifications from anon, authenticated;
grant select on public.mw_follow_notifications to authenticated;

create or replace function public.mw_notify_new_follower()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_name text;
begin
  if new.follower_id = new.following_id then return new; end if;

  select coalesce(nullif(profile.display_name, ''), nullif(profile.username, ''), 'MilkyWay')
    into actor_name
  from public.mw_profiles profile
  where profile.id::text = new.follower_id::text;

  if not exists (
    select 1 from public.mw_blocks block
    where (block.blocker_id::text = new.follower_id::text and block.blocked_id::text = new.following_id::text)
       or (block.blocker_id::text = new.following_id::text and block.blocked_id::text = new.follower_id::text)
  ) then
    insert into public.mw_follow_notifications (recipient_id, actor_id, actor_name)
    values (new.following_id::uuid, new.follower_id::uuid, coalesce(actor_name, 'MilkyWay'));
  end if;
  return new;
end;
$$;
revoke all on function public.mw_notify_new_follower() from public, anon, authenticated;

drop trigger if exists mw_follows_notify_recipient on public.mw_follows;
create trigger mw_follows_notify_recipient
  after insert on public.mw_follows
  for each row execute function public.mw_notify_new_follower();

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'mw_follow_notifications'
    ) then
    alter publication supabase_realtime add table public.mw_follow_notifications;
  end if;
end $$;

create or replace function public.mw_follow_push_relay()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  hook_secret text;
begin
  select decrypted_secret into hook_secret
  from vault.decrypted_secrets
  where name = 'FCM_WEBHOOK_SECRET'
  limit 1;

  if coalesce(hook_secret, '') = '' then
    raise warning 'MilkyWay follow push relay skipped: FCM_WEBHOOK_SECRET is not stored in Supabase Vault.';
    return new;
  end if;

  perform net.http_post(
    url := 'https://masiyatunda.com/api/fcm?action=event',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-webhook-secret', hook_secret
    ),
    body := jsonb_build_object(
      'type', 'follow',
      'record', jsonb_build_object(
        'id', new.id,
        'recipient_id', new.recipient_id,
        'actor_id', new.actor_id,
        'actor_name', new.actor_name
      )
    )
  );
  return new;
exception when others then
  raise warning 'MilkyWay follow push relay request failed: %', sqlerrm;
  return new;
end;
$$;
revoke all on function public.mw_follow_push_relay() from public, anon, authenticated;

drop trigger if exists mw_follow_notifications_push on public.mw_follow_notifications;
create trigger mw_follow_notifications_push
  after insert on public.mw_follow_notifications
  for each row execute function public.mw_follow_push_relay();

notify pgrst, 'reload schema';

commit;

notify pgrst, 'reload schema';

