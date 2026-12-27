import { createHash } from 'node:crypto';
import type pg from 'pg';
import { type Db, transaction } from './db/connect.ts';
import type { Item, Member } from './db/store.ts';
import * as store from './db/store.ts';
import { extractText } from './extract-text.ts';
import type { Chat, FileStore, Incoming, Reply } from './messages.ts';
import {
  type Category,
  findCategoryByName,
  readCategoryName,
  type Sorted,
  sortFile,
  sortNote,
} from './sorting.ts';

export type Services = { pool: pg.Pool; chat: Chat; files: FileStore };

/** What to say back, and which item it is about. */
type Answer = { reply: Reply; itemId?: number };

type Context = { db: Db; member: Member; services: Services };

const UNSORTED_FOLDER = 'Unsorted';
const MAX_CHOICES = 10; // WhatsApp's limit for one list
const MAX_NAME_LENGTH = 24; // WhatsApp's limit for one list row
const MAX_NOTE_LENGTH = 4000; // WhatsApp allows 4096 characters in a reply

const HELP = `Send me a note, photo or file and I'll sort it.

• *find* laplace slides: search what you saved
• *list*: see your categories and how much is in each
• Reply *move to GET207* to something to refile it
• Reply *delete* to something to remove it
• Start a note with *Groceries:* to choose where it goes`;

const WHICH_ITEM =
  'I can\'t tell which item you mean. Use "find", open the item, then reply to it.';

const say = (text: string): Reply => ({ type: 'text', text });

/** Handles one incoming message from start to finish. Never throws. */
export async function handleMessage(services: Services, message: Incoming): Promise<void> {
  const { pool, chat } = services;
  let answer: Answer | undefined;
  try {
    answer = await transaction(pool, async (db) => {
      const member = await store.lockMember(db, message.from);
      if (!member) {
        // Strangers get no reply, because it would cost one. The log explains the silence.
        console.warn(`Ignored message ${message.id}: the sender is not a Sorta user.`);
        return undefined;
      }
      if (!(await store.acceptMessage(db, message.id))) return undefined;

      const result = await decide({ db, member, services }, message);
      if (result.itemId) await store.linkMessage(db, message.id, result.itemId);
      return result;
    });
  } catch (error) {
    console.error(`Could not handle message ${message.id}:`, error);
    answer = { reply: say("Something went wrong and I couldn't do that. Please send it again.") };
  }
  if (!answer) return;

  try {
    const replyId = await sendReply(chat, message.from, answer.reply);
    if (answer.itemId) await store.linkMessage(pool, replyId, answer.itemId);
  } catch (error) {
    console.error(`Could not reply to message ${message.id}:`, error);
  }
}

/** WhatsApp refuses some file types, so fall back to a link. */
async function sendReply(chat: Chat, to: string, reply: Reply): Promise<string> {
  try {
    return await chat.send(to, reply);
  } catch (error) {
    if (reply.type !== 'file') throw error;
    return chat.send(to, say(`I couldn't send ${reply.file.name} here. Open it: ${reply.link}`));
  }
}

async function decide(context: Context, message: Incoming): Promise<Answer> {
  switch (message.type) {
    case 'text':
      return handleText(context, message.text.trim(), message.replyTo);
    case 'file':
      return saveFile(context, message);
    case 'choice':
      return handleChoice(context, message.choiceId);
    case 'unsupported':
      return { reply: say("I can't keep that kind of message yet. Send text, a photo or a file.") };
  }
}

async function handleText(context: Context, text: string, replyTo?: string): Promise<Answer> {
  const { db, member } = context;
  if (/^help$/i.test(text)) return { reply: say(HELP) };
  if (/^list$/i.test(text)) return list(context);

  if (/\b(password|passcode|pin)\b\s*(is\b|:|=)/i.test(text)) {
    return {
      reply: say("I don't keep passwords, so I didn't save that. A password manager is safer."),
    };
  }

  const query = text.match(/^find\s+(.+)/is)?.[1];
  if (query) return find(context, query);

  const repliedTo = replyTo ? await store.getItemByMessage(db, member.spaceId, replyTo) : undefined;

  const target = replyTo ? text.match(/^move\s+to\s+(.+)/i)?.[1] : undefined;
  if (target) {
    return repliedTo ? fileUnder(context, repliedTo, target) : { reply: say(WHICH_ITEM) };
  }
  if (/^delete$/i.test(text)) {
    return repliedTo ? remove(context, repliedTo) : { reply: say(WHICH_ITEM) };
  }
  if (repliedTo && /^share with class\b/i.test(text)) {
    return { reply: say("Sharing with a class isn't ready yet. This stays just yours.") };
  }

  // A reply to "Where should this go?" is the category's name.
  if (repliedTo && repliedTo.categoryId === null && !text.includes('\n')) {
    return fileUnder(context, repliedTo, text);
  }
  // So is typing an existing category's name right after being asked.
  if (!replyTo && findCategoryByName(await store.listCategories(db, member.spaceId), text)) {
    const waiting = await store.getNewestUnsorted(db, member.spaceId);
    if (waiting) return fileUnder(context, waiting, text);
  }

  return saveNote(context, text);
}

