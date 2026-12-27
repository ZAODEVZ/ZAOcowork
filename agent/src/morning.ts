// The morning message: at most three tasks, once a day, at 8 in the person's own morning.
// It replaced a nudge that sent the same top task every four hours on New York time, which
// reached Zaal at 1 AM and 5 AM in Singapore (27 Dec 2026).
//
// Only rules and words in here: no Telegram, no files, no network. morning-bot.ts does that part.

import type { ActionItem } from './types';

export const DEFAULT_TZ = 'America/New_York';
export const MORNING_FROM = 8; // the message goes out from 08:00 their time
export const MORNING_UNTIL = 11; // after a restart it can still go out until 11:00, then not that day
export const EVENING = 20; // no reminder from 20:00 their time
export const MOST = 3;
const LATER_MS = 4 * 3_600_000;
const DAY = 86_400_000;
const KEEP_DAYS = 7;

// ---------- time ----------

/** Zone names are like "Asia/Singapore". People type "singapore" or "new york". Null when it is not one. */
export function zoneOf(raw: string): string | null {
  if (!zones) {
    zones = new Map();
    const all = Intl.supportedValuesOf('timeZone');
    for (const z of all) zones.set(z.toLowerCase(), z);
    for (const z of all) { const city = z.toLowerCase().split('/').pop()!; if (!zones.has(city)) zones.set(city, z); }
  }
  return zones.get(raw.trim().toLowerCase().replace(/\s+/g, '_')) ?? null;
}
let zones: Map<string, string> | undefined;

/** The date and hour on the wall where they are. */
export function clock(now: number, tz: string): { date: string; hour: number; time: string } {
  let f = clocks.get(tz);
  if (!f) clocks.set(tz, (f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })));
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), time: `${p.hour}:${p.minute}` };
}
const clocks = new Map<string, Intl.DateTimeFormat>(); // slow to make, so each is made once

/** 08:00 to 20:00 where they are. Nothing we start on our own goes out outside of it. */
export function isAwake(now: number, tz: string): boolean {
  const { hour } = clock(now, tz);
  return hour >= MORNING_FROM && hour < EVENING;
}

// ---------- which tasks, and why ----------

export interface Ask { q: string; options: string[] }
export interface Pick { id: string; title: string; why: string; ask?: Ask }

// Whoever writes the task can put the real question in its notes, one a line:
//   Ask: Should we pay them now? | Yes | Not yet
// The message then shows the question in place of the title, with the answers as buttons.
const ASK = /^[ \t]*ask:[ \t]*(.+)$/im;

/** The first question in the notes that has no answer yet. */
export function askIn(notes: string | undefined): Ask | undefined {
  const [q, ...options] = (ASK.exec(notes ?? '')?.[1] ?? '').split('|').map((x) => x.trim()).filter(Boolean);
  return q ? { q, options: options.slice(0, 4) } : undefined;
}
/** The notes with that question marked as answered, so it is not asked again. */
export function markAnswered(notes: string, question: string): string {
  return notes.split('\n').map((l) => (askIn(l)?.q === question ? l.replace(/ask:/i, 'Answered:') : l)).join('\n');
}
const isTheirs = (i: ActionItem, name: string) => (i.assignees?.length ? i.assignees.includes(name) : String(i.owner ?? '').toLowerCase() === name);

const days = (n: number) => (n === 1 ? '1 day' : `${n} days`);
const numberOf = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;

/** The title without the labels that only make sense on the board. */
export function plainTitle(title: string): string {
  let t = title.replace(/\s+/g, ' ').trim();
  for (let was = ''; was !== t; ) {
    was = t;
    t = t.replace(/^(?:\[[^\]]{1,20}\]|(?:handoff|hand-off|todo|wip|blocked|triage|p[1-3])\s*(?::|-(?=\s)))\s*/i, '');
  }
  if (!t) return title.trim();
  t = t[0].toUpperCase() + t.slice(1);
  return t.length > 160 ? `${t.slice(0, 157).trimEnd()}...` : t;
}

