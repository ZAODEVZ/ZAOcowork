import { rmSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionItem } from './types';

// One folder for the whole file: users.ts works out its path once, when it is loaded.
const h = await vi.hoisted(async () => ({ home: (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'morning-')), items: [] as ActionItem[], reads: 0, closed: [] as string[], dropped: [] as string[], fail: false }));
vi.mock('./paths', () => ({ COWORK_PATHS: { home: h.home } }));
vi.mock('./actions-store', () => ({ fetchActions: async () => { h.reads++; return { data: { updatedAt: '', items: h.items } }; } }));
vi.mock('./roster', () => ({ rosterView: async () => ({ ownerByTgId: new Map([[1, 'Zaal'], [2, 'Samantha']]), nameByTgId: new Map([[1, 'Zaal'], [2, 'Samantha']]) }) }));
vi.mock('./llm', () => ({ PROVIDERS: [], DEFAULT_PROVIDER: 'x', DEFAULT_MODEL: 'x' }));
vi.mock('./commands', () => ({
  taskUrl: (id: string) => `https://www.thezao.xyz/todo/${id}`,
  closeTask: async (_: unknown, id: string) => { if (h.fail) throw new Error('down'); h.closed.push(id); return true; },
  dropTask: async (_: unknown, id: string) => { h.dropped.push(id); return h.items.find((i) => i.id === id)?.owner === 'Both' ? 'shared' : 'moved'; },
}));

import { clock, emptyMemory, morningDue, pickTasks, plainTitle, putOff, readTap, zoneOf } from './morning';
import { handleMorningCallback, runMorningTasks } from './morning-bot';
import { getTimezone, setNotifyChannel, setQuietUntil, setTimezone, saveUserPrefs } from './users';

const SG = 'Asia/Singapore', NY = 'America/New_York', H = 3_600_000, Q = H / 4;
const START = Date.parse('2026-12-26T16:00:00Z'); // midnight in Singapore, 27 Dec
const task = (id: string, more: Partial<ActionItem> = {}) => ({
  id, title: `Task ${id}`, owner: 'Zaal', status: 'TODO', priority: 'P2', due: '', notes: '', createdBy: 'x', category: '',
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-25T00:00:00Z', ...more,
}) as ActionItem;
const HANDOFF = task('9678', { title: 'Handoff: Answer the five operator questions in ZAOfractal research/09', status: 'WIP', updatedAt: '2026-12-18T00:00:00Z' });

type Out = { at: number; to: number; text: string; buttons: { text: string; callback_data: string }[][] };
let out: Out[] = [], now = START;
const bot = { api: { sendMessage: async (to: number, text: string, x?: { reply_markup?: { inline_keyboard: Out['buttons'] } }) => { out.push({ at: now, to, text, buttons: x?.reply_markup?.inline_keyboard ?? [] }); } } } as never;
/** Runs the clock the way the bot does, every 15 minutes. */
const run = async (from: number, hours: number) => { for (now = from; now < from + hours * H; now += Q) { vi.setSystemTime(now); await runMorningTasks(bot, now); } };
const tap = async (data: string, who = 1) => {
  const got = { said: '', text: '', buttons: [] as Out['buttons'] };
  const ours = await handleMorningCallback({ callbackQuery: { data }, from: { id: who }, answerCallbackQuery: async (t: string) => { got.said = t; }, editMessageText: async (t: string, x: { reply_markup: { inline_keyboard: Out['buttons'] } }) => { got.text = t; got.buttons = x.reply_markup.inline_keyboard; } } as never);
  return { ...got, ours };
};
const wall = (o: Out, tz = SG) => clock(o.at, tz).time;

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); for (const d of ['users', 'morning']) rmSync(`${h.home}/${d}`, { recursive: true, force: true }); Object.assign(h, { items: [HANDOFF], reads: 0, closed: [], dropped: [], fail: false }); out = []; now = START; vi.setSystemTime(now); });
afterAll(() => { vi.useRealTimers(); rmSync(h.home, { recursive: true, force: true }); });