async function handleChoice(context: Context, choiceId: string): Promise<Answer> {
  const [action, itemId, ...rest] = choiceId.split(':');
  const item = await store.getItem(context.db, context.member.spaceId, Number(itemId));
  if (!item) return { reply: say("I can't find that any more.") };
  return action === 'open' ? open(context, item) : fileUnder(context, item, rest.join(':'));
}

// --- Saving ---

async function saveNote({ db, member }: Context, text: string): Promise<Answer> {
  const categories = await store.listCategories(db, member.spaceId);
  const votes = await store.countWordVotes(db, member.spaceId, describeForVoting(text));
  const sorted = sortNote(text, categories, votes);
  const firstLine = text.split('\n')[0] ?? text;
  const title = shorten(firstLine, 80);

  const itemId = await store.createItem(db, member, {
    kind: 'note',
    title,
    text,
    categoryId: sorted.sure ? sorted.category.id : null,
  });
  if (!sorted.sure) return { itemId, reply: askWhere(itemId, title, sorted) };
  return { itemId, reply: say(`Saved to ${sorted.category.name}.`) };
}

/** Digits don't vote, so a phone number is spelled out as words that can. */
function describeForVoting(text: string): string {
  const hasPhoneNumber = /(?:\+|\b)\d(?:[ -]?\d){9,13}\b/.test(text);
  return hasPhoneNumber ? `${text} phone number` : text;
}

async function saveFile(
  { db, member, services }: Context,
  message: Extract<Incoming, { type: 'file' }>,
): Promise<Answer> {
  const bytes = await services.chat.download(message.mediaId);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const categories = await store.listCategories(db, member.spaceId);

  const existing = await store.getItemByFile(db, member.spaceId, sha256);
  if (existing) {
    const reply = existing.categoryName
      ? say(`You already have this in ${existing.categoryName}.`)
      : askWhere(existing.id, existing.title, { sure: false, guesses: categories });
    return { itemId: existing.id, reply };
  }

  const text = await extractText(bytes, message.mimeType);
  const described = [message.caption, message.name].filter(Boolean).join(' ');
  const votes = await store.countWordVotes(db, member.spaceId, described);
  const sorted = sortFile({ ...message, text }, categories, votes);
  const name = message.name ?? nameForPhoto(message.caption, message.mimeType);

  const fileId = await store.saveFileRecord(db, {
    sha256,
    name,
    mimeType: message.mimeType,
    sizeBytes: bytes.length,
  });
  const itemId = await store.createItem(db, member, {
    kind: message.kind,
    title: name,
    caption: message.caption,
    text,
    fileId,
    categoryId: sorted.sure ? sorted.category.id : null,
  });
  // Upload last: if anything above fails, no stray file is left in Drive.
  const folder = sorted.sure ? sorted.category.name : UNSORTED_FOLDER;
  const driveFileId = await services.files.save(folder, {
    name,
    mimeType: message.mimeType,
    bytes,
  });
  await store.setDriveFile(db, itemId, driveFileId);

  if (!sorted.sure) return { itemId, reply: askWhere(itemId, name, sorted) };
  return { itemId, reply: say(`Saved ${name} to ${sorted.category.name}.`) };
}

/** WhatsApp photos arrive without a name, so make one from the caption and date. */
function nameForPhoto(caption: string | undefined, mimeType: string): string {
  const now = new Date();
  const date = now.toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' }); // 2026-12-26
  const time = now.toLocaleTimeString('en-GB', { timeZone: 'Africa/Lagos' }).replaceAll(':', '-');
  const words = shorten((caption ?? 'Photo').replace(/[\\/\s]+/g, ' ').trim(), 60);
  return `${words} ${date} ${time}.${mimeType === 'image/png' ? 'png' : 'jpg'}`;
}

