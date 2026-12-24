-- QUNDA clean-project bootstrap part 5 of 12: Migrations 20261117 through 20261124.

-- Run one file at a time in numeric order. If a part fails, stop before running later parts.



begin;

-- ===============================================================================================================
-- supabase/migrations/20261117_milkyway_live_settings_and_post_notifications.sql
-- ===============================================================================================================
-- Repair drifted LIVE settings columns and publish per-follower post notifications over Supabase Realtime.

alter table public.mw_live_room_settings
  add column if not exists host_id uuid,
  add column if not exists settings jsonb not null default '{}'::jsonb,
  add column if not exists updated_at timestamptz not null default now();

with room_hosts as (
  select room_name, min(host_id::text)::uuid as host_id
  from public.mw_video_live_sessions
  where host_id is not null
  group by room_name
  having count(distinct host_id) = 1
)
update public.mw_live_room_settings as room_settings
set host_id = room_hosts.host_id
from room_hosts
where room_settings.host_id is null
  and room_settings.room_name = room_hosts.room_name;

create unique index if not exists mw_live_room_settings_room_name_key
  on public.mw_live_room_settings (room_name);

alter table public.mw_live_room_settings enable row level security;
drop policy if exists mw_live_settings_read on public.mw_live_room_settings;
create policy mw_live_settings_read on public.mw_live_room_settings
  for select to authenticated using (true);
drop policy if exists mw_live_settings_host on public.mw_live_room_settings;
create policy mw_live_settings_host on public.mw_live_room_settings
  for all to authenticated
  using (public.mw_is_live_host(room_name))
  with check (public.mw_is_live_host(room_name) and host_id = auth.uid());
grant select, insert, update, delete on public.mw_live_room_settings to authenticated;

create table if not exists public.mw_post_notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references auth.users(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  post_id uuid not null references public.mw_posts(id) on delete cascade,
  actor_name text not null default 'MilkyWay',
  caption text not null default '',
  created_at timestamptz not null default now(),
  unique (recipient_id, post_id)
);
create index if not exists mw_post_notifications_recipient_idx
  on public.mw_post_notifications (recipient_id, created_at desc);

alter table public.mw_post_notifications enable row level security;
drop policy if exists mw_post_notifications_recipient_read on public.mw_post_notifications;
create policy mw_post_notifications_recipient_read on public.mw_post_notifications
  for select to authenticated using (recipient_id = auth.uid());
revoke all on public.mw_post_notifications from anon, authenticated;
grant select on public.mw_post_notifications to authenticated;

create or replace function public.mw_notify_post_followers()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.mw_post_notifications
    (recipient_id, actor_id, post_id, actor_name, caption)
  select follow.follower_id, new.author_id::uuid, new.id,
         coalesce(nullif(to_jsonb(author)->>'display_name', ''),
                  nullif(to_jsonb(new)->>'author_name', ''), 'MilkyWay'),
         left(coalesce(new.caption, ''), 180)
  from public.mw_follows as follow
  join public.mw_profiles as recipient on recipient.id::text = follow.follower_id::text
  left join public.mw_profiles as author on author.id::text = new.author_id::text
  where follow.following_id::text = new.author_id::text
    and follow.follower_id::text <> new.author_id::text
    and coalesce(to_jsonb(recipient)->>'is_banned', 'false') <> 'true'
    and not exists (
      select 1
      from public.mw_blocks as block
      where (block.blocker_id::text = new.author_id::text and block.blocked_id::text = follow.follower_id::text)
         or (block.blocker_id::text = follow.follower_id::text and block.blocked_id::text = new.author_id::text)
    )
    and not exists (
      select 1 from public.mw_post_audience as audience
      where audience.post_id = new.id and audience.audience = 'only_me'
    )
  on conflict (recipient_id, post_id) do nothing;
  return new;
end;
$$;

revoke all on function public.mw_notify_post_followers() from public, anon, authenticated;
drop trigger if exists mw_posts_notify_followers on public.mw_posts;
create trigger mw_posts_notify_followers
  after insert on public.mw_posts
  for each row execute function public.mw_notify_post_followers();

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'mw_post_notifications'
    ) then
    alter publication supabase_realtime add table public.mw_post_notifications;
  end if;