describe('when it comes', () => {
  it('in Singapore: one message at 8 in the morning, nothing at 1 or 5 AM, over two days', async () => {
    await setTimezone(1, SG);
    await run(START, 48);
    expect(out.map((o) => wall(o))).toEqual(['08:00', '08:00']);
    expect(out[1].at - out[0].at).toBe(24 * H);
  });
  it('reads the board only when someone is due', async () => { await setTimezone(1, SG); await run(START, 24); expect(h.reads).toBe(1); });
  it('with no place set it is 8 in New York, as before', async () => { await run(START, 24); expect(out.map((o) => wall(o, NY))).toEqual(['08:00']); });
  it('only leads get it', async () => { h.items = [task('5', { owner: 'Samantha', due: '2026-12-01' })]; await run(START, 24); expect(out).toEqual([]); });
  it('a restart at 9:30 still sends, one at noon waits for tomorrow', async () => {
    expect(morningDue(emptyMemory(), START + 9.5 * H, SG)).toBe(true);
    expect(morningDue(emptyMemory(), START + 12 * H, SG)).toBe(false);
  });
  it('nothing to do means no message', async () => { h.items = [task('1')]; await setTimezone(1, SG); await run(START, 24); expect(out).toEqual([]); });
  it('quiet holds it back, and an old opt-out still counts', async () => {
    await setTimezone(1, SG); await setQuietUntil(1, new Date(START + 24 * H).toISOString()); await run(START, 24); expect(out).toEqual([]);
    await saveUserPrefs({ tg_id: 1, timezone: SG, notify_disabled: { four_hour_nudge: true } }); await run(START + 24 * H, 24); expect(out).toEqual([]);
    await setNotifyChannel(1, 'morning_tasks', true); await run(START + 48 * H, 24); expect(out).toHaveLength(1);
  });
});

describe('what it says', () => {
  it('the message Zaal got, in plain words', async () => {
    await setTimezone(1, SG); await run(START, 9);
    expect(out[0].text).toBe('Good morning Zaal. One thing for today:\n\nAnswer the five operator questions in ZAOfractal research/09\nWhy now: Nothing has happened on it for 9 days.\nhttps://www.thezao.xyz/todo/9678');
    expect(out[0].buttons).toEqual([[{ text: 'Done', callback_data: 'mt:d:20261227:9678' }, { text: 'Later today', callback_data: 'mt:l:20261227:9678' }, { text: 'Not mine', callback_data: 'mt:n:20261227:9678' }]]);
    expect(out[0].text).not.toMatch(/WIP|Handoff|notify|nudge/i);
  });
  it('three at most, the most pressing first, only their own', () => {
    const got = pickTasks([
      task('1', { due: '2026-12-24' }), task('2', { due: '2026-12-27' }), task('3', { status: 'WIP', priority: 'P1' }), task('4', { status: 'BLOCKED', priority: 'P1' }),
      task('5', { owner: 'Iman', due: '2026-12-01' }), task('6', { owner: 'Open', due: '2026-12-01' }), task('7', { status: 'DONE', due: '2026-12-01' }), task('8'),
      task('9', { owner: 'Both', updates: [{ reviewStatus: 'pending' }] }),
    ], 'Zaal', START + 8 * H, SG);
    expect(got.map((t) => [t.id, t.why])).toEqual([['2', 'It is due today.'], ['1', 'It was due 3 days ago.'], ['9', 'Someone sent an update and is waiting for your yes.']]);
  });
  it('due today goes by the date where they are', () => {
    const t = [task('1', { due: '2026-12-27' })];
    expect(pickTasks(t, 'Zaal', START + 1 * H, SG)).toHaveLength(1);
    expect(pickTasks(t, 'Zaal', START + 1 * H, NY)).toHaveLength(0); // still the 26th there
  });
  it('titles lose board labels and keep real words', () => {
    expect(plainTitle('WIP: [P1] handoff - ship the page')).toBe('Ship the page');
    expect(plainTitle('Blocked drains at the venue')).toBe('Blocked drains at the venue');
    expect(plainTitle('Todo-list redesign')).toBe('Todo-list redesign');
    expect(plainTitle('WIP:')).toBe('WIP:');
  });
});

