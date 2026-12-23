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

-- B. Task tags. A task can already carry both names (tagged by the new code
-- before this ran), so keep only the first "ZAO CreatorZ". Every other tag is
-- left as it is, repeats included.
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