end $$;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261117_milkyway_live_settings_host_id.sql
-- ===============================================================================================================
-- Repair drifted LIVE settings schemas where host_id was missing.

alter table public.mw_live_room_settings
  add column if not exists host_id uuid;

update public.mw_live_room_settings settings
set host_id = sessions.host_id
from public.mw_video_live_sessions sessions
where settings.host_id is null
  and sessions.room_name = settings.room_name;

create unique index if not exists mw_live_room_settings_room_name_key
  on public.mw_live_room_settings (room_name);

alter table public.mw_live_room_settings enable row level security;
drop policy if exists mw_live_settings_read on public.mw_live_room_settings;
create policy mw_live_settings_read on public.mw_live_room_settings
  for select to authenticated using (true);
drop policy if exists mw_live_settings_host on public.mw_live_room_settings;
create policy mw_live_settings_host on public.mw_live_room_settings
  for all to authenticated
  using (public.mw_is_live_host(room_name))
  with check (public.mw_is_live_host(room_name) and host_id = auth.uid());

grant select, insert, update, delete on public.mw_live_room_settings to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261117_milkyway_live_upsert_keys.sql
-- ===============================================================================================================
-- Repair uniqueness drift for LIVE room member and settings UPSERT conflict targets.

-- A room has one current row per member. Keep the most recently updated state if an older
-- deployment allowed duplicate rows before installing the composite uniqueness key.
delete from public.mw_live_room_members as member
using (
  select ctid,
         row_number() over (
           partition by room_name, user_id
           order by updated_at desc nulls last, ctid desc
         ) as row_number
  from public.mw_live_room_members
) as duplicate
where member.ctid = duplicate.ctid
  and duplicate.row_number > 1;

create unique index if not exists mw_live_room_members_room_user_uidx
  on public.mw_live_room_members (room_name, user_id);

-- Settings UPSERTs also require a single settings row per Live room.
delete from public.mw_live_room_settings as setting
using (
  select ctid,
         row_number() over (
           partition by room_name
           order by updated_at desc nulls last, ctid desc
         ) as row_number
  from public.mw_live_room_settings
) as duplicate
where setting.ctid = duplicate.ctid
  and duplicate.row_number > 1;

create unique index if not exists mw_live_room_settings_room_name_uidx
  on public.mw_live_room_settings (room_name);

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261117_milkyway_post_slideshows.sql
-- ===============================================================================================================
-- Optional slideshow and soundtrack metadata for posts. Existing single-media posts remain unchanged.

alter table public.mw_posts
  add column if not exists media_items jsonb not null default '[]'::jsonb,
  add column if not exists audio_url text,
  add column if not exists slideshow_style text not null default 'fade';

update public.mw_posts
set media_items = '[]'::jsonb
where media_items is null;

update public.mw_posts
set slideshow_style = 'fade'
where slideshow_style is null
   or slideshow_style not in ('fade', 'zoom', 'cinema');

alter table public.mw_posts
  alter column media_items set default '[]'::jsonb,
  alter column media_items set not null,
  alter column slideshow_style set default 'fade',
  alter column slideshow_style set not null;

alter table public.mw_posts
  drop constraint if exists mw_posts_slideshow_style_check;

alter table public.mw_posts
  add constraint mw_posts_slideshow_style_check
  check (slideshow_style in ('fade', 'zoom', 'cinema')) not valid;

alter table public.mw_posts
  validate constraint mw_posts_slideshow_style_check;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261118_milkyway_slideshow_transitions.sql
-- ===============================================================================================================
-- Add lightweight transition choices for photo slideshows.

alter table public.mw_posts
  add column if not exists slideshow_style text not null default 'fade';

update public.mw_posts
set slideshow_style = 'fade'
where slideshow_style is null
   or slideshow_style not in ('fade', 'zoom', 'cinema', 'page', 'slide');

alter table public.mw_posts
  alter column slideshow_style set default 'fade',
  alter column slideshow_style set not null;