describe('the buttons', () => {
  beforeEach(async () => { h.items = [HANDOFF, task('2', { due: '2026-12-20', owner: 'Both' })]; await setTimezone(1, SG); await run(START, 8.25); });
  const key = (act: string, id: string, k = '20261227') => `mt:${act}:${k}:${id}`;

  it('Done closes it once and keeps the other one', async () => {
    const r = await tap(key('d', '9678'));
    expect(h.closed).toEqual(['9678']); expect(r.said).toBe('Done. Nice one.');
    expect(r.text).toContain('Done. Nice one.'); expect(r.buttons).toHaveLength(1); expect(r.buttons[0][0].text).toMatch(/Done$/);
    expect((await tap(key('d', '9678'))).said).toBe('You already answered this one.'); expect(h.closed).toHaveLength(1);
  });
  it('Later today brings back that one task four hours on, once', async () => {
    await tap(key('l', '9678')); out = []; await run(START + 8.25 * H, 15.75);
    expect(out.map((o) => wall(o))).toEqual(['12:00']);
    expect(out[0].text).toMatch(/^You asked me to bring this back:\n\nAnswer the five/); expect(out[0].text).not.toContain('Task 2');
    vi.setSystemTime(out[0].at); const again = await tap(out[0].buttons[0][1].callback_data);
    expect(again.said).toBe('OK, I will bring it back tomorrow morning.');
  });
  it('Later today does not come back when it was finished meanwhile', async () => {
    await tap(key('l', '9678')); h.items = h.items.map((i) => (i.id === '9678' ? { ...i, status: 'DONE' } : i)); out = []; await run(START + 8.25 * H, 15); expect(out).toEqual([]);
  });
  it('late in the day it means tomorrow, and it comes first then', () => {
    const m = emptyMemory();
    expect(putOff(m, '20261227', '8', START + 17 * H, SG)).toBe('tomorrow'); expect(m.later).toEqual([]);
    const got = pickTasks([task('1', { due: '2026-12-01' }), task('8')], 'Zaal', START + 32 * H, SG, { first: m.tomorrow });
    expect(got[0]).toMatchObject({ id: '8', why: 'You asked to see it today.' });
  });
  it('Not mine on a shared task keeps it out of later mornings', async () => {
    expect((await tap(key('n', '2'))).said).toBe('OK, it is off your list.'); expect(h.dropped).toEqual(['2']);
    out = []; await run(START + 24 * H, 9); expect(out[0].text).not.toContain('Task 2');
  });
  it('says so when it did not save, and it can be tapped again', async () => {
    h.fail = true; expect((await tap(key('d', '2'))).said).toBe('That did not save. Try again in a moment.');
    h.fail = false; expect((await tap(key('d', '2'))).said).toBe('Done. Nice one.');
  });
  it("someone else cannot use the buttons on Zaal's message", async () => { expect((await tap(key('d', '9678'), 2)).said).toMatch(/too old/); expect(h.closed).toEqual([]); });
  it('leaves other buttons alone', async () => { expect((await tap('list:all')).ours).toBe(false); expect(readTap('mt:x:20261227:1')).toBeNull(); });
});

describe('places', () => {
  it('takes a city or a full name', () => { expect(zoneOf('singapore')).toBe(SG); expect(zoneOf('New York')).toBe(NY); expect(zoneOf('Africa/Lusaka')).toBe('Africa/Lusaka'); expect(zoneOf('nowhere')).toBeNull(); expect(zoneOf('')).toBeNull(); });
  it('a broken saved place falls back to New York', async () => { await saveUserPrefs({ tg_id: 1, timezone: 'Mars/Base' }); expect(await getTimezone(1)).toBe(NY); });
});
