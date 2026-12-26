import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Runs the real migration file against an in-process Postgres holding only the
// columns it touches.
const sql = readFileSync(
  fileURLToPath(
    new URL("../../supabase/migrations/030_rename_zao_devz_to_creatorz.sql", import.meta.url),
  ),
  "utf8",
);

const TABLES = `
  create table public.brands (name text, slugs text[]);
  create table public.team_members (primary_team text, secondary_team text);
  create table public.projects (slug text, brand_default text);
  create table public.task_proposals (
    id text, action_type text, status text, payload jsonb
  );
  create table public.tasks (
    id text primary key, brands text[], category text,
    metadata jsonb, updated_at timestamptz
  );
`;

// As in db/schema.sql.
const stampTrigger = (name: string) => `
  create function set_updated_at() returns trigger language plpgsql as $$
  begin
    new.updated_at = now();
    return new;
  end $$;
  create trigger ${name} before update on public.tasks
    for each row execute function set_updated_at();
`;

const OLD_TASKS = `
  insert into public.tasks (id, brands, category, updated_at) values
    ('tag',      '{ZAO Devz}', 'Other',    '2026-01-02T03:04:05Z'),
    ('category', '{}',         'ZAO Devz', '2026-02-03T04:05:06Z');
`;

async function lastTouched(db: PGlite) {
  const { rows } = await db.query<{ id: string; at: string; old: boolean }>(`
    select id, to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') as at,
           ('ZAO Devz' = any(brands) or category = 'ZAO Devz') as old
      from public.tasks order by id`);
  return rows;
}

async function triggerState(db: PGlite, name: string) {
  const { rows } = await db.query<{ tgenabled: string }>(
    "select tgenabled::text from pg_trigger where tgname = $1",
    [name],
  );
  return rows[0]?.tgenabled;
}

describe("migration 030 task tags", () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(TABLES);
    await db.exec(`
      insert into public.tasks (id, brands) values
        ('renamed',  '{ZAO Devz,keep,keep}'),
        ('both',     '{ZAO Devz,keep,ZAO CreatorZ,other}'),
        ('new-first','{ZAO CreatorZ,keep,ZAO Devz}'),
        ('with-null','{keep,NULL,ZAO Devz,NULL}'),
        ('untouched','{keep,keep}');
    `);
    await db.exec(sql);
    await db.exec(sql);
  }, 30_000);

  afterAll(async () => {
    await db.close();
  });

  it.each([
    ["renamed", ["ZAO CreatorZ", "keep", "keep"]],
    ["both", ["ZAO CreatorZ", "keep", "other"]],
    ["new-first", ["ZAO CreatorZ", "keep"]],
    ["with-null", ["keep", null, "ZAO CreatorZ", null]],
    ["untouched", ["keep", "keep"]],
  ])("%s", async (id, expected) => {
    const { rows } = await db.query<{ brands: (string | null)[] }>(
      "select brands from public.tasks where id = $1",
      [id],
    );
    expect(rows[0].brands).toEqual(expected);
  });
});

describe("migration 030 leaves updated_at alone", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = new PGlite();
    await db.exec(TABLES);
  }, 30_000);

  afterEach(async () => {
    await db.close();
  });

  const kept = [
    { id: "category", at: "2026-02-03 04:05:06", old: false },
    { id: "tag", at: "2026-01-02 03:04:05", old: false },
  ];

  it("without the trigger", async () => {
    await db.exec(OLD_TASKS);
    await db.exec(sql);
    expect(await lastTouched(db)).toEqual(kept);
  });

  it("with the trigger, which is on again afterwards", async () => {
    await db.exec(stampTrigger("tasks_updated_at") + OLD_TASKS);
    await db.exec(sql);
    expect(await lastTouched(db)).toEqual(kept);
    expect(await triggerState(db, "tasks_updated_at")).toBe("O");
  });

  it("leaves a trigger that was already off as it was", async () => {
    await db.exec(stampTrigger("tasks_updated_at") + OLD_TASKS);
    await db.exec("alter table public.tasks disable trigger tasks_updated_at");
    await db.exec(sql);
    expect(await lastTouched(db)).toEqual(kept);
    expect(await triggerState(db, "tasks_updated_at")).toBe("D");
  });

  // Each statement commits by itself here, the worst case for a failed step.
  const doBlock = sql.slice(sql.indexOf("do $$"), sql.indexOf("end $$;") + "end $$;".length);

  it("a failed step leaves the trigger on and the tasks unchanged", async () => {
    await db.exec(stampTrigger("tasks_updated_at") + OLD_TASKS);
    await db.exec(
      "alter table public.tasks add constraint no_new check (category <> 'ZAO CreatorZ')",
    );
    await expect(db.exec(doBlock)).rejects.toThrow(/no_new/);
    expect(await lastTouched(db)).toEqual(kept.map((row) => ({ ...row, old: true })));
    expect(await triggerState(db, "tasks_updated_at")).toBe("O");
  });

  it("stops and changes nothing if a trigger with another name stamps rows", async () => {
    await db.exec(stampTrigger("other_stamp") + OLD_TASKS);
    await expect(db.exec(doBlock)).rejects.toThrow(/another trigger/);
    expect(await lastTouched(db)).toEqual(kept.map((row) => ({ ...row, old: true })));
  });
});