alter table public.mw_posts
  drop constraint if exists mw_posts_slideshow_style_check;

alter table public.mw_posts
  add constraint mw_posts_slideshow_style_check
  check (slideshow_style in ('fade', 'zoom', 'cinema', 'page', 'slide')) not valid;

alter table public.mw_posts
  validate constraint mw_posts_slideshow_style_check;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261119_milkyway_media_previews.sql
-- ===============================================================================================================
-- Store small feed/profile renditions separately from full-resolution post media.

alter table public.mw_posts
  add column if not exists media_preview_items jsonb not null default '[]'::jsonb;

update public.mw_posts
set media_preview_items = '[]'::jsonb
where media_preview_items is null
   or jsonb_typeof(media_preview_items) <> 'array';

alter table public.mw_posts
  alter column media_preview_items set default '[]'::jsonb,
  alter column media_preview_items set not null;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261120_milkyway_auth_usernames.sql
-- ===============================================================================================================
alter table if exists public.mw_profiles add column if not exists username text;

create or replace function public.mw_create_auth_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  handle text := lower(nullif(btrim(new.raw_user_meta_data->>'username'), ''));
begin
  if handle is not null and handle !~ '^[a-z0-9._]{2,30}$' then
    raise exception 'Username must be 2–30 letters, numbers, dots or underscores.';
  end if;

  insert into public.mw_profiles (id, username)
  values (new.id, handle)
  on conflict (id) do update
  set username = coalesce(nullif(public.mw_profiles.username, ''), excluded.username);

  return new;
end;
$$;

drop trigger if exists mw_create_auth_profile on auth.users;
create trigger mw_create_auth_profile
after insert on auth.users
for each row execute function public.mw_create_auth_profile();

revoke all on function public.mw_create_auth_profile() from public;

-- ===============================================================================================================
-- supabase/migrations/20261121_milkyway_google_play_billing.sql
-- ===============================================================================================================
create table if not exists public.mw_wallet_google_play_purchases (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  purchase_token_hash text not null unique check (purchase_token_hash ~ '^[a-f0-9]{64}$'),
  product_id text not null,
  order_id text,
  coins numeric(18,2) not null check (coins > 0),
  coins_after numeric(18,2) not null check (coins_after >= 0),
  created_at timestamptz not null default now()
);
create index if not exists mw_wallet_google_play_purchases_user_idx
  on public.mw_wallet_google_play_purchases (user_id, created_at desc);
alter table public.mw_wallet_google_play_purchases enable row level security;
revoke all on public.mw_wallet_google_play_purchases from public, anon, authenticated;

create or replace function public.mw_wallet_credit_google_play(
  p_user uuid,
  p_purchase_token_hash text,
  p_product_id text,
  p_order_id text,
  p_coins numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  purchase_id uuid := gen_random_uuid();
  previous public.mw_wallet_google_play_purchases;
  wallet_row public.mw_wallets;
  inserted_id uuid;
begin
  if p_user is null
    or p_purchase_token_hash is null
    or p_purchase_token_hash !~ '^[a-f0-9]{64}$'
    or p_product_id is null
    or char_length(p_product_id) > 150
    or p_coins is null
    or p_coins <= 0 then
    raise exception 'Invalid Google Play purchase.';
  end if;

  insert into public.mw_wallet_google_play_purchases (
    id, user_id, purchase_token_hash, product_id, order_id, coins, coins_after
  ) values (
    purchase_id, p_user, p_purchase_token_hash, p_product_id, nullif(left(p_order_id, 200), ''), p_coins, 0
  )
  on conflict (purchase_token_hash) do nothing
  returning id into inserted_id;

  if inserted_id is null then
    select * into previous
    from public.mw_wallet_google_play_purchases
    where purchase_token_hash = p_purchase_token_hash;
    if previous.user_id <> p_user
      or previous.product_id <> p_product_id
      or previous.coins <> p_coins then
      raise exception 'This Google Play purchase was already claimed.';
    end if;
    select * into wallet_row from public.mw_wallets where user_id = p_user;
    return jsonb_build_object(
      'ok', true, 'coins', coalesce(wallet_row.coins, previous.coins_after),
      'added', 0, 'duplicate', true
    );
  end if;

  wallet_row := public.mw_wallet_apply(p_user, p_coins, 0, 0, 'topup', purchase_id);
  update public.mw_wallet_google_play_purchases
  set coins_after = wallet_row.coins
  where id = purchase_id;

  return jsonb_build_object(
    'ok', true, 'coins', wallet_row.coins, 'added', p_coins, 'duplicate', false
  );
end;
$$;

revoke all on function public.mw_wallet_credit_google_play(uuid, text, text, text, numeric)
  from public, anon, authenticated;
grant execute on function public.mw_wallet_credit_google_play(uuid, text, text, text, numeric)
  to service_role;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261121_milkyway_live_alert_room.sql
-- ===============================================================================================================
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'mw_live_alerts' and column_name = 'room_name'
  ) and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'mw_live_alerts' and column_name = 'room'
  ) then
    alter table public.mw_live_alerts rename column room_name to room;
  elsif exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'mw_live_alerts' and column_name = 'room_name'
  ) then
    update public.mw_live_alerts set room = coalesce(room, room_name) where room is null;
  end if;
