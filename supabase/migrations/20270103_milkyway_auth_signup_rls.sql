begin;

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
commit;
