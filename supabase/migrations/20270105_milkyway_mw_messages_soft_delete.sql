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