end;
$$;

create unique index if not exists mw_live_alerts_recipient_room_idx
  on public.mw_live_alerts (recipient_id, room);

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
    insert into public.mw_live_alerts (recipient_id, host_id, room, host_name, title)
    select t.id, me, p_room, live.host_name, live.title
    from unnest(batch_ids) as t(id)
    where coalesce((select pref.live_enabled from public.mw_notification_preferences pref where pref.user_id = t.id), true)
    on conflict (recipient_id, room) do nothing;
    get diagnostics added = row_count;
    total := total + added;
    cursor_id := batch_ids[array_length(batch_ids, 1)];
    exit when array_length(batch_ids, 1) < 500;
  end loop;
  return jsonb_build_object('complete', true, 'notified', total);
end;
$$;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261122_milkyway_creator_studio.sql
-- ===============================================================================================================
alter table public.mw_posts add column if not exists scheduled_at timestamptz;
create index if not exists mw_posts_scheduled_idx on public.mw_posts (scheduled_at) where scheduled_at is not null;

drop policy if exists mw_posts_read on public.mw_posts;
create policy mw_posts_read on public.mw_posts for select to anon, authenticated
  using (
    (auth.uid() is not null and author_id::text = auth.uid()::text)
    or (
      (scheduled_at is null or scheduled_at <= now())
      and public.mw_profile_posts_visible(author_id::text)
    )
  );
drop policy if exists mw_posts_orbit_read on public.mw_posts;
create policy mw_posts_orbit_read on public.mw_posts for select to anon, authenticated
  using (
    (scheduled_at is null or scheduled_at <= now())
    and public.mw_profile_posts_visible(author_id::text)
  );

create table if not exists public.mw_creator_services (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 2 and 80),
  category text not null check (char_length(category) between 2 and 60),
  description text not null check (char_length(description) between 10 and 1000),
  pricing text not null default '' check (char_length(pricing) <= 100),
  is_published boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists mw_creator_services_public_idx
  on public.mw_creator_services (creator_id, created_at desc) where is_published;

create table if not exists public.mw_service_inquiries (
  id uuid primary key default gen_random_uuid(),
  service_id uuid references public.mw_creator_services(id) on delete set null,
  creator_id uuid not null references auth.users(id) on delete cascade,
  requester_id uuid not null references auth.users(id) on delete cascade,
  client_name text not null check (char_length(client_name) between 1 and 80),
  message text not null check (char_length(message) between 10 and 2000),
  preferred_at timestamptz,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'completed')),
  creator_reply text check (creator_reply is null or char_length(creator_reply) <= 500),
  created_at timestamptz not null default now(),
  check (creator_id <> requester_id)
);
create index if not exists mw_service_inquiries_creator_idx
  on public.mw_service_inquiries (creator_id, created_at desc);
