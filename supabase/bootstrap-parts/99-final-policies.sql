-- QUNDA clean-project bootstrap part 12 of 12: Final policies and hardening.

-- Run one file at a time in numeric order. If a part fails, stop before running later parts.



begin;

-- Application policies for the code-audited baseline objects.
drop policy if exists mw_follows_read on public.mw_follows;
create policy mw_follows_read on public.mw_follows for select to anon, authenticated using (true);
drop policy if exists mw_follows_insert_self on public.mw_follows;
create policy mw_follows_insert_self on public.mw_follows for insert to authenticated
with check (follower_id = (select auth.uid()) and follower_id <> following_id);
drop policy if exists mw_follows_delete_self on public.mw_follows;
create policy mw_follows_delete_self on public.mw_follows for delete to authenticated
using (follower_id = (select auth.uid()));

drop policy if exists mw_blocks_owner_read on public.mw_blocks;
create policy mw_blocks_owner_read on public.mw_blocks for select to authenticated
using (blocker_id = (select auth.uid()));
drop policy if exists mw_blocks_owner_insert on public.mw_blocks;
create policy mw_blocks_owner_insert on public.mw_blocks for insert to authenticated
with check (blocker_id = (select auth.uid()) and blocker_id <> blocked_id);
drop policy if exists mw_blocks_owner_delete on public.mw_blocks;
create policy mw_blocks_owner_delete on public.mw_blocks for delete to authenticated
using (blocker_id = (select auth.uid()));

drop policy if exists mw_video_live_sessions_public_read on public.mw_video_live_sessions;
create policy mw_video_live_sessions_public_read on public.mw_video_live_sessions for select to anon, authenticated
using (is_live or status = 'live' or host_id = (select auth.uid()));
drop policy if exists mw_video_live_sessions_host_insert on public.mw_video_live_sessions;
create policy mw_video_live_sessions_host_insert on public.mw_video_live_sessions for insert to authenticated
with check (host_id = (select auth.uid()));
drop policy if exists mw_video_live_sessions_host_update on public.mw_video_live_sessions;
create policy mw_video_live_sessions_host_update on public.mw_video_live_sessions for update to authenticated
using (host_id = (select auth.uid())) with check (host_id = (select auth.uid()));
drop policy if exists mw_video_live_sessions_host_delete on public.mw_video_live_sessions;
create policy mw_video_live_sessions_host_delete on public.mw_video_live_sessions for delete to authenticated
using (host_id = (select auth.uid()));
drop policy if exists mw_video_live_sessions_admin_all on public.mw_video_live_sessions;
create policy mw_video_live_sessions_admin_all on public.mw_video_live_sessions for all to authenticated
using (public.mw_is_admin()) with check (public.mw_is_admin());

drop policy if exists groups_public_read on public.groups;
create policy groups_public_read on public.groups for select to authenticated
using (join_mode in ('open', 'request_approval') or created_by = (select auth.uid()));
drop policy if exists groups_owner_insert on public.groups;
create policy groups_owner_insert on public.groups for insert to authenticated
with check (created_by = (select auth.uid()));
drop policy if exists groups_admin_update on public.groups;
create policy groups_admin_update on public.groups for update to authenticated
using (public.q_public_group_is_admin(id, (select auth.uid())))
with check (public.q_public_group_is_admin(id, (select auth.uid())));
drop policy if exists groups_owner_delete on public.groups;
create policy groups_owner_delete on public.groups for delete to authenticated
using (created_by = (select auth.uid()) or public.q_public_group_is_admin(id, (select auth.uid())));

drop policy if exists group_members_visible_read on public.group_members;
create policy group_members_visible_read on public.group_members for select to authenticated
using (
  user_id = (select auth.uid())
  or public.q_public_group_is_admin(group_id, (select auth.uid()))
  or exists (select 1 from public.groups g where g.id = group_id and g.join_mode in ('open', 'request_approval'))
);
drop policy if exists group_members_insert_self_or_admin on public.group_members;
create policy group_members_insert_self_or_admin on public.group_members for insert to authenticated
with check (
  (
    user_id = (select auth.uid()) and role = 'member'
    and exists (
      select 1 from public.groups g where g.id = group_id
        and ((g.join_mode = 'open' and join_status = 'active')
          or (g.join_mode = 'request_approval' and join_status = 'pending'))
    )
  )
  or public.q_public_group_is_admin(group_id, (select auth.uid()))
);
drop policy if exists group_members_update_admin on public.group_members;
create policy group_members_update_admin on public.group_members for update to authenticated
using (public.q_public_group_is_admin(group_id, (select auth.uid())))
with check (public.q_public_group_is_admin(group_id, (select auth.uid())));
drop policy if exists group_members_delete_self_or_admin on public.group_members;
create policy group_members_delete_self_or_admin on public.group_members for delete to authenticated
using (user_id = (select auth.uid()) or public.q_public_group_is_admin(group_id, (select auth.uid())));

