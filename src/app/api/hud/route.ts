import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireSession } from "@/lib/auth";
import { rowsOrUnread, type QueryResult } from "@/lib/hud-read";
import { checkSite, openPrs, parseSites, DEFAULT_PR_QUERY, type SiteCheck, type PrRow } from "@/lib/hud-sites";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The ZAO HUD data feed: live fleet sessions (fleet_status, written by the Mac
// pusher + the VPS loops), the standing bot harnesses (bot_heartbeats - ZOE,
// ZAO Devz, ZAOstock, cowork, farscout, ...), + the top open board items. The
// phone HUD polls this.

interface FleetRow {
  session: string;
  state: string;
  last_line: string | null;
  updated_at: string;
  // true = has not reported inside LIVE_WINDOW_MS. Its `state` is then a stale
  // claim and must not be rendered as current.
  stale?: boolean;
}
interface BoardRow {
  id: string;
  title: string;
  legacy_id: string | null;
}
interface HarnessRow {
  bot: string;
  status: string;
  updated_at: string;
}

const LIVE_WINDOW_MS = 45 * 60 * 1000;
// Bots heartbeat roughly every minute; anything silent past 10x that is down,
// not just between beats.
const HARNESS_STALE_MS = 10 * 60 * 1000;

function db() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_KEY missing");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

const WATCH_TTL_MS = 60 * 1000;
let watchCache: { at: number; p: Promise<{ sites: SiteCheck[]; prs: PrRow[] | null }> } | null = null;

function watchCached(now: number) {
  if (!watchCache || now - watchCache.at >= WATCH_TTL_MS) {
    const p = Promise.all([
      Promise.all(parseSites(process.env.HUD_SITES).map((x) => checkSite(x))),
      openPrs(process.env.GITHUB_TOKEN, process.env.HUD_PR_QUERY || DEFAULT_PR_QUERY),
    ]).then(([sites, prs]) => ({ sites, prs }));
    watchCache = { at: now, p };
  }
  return watchCache.p;
}

export async function GET() {
  try {
    await requireSession();
  } catch {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    const supabase = db();
    // Site watch + PR queue run beside the DB reads; neither can fail the route.
    // The page polls every 5s, so both are cached for a minute per instance
    // (GitHub search allows 30 calls a minute).
    const watchP = watchCached(Date.now());
    const [fleetRes, boardRes, harnessRes] = await Promise.allSettled([
      supabase.from("fleet_status").select("session,state,last_line,updated_at").order("updated_at", { ascending: false }),
      supabase.from("tasks").select("id,title,legacy_id").eq("status", "todo").order("created_at", { ascending: false }).limit(15),
      supabase.from("bot_heartbeats").select("bot,status,updated_at").order("bot", { ascending: true }),
    ]);

    const now = Date.now();
    // A lane that stopped reporting must READ AS LOST, not vanish. The original
    // filter dropped stale rows entirely, which is the same defect the harness
    // block below was written to avoid - and measured on 2026-08-22, six rows
    // were 32-36 days stale with three still claiming state:"working". Dropping
    // them hid a dead lane; showing them raw would have shown a lie. So: keep
    // the row, overwrite the state it claims, and let the UI mark it.
    // null = the query failed. Never [] - see src/lib/hud-read.ts.
    const fleetRows = rowsOrUnread(fleetRes as PromiseSettledResult<QueryResult<FleetRow>>);
    const fleet: FleetRow[] | null =
      fleetRows === null
        ? null
        : fleetRows.map((r) => ({
            ...r,
            stale: now - new Date(r.updated_at).getTime() >= LIVE_WINDOW_MS,
          }));

    const boardRows = rowsOrUnread(boardRes as PromiseSettledResult<QueryResult<BoardRow>>);
    const board: BoardRow[] | null =
      boardRows === null
        ? null
        : boardRows.map((r) => ({
            id: r.id,
            title: (r.title || "").replace("Inbox action:", "").trim(),
            legacy_id: r.legacy_id,
          }));

    // A row present but stale is reported down, not silently dropped - a bot
    // that stopped heartbeating an hour ago should read as down, not vanish.
    const harnessRows = rowsOrUnread(harnessRes as PromiseSettledResult<QueryResult<HarnessRow>>);
    const harnesses: HarnessRow[] | null =
      harnessRows === null
        ? null
        : harnessRows.map((r) => ({
            bot: r.bot,
            status: now - new Date(r.updated_at).getTime() < HARNESS_STALE_MS ? r.status : "down",
            updated_at: r.updated_at,
          }));

    const { sites, prs } = await watchP;

    // Which sources could not be read, so a partial answer says so.
    const unread = [
      fleet === null && "fleet_status",
      board === null && "tasks",
      harnesses === null && "bot_heartbeats",
      prs === null && "github_prs",
    ].filter((x): x is string => Boolean(x));

    return NextResponse.json({ ok: true, fleet, board, harnesses, sites, prs, unread, ts: new Date().toISOString() });
  } catch (err) {
    console.error("hud data error", err);
    return NextResponse.json({ ok: false, error: "Failed to load fleet" }, { status: 500 });
  }
}
