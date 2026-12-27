// The real save path and the real commands, on a pretend board that keeps rows the way the database does.
import { rmSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown> & { id: string };
const h = await vi.hoisted(async () => {
  process.env.SUPABASE_URL = 'http://pretend.test'; process.env.SUPABASE_SERVICE_KEY = 'pretend';
  return { rows: [] as Record<string, unknown>[], wrote: [] as Record<string, unknown>[], home: (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'store-')) };
});
const TEAM = [{ id: 'u-z', legacy_owner: 'Zaal' }, { id: 'u-i', legacy_owner: 'Iman' }];
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (table: string) => ({
  select: () => {
    if (table === 'team_members') return Promise.resolve({ data: TEAM, error: null });
    const page = (a: number, b: number) => Promise.resolve({ data: structuredClone([...h.rows].sort((x, y) => (String(x.id) < String(y.id) ? -1 : 1)).slice(a, Math.min(b + 1, a + 1000))), error: null });
    return Object.assign(page(0, 999), { order: () => ({ range: page }) }); // never more than 1000 at once, like the real one
  },
  update: (row: Record<string, unknown>) => ({ eq: async (_: string, id: string) => { h.wrote.push(row); Object.assign(h.rows.find((r) => r.id === id)!, structuredClone(row)); return { error: null }; } }),
  insert: async (rows: Record<string, unknown>[]) => { h.wrote.push(...rows); return { error: null }; },
  delete: () => ({ in: async () => { throw new Error('nothing here may delete'); } }),
}) }) }));
vi.mock('grammy', () => ({ InlineKeyboard: class {}, Context: class {} })); // the root install does not have it
vi.mock('./paths', () => ({ COWORK_PATHS: { home: h.home, actionsCache: `${h.home}/actions.json` } }));
vi.mock('./roster', () => ({ rosterView: async () => ({ ownerByTgId: new Map([[1, 'Zaal']]), nameByTgId: new Map([[1, 'Zaal']]), adminUserIds: new Set() }), addMember: vi.fn(), removeMember: vi.fn(), loadRoster: vi.fn() }));
vi.mock('./llm', () => ({ PROVIDERS: [], DEFAULT_PROVIDER: 'x', DEFAULT_MODEL: 'x' }));
vi.mock('./teams', () => ({ bonfireHook: async () => {} }));

import { fetchActions } from './actions-store';
import { answerTask, closeTask, cmdAssign, cmdDone, cmdWip, dropTask } from './commands';

const KEPT = {
  comments: [{ id: 'c1', userId: 'iman', displayName: 'Iman', content: 'keep me', createdAt: '2026-12-01T00:00:00Z' }],
  updates: [{ id: 'p1', reviewStatus: 'pending' }], activity: [{ id: 'a1', createdAt: '2026-12-01T00:00:00Z' }],
  relatedIds: ['7'], effort: 'focus', next_owner: 'me', somethingNew: { deep: true },
};
const row = (id: string, legacy: string, more: Record<string, unknown> = {}): Row => ({
  id, legacy_id: legacy, title: `Task ${legacy}`, status: 'todo', owner_id: 'u-z', created_by: null, completed_by: null, category: 'Ops', priority: 'P2', phase: 'Define',
  important: false, urgent: false, due: '2026-12-30', notes: 'Ask: Pay now? | Yes | No', completed_at: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
  metadata: { ...structuredClone(KEPT), assignees: ['zaal'] }, brands: ['ZAO'], source: 'human-web', project_id: 'p', service_class: 'Expedite', archived_at: null, ...more,
});
const ctx = () => ({ from: { id: 1, first_name: 'Zaal' }, chat: { id: 1, type: 'private' }, api: { sendMessage: vi.fn(async () => ({ message_id: 1 })) }, reply: vi.fn(async () => ({})) }) as never;
const now = (id = 'a') => h.rows.find((r) => r.id === id) as Row & { metadata: Record<string, unknown> };

beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); h.rows = [row('a', '5')]; h.wrote = []; });
afterAll(() => rmSync(h.home, { recursive: true, force: true }));

describe('comments, updates, history and people survive', () => {
  const both = { metadata: { ...structuredClone(KEPT), assignees: ['zaal', 'iman'] } };
  it.each<[string, () => Promise<unknown>, string, unknown, string[], Record<string, unknown>?]>([
    ['the Done button', () => closeTask(ctx(), '5'), 'status', 'done', ['zaal']],
    ['the Not mine button', () => dropTask(ctx(), '5'), 'owner_id', null, []],
    ['Not mine on a shared task', () => dropTask(ctx(), '5'), 'owner_id', null, ['zaal', 'iman'], { ...both, owner_id: null }],
    ['/done', () => cmdDone(ctx(), '5'), 'status', 'done', ['zaal']],
    ['/done on a shared task', () => cmdDone(ctx(), '5'), 'status', 'done', ['zaal', 'iman'], { ...both, owner_id: null }],
    ['/wip', () => cmdWip(ctx(), '5'), 'status', 'in_progress', ['zaal']],
    ['/assign', () => cmdAssign(ctx(), '5 Iman'), 'owner_id', 'u-i', ['iman']],
  ])('%s', async (_, act, field, value, people, start) => {
    h.rows = [row('a', '5', start)];
    const before = structuredClone(now());
    await act();
    expect(now()[field]).toBe(value);
    expect(now().metadata).toEqual({ ...KEPT, assignees: people });
    for (const k of ['due', 'notes', 'brands', 'source', 'project_id', 'service_class', 'title', 'legacy_id', 'created_at']) expect(now()[k]).toEqual(before[k]);
  });
  it('an answer is added after the old comments, and the question is not asked again', async () => {
    expect(await answerTask(ctx(), '5', 'Pay now?', 'Yes')).toBe(true);
    const { comments, ...rest } = now().metadata as { comments: { content: string }[] };
    expect(comments.map((c) => c.content)).toEqual(['keep me', 'Question: Pay now?\nAnswer: Yes']);
    expect(rest).toEqual({ updates: KEPT.updates, activity: KEPT.activity, relatedIds: KEPT.relatedIds, effort: 'focus', next_owner: 'me', somethingNew: { deep: true }, assignees: ['zaal'] });
    expect(now().notes).toBe('Answered: Pay now? | Yes | No');
  });
  it('writes only what changed', async () => {
    await cmdWip(ctx(), '5');
    expect(Object.keys(h.wrote[0]).sort()).toEqual(['status', 'updated_at']);
  });
});

describe('reading the board', () => {
  it('sees all of a board of 2,350 tasks, and can change the last one', async () => {
    h.rows = Array.from({ length: 2350 }, (_, i) => row(`r${String(i).padStart(5, '0')}`, String(i + 1)));
    const { items } = (await fetchActions()).data;
    expect(new Set(items.map((i) => i.id)).size).toBe(2350);
    await closeTask(ctx(), '2350');
    expect(now('r02349').status).toBe('done'); expect(h.wrote).toHaveLength(1);
  });
  it('a task nobody is on is Open, two people is Both', async () => {
    h.rows = [row('a', '1', { owner_id: null, metadata: {} }), row('b', '2', { owner_id: null, metadata: null }), row('c', '3', { owner_id: null, metadata: { assignees: ['zaal', 'iman'] } }), row('d', '4')];
    expect((await fetchActions()).data.items.map((i) => i.owner)).toEqual(['Open', 'Open', 'Both', 'Zaal']);
  });
  it('two tasks that share a number: neither is lost, one is changed', async () => {
    h.rows = [row('a', '5'), row('b', '5', { title: 'Other' })];
    await closeTask(ctx(), '5');
    expect(h.rows).toHaveLength(2); expect(h.wrote).toHaveLength(1); expect(h.rows.filter((r) => r.status === 'done')).toHaveLength(1);
  });
});