do $$
declare table_name text;
begin
  foreach table_name in array array['posts', 'news', 'leaders', 'arts_gallery', 'site_media', 'careers'] loop
    execute format('drop policy if exists q_public_published_read on public.%I', table_name);
    execute format('create policy q_public_published_read on public.%I for select to anon, authenticated using (published)', table_name);
  end loop;
  foreach table_name in array array[
    'posts', 'news', 'leaders', 'artist_profiles', 'arts_gallery', 'site_media', 'careers',
    'job_applications', 'visitor_events', 'job_requests', 'chat_messages',
    'customer_profiles', 'customer_messages', 'customer_quotes', 'project_updates',
    'customer_notifications', 'admin_audit_logs'
  ] loop
    execute format('drop policy if exists q_admin_all on public.%I', table_name);
    execute format('create policy q_admin_all on public.%I for all to authenticated using (public.mw_is_admin()) with check (public.mw_is_admin())', table_name);
  end loop;
end;
$$;

drop policy if exists job_applications_public_insert on public.job_applications;
create policy job_applications_public_insert on public.job_applications for insert to anon, authenticated
with check (status = 'new');
drop policy if exists visitor_events_public_insert on public.visitor_events;
create policy visitor_events_public_insert on public.visitor_events for insert to anon, authenticated
with check (length(session_id) between 1 and 200 and length(event_type) between 1 and 80);

drop policy if exists job_requests_public_insert on public.job_requests;
create policy job_requests_public_insert on public.job_requests for insert to anon, authenticated
with check (user_id is null or user_id = (select auth.uid()));
drop policy if exists job_requests_owner_read on public.job_requests;
create policy job_requests_owner_read on public.job_requests for select to authenticated
using (user_id = (select auth.uid()));

drop policy if exists chat_messages_public_insert on public.chat_messages;
create policy chat_messages_public_insert on public.chat_messages for insert to anon, authenticated
with check (not is_from_admin and length(message) between 1 and 10000);
-- Guest message reads are intentionally not granted: a client-supplied thread id is not an authorization credential.
-- The public chat widget needs a Worker/RPC that validates a per-thread capability before reading history.

drop policy if exists customer_profiles_owner_read on public.customer_profiles;
create policy customer_profiles_owner_read on public.customer_profiles for select to authenticated using (id = (select auth.uid()));
drop policy if exists customer_profiles_owner_insert on public.customer_profiles;
create policy customer_profiles_owner_insert on public.customer_profiles for insert to authenticated with check (id = (select auth.uid()));
drop policy if exists customer_profiles_owner_update on public.customer_profiles;
create policy customer_profiles_owner_update on public.customer_profiles for update to authenticated
using (id = (select auth.uid())) with check (id = (select auth.uid()));

drop policy if exists customer_messages_owner_read on public.customer_messages;
create policy customer_messages_owner_read on public.customer_messages for select to authenticated
using (customer_id = (select auth.uid()));
drop policy if exists customer_messages_owner_insert on public.customer_messages;
create policy customer_messages_owner_insert on public.customer_messages for insert to authenticated
with check (customer_id = (select auth.uid()) and not is_from_admin);

drop policy if exists customer_quotes_owner_read on public.customer_quotes;
create policy customer_quotes_owner_read on public.customer_quotes for select to authenticated
using (customer_id = (select auth.uid()));

drop policy if exists project_updates_owner_read on public.project_updates;
create policy project_updates_owner_read on public.project_updates for select to authenticated using (
  exists (select 1 from public.job_requests request
    where request.id = request_id and request.user_id = (select auth.uid()))
);

drop policy if exists customer_notifications_owner_read on public.customer_notifications;
create policy customer_notifications_owner_read on public.customer_notifications for select to authenticated
using (user_id = (select auth.uid()));
drop policy if exists customer_notifications_owner_update on public.customer_notifications;
create policy customer_notifications_owner_update on public.customer_notifications for update to authenticated
using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists customer_notifications_owner_delete on public.customer_notifications;
create policy customer_notifications_owner_delete on public.customer_notifications for delete to authenticated
using (user_id = (select auth.uid()));

create or replace function public.get_public_artist_profiles(p_artist_id uuid default null)
returns table (id uuid, name text, category text, location text, bio text, photo_url text, verified boolean)
language sql stable security definer set search_path = ''
as $$
  select artist.id, artist.name, artist.category, artist.location, artist.bio, artist.photo_url, artist.verified
  from public.artist_profiles artist
  where artist.active and (p_artist_id is null or artist.id = p_artist_id)
  order by artist.name
  limit 300;
$$;
revoke all on function public.get_public_artist_profiles(uuid) from public;
grant execute on function public.get_public_artist_profiles(uuid) to anon, authenticated;

-- Storage/media audit:
-- Media objects are stored in Cloudflare R2 through authenticated Worker endpoints, not Supabase Storage.
-- Bind R2_BUCKET for public media and R2_PRIVATE_BUCKET for private media; set MEDIA_URL to the public custom domain.
-- This clean bootstrap omits historical Supabase Storage bucket/policy statements from migrations.
-- Never place R2 access keys or service-role credentials in this SQL or client configuration.
-- artist_registrations and fcm_devices are in Netlify's separate database migrations, not Supabase tables.
-- Deprecated 20261016_milkyway_fcm_event_relay.sql is intentionally omitted; the later push-delivery migration uses Vault.

alter table public.mw_messages enable row level security;

revoke all on public.mw_messages from anon;

commit;

notify pgrst, 'reload schema';

