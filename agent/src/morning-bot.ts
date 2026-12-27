// Sends the morning message and handles its buttons. The rules and the words are in morning.ts.

import type { Bot, Context } from 'grammy';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { fetchActions } from './actions-store';
import { answerTask, closeTask, dropTask, taskUrl } from './commands';
import {
  askIn, clock, emptyMemory, morningDue, pickTasks, plainTitle, putOff, readReply, readTap, rememberMorning, render, saidFor, takeLater,
  type Mark, type Memory, type Sent,
} from './morning';
import { sendDM } from './notifications';
import { COWORK_PATHS } from './paths';
import { rosterView } from './roster';
import type { ActionsFile } from './types';
import { getTimezone, isNotifyEnabled, isQuietActive } from './users';

/** The people who get this message in place of the morning digest. */
export const MORNING_LEADS = new Set(['zaal', 'iman', 'shawn']);

const fileOf = (tgId: number) => join(COWORK_PATHS.home, 'morning', `${tgId}.json`);
async function load(tgId: number): Promise<Memory> {
  let raw: string;
  try { raw = await fs.readFile(fileOf(tgId), 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return emptyMemory();
    throw e; // a file we cannot read must not look like "nothing sent yet"
  }
  return { ...emptyMemory(), ...(JSON.parse(raw) as Partial<Memory>) };
}
async function save(tgId: number, m: Memory): Promise<void> {
  const file = fileOf(tgId);
  await fs.mkdir(join(COWORK_PATHS.home, 'morning'), { recursive: true });
  await fs.writeFile(`${file}.new`, JSON.stringify(m, null, 2), 'utf8');
  await fs.rename(`${file}.new`, file);
}

// A tap and the clock can come at the same moment. One at a time, so neither undoes the other.
let line: Promise<unknown> = Promise.resolve();
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const next = line.then(run, run);
  line = next.catch(() => {});
  return next;
}

/** Sends one message, and keeps its Telegram id so a reply finds its way back. */
async function sendOut(api: Bot['api'], tgId: number, m: Memory, key: string, name: string): Promise<void> {
  const { text, buttons } = render(key, m.sent[key], name, taskUrl);
  const id = await sendDM(api, tgId, 'morning_tasks', text, { reply_markup: { inline_keyboard: buttons }, link_preview_options: { is_disabled: true } });
  if (id === undefined) return;
  (m.ids ??= {})[id] = key;
  await save(tgId, m);
}

async function oneMember(bot: Bot, tgId: number, owner: string, name: string, board: () => Promise<ActionsFile>, now: number): Promise<void> {
  if (!(await isNotifyEnabled(tgId, 'morning_tasks')) || (await isQuietActive(tgId))) return;
  const tz = await getTimezone(tgId), m = await load(tgId);
  const send = (key: string) => sendOut(bot.api, tgId, m, key, name);
  // Saved before it is sent, both times. A crash can cost one message, but can never send it twice.
  if (morningDue(m, now, tz)) {
    const picks = pickTasks((await board()).items, owner, now, tz, { hidden: m.hidden, first: m.tomorrow });
    const key = rememberMorning(m, picks, now, tz);
    await save(tgId, m);
    if (picks.length) await send(key);
    return;
  }
  const back = takeLater(m, now, tz);
  if (!back) return;
  const item = (await board()).items.find((i) => i.id === back.id);
  if (item && item.status !== 'DONE') m.sent[back.key] = [{ id: item.id, title: plainTitle(item.title), why: '', ask: askIn(item.notes), mark: 'open' }];
  await save(tgId, m);
  if (m.sent[back.key]) await send(back.key);
}

/** Runs every 15 minutes. It reads the board only when somebody is due. */
export async function runMorningTasks(bot: Bot, now = Date.now()): Promise<void> {
  const view = await rosterView();
  let got: Promise<ActionsFile> | undefined;
  const board = () => (got ??= fetchActions().then((r) => r.data));
  for (const [tgId, owner] of view.ownerByTgId.entries()) {
    if (!MORNING_LEADS.has(String(owner).toLowerCase())) continue;
    await inTurn(() => oneMember(bot, tgId, String(owner), view.nameByTgId.get(tgId) ?? String(owner), board, now))
      .catch((e) => console.error(`[morning] ${owner} failed:`, (e as Error).message));
  }
}

