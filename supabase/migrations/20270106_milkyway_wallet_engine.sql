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