/** How much a task asks for attention today, and the reason in words. Null when nothing makes it a today job. */
function judge(it: ActionItem, now: number, today: string): { score: number; why: string } | null {
  const why: string[] = [];
  let score = 0;
  const add = (points: number, words: string) => { score += points; why.push(words); };

  if (it.serviceClass === 'Expedite') add(1000, 'It is marked as urgent.');

  const due = /^(\d{4}-\d{2}-\d{2})/.exec(String(it.due ?? '').trim())?.[1];
  const late = due ? numberOf(today) - numberOf(due) : NaN;
  if (late > 0) add(400 + Math.min(late, 100), `It was due ${days(late)} ago.`);
  else if (late === 0) add(450, 'It is due today.');

  if (askIn(it.notes)) add(350, 'Work is waiting for your answer.');
  const waiting = (it.updates ?? []).filter((u) => u.reviewStatus === 'pending').length;
  if (waiting) add(300 + waiting * 10, 'Someone sent an update and is waiting for your yes.');

  if (it.status === 'BLOCKED') add(it.priority === 'P1' ? 200 : 0, 'It is stuck.');
  else if (it.priority === 'P1' && it.status === 'WIP') add(200, 'It is a top job and already started.');

  const touched = Math.max(...[it.updatedAt, it.activity?.at(-1)?.createdAt].map((x) => Date.parse(x ?? '') || 0));
  const still = touched ? Math.floor((now - touched) / DAY) : 0;
  if (still > 5) add(500 + Math.min(still, 100), `Nothing has happened on it for ${days(still)}.`);

  return score > 0 ? { score, why: why.slice(0, 2).join(' ') } : null;
}