/** Saves an answer, then asks the next question on that task if there is one. False when the task is gone. */
async function answer(ctx: Context, tgId: number, m: Memory, task: Sent, words: string, name: string): Promise<boolean> {
  if (!(await answerTask(ctx, task.id, task.ask?.q, words))) return false;
  task.answer = words.length > 200 ? `${words.slice(0, 197)}...` : words;
  if (task.ask) task.mark = 'answered';
  await save(tgId, m);
  if (!task.ask) return true;
  const item = (await fetchActions()).data.items.find((i) => i.id === task.id), next = askIn(item?.notes);
  if (!item || !next || item.status === 'DONE') return true;
  const date = clock(Date.now(), await getTimezone(tgId)).date.replace(/-/g, '');
  let n = 1;
  while (m.sent[`${date}q${n}`]) n++;
  m.sent[`${date}q${n}`] = [{ id: item.id, title: plainTitle(item.title), why: '', ask: next, mark: 'open' }];
  await save(tgId, m);
  await sendOut(ctx.api, tgId, m, `${date}q${n}`, name);
  return true;
}

/** They replied to one of our messages: the words go on that task. True when it was ours. */
export async function handleMorningReply(ctx: Context, text: string): Promise<boolean> {
  const tgId = ctx.from?.id, to = ctx.message?.reply_to_message?.message_id;
  if (!tgId || !to || ctx.chat?.type !== 'private') return false;
  return inTurn(async () => {
    const m = await load(tgId), key = m.ids?.[to], tasks = key ? m.sent[key] : undefined;
    if (!key || !tasks) return false;
    const got = readReply(tasks, text);
    if (!got) { await ctx.reply('Which one? Start with its number, like: 2 yes, go ahead'); return true; }
    const name = (await rosterView()).nameByTgId.get(tgId) ?? '';
    if (!(await answer(ctx, tgId, m, got.task, got.answer, name))) { await ctx.reply('That task is not on the board any more.'); return true; }
    const { text: now, buttons } = render(key, tasks, name, taskUrl);
    await ctx.api.editMessageText(tgId, to, now, { reply_markup: { inline_keyboard: buttons }, link_preview_options: { is_disabled: true } }).catch(() => {});
    await ctx.reply(saidFor('answered')).catch(() => {});
    return true;
  }).catch(async (e) => {
    console.error('[morning] reply failed:', (e as Error).message);
    await ctx.reply('That did not save. Send it again in a moment.').catch(() => {});
    return true;
  });
}

/** Answers, Done, Later today and Not mine. True when the tap was ours. */
export async function handleMorningCallback(ctx: Context): Promise<boolean> {
  const tap = readTap(ctx.callbackQuery?.data), tgId = ctx.from?.id;
  if (!tap || !tgId) return false;
  const say = (text: string) => ctx.answerCallbackQuery(text).catch(() => {});
  await inTurn(async () => {
    const m = await load(tgId), tasks = m.sent[tap.key], task = tasks?.find((t) => t.id === tap.id);
    if (!task) return say('This message is too old. Open the task to change it.');
    if (task.mark !== 'open') return say('You already answered this one.');
    const view = await rosterView(), name = view.nameByTgId.get(tgId) ?? '';
    let mark: Exclude<Mark, 'open'>;
    if (tap.act === 'l') mark = putOff(m, tap.key, tap.id, Date.now(), await getTimezone(tgId));
    else if (/\d/.test(tap.act)) {
      const words = task.ask?.options[Number(tap.act)];
      if (!words || !(await answer(ctx, tgId, m, task, words, name))) return say('That task is not on the board any more.');
      mark = 'answered';
    } else {
      const did = await (tap.act === 'd' ? closeTask(ctx, tap.id) : dropTask(ctx, tap.id));
      if (!did) return say('That task is not on the board any more.');
      mark = tap.act === 'd' ? 'done' : 'notmine';
      if (did === 'shared' && !m.hidden.includes(tap.id)) m.hidden.push(tap.id); // one given back to them later may show again
    }
    task.mark = mark;
    await save(tgId, m);
    await say(saidFor(mark));
    const { text, buttons } = render(tap.key, tasks, name, taskUrl);
    await ctx.editMessageText(text, { reply_markup: { inline_keyboard: buttons }, link_preview_options: { is_disabled: true } }).catch(() => {});
  }).catch(async (e) => {
    console.error('[morning] tap failed:', (e as Error).message);
    await say('That did not save. Try again in a moment.');
  });
  return true;
}
