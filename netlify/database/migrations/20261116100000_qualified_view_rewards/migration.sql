CREATE TABLE "mw_post_qualified_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"post_id" text NOT NULL,
	"viewer_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"watched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mw_posts" ADD COLUMN IF NOT EXISTS "qualified_views_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "mw_posts" ADD COLUMN IF NOT EXISTS "coins_awarded_for_views" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "mw_post_qualified_views_post_viewer" ON "mw_post_qualified_views" ("post_id", "viewer_id");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.record_qualified_view(p_post_id text, p_viewer_id uuid)
returns json
language plpgsql
security definer
as $$
declare
  v_author_id uuid;
  v_views_count integer;
  v_claimed_blocks integer;
  v_new_blocks integer;
  v_delta_coins integer;
begin
  select author_id into v_author_id from public.mw_posts where id = p_post_id;
  if not found then
    return json_build_object('success', false, 'error', 'Post not found');
  end if;

  if v_author_id = p_viewer_id then
    return json_build_object('success', false, 'error', 'Self view not allowed');
  end if;

  begin
    insert into public.mw_post_qualified_views (post_id, viewer_id, author_id)
    values (p_post_id, p_viewer_id, v_author_id);
  exception when unique_violation then
    return json_build_object('success', true, 'recorded', false, 'message', 'Already viewed');
  end;

  update public.mw_posts
  set qualified_views_count = qualified_views_count + 1
  where id = p_post_id
  returning qualified_views_count, coins_awarded_for_views into v_views_count, v_claimed_blocks;

  v_new_blocks := floor(v_views_count / 500)::integer;
  v_delta_coins := v_new_blocks - v_claimed_blocks;

  if v_delta_coins > 0 then
    update public.mw_posts
    set coins_awarded_for_views = v_new_blocks
    where id = p_post_id;

    update public.mw_creator_earnings
    set available_milli = available_milli + (v_delta_coins * 1000),
        lifetime_milli = lifetime_milli + (v_delta_coins * 1000),
        updated_at = now()
    where user_id = v_author_id;

    if not found then
      insert into public.mw_creator_earnings (user_id, available_milli, lifetime_milli, updated_at)
      values (v_author_id, v_delta_coins * 1000, v_delta_coins * 1000, now());
    end if;
  end if;

  return json_build_object('success', true, 'recorded', true, 'qualified_views_count', v_views_count, 'coins_awarded', v_delta_coins);
end;
$$;