/** Up to three of their own open tasks, the most pressing first. first: ones they asked to see this morning. */
export function pickTasks(
  items: ActionItem[], owner: string, now: number, tz: string,
  { hidden = [], first = [] }: { hidden?: string[]; first?: string[] } = {},
): Pick[] {
  const { date } = clock(now, tz);
  const mine = items.filter((i) => i.status !== 'DONE' && !i.archivedAt && !hidden.includes(i.id) && isTheirs(i, owner.toLowerCase()));
  return mine
    .map((i) => {
      const asked = first.includes(i.id), j = judge(i, now, date);
      return { i, score: (j?.score ?? 0) + (asked ? 10_000 : 0), why: j?.why || (asked ? 'You asked to see it today.' : '') };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MOST)
    .map(({ i, why }) => ({ id: i.id, title: plainTitle(i.title), why, ask: askIn(i.notes) }));
}

// ---------- what we remember for each person ----------

export type Mark = 'open' | 'answered' | 'done' | 'later' | 'tomorrow' | 'notmine';
export interface Sent extends Pick { mark: Mark; answer?: string }
export interface Memory {
  /** The last date, where they are, that got its morning message. */
  last?: string;
  /** Messages by key, so a tap knows which one it was on. */
  sent: Record<string, Sent[]>;
  /** Which message each Telegram message id was, so a reply finds its task. */
  ids?: Record<string, string>;
  /** Tasks to bring back today, and when. */
  later: Array<{ id: string; at: number }>;
  /** Tasks to put first tomorrow morning. */
  tomorrow: string[];
  /** Tasks they said are not theirs. */
  hidden: string[];
}
export const emptyMemory = (): Memory => ({ sent: {}, later: [], tomorrow: [], hidden: [] });

/** Is it time for this person's morning message? */
export function morningDue(m: Memory, now: number, tz: string): boolean {
  const { date, hour } = clock(now, tz);
  return hour >= MORNING_FROM && hour < MORNING_UNTIL && m.last !== date;
}

/** Writes down that today's message goes out with these tasks. Yesterday's reminders are over. Gives the message key. */
export function rememberMorning(m: Memory, picks: Pick[], now: number, tz: string): string {
  const { date } = clock(now, tz), key = date.replace(/-/g, '');
  m.last = date;
  m.later = [];
  m.tomorrow = [];
  if (picks.length) m.sent[key] = picks.map((p) => ({ ...p, mark: 'open' }));
  for (const k of Object.keys(m.sent)) if (numberOf(date) - numberOf(`${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}`) > KEEP_DAYS) delete m.sent[k];
  for (const [n, k] of Object.entries(m.ids ?? {})) if (!m.sent[k]) delete m.ids![n];
  return key;
}

/** The one task to bring back now, or null. It is taken off the list, so it comes once. */
export function takeLater(m: Memory, now: number, tz: string): { key: string; id: string } | null {
  if (!isAwake(now, tz)) return null;
  const at = m.later.findIndex((l) => l.at <= now);
  if (at < 0) return null;
  const [{ id }] = m.later.splice(at, 1);
  return { key: `${clock(now, tz).date.replace(/-/g, '')}r${id}`, id };
}

/** Later today: four hours on. When that is evening, or it came back once already, tomorrow morning. */
export function putOff(m: Memory, key: string, id: string, now: number, tz: string): 'later' | 'tomorrow' {
  const at = now + LATER_MS, then = clock(at, tz);
  const today = then.date === clock(now, tz).date && isAwake(at, tz);
  if (today && !/[rq]/.test(key)) { m.later.push({ id, at }); return 'later'; }
  if (!m.tomorrow.includes(id)) m.tomorrow.push(id);
  return 'tomorrow';
}

// ---------- the words ----------

const SAID: Record<Exclude<Mark, 'open'>, string> = {
  answered: 'Saved on the task.',
  done: 'Done. Nice one.',
  later: 'OK, I will bring it back later today.',
  tomorrow: 'OK, I will bring it back tomorrow morning.',
  notmine: 'OK, it is off your list.',
};
export const saidFor = (mark: Exclude<Mark, 'open'>) => SAID[mark];

export interface Button { text: string; callback_data: string }

/** The message and its buttons. A task that was answered keeps its line and loses its buttons. */
export function render(key: string, tasks: Sent[], name: string, urlOf: (id: string) => string): { text: string; buttons: Button[][] } {
  const one = tasks.length === 1;
  const head = key.includes('q') ? 'Next question:' : key.includes('r') ? 'You asked me to bring this back:'
    : `Good morning ${name}. ${one ? (tasks[0].ask ? 'One question' : 'One thing') : `${tasks.length} things`} for today:`;
  const body = tasks.map((t, i) => [
    `${one ? '' : `${i + 1}. `}${t.ask?.q ?? t.title}`,
    ...(t.answer ? [`Your answer: ${t.answer}`] : []),
    ...(t.mark === 'open' ? [...(t.why ? [`Why now: ${t.why}`] : []), urlOf(t.id)] : [SAID[t.mark]]),
  ].join('\n'));
  const buttons = tasks.flatMap((t, i) => {
    if (t.mark !== 'open') return [];
    const n = one ? '' : `${i + 1}. `;
    const row = (all: string[][]) => all.map(([text, act]) => ({ text: n + text, callback_data: `mt:${act}:${key}:${t.id}` }));
    const rest = [['Later today', 'l'], ['Not mine', 'n']];
    if (!t.ask) return [row([['Done', 'd'], ...rest])];
    return [...(t.ask.options.length ? [row(t.ask.options.map((o, x) => [o, String(x)]))] : []), row(rest)];
  });
  const open = tasks.filter((t) => t.mark === 'open');
  const foot = open.some((t) => t.ask) ? [one ? 'Tap an answer, or reply here in your own words.' : 'Reply here to answer in your own words. Start with the number, like: 2 yes, go ahead'] : [];
  return { text: [head, ...body, ...foot].join('\n\n'), buttons };
}

/** Reads a button back: { act, key, id }, or null when it is not one of ours. */
export function readTap(data: string | undefined): { act: string; key: string; id: string } | null {
  const m = /^mt:([dln0-3]):(\d{8}(?:[rq][\w-]+)?):([\w-]+)$/.exec(data ?? '');
  return m && { act: m[1], key: m[2], id: m[3] };
}

/** Which task a typed reply is about. Null when there is more than one and it has no number. */
export function readReply(tasks: Sent[], text: string): { task: Sent; answer: string } | null {
  const n = /^(\d)\s*[.):,-]?\s+(\S[\s\S]*)$/.exec(text.trim()), open = tasks.filter((t) => t.mark === 'open');
  if (tasks.length > 1 && n && tasks[Number(n[1]) - 1]) return { task: tasks[Number(n[1]) - 1], answer: n[2] };
  return open.length === 1 || tasks.length === 1 ? { task: open[0] ?? tasks[0], answer: text.trim() } : null;
}
