-- 030: ZAO DEVZ is now ZAO CreatorZ (Zaal, 13 Dec 2026; IMan, 14 Dec 2026).
--
-- Renames the canonical brand, the task tags and category, the team pickers,
-- pending set_brands proposals and project default brands, so the tab, the
-- filter chip and old tasks all read the new name. Old hashtags keep
-- working: #zaodevz, #zao-devz and #devz still resolve to the brand, and
-- #creatorz, #zao-creatorz, #zaocreatorz are added.
--
-- Does NOT touch tasks.project = 'zaodevz' (the default discriminator, see
-- 027) or bot heartbeat keys. Also left with the old name: meetings.brands,
-- proposals already approved or rejected, and history (activity, audit logs).
-- Safe to re-run: every step matches the old name only.
--
-- tasks.updated_at is left as it was, so a rename does not make old tasks look
-- freshly worked on.

-- A. The brand row: new name, old slugs kept, new slugs added.
update public.brands
   set name  = 'ZAO CreatorZ',
       slugs = (select array_agg(distinct s)
                  from unnest(slugs || array['creatorz','zao-creatorz','zaocreatorz']) s)
 where name = 'ZAO Devz'
   and not exists (select 1 from public.brands where name = 'ZAO CreatorZ');

-- B. Task tags and the task category of the same name (src/lib/types.ts
-- CATEGORIES).
-- The tasks_updated_at trigger (db/schema.sql) would stamp every row, so it is
-- off for these two updates. One DO block is one statement: if anything in it
-- fails, all of it rolls back and the trigger is on again. The table is locked
-- meanwhile, so no other save can slip through without the trigger.
do $$
declare
  has_trigger boolean;
begin
  lock table public.tasks in share row exclusive mode;

  -- 'O' = normally enabled. A trigger someone already turned off stays off.
  has_trigger := exists (
    select 1 from pg_trigger
     where tgrelid = 'public.tasks'::regclass
       and tgname = 'tasks_updated_at' and tgenabled = 'O');
  if has_trigger then
    alter table public.tasks disable trigger tasks_updated_at;
  end if;

  -- A task can already carry both names (tagged by the new code before this
  -- ran), so keep only the first "ZAO CreatorZ". Every other tag is left as it
  -- is, repeats included.
  update public.tasks
     set brands = array(select t.b
                          from unnest(array_replace(brands, 'ZAO Devz', 'ZAO CreatorZ'))
                               with ordinality as t(b, i)
                         where t.b is distinct from 'ZAO CreatorZ'
                            or t.i = array_position(
                                 array_replace(brands, 'ZAO Devz', 'ZAO CreatorZ'),
                                 'ZAO CreatorZ')
                         order by t.i),
         metadata = coalesce(metadata, '{}'::jsonb)
                    || jsonb_build_object('brand_migrated_030', now())
   where 'ZAO Devz' = any(brands);

  update public.tasks
     set category = 'ZAO CreatorZ'
   where category = 'ZAO Devz';

  -- A trigger under another name would still have stamped now(). Undo it all
  -- rather than lose the old times.
  if exists (select 1 from public.tasks where updated_at = now()) then
    raise exception '030: another trigger on public.tasks changed updated_at; nothing in this block was kept';
  end if;

  if has_trigger then
    alter table public.tasks enable trigger tasks_updated_at;
  end if;
end $$;

-- C. Team routing pickers.
update public.team_members set primary_team   = 'ZAO CreatorZ' where primary_team   = 'ZAO Devz';
update public.team_members set secondary_team = 'ZAO CreatorZ' where secondary_team = 'ZAO Devz';

-- D. The default brand of a project.
update public.projects set brand_default = 'ZAO CreatorZ' where brand_default = 'ZAO Devz';

-- E. Pending tag proposals: approving one writes its brands onto the task. If
-- it lists both names the old one is dropped, otherwise it is renamed in place.
update public.task_proposals
   set payload = replace(
         (case when payload->'brands' @> '["ZAO CreatorZ"]'
               then jsonb_set(payload, '{brands}', (payload->'brands') - 'ZAO Devz')
               else payload end)::text,
         '"ZAO Devz"', '"ZAO CreatorZ"')::jsonb
 where status = 'pending'
   and action_type = 'set_brands'
   and payload->'brands' @> '["ZAO Devz"]';