describe("migration 030 proposals and projects", () => {
  it("renames pending set_brands proposals and project default brands only", async () => {
    const db = new PGlite();
    await db.exec(TABLES);
    await db.exec(`
      insert into public.projects values ('a', 'ZAO Devz'), ('b', 'WaveWarZ'), ('c', null);
      insert into public.task_proposals values
        ('both',    'set_brands',  'pending',  '{"brands":["ZAO Devz","keep","ZAO CreatorZ"]}'),
        ('comment', 'add_comment', 'pending',  '{"text":"ZAO Devz"}'),
        ('decided', 'set_brands',  'approved', '{"brands":["ZAO Devz"]}'),
        ('other',   'set_brands',  'pending',  '{"brands":["keep"]}'),
        ('pending', 'set_brands',  'pending',  '{"brands":["keep","ZAO Devz","z"],"suggested":["ZAO Devz"]}');
    `);
    await db.exec(sql);
    await db.exec(sql);
    const projects = await db.query("select * from public.projects order by slug");
    const proposals = await db.query("select id, payload from public.task_proposals order by id");
    await db.close();
    expect(projects.rows).toEqual([
      { slug: "a", brand_default: "ZAO CreatorZ" },
      { slug: "b", brand_default: "WaveWarZ" },
      { slug: "c", brand_default: null },
    ]);
    expect(proposals.rows).toEqual([
      { id: "both", payload: { brands: ["keep", "ZAO CreatorZ"] } },
      { id: "comment", payload: { text: "ZAO Devz" } },
      { id: "decided", payload: { brands: ["ZAO Devz"] } },
      { id: "other", payload: { brands: ["keep"] } },
      { id: "pending", payload: { brands: ["keep", "ZAO CreatorZ", "z"], suggested: ["ZAO CreatorZ"] } },
    ]);
  }, 30_000);
});

// Red control: the same rows through the first draft of 030, which had the bugs
// the tests above guard against. If these start to match, the tests prove nothing.
describe("migration 030 first draft fails the same checks", () => {
  const draft = readFileSync(
    fileURLToPath(new URL("../../supabase/checks/migration-030-first-draft.sql", import.meta.url)),
    "utf8",
  );
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(TABLES + OLD_TASKS);
    await db.exec(`
      insert into public.tasks (id, brands) values ('both', '{ZAO Devz,keep,ZAO CreatorZ,other}');
      insert into public.projects values ('a', 'ZAO Devz');
      insert into public.task_proposals values
        ('pending', 'set_brands', 'pending', '{"brands":["ZAO Devz"]}');
    `);
    await db.exec(draft);
  }, 30_000);

  afterAll(async () => {
    await db.close();
  });

  it("doubles the tag", async () => {
    const { rows } = await db.query("select brands from public.tasks where id = 'both'");
    expect(rows).toEqual([{ brands: ["ZAO CreatorZ", "keep", "ZAO CreatorZ", "other"] }]);
  });

  it("stamps updated_at", async () => {
    const { rows } = await db.query(
      "select id from public.tasks where id in ('tag', 'category') and updated_at < now() - interval '1 day'",
    );
    expect(rows).toEqual([]);
  });

  it("leaves projects and pending proposals on the old name", async () => {
    const projects = await db.query("select brand_default from public.projects");
    const proposals = await db.query("select payload from public.task_proposals");
    expect(projects.rows).toEqual([{ brand_default: "ZAO Devz" }]);
    expect(proposals.rows).toEqual([{ payload: { brands: ["ZAO Devz"] } }]);
  });
});
