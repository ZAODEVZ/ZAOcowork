"use client";

import { useEffect, useState } from "react";
import { startVisiblePoll } from "@/lib/visible-poll";

// The ZAO HUD - phone-first command center. Shows the live fleet (Mac terminals
// + VPS loops via fleet_status) attention-sorted (needs you / working / idle) +
// the top board items. Polls /api/hud every 5s. This page is the thing the
// Telegram Mini App wraps.

interface FleetRow {
  session: string;
  state: string;
  last_line: string | null;
  updated_at: string;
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
interface SiteRow {
  name: string;
  url: string;
  up: boolean;
  status: number | null;
  ms: number | null;
}
interface PrRow {
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  updated_at: string;
}
interface HudData {
  ok: boolean;
  // null = the route could not read that source. Never the same as [].
  fleet: FleetRow[] | null;
  board: BoardRow[] | null;
  harnesses: HarnessRow[] | null;
  sites?: SiteRow[];
  prs?: PrRow[] | null;
  unread?: string[];
  ts: string;
}

function ago(iso: string): string {
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return "just now";
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
}

const STATE_DOT: Record<string, string> = {
  waiting: "#f5a623",
  working: "#3fb950",
  idle: "#3a4a5e",
};

export default function HudPage() {
  const [data, setData] = useState<HudData | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    let alive = true;
    async function tick() {
      try {
        const r = await fetch("/api/hud");
        const d = (await r.json()) as HudData;
        if (!alive) return;
        if (d.ok) {
          setData(d);
          setErr(false);
        } else {
          // A 401/500 used to leave the dot green over data that had stopped
          // refreshing. Not ok is an error, whatever the transport said.
          setErr(true);
        }
      } catch {
        if (alive) setErr(true);
      }
    }
    const stop = startVisiblePoll(tick, 5000);
    return () => {
      alive = false;
      stop();
    };
  }, []);

  // Unread only once the route has answered and said so; before the first
  // answer the page shows "..." rather than claiming anything.
  const fleetUnread = data !== null && data.fleet === null;
  const boardUnread = data !== null && data.board === null;
  const harnessUnread = data !== null && data.harnesses === null;
  const fleet = data?.fleet ?? [];
  // A stale row's `state` is a claim from up to weeks ago, so it is excluded
  // from every live bucket and surfaced separately as lost contact. Measured
  // 2026-08-22: three rows still claimed "working" after 36 days silent.
  const live = fleet.filter((f) => !f.stale);
  const lost = fleet.filter((f) => f.stale);
  const waiting = live.filter((f) => f.state === "waiting");
  const working = live.filter((f) => f.state === "working");
  const idle = live.filter((f) => f.state === "idle");
  const board = data?.board ?? [];
  const harnesses = data?.harnesses ?? [];
  const harnessesDown = harnesses.filter((h) => h.status !== "up");
  const sites = data?.sites ?? [];
  const sitesUp = sites.filter((x) => x.up).length;
  const prsUnread = data !== null && data.prs === null;
  const prs = data?.prs ?? [];

  return (
    <main className="min-h-[100dvh] bg-[#0a1424] text-[#e8eef5] px-4 py-4 pb-24">
      <header className="flex items-center justify-between mb-4">
        <h1 className="text-sm font-bold tracking-[2px] text-[#f5f0d8]">ZAO HUD</h1>
        <span className="text-[11px] text-[#6b7c92] flex items-center gap-2">
          <span
            className="w-2 h-2 rounded-full inline-block"
            style={{ background: err ? "#d9534f" : "#3fb950" }}
          />
          {data ? new Date(data.ts).toLocaleTimeString() : "..."}
        </span>
      </header>

      {/* NEEDS YOU */}
      <section className="rounded-2xl border border-[#f5a623]/30 bg-[#12100a]/40 p-3 mb-4">
        <h2 className="text-[11px] uppercase tracking-wider text-[#f5a623] mb-2">
          Needs you {waiting.length ? `· ${waiting.length}` : ""}
        </h2>
        {waiting.length ? (
          <div className="space-y-2">
            {waiting.map((f) => (
              <div key={f.session} className="rounded-xl border border-[#f5a623]/40 bg-[#0e1b2d] p-3">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full" style={{ background: STATE_DOT.waiting }} />
                  <span className="font-semibold text-[15px]">{f.session}</span>
                </div>
                <div className="text-[11px] text-[#6b7c92] mt-1">waiting {ago(f.updated_at)}</div>
              </div>
            ))}
          </div>
        ) : fleetUnread ? (
          <div className="text-[13px] text-[#d9534f] py-1">UNKNOWN - the fleet could not be read.</div>
        ) : (
          <div className="text-[13px] text-[#4a5a70] py-1">Nothing needs you right now.</div>
        )}
      </section>

      {/* SITE WATCH - every ZAO site, checked from the server on each poll. */}
      <section className="rounded-2xl border border-[#17273c] bg-[#0e1b2d] p-3 mb-4">
        <h2 className="text-[11px] uppercase tracking-wider text-[#607089] mb-1">Site watch</h2>
        <div className="text-[22px] font-semibold mb-2" style={{ color: sitesUp === sites.length ? "#e8eef5" : "#d9534f" }}>
          {data ? `${sitesUp} of ${sites.length} sites up` : "..."}
        </div>
        <div className="space-y-1">
          {sites.map((x) => (
            <a key={x.url} href={x.url} target="_blank" rel="noreferrer" className="flex items-center justify-between py-1">
              <span className="flex items-center gap-2 text-[13px]">
                <span className="w-2 h-2 rounded-full" style={{ background: x.up ? "#3fb950" : "#d9534f" }} />
                {x.name}
              </span>
              <span className="text-[11px] font-mono text-[#607089]">
                {x.status === null ? "no answer" : `HTTP ${x.status}`}
                {x.ms !== null ? ` · ${x.ms}ms` : ""}
              </span>
            </a>
          ))}
        </div>
      </section>

      {/* PRs WAITING - open PRs that need a merge, newest first. */}
      <Section title="PRs waiting" count={prs.length} unread={prsUnread}>
        {prs.map((p) => (
          <a key={p.url} href={p.url} target="_blank" rel="noreferrer" className="block">
            <Row name={p.title} dot="#f5a623" sub={`${p.repo} #${p.number} · ${p.author} · ${ago(p.updated_at)}`} small />
          </a>
        ))}
      </Section>

      {/* LOST CONTACT - a lane that stopped reporting. Never dropped silently:
          dropping it hides a dead lane, and trusting its last state shows a lie. */}
      {lost.length > 0 && (
        <Section title="Lost contact" count={lost.length}>
          {lost.map((f) => (
            <Row
              key={f.session}
              name={f.session}
              dot="#8a6d3b"
              sub={`silent ${ago(f.updated_at)} · last claimed "${f.state}"`}
            />
          ))}
        </Section>
      )}

      {/* HARNESSES - the standing bots (ZOE, ZAO Devz, ZAOstock, cowork, farscout,
          ...), not the ephemeral fleet lanes above. A row present but stale
          reads "down", never silently missing. */}
      {harnessesDown.length > 0 && (
        <section className="rounded-2xl border border-[#d9534f]/40 bg-[#2a0f0f]/40 p-3 mb-4">
          <h2 className="text-[11px] uppercase tracking-wider text-[#d9534f] mb-2">
            Harness down · {harnessesDown.length}
          </h2>
          <div className="space-y-2">
            {harnessesDown.map((h) => (
              <Row key={h.bot} name={h.bot} dot="#d9534f" sub={`last seen ${ago(h.updated_at)}`} />
            ))}
          </div>
        </section>
      )}
      <Section title="Harnesses" count={harnesses.length} unread={harnessUnread}>
        {harnesses.map((h) => (
          <Row
            key={h.bot}
            name={h.bot}
            dot={h.status === "up" ? STATE_DOT.working : "#d9534f"}
            sub={`${h.status} · ${ago(h.updated_at)}`}
            small
          />
        ))}
      </Section>

      {/* WORKING */}
      <Section title="Working" count={working.length} unread={fleetUnread}>
        {working.map((f) => (
          <Row key={f.session} name={f.session} dot={STATE_DOT.working} sub={`working · ${ago(f.updated_at)}`} />
        ))}
      </Section>

      {/* BOARD */}
      <Section title="Board" count={board.length} unread={boardUnread}>
        {board.map((b) => (
          <Row key={b.id} name={b.title} dot="#f5a623" sub={b.legacy_id || ""} small />
        ))}
      </Section>

      {/* IDLE */}
      <Section title="Idle" count={idle.length} unread={fleetUnread}>
        {idle.map((f) => (
          <Row key={f.session} name={f.session} dot={STATE_DOT.idle} sub={ago(f.updated_at)} />
        ))}
      </Section>

      <p className="text-[11px] text-[#4a5a70] mt-6">
        Fleet = your Mac terminals + VPS loops · updates every 5s · push from Mac with zao-fleet-push
      </p>
    </main>
  );
}