create index if not exists mw_service_inquiries_requester_idx
  on public.mw_service_inquiries (requester_id, created_at desc);

create table if not exists public.mw_creator_pins (
  creator_id uuid primary key references auth.users(id) on delete cascade,
  post_id uuid not null unique references public.mw_posts(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.mw_post_views (
  post_id uuid not null references public.mw_posts(id) on delete cascade,
  viewer_id uuid not null references auth.users(id) on delete cascade,
  viewed_at timestamptz not null default now(),
  primary key (post_id, viewer_id)
);
create index if not exists mw_post_views_viewer_idx on public.mw_post_views (viewer_id, viewed_at desc);

alter table public.mw_creator_services enable row level security;
alter table public.mw_service_inquiries enable row level security;
alter table public.mw_creator_pins enable row level security;
alter table public.mw_post_views enable row level security;

drop policy if exists mw_creator_services_read on public.mw_creator_services;
create policy mw_creator_services_read on public.mw_creator_services for select to anon, authenticated
  using (is_published or creator_id = (select auth.uid()));
drop policy if exists mw_creator_services_owner on public.mw_creator_services;
create policy mw_creator_services_owner on public.mw_creator_services for all to authenticated
  using (creator_id = (select auth.uid()))
  with check (creator_id = (select auth.uid()));

drop policy if exists mw_service_inquiries_read on public.mw_service_inquiries;
create policy mw_service_inquiries_read on public.mw_service_inquiries for select to authenticated
  using (creator_id = (select auth.uid()) or requester_id = (select auth.uid()));
drop policy if exists mw_service_inquiries_request on public.mw_service_inquiries;
create policy mw_service_inquiries_request on public.mw_service_inquiries for insert to authenticated
  with check (
    requester_id = (select auth.uid())
    and creator_id <> (select auth.uid())
    and status = 'pending'
    and creator_reply is null
    and exists (
      select 1 from public.mw_creator_services service
      where service.id = mw_service_inquiries.service_id
        and service.creator_id = mw_service_inquiries.creator_id
        and service.is_published
    )
  );
drop policy if exists mw_service_inquiries_creator_update on public.mw_service_inquiries;
create policy mw_service_inquiries_creator_update on public.mw_service_inquiries for update to authenticated
  using (creator_id = (select auth.uid()))
  with check (creator_id = (select auth.uid()));

drop policy if exists mw_creator_pins_read on public.mw_creator_pins;
create policy mw_creator_pins_read on public.mw_creator_pins for select to anon, authenticated using (true);
drop policy if exists mw_creator_pins_owner on public.mw_creator_pins;
create policy mw_creator_pins_owner on public.mw_creator_pins for all to authenticated
  using (creator_id = (select auth.uid()))
  with check (
    creator_id = (select auth.uid())
    and exists (
      select 1 from public.mw_posts post
      where post.id = post_id and post.author_id::text = (select auth.uid())::text
    )
  );

drop policy if exists mw_post_views_creator_read on public.mw_post_views;
create policy mw_post_views_creator_read on public.mw_post_views for select to authenticated
  using (exists (
    select 1 from public.mw_posts post
    where post.id = post_id and post.author_id::text = (select auth.uid())::text
  ));
drop policy if exists mw_post_views_authenticated_insert on public.mw_post_views;
create policy mw_post_views_authenticated_insert on public.mw_post_views for insert to authenticated
  with check (
    viewer_id = (select auth.uid())
    and exists (
      select 1 from public.mw_posts post
      where post.id = post_id and post.author_id::text <> (select auth.uid())::text
    )
  );

grant select on public.mw_creator_services, public.mw_creator_pins to anon, authenticated;
grant insert, update, delete on public.mw_creator_services, public.mw_creator_pins to authenticated;
grant select on public.mw_post_views to authenticated;
grant insert on public.mw_post_views to authenticated;
grant select on public.mw_service_inquiries to authenticated;
grant insert (service_id, creator_id, requester_id, client_name, message, preferred_at)
  on public.mw_service_inquiries to authenticated;
grant update (status, creator_reply) on public.mw_service_inquiries to authenticated;

drop trigger if exists mw_posts_notify_followers on public.mw_posts;
create trigger mw_posts_notify_followers
  after insert on public.mw_posts
  for each row
  when (new.scheduled_at is null or new.scheduled_at <= now())
  execute function public.mw_notify_post_followers();
drop trigger if exists mw_posts_notify_followers_on_publish on public.mw_posts;
create trigger mw_posts_notify_followers_on_publish
  after update of scheduled_at on public.mw_posts
  for each row
  when (new.scheduled_at is null)
  execute function public.mw_notify_post_followers();

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261123_milkyway_dm_calls_schema.sql
-- ===============================================================================================================
-- Repair deployments where the DM calls table was created without the columns used by the call client.

alter table public.mw_dm_calls
  add column if not exists caller_id uuid references auth.users(id) on delete cascade,
  add column if not exists callee_id uuid references auth.users(id) on delete cascade,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists status text not null default 'ringing';

update public.mw_dm_calls set created_at = now() where created_at is null;
update public.mw_dm_calls set status = 'ringing' where status is null;

alter table public.mw_dm_calls
  alter column created_at set default now(),
  alter column created_at set not null,
  alter column status set default 'ringing',
  alter column status set not null;

create index if not exists mw_dm_calls_incoming_idx
  on public.mw_dm_calls (callee_id, status, created_at desc);

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261124_milkyway_follow_requests.sql
-- ===============================================================================================================
create table if not exists public.mw_follow_requests (
  requester_id uuid not null references auth.users(id) on delete cascade,
  target_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (requester_id, target_id),
  check (requester_id <> target_id)
);

alter table public.mw_follow_requests enable row level security;
drop policy if exists mw_follow_requests_read on public.mw_follow_requests;
create policy mw_follow_requests_read on public.mw_follow_requests
  for select to authenticated
  using (requester_id = auth.uid() or target_id = auth.uid());
drop policy if exists mw_follow_requests_create on public.mw_follow_requests;
create policy mw_follow_requests_create on public.mw_follow_requests
  for insert to authenticated
  with check (
    requester_id = auth.uid()
    and exists (
      select 1 from public.mw_profiles profile
      where profile.id = target_id and coalesce(profile.is_private, false)
    )
    and not exists (
      select 1 from public.mw_follows follow
      where follow.follower_id = requester_id and follow.following_id = target_id
    )
  );
drop policy if exists mw_follow_requests_delete on public.mw_follow_requests;
create policy mw_follow_requests_delete on public.mw_follow_requests
  for delete to authenticated
  using (requester_id = auth.uid() or target_id = auth.uid());

grant select, insert, delete on public.mw_follow_requests to authenticated;

create or replace function public.mw_accept_follow_request(requester uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or requester = auth.uid() then
    raise exception 'Not authorized to accept this follow request.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.mw_follow_requests request
    where request.requester_id = requester and request.target_id = auth.uid()
  ) then
    raise exception 'This follow request is no longer available.' using errcode = 'P0002';
  end if;
  insert into public.mw_follows (follower_id, following_id)
  values (requester, auth.uid())
  on conflict do nothing;
  delete from public.mw_follow_requests
  where requester_id = requester and target_id = auth.uid();
end;
$$;

revoke all on function public.mw_accept_follow_request(uuid) from public;
grant execute on function public.mw_accept_follow_request(uuid) to authenticated;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261124_milkyway_live_member_updated_at.sql
-- ===============================================================================================================
-- Repair deployments where LIVE room members are missing the timestamp used by the API ordering and updates.

alter table public.mw_live_room_members
  add column if not exists updated_at timestamptz default now();

update public.mw_live_room_members
set updated_at = now()
where updated_at is null;

alter table public.mw_live_room_members
  alter column updated_at set default now(),
  alter column updated_at set not null;

create index if not exists mw_live_room_members_updated_idx
  on public.mw_live_room_members (room_name, updated_at desc);

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20261124_milkyway_profile_cover_storage.sql
-- ===============================================================================================================
alter table public.mw_profiles
  add column if not exists cover_url text;

-- ===============================================================================================================
-- supabase/migrations/20261124_milkyway_username_privacy_onboarding.sql
-- ===============================================================================================================
alter table public.mw_profiles
  add column if not exists username_auto_generated boolean not null default false,
  add column if not exists username_updated_at timestamptz;

do $$
declare
  profile_row record;
  base_handle text;
  candidate text;
  suffix integer;
begin
  for profile_row in
    select id, username
    from public.mw_profiles
    where username is not null and btrim(username) <> ''
    order by lower(username), id
  loop
    base_handle := lower(btrim(profile_row.username));
    base_handle := regexp_replace(base_handle, '[^a-z0-9._]+', '.', 'g');
    base_handle := regexp_replace(base_handle, '[._]{2,}', '.', 'g');
    base_handle := regexp_replace(base_handle, '^[.]+|[.]+$', '', 'g');
    base_handle := left(base_handle, 20);
    if length(base_handle) < 3 then base_handle := 'user'; end if;
    if base_handle = any(array['admin', 'milkyway', 'nova', 'support', 'official', 'moderator', 'system', 'orbit']) then
      base_handle := 'user';
    end if;
    candidate := base_handle;
    suffix := 0;
    while exists (
      select 1 from public.mw_profiles existing
      where existing.id <> profile_row.id and lower(existing.username) = candidate
    ) loop
      suffix := suffix + 1;
      candidate := left(base_handle, 20 - length(suffix::text)) || suffix::text;
    end loop;
    if profile_row.username <> candidate then
      update public.mw_profiles set username = candidate where id = profile_row.id;
    end if;
  end loop;
end;
$$;

create unique index if not exists mw_profiles_username_lower_key
  on public.mw_profiles (lower(username))
  where username is not null and btrim(username) <> '';

create or replace function public.mw_guard_profile_username()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  handle text;
  base_handle text;
  suffix integer := 0;
begin
  if tg_op = 'INSERT' then
    handle := lower(nullif(btrim(new.username), ''));
    if handle is not null then
      if handle !~ '^[a-z0-9_][a-z0-9._]{1,18}[a-z0-9_]$' then
        raise exception 'Username must be 3–20 lowercase letters, numbers, dots or underscores, and cannot start or end with a dot.'
          using errcode = '22023';
      end if;
      if handle = any(array['admin', 'milkyway', 'nova', 'support', 'official', 'moderator', 'system', 'orbit']) then
        raise exception 'That username is reserved.' using errcode = '22023';
      end if;
    end if;
    new.username := handle;
    if current_setting('mw.username_signup', true) is distinct from 'true' then
      new.username_auto_generated := false;
      new.username_updated_at := case when handle is null then null else now() end;
    end if;
    return new;
  end if;

  if new.username is not distinct from old.username then
    new.username_auto_generated := old.username_auto_generated;
    new.username_updated_at := old.username_updated_at;
    return new;
  end if;

  handle := lower(nullif(btrim(new.username), ''));
  if handle is null or handle !~ '^[a-z0-9_][a-z0-9._]{1,18}[a-z0-9_]$' then
    raise exception 'Username must be 3–20 lowercase letters, numbers, dots or underscores, and cannot start or end with a dot.'
      using errcode = '22023';
  end if;
  if handle = any(array['admin', 'milkyway', 'nova', 'support', 'official', 'moderator', 'system', 'orbit']) then
    raise exception 'That username is reserved.' using errcode = '22023';
  end if;
  if old.username is null or btrim(old.username) = '' then
    base_handle := handle;
    while exists (
      select 1 from public.mw_profiles existing
      where existing.id <> old.id and lower(existing.username) = handle
    ) loop
      suffix := suffix + 1;
      handle := left(base_handle, 20 - length(suffix::text)) || suffix::text;
      new.username_auto_generated := true;
    end loop;
    new.username := handle;
    new.username_auto_generated := coalesce(new.username_auto_generated, false);
    new.username_updated_at := case when new.username_auto_generated then null else now() end;
    return new;
  end if;
  new.username_auto_generated := old.username_auto_generated;
  new.username_updated_at := old.username_updated_at;
  if old.username is not null and btrim(old.username) <> ''
    and not coalesce(old.username_auto_generated, false)
    and old.username_updated_at is not null
    and old.username_updated_at > now() - interval '72 hours' then
    raise exception 'Username can be changed once every 72 hours.' using errcode = 'P0001';
  end if;

  new.username := handle;
  new.username_auto_generated := false;
  new.username_updated_at := now();
  return new;
end;
$$;

drop trigger if exists mw_guard_profile_username on public.mw_profiles;
create trigger mw_guard_profile_username
before insert or update of username, username_auto_generated, username_updated_at
on public.mw_profiles
for each row execute function public.mw_guard_profile_username();
revoke all on function public.mw_guard_profile_username() from public;

create or replace function public.mw_create_auth_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  requested_handle text := lower(nullif(btrim(new.raw_user_meta_data->>'username'), ''));
  handle text;
  display_name text := nullif(btrim(new.raw_user_meta_data->>'display_name'), '');
  generated boolean := coalesce(new.raw_user_meta_data->>'username_auto_generated', 'false') = 'true';
  base_handle text;
  suffix integer := 0;
begin
  handle := requested_handle;
  if requested_handle is null then generated := true; end if;
  if handle is not null and (handle !~ '^[a-z0-9_][a-z0-9._]{1,18}[a-z0-9_]$'
    or handle = any(array['admin', 'milkyway', 'nova', 'support', 'official', 'moderator', 'system', 'orbit'])) then
    handle := null;
    generated := true;
  end if;
  base_handle := coalesce(handle, left(regexp_replace(
    regexp_replace(lower(split_part(coalesce(new.email, ''), '@', 1)), '[^a-z0-9._]+', '.', 'g'),
    '^[._]+|[._]+$', '', 'g'), 20));
  base_handle := regexp_replace(base_handle, '[._]{2,}', '.', 'g');
  base_handle := left(regexp_replace(base_handle, '^[.]+|[.]+$', '', 'g'), 20);
  if length(base_handle) < 3 then base_handle := 'user'; end if;
  if base_handle = any(array['admin', 'milkyway', 'nova', 'support', 'official', 'moderator', 'system', 'orbit']) then
    base_handle := 'user';
    generated := true;
  end if;
  handle := base_handle;
  while exists (select 1 from public.mw_profiles existing where lower(existing.username) = handle) loop
    suffix := suffix + 1;
    handle := left(base_handle, 20 - length(suffix::text)) || suffix::text;
    generated := true;
  end loop;
  if display_name is null or display_name ~* '^[[:space:][:digit:][:punct:]]*$' then
    display_name := initcap(regexp_replace(
      regexp_replace(split_part(coalesce(new.email, ''), '@', 1), '[0-9]+$', '', 'g'),
      '[._-]+', ' ', 'g'));
    if display_name is null or length(btrim(display_name)) < 2 then display_name := 'MilkyWay User'; end if;
  end if;

  perform set_config('mw.username_signup', 'true', true);
  insert into public.mw_profiles (id, display_name, username, username_auto_generated, username_updated_at)
  values (new.id, display_name, handle, generated, case when generated or handle is null then null else now() end)
  on conflict (id) do update
  set display_name = excluded.display_name,
      username = coalesce(nullif(public.mw_profiles.username, ''), excluded.username),
      username_auto_generated = case when nullif(public.mw_profiles.username, '') is null
        then excluded.username_auto_generated else public.mw_profiles.username_auto_generated end,
      username_updated_at = case when nullif(public.mw_profiles.username, '') is null
        then excluded.username_updated_at else public.mw_profiles.username_updated_at end;
  perform set_config('mw.username_signup', '', true);

  return new;
end;
$$;

drop trigger if exists mw_create_auth_profile on auth.users;
create trigger mw_create_auth_profile
after insert on auth.users
for each row execute function public.mw_create_auth_profile();
revoke all on function public.mw_create_auth_profile() from public;

notify pgrst, 'reload schema';

commit;

notify pgrst, 'reload schema';