function askWhere(
  itemId: number,
  title: string,
  { guesses, newCourse }: Extract<Sorted, { sure: false }>,
): Reply {
  const names = guesses.map((category) => category.name);
  const choices = [
    ...(newCourse ? [{ title: newCourse, description: 'New course' }] : []),
    ...names.map((name) => ({ title: name })),
  ].map((choice) => ({ ...choice, id: `file:${itemId}:${choice.title}` }));
  return {
    type: 'choices',
    text: `Where should "${shorten(title, 80)}" go?\nPick one, or reply to this message with a new name.`,
    choices: choices.slice(0, MAX_CHOICES),
  };
}

// --- Moving ---

/** Puts an item in a category, creating the category if it is new. */
async function fileUnder(
  { db, member, services }: Context,
  item: Item,
  typedName: string,
): Promise<Answer> {
  const wanted = readCategoryName(typedName);
  if (!wanted.name || wanted.name.length > MAX_NAME_LENGTH) {
    const reply = say(`Category names can have up to ${MAX_NAME_LENGTH} characters. Try another?`);
    return { itemId: item.id, reply };
  }

  const categories = await store.listCategories(db, member.spaceId);
  const known = findCategoryByName(categories, typedName);
  const category: Category =
    known ?? (await store.createCategory(db, member.spaceId, wanted.name, wanted.kind));

  if (item.categoryId === category.id) {
    return { itemId: item.id, reply: say(`That's already in ${category.name}.`) };
  }
  await store.setCategory(db, item.id, category.id);
  if (item.driveFileId) await services.files.move(item.driveFileId, category.name);

  const verb = item.categoryId === null ? 'Saved' : 'Moved';
  const isNew = known ? '' : ', a new category';
  return { itemId: item.id, reply: say(`${verb} to ${category.name}${isNew}.`) };
}

// --- Deleting ---

async function remove({ db, services }: Context, item: Item): Promise<Answer> {
  await store.deleteItem(db, item.id);
  if (!item.driveFileId) return { reply: say(`Deleted "${shorten(item.title, 80)}".`) };

  // Drive last: if this fails, the database change is undone too.
  await services.files.remove(item.driveFileId);
  return {
    reply: say(`Deleted ${item.title}. You can still restore it from Drive's trash for 30 days.`),
  };
}

// --- Finding ---

async function list({ db, member }: Context): Promise<Answer> {
  const counts = await store.countItems(db, member.spaceId);
  if (counts.length === 0) return { reply: say("You haven't saved anything yet.") };

  const lines = counts.map(({ name, count }) => `• ${name ?? 'Not sorted yet'}: ${count}`);
  const example = counts[0]?.name ?? 'laplace';
  const text = ['You have saved:', ...lines, '', `Send *find ${example}* to look inside.`];
  return { reply: say(shorten(text.join('\n'), MAX_NOTE_LENGTH)) };
}

async function find(context: Context, query: string): Promise<Answer> {
  const { db, member } = context;
  const categories = await store.listCategories(db, member.spaceId);

  // "find GET207 laplace" means: search for "laplace" inside GET207.
  const words = query.trim().split(/\s+/);
  const inCategory =
    findCategoryByName(categories, query) ?? findCategoryByName(categories, words[0] ?? '');
  const isWholeQuery = inCategory && findCategoryByName(categories, query) === inCategory;
  const searchWords = !inCategory ? query : isWholeQuery ? '' : words.slice(1).join(' ');

  const items = await store.searchItems(
    db,
    member.spaceId,
    searchWords.replace(/[^\p{L}\p{N}]+/gu, ' '),
    inCategory?.id,
    MAX_CHOICES,
  );
  const [only] = items;
  if (!only) return { reply: say(`I found nothing for "${shorten(query, 80)}".`) };
  if (items.length === 1) return open(context, only);

  return {
    reply: {
      type: 'choices',
      text: `Here's what matches "${shorten(query, 80)}". Which one?`,
      choices: items.map((item) => ({
        id: `open:${item.id}`,
        title: shorten(item.title, MAX_NAME_LENGTH),
        description: shorten(`${item.categoryName ?? UNSORTED_FOLDER} · ${item.title}`, 72),
      })),
    },
  };
}

async function open({ services }: Context, item: Item): Promise<Answer> {
  if (!item.driveFileId || item.kind === 'note') {
    return { itemId: item.id, reply: say(shorten(item.text ?? item.title, MAX_NOTE_LENGTH)) };
  }
  const file = {
    name: item.fileName ?? item.title,
    mimeType: item.mimeType ?? 'application/octet-stream',
    bytes: await services.files.read(item.driveFileId),
  };
  const link = services.files.link(item.driveFileId);
  return { itemId: item.id, reply: { type: 'file', kind: item.kind, file, link } };
}

function shorten(text: string, maxLength: number): string {
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;
}