function Section({
  title,
  count,
  unread,
  children,
}: {
  title: string;
  count: number;
  unread?: boolean;
  children: React.ReactNode;
}) {
  const items = Array.isArray(children) ? children.filter(Boolean) : children;
  const empty = Array.isArray(items) && items.length === 0;
  return (
    <section className="mb-4">
      <h2 className="text-[11px] uppercase tracking-wider text-[#607089] mb-2">
        {title} {count ? `· ${count}` : ""}
      </h2>
      {unread ? (
        <div className="text-[12px] text-[#d9534f]">UNKNOWN - could not be read</div>
      ) : empty ? (
        <div className="text-[12px] text-[#4a5a70]">none</div>
      ) : (
        <div className="space-y-2">{items}</div>
      )}
    </section>
  );
}

function Row({ name, dot, sub, small }: { name: string; dot: string; sub: string; small?: boolean }) {
  return (
    <div className="rounded-xl border border-[#17273c] bg-[#0e1b2d] p-3">
      <div className="flex items-center gap-2">
        <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: dot }} />
        <span className={small ? "text-[13px]" : "font-semibold text-[15px]"}>{name}</span>
      </div>
      {sub ? <div className="text-[11px] text-[#4a5a70] mt-1 font-mono">{sub}</div> : null}
    </div>
  );
}
