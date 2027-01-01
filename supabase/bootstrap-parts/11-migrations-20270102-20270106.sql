-- QUNDA clean-project bootstrap part 11 of 12: Migrations 20270102 through 20270106.

-- Run one file at a time in numeric order. If a part fails, stop before running later parts.



begin;

-- ===============================================================================================================
-- supabase/migrations/20270102_milkyway_group_recruitment.sql
-- ===============================================================================================================
-- Recruitment requests join the existing DM groups; mw_dm_group_members is the app's membership table.
create table if not exists public.mw_group_recruitment_posts (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null unique references public.mw_dm_groups(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  category text not null default '',
  description text not null,
  tags text[] not null default '{}'::text[],
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mw_group_recruitment_category_length check (char_length(category) <= 60),
  constraint mw_group_recruitment_description_length check (char_length(description) between 1 and 700),
  constraint mw_group_recruitment_tags_count check (cardinality(tags) <= 8)
);

create table if not exists public.group_join_requests (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.mw_dm_groups(id) on delete cascade,
  post_id uuid not null references public.mw_group_recruitment_posts(id) on delete cascade,
  applicant_id uuid not null references auth.users(id) on delete cascade,
  message text not null default '',
  status text not null default 'pending'
    constraint group_join_requests_status_check check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  constraint group_join_requests_message_length check (char_length(message) <= 1000),
  constraint group_join_requests_group_applicant_unique unique (group_id, applicant_id)
);

create index if not exists mw_group_recruitment_active_created_idx
  on public.mw_group_recruitment_posts(created_at desc) where is_active;
create index if not exists group_join_requests_group_status_created_idx
  on public.group_join_requests(group_id, status, created_at desc);
create index if not exists group_join_requests_applicant_created_idx
  on public.group_join_requests(applicant_id, created_at desc);

alter table public.mw_group_recruitment_posts enable row level security;
alter table public.group_join_requests enable row level security;

revoke all on public.mw_group_recruitment_posts from anon, authenticated;
grant select on public.mw_group_recruitment_posts to anon, authenticated;
create or replace function public.mw_group_recruitment_is_visible(p_group uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.mw_dm_groups g
    where g.id = p_group and g.join_mode in ('open', 'request_approval')
  )
$$;

drop policy if exists mw_group_recruitment_posts_read on public.mw_group_recruitment_posts;
drop policy if exists mw_group_recruitment_posts_admin_read on public.mw_group_recruitment_posts;
create policy mw_group_recruitment_posts_read
  on public.mw_group_recruitment_posts for select to anon, authenticated
  using (is_active and public.mw_group_recruitment_is_visible(group_id));
create policy mw_group_recruitment_posts_admin_read
  on public.mw_group_recruitment_posts for select to authenticated
  using (
    owner_id = (select auth.uid())
    or public.mw_dm_is_group_admin(group_id, (select auth.uid()))
  );

revoke all on public.group_join_requests from anon, authenticated;
grant select on public.group_join_requests to authenticated;
drop policy if exists group_join_requests_read_own_or_admin on public.group_join_requests;
create policy group_join_requests_read_own_or_admin
  on public.group_join_requests for select to authenticated
  using (
    applicant_id = (select auth.uid())
    or public.mw_dm_is_group_admin(group_id, (select auth.uid()))
  );

create or replace function public.mw_group_recruitment_post_upsert(
  p_group uuid,
  p_category text,
  p_description text,
  p_tags text[]
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  group_mode text;
  post_id uuid;
  category text := btrim(coalesce(p_category, ''));
  body text := btrim(coalesce(p_description, ''));
  clean_tags text[];
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if not public.mw_dm_is_group_admin(p_group, me) then
    raise exception 'Only group admins can publish an invite.' using errcode = '42501';
  end if;
  select join_mode into group_mode from public.mw_dm_groups where id = p_group;
  if group_mode is null then raise exception 'Group not found.' using errcode = 'P0002'; end if;
  if group_mode not in ('open', 'request_approval') then
    raise exception 'Set the group to Public or Approval Required before publishing.' using errcode = '22023';
  end if;
  if char_length(category) > 60 then raise exception 'Category must be 60 characters or fewer.' using errcode = '22023'; end if;
  if char_length(body) not between 1 and 700 then
    raise exception 'Description must be 1-700 characters.' using errcode = '22023';
  end if;
  select coalesce(array_agg(tag), '{}'::text[]) into clean_tags
  from (
    select distinct left(btrim(value), 32) as tag
    from unnest(coalesce(p_tags, '{}'::text[])) as supplied(value)
    where btrim(value) <> ''
    limit 8
  ) normalized;

  insert into public.mw_group_recruitment_posts (group_id, owner_id, category, description, tags)
  values (p_group, me, category, body, clean_tags)
  on conflict (group_id) do update
    set owner_id = excluded.owner_id,
        category = excluded.category,
        description = excluded.description,
        tags = excluded.tags,
        is_active = true,
        updated_at = now()
  returning id into post_id;
  return post_id;
end
$$;

create or replace function public.mw_group_recruitment_post_for_admin(p_group uuid)
returns table (
  id uuid, group_id uuid, category text, description text, tags text[], is_active boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if not public.mw_dm_is_group_admin(p_group, auth.uid()) then
    raise exception 'Only group admins can view this invite.' using errcode = '42501';
  end if;
  return query
    select p.id, p.group_id, p.category, p.description, p.tags, p.is_active
    from public.mw_group_recruitment_posts p
    where p.group_id = p_group;
end
$$;

create or replace function public.mw_group_recruitment_feed(p_limit integer default 12)
returns table (
  post_id uuid,
  group_id uuid,
  group_name text,
  category text,
  description text,
  tags text[],
  avatar_url text,
  join_mode text,
  member_count bigint,
  request_status text
)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, g.id, g.name, p.category, p.description, p.tags,
    coalesce(g.avatar_url, ''), g.join_mode, coalesce(members.member_count, 0),
    join_request.status
  from public.mw_group_recruitment_posts p
  join public.mw_dm_groups g on g.id = p.group_id
  left join lateral (
    select count(*) as member_count
    from public.mw_dm_group_members membership_row
    where membership_row.group_id = g.id
      and membership_row.join_status in ('active', 'approved')
  ) members on true
  left join public.group_join_requests join_request
    on join_request.post_id = p.id and join_request.applicant_id = (select auth.uid())
  where p.is_active and g.join_mode in ('open', 'request_approval')
  order by p.created_at desc
  limit greatest(1, least(coalesce(p_limit, 12), 30))
$$;

create or replace function public.mw_group_join_requests_for_group(p_group uuid)
returns table (
  id uuid, group_id uuid, post_id uuid, applicant_id uuid, message text, status text, created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if not public.mw_dm_is_group_admin(p_group, auth.uid()) then
    raise exception 'Only group admins can review join requests.' using errcode = '42501';
  end if;
  return query
    select join_request.id, join_request.group_id, join_request.post_id, join_request.applicant_id,
      join_request.message, join_request.status, join_request.created_at
    from public.group_join_requests join_request
    where join_request.group_id = p_group and join_request.status = 'pending'
    order by join_request.created_at asc;
end
$$;

create or replace function public.mw_group_join_request_submit(p_post uuid, p_message text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  target_group uuid;
  group_mode text;
  request_id uuid;
  request_status text;
  note text := btrim(coalesce(p_message, ''));
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if char_length(note) > 1000 then raise exception 'Note must be 1000 characters or fewer.' using errcode = '22023'; end if;
  select post.group_id, group_row.join_mode into target_group, group_mode
  from public.mw_group_recruitment_posts post
  join public.mw_dm_groups group_row on group_row.id = post.group_id
  where post.id = p_post and post.is_active
  for update of post, group_row;
  if target_group is null then raise exception 'This group invite is no longer available.' using errcode = 'P0002'; end if;
  if group_mode not in ('open', 'request_approval') then
    raise exception 'This group is not accepting join requests.' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.mw_dm_group_members member
    where member.group_id = target_group and member.user_id = me
      and (member.join_status in ('active', 'approved') or member.role in ('admin', 'owner'))
  ) then raise exception 'You are already a group member.' using errcode = '23505'; end if;
  if exists (select 1 from public.mw_dm_group_blocks b where b.group_id = target_group and b.user_id = me)
    or exists (
      select 1 from public.mw_blocks b
      where (b.blocker_id = me and b.blocked_id = (select created_by from public.mw_dm_groups where id = target_group))
         or (b.blocker_id = (select created_by from public.mw_dm_groups where id = target_group) and b.blocked_id = me)
    ) then raise exception 'You cannot request to join this group.' using errcode = '42501'; end if;

  request_status := case when group_mode = 'open' then 'approved' else 'pending' end;
  if request_status = 'approved' and (
    select count(*) from public.mw_dm_group_members member_count
    where member_count.group_id = target_group
      and member_count.join_status in ('active', 'approved')
  ) >= 256 then
    raise exception 'This group is full.' using errcode = '22023';
  end if;
  insert into public.group_join_requests (group_id, post_id, applicant_id, message, status)
  values (target_group, p_post, me, note, request_status)
  returning id into request_id;

  if request_status = 'approved' then
    insert into public.mw_dm_group_members (group_id, user_id, role, join_status)
    values (target_group, me, 'member', 'active')
    on conflict (group_id, user_id) do update set join_status = 'active';
  end if;
  return jsonb_build_object('id', request_id, 'group_id', target_group, 'post_id', p_post, 'status', request_status);
end
$$;

create or replace function public.mw_group_join_request_decide(p_request uuid, p_approve boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  item public.group_join_requests%rowtype;
  next_status text;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  select * into item from public.group_join_requests where id = p_request for update;
  if not found then raise exception 'Join request not found.' using errcode = 'P0002'; end if;
  if not public.mw_dm_is_group_admin(item.group_id, me) then
    raise exception 'Only group admins can review join requests.' using errcode = '42501';
  end if;
  if item.status <> 'pending' then raise exception 'This request has already been reviewed.' using errcode = '22023'; end if;
  next_status := case when coalesce(p_approve, false) then 'approved' else 'rejected' end;
  if next_status = 'approved' then
    perform 1 from public.mw_dm_groups where id = item.group_id for update;
    if exists (
      select 1 from public.mw_dm_group_blocks blocked
      where blocked.group_id = item.group_id and blocked.user_id = item.applicant_id
    ) then raise exception 'This applicant is blocked from the group.' using errcode = '42501'; end if;
    if exists (
      select 1 from public.mw_blocks blocked
      join public.mw_dm_groups group_row on group_row.id = item.group_id
      where (blocked.blocker_id = item.applicant_id and blocked.blocked_id = group_row.created_by)
         or (blocked.blocker_id = group_row.created_by and blocked.blocked_id = item.applicant_id)
    ) then raise exception 'This applicant cannot join this group.' using errcode = '42501'; end if;
    if (
      select count(*) from public.mw_dm_group_members member_count
      where member_count.group_id = item.group_id
        and member_count.join_status in ('active', 'approved')
    ) >= 256 then raise exception 'This group is full.' using errcode = '22023'; end if;
    insert into public.mw_dm_group_members (group_id, user_id, role, join_status)
    values (item.group_id, item.applicant_id, 'member', 'active')
    on conflict (group_id, user_id) do update set join_status = 'active';
  end if;
  update public.group_join_requests set status = next_status where id = item.id;
  return jsonb_build_object('id', item.id, 'group_id', item.group_id, 'applicant_id', item.applicant_id, 'status', next_status);
end
$$;

revoke all on function public.mw_group_recruitment_post_upsert(uuid, text, text, text[]) from public, anon;
revoke all on function public.mw_group_recruitment_is_visible(uuid) from public;
revoke all on function public.mw_group_recruitment_post_for_admin(uuid) from public, anon;
revoke all on function public.mw_group_recruitment_feed(integer) from public;
revoke all on function public.mw_group_join_requests_for_group(uuid) from public, anon;
revoke all on function public.mw_group_join_request_submit(uuid, text) from public, anon;
revoke all on function public.mw_group_join_request_decide(uuid, boolean) from public, anon;
grant execute on function public.mw_group_recruitment_post_upsert(uuid, text, text, text[]) to authenticated;
grant execute on function public.mw_group_recruitment_is_visible(uuid) to anon, authenticated;
grant execute on function public.mw_group_recruitment_post_for_admin(uuid) to authenticated;
grant execute on function public.mw_group_recruitment_feed(integer) to anon, authenticated;
grant execute on function public.mw_group_join_requests_for_group(uuid) to authenticated;
grant execute on function public.mw_group_join_request_submit(uuid, text) to authenticated;
grant execute on function public.mw_group_join_request_decide(uuid, boolean) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'group_join_requests'
    ) then
    alter publication supabase_realtime add table public.group_join_requests;
  end if;
end
$$;

notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20270103_milkyway_auth_signup_rls.sql
-- ===============================================================================================================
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
    nullif(btrim(metadata->>'whatsapp_phone'), ''),
    nullif(btrim(new.phone), '')
  );
  if raw_phone is null then
    return new;
  end if;

  digits := regexp_replace(raw_phone, '\D', '', 'g');
  if raw_phone !~ '^\+?[1-9][0-9]{7,14}$' then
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

alter table public.mw_profiles enable row level security;
revoke insert, update on table public.mw_profiles from public, anon, authenticated;
grant insert (id, username, display_name, avatar_url, cover_url, bio) on table public.mw_profiles to authenticated;
grant update (username, display_name, avatar_url, cover_url, bio) on table public.mw_profiles to authenticated;
grant insert (username_auto_generated, username_updated_at) on table public.mw_profiles to authenticated;
grant update (username_auto_generated, username_updated_at) on table public.mw_profiles to authenticated;

drop policy if exists mw_profiles_insert_self on public.mw_profiles;
create policy mw_profiles_insert_self
  on public.mw_profiles for insert to authenticated
  with check (id = (select auth.uid()));

drop policy if exists mw_profiles_update_self on public.mw_profiles;
create policy mw_profiles_update_self
  on public.mw_profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

alter table public.mw_account_private enable row level security;
revoke all on table public.mw_account_private from public, anon;
grant select, insert, update, delete on table public.mw_account_private to authenticated;
drop policy if exists mw_account_private_owner on public.mw_account_private;
create policy mw_account_private_owner
  on public.mw_account_private for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

alter table public.mw_user_preferences enable row level security;
revoke all on table public.mw_user_preferences from public, anon;
grant select, insert, update, delete on table public.mw_user_preferences to authenticated;
drop policy if exists mw_user_preferences_owner on public.mw_user_preferences;
create policy mw_user_preferences_owner
  on public.mw_user_preferences for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on function public.mw_claim_signup_phone() from public, anon, authenticated;
notify pgrst, 'reload schema';

-- ===============================================================================================================
-- supabase/migrations/20270104_milkyway_unread_messages_count.sql
-- ===============================================================================================================
-- Migration: Unread messages count view & RPC with RLS
create or replace function public.get_unread_messages_count()
returns integer
security definer
set search_path = public
as $$
begin
  return (
    select count(*)::integer
    from mw_messages
    where receiver_id = auth.uid()
      and read_at is null
      and seen_at is null
  );
end;
$$ language plpgsql;

grant execute on function public.get_unread_messages_count() to authenticated, service_role;

-- ===============================================================================================================
-- supabase/migrations/20270105_milkyway_mw_messages_soft_delete.sql
-- ===============================================================================================================
-- Migration: Add soft-delete columns to mw_messages and update unread count
alter table public.mw_messages
  add column if not exists deleted_by_sender boolean default false,
  add column if not exists deleted_by_receiver boolean default false,
  add column if not exists deleted_at timestamptz;

create or replace function public.get_unread_messages_count()
returns integer
security definer
set search_path = public
as $$
begin
  return (
    select count(*)::integer
    from mw_messages
    where receiver_id = auth.uid()
      and read_at is null
      and seen_at is null
      and (deleted_by_receiver is not true)
  );
end;
$$ language plpgsql;

grant execute on function public.get_unread_messages_count() to authenticated, service_role;

-- ===============================================================================================================
-- supabase/migrations/20270106_milkyway_wallet_engine.sql
-- ===============================================================================================================
-- Migration: Gift Coins, Play Purchases, Ledger & Payout Requests Engine (Idempotent, Linear TZS Rate)

create table if not exists public.coin_wallets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  coins_balance bigint not null default 0 check (coins_balance >= 0),
  gifts_balance bigint not null default 0 check (gifts_balance >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.play_purchases (
  purchase_token text primary key,
  product_id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'verified',
  raw_payload jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.coin_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,
  delta_coins bigint not null default 0,
  delta_gifts bigint not null default 0,
  ref_id text unique,
  created_at timestamptz not null default now()
);

create table if not exists public.payout_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  gifts_amount bigint not null check (gifts_amount > 0),
  amount_tzs bigint not null check (amount_tzs > 0),
  method text not null,
  destination text not null,
  status text not null default 'pending',
  created_at timestamptz not null default now()
);

-- Enable RLS
alter table public.coin_wallets enable row level security;
alter table public.play_purchases enable row level security;
alter table public.coin_ledger enable row level security;
alter table public.payout_requests enable row level security;

-- RLS Policies
create policy "Users can view own coin_wallet" on public.coin_wallets for select using (auth.uid() = user_id);
create policy "Users can view own play_purchases" on public.play_purchases for select using (auth.uid() = user_id);
create policy "Users can view own coin_ledger" on public.coin_ledger for select using (auth.uid() = user_id);
create policy "Users can view own payout_requests" on public.payout_requests for select using (auth.uid() = user_id);
create policy "Users can insert own payout_requests" on public.payout_requests for insert with check (auth.uid() = user_id);

-- RPC: request_gift_payout (secure transaction deducting gifts_balance and calculating linear TZS amount)
create or replace function public.request_gift_payout(p_gifts_amount bigint, p_method text, p_destination text)
returns jsonb
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_current_gifts bigint;
  v_amount_tzs bigint;
  v_payout_id uuid;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'Unauthorized';
  end if;

  if p_gifts_amount <= 0 then
    raise exception 'Invalid gifts amount';
  end if;

  -- Lock wallet row
  select gifts_balance into v_current_gifts
  from public.coin_wallets
  where user_id = v_user_id
  for update;

  if v_current_gifts is null or v_current_gifts < p_gifts_amount then
    raise exception 'Insufficient gifts balance';
  end if;

  -- Linear base rate conversion: 1,000 coins = 100 TZS (1 coin = 0.1 TZS)
  v_amount_tzs := greatest(1, floor(p_gifts_amount * 0.1)::bigint);

  -- Deduct gifts balance
  update public.coin_wallets
  set gifts_balance = gifts_balance - p_gifts_amount,
      updated_at = now()
  where user_id = v_user_id;

  -- Insert payout request
  insert into public.payout_requests (user_id, gifts_amount, amount_tzs, method, destination, status)
  values (v_user_id, p_gifts_amount, v_amount_tzs, p_method, p_destination, 'pending')
  returning id into v_payout_id;

  -- Record ledger entry
  insert into public.coin_ledger (user_id, kind, delta_coins, delta_gifts, ref_id)
  values (v_user_id, 'payout', 0, -p_gifts_amount, 'payout:' || v_payout_id::text)
  on conflict (ref_id) do nothing;

  return jsonb_build_object('success', true, 'payout_id', v_payout_id, 'amount_tzs', v_amount_tzs);
end;
$$ language plpgsql;

grant execute on function public.request_gift_payout(bigint, text, text) to authenticated, service_role;

commit;

notify pgrst, 'reload schema';

