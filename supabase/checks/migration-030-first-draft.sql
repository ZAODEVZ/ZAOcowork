-- NOT a migration, never run this on a live database. The first draft of 030
-- (commit 850f6fa), kept so src/lib/migration-030.test.ts can show its checks fail
-- on a version with the bugs: doubled tags, updated_at stamped, projects and
-- pending proposals missed.

-- 030: ZAO DEVZ is now ZAO CreatorZ (Zaal, 13 Dec 2026; IMan, 14 Dec 2026).
--
-- Renames the canonical brand and every place the name is stored, so the tab,
-- the filter chip and old tasks all read the new name. Old hashtags keep
-- working: #zaodevz, #zao-devz and #devz still resolve to the brand, and
-- #creatorz, #zao-creatorz, #zaocreatorz are added.
--
-- Does NOT touch tasks.project = 'zaodevz' (the default discriminator, see
-- 027) or bot heartbeat keys. Safe to re-run: every step matches the old name
-- only.

-- A. The brand row: new name, old slugs kept, new slugs added.
update public.brands
   set name  = 'ZAO CreatorZ',
       slugs = (select array_agg(distinct s)
                  from unnest(slugs || array['creatorz','zao-creatorz','zaocreatorz']) s)
 where name = 'ZAO Devz'
   and not exists (select 1 from public.brands where name = 'ZAO CreatorZ');

-- B. Task tags.
update public.tasks
   set brands = array_replace(brands, 'ZAO Devz', 'ZAO CreatorZ'),
       metadata = coalesce(metadata, '{}'::jsonb)
                  || jsonb_build_object('brand_migrated_030', now()),
       updated_at = now()
 where 'ZAO Devz' = any(brands);

-- C. Team routing pickers.
update public.team_members set primary_team   = 'ZAO CreatorZ' where primary_team   = 'ZAO Devz';
update public.team_members set secondary_team = 'ZAO CreatorZ' where secondary_team = 'ZAO Devz';

-- D. The task category of the same name (src/lib/types.ts CATEGORIES).
update public.tasks
   set category = 'ZAO CreatorZ', updated_at = now()
 where category = 'ZAO Devz';
