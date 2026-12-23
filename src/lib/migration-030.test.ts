import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Runs the real migration file against an in-process Postgres holding only the
// columns it touches.
const sql = readFileSync(
  fileURLToPath(
    new URL("../../supabase/migrations/030_rename_zao_devz_to_creatorz.sql", import.meta.url),
  ),
  "utf8",
);

describe("migration 030 task tags", () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create table public.brands (name text, slugs text[]);
      create table public.team_members (primary_team text, secondary_team text);
      create table public.tasks (
        id text primary key, brands text[], category text,
        metadata jsonb, updated_at timestamptz
      );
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
