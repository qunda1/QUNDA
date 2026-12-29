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
