import { createHash } from 'node:crypto';
import type pg from 'pg';
import { type Db, transaction } from './db/connect.ts';
import type { Item, Member } from './db/store.ts';
import * as store from './db/store.ts';
import { extractText } from './extract-text.ts';
import { findMenuItem, showMenu } from './menu.ts';
import type { Chat, Choice, FileStore, Incoming, Reply } from './messages.ts';
import {
  type Category,
  findCategoryByName,
  readCategoryName,
  readNamePart,
  type Sorted,
  sortFile,
  sortNote,
  splitCategoryName,
} from './sorting.ts';

export type Services = {
  pool: pg.Pool;
  chat: Chat;
  files: FileStore;
  /** Runs `work` in PAUSE_SECONDS, once a batch of files has had time to arrive. */
  afterPause(work: () => Promise<void>): Promise<void> | void;
};

type IncomingFile = Extract<Incoming, { type: 'file' }>;

/** What to say back, and which item it is about. An empty item means a whole batch. */
type Answer = { reply: Reply; itemId?: number | null };

type Context = { db: Db; member: Member; services: Services };

/**
 * Once no file has arrived for this long, the batch is over and gets its reply.
 * On a slow network, photos sent together have arrived 13 seconds apart.
 */
export const PAUSE_SECONDS = 20;
/** Unsorted files closer together than this are asked about, and filed, together. */
const BATCH_GAP_SECONDS = 120;
const MOVES_AT_ONCE = 8;

const UNSORTED_FOLDER = 'Unsorted';
const NOT_SORTED = 'Not sorted yet';
const MAX_CHOICES = 10; // WhatsApp's limit for one list
const MAX_NAME_LENGTH = 24; // WhatsApp's limit for one list row
const MAX_TITLE_LENGTH = 100;
const MAX_RESULT_LENGTH = 300; // ten of these fit in one list message
const MAX_MESSAGE_LENGTH = 4096; // WhatsApp's limit. Longer text goes in several messages

const HELP = `*How Sorta works*
Send me a note, photo or file. I'll save it in the right category, or ask you which one. Send many files at once and I'll ask only once.

Tap *Menu* below to pick a command, or send *menu* any time.

*Find things*
• *list*: see all your categories
• *find beach*: search for "beach"
• *find Recipes*: see what's in a category
• *find not sorted*: see what still needs a category

*Change one note, photo or file*
Reply to it with:
• *move to Recipes*: change its category
• *rename to Beach day*: change its name
• *delete*: remove it

*Change a whole category*
• *rename category Food to Recipes*
• *move category Food to Recipes*: put everything in Food into Recipes
• *delete category Food*: remove it and everything in it. I'll check with you first

*Good to know*
• *Home / Repairs* means a category called Repairs inside Home.
• Start a note with *Groceries:* to choose its category yourself.`;

const WHICH_ITEM =
  'I can\'t tell which item you mean. Use "find", open the item, then reply to it.';

const say = (text: string): Reply => ({ type: 'text', text });

/** Handles one incoming message from start to finish. Never throws. */
export async function handleMessage(services: Services, message: Incoming): Promise<void> {
  if (message.type === 'file') return handleFile(services, message);

  await respond(services, message, () =>
    inTurn(services, message, async (context) => {
      if (!(await store.acceptMessage(context.db, message.id))) return undefined;
      const answer = await decide(context, message);
      if (answer.itemId) await store.linkMessage(context.db, message.id, answer.itemId);
      return answer;
    }),
  );
}

/** Saves a file now, but answers after a pause, so a batch gets one reply. */
async function handleFile(services: Services, message: IncomingFile): Promise<void> {
  await respond(services, message, async () => {
    const saved = await saveFile(services, message);
    if (saved) {
      await services.afterPause(() =>
        respond(services, message, () =>
          inTurn(services, message, (context) => reportBatch(context, saved)),
        ),
      );
    }
    return undefined;
  });
}

/** Runs `work` in one transaction, after any other work for the same person. */
async function inTurn<T>(
  services: Services,
  message: Incoming,
  work: (context: Context) => Promise<T>,
): Promise<T | undefined> {
  return transaction(services.pool, async (db) => {
    const member = await store.lockMember(db, message.from);
    if (member) return work({ db, member, services });
    warnAboutStranger(message);
    return undefined;
  });
}

/** Strangers get no reply, because it would cost one. The log explains the silence. */
function warnAboutStranger(message: Incoming): void {
  console.warn(`Ignored message ${message.id}: the sender is not a Sorta user.`);
}

/** Sends the answer that `work` comes up with, or an apology if it fails. */
async function respond(
  { pool, chat }: Services,
  message: Incoming,
  work: () => Promise<Answer | undefined>,
): Promise<void> {
  let answer: Answer | undefined;
  try {
    answer = await work();
  } catch (error) {
    console.error(`Could not handle message ${message.id}:`, error);
    const what = message.type === 'file' && message.name ? ` with ${message.name}` : '';
    answer = {
      reply: say(`Something went wrong${what} and I couldn't do that. Please send it again.`),
    };
  }
  if (!answer) return;

  try {
    for (const part of splitReply(answer.reply)) {
      const replyId = await sendReply(chat, message.from, part);
      if (answer.itemId !== undefined) await store.linkMessage(pool, replyId, answer.itemId);
    }
  } catch (error) {
    console.error(`Could not reply to message ${message.id}:`, error);
  }
}

/** Long text becomes several messages, split at the end of a line or word if possible. */
function splitReply(reply: Reply): Reply[] {
  if (reply.type !== 'text') return [reply];
  const parts: Reply[] = [];
  let rest = reply.text;
  while (rest.length > MAX_MESSAGE_LENGTH) {
    const start = rest.slice(0, MAX_MESSAGE_LENGTH);
    const breakAt = [start.lastIndexOf('\n'), start.lastIndexOf(' ')].find(
      (at) => at > MAX_MESSAGE_LENGTH / 2,
    );
    parts.push(say(rest.slice(0, breakAt ?? MAX_MESSAGE_LENGTH)));
    rest = rest.slice(breakAt === undefined ? MAX_MESSAGE_LENGTH : breakAt + 1);
  }
  return [...parts, say(rest)];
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

async function decide(context: Context, message: Exclude<Incoming, IncomingFile>): Promise<Answer> {
  switch (message.type) {
    case 'text':
      return handleText(context, message.text.trim(), message.replyTo);
    case 'choice':
      return handleChoice(context, message.choiceId);
    case 'unsupported':
      return { reply: say("I can't keep that kind of message yet. Send text, a photo or a file.") };
  }
}

async function handleText(context: Context, text: string, replyTo?: string): Promise<Answer> {
  const { db, member } = context;
  if (/^help$/i.test(text)) return { reply: showMenu(HELP) };
  if (/^menu$/i.test(text)) return { reply: showMenu('Pick a command.') };
  // The menu types the start of these, so they can arrive unfinished.
  if (/^find$/i.test(text)) return { reply: say('Find what? For example: *find beach*') };
  if (/^delete\s+(category|folder)$/i.test(text)) {
    return { reply: say('Delete which category? For example: *delete category Food*') };
  }
  if (/^list$/i.test(text)) return list(context);

  if (/\b(password|passcode|pin)\b\s*(is\b|:|=)/i.test(text)) {
    return {
      reply: say("I don't keep passwords, so I didn't save that. A password manager is safer."),
    };
  }

  // A longer message is a note, like an email that starts "Find attached...".
  const query = isShort(text) ? text.match(/^find\s+(.+)/i)?.[1] : undefined;
  if (query) return find(context, query);

  const repliedTo = replyTo ? await store.getItemByMessage(db, member.spaceId, replyTo) : undefined;

  const askedAbout =
    replyTo && !repliedTo ? await store.getItemAskedAbout(db, member.spaceId, replyTo) : undefined;
  const repliedToAll = repliedTo ? [repliedTo] : await listWaitingWith(context, askedAbout);

  const target = replyTo ? text.match(/^move\s+to\s+(?:category\s+)?(.+)/i)?.[1] : undefined;
  if (target) {
    return repliedToAll.length > 0
      ? fileUnder(context, repliedToAll, target)
      : { reply: say(WHICH_ITEM) };
  }
  if (/^delete$/i.test(text)) {
    return repliedTo ? remove(context, repliedTo) : { reply: say(WHICH_ITEM) };
  }
  if (repliedTo && /^share with class\b/i.test(text)) {
    return { reply: say("Sharing with a class isn't ready yet. This stays just yours.") };
  }

  const categories = await store.listCategories(db, member.spaceId);
  const [, saidCategory, unwanted = ''] =
    text.match(/^delete\s+(category\s+|folder\s+)?(.+)$/i) ?? [];
  const doomed = findCategoryByName(categories, unwanted);
  if (doomed) return askToRemoveCategory(context, categories, doomed);
  if (saidCategory) return { reply: say(noCategoryCalled(unwanted)) };

  const [, isExplicit, from = '', to = ''] =
    text.match(/^move\s+(category\s+|folder\s+)?(.+?)\s+to\s+(.+)$/i) ?? [];
  const source = findCategoryByName(categories, from);
  if (isExplicit && !source) return { reply: say(noCategoryCalled(from)) };
  // "Move groceries to Sunday" is a note, so the target must exist or look like a folder.
  if (source && (isExplicit || to.includes('/') || findCategoryByName(categories, to))) {
    return moveCategory(context, source, to);
  }

  const newTitle = replyTo ? text.match(/^rename\s+to\s+(.+)$/i)?.[1] : undefined;
  if (newTitle) {
    return repliedTo ? renameItem(context, repliedTo, newTitle) : { reply: say(WHICH_ITEM) };
  }
  const [, kind, oldName, newName] =
    text.match(/^rename\s+(?:(category|folder|file|photo)\s+)?(.+?)\s+to\s+(.+)$/i) ?? [];
  if (oldName && newName) return renameByName(context, kind?.toLowerCase(), oldName, newName);

  // A reply to "Where should this go?" is the category's name.
  if (repliedToAll[0]?.categoryId === null && !text.includes('\n')) {
    return fileUnder(context, repliedToAll, text);
  }
  // So is typing an existing category's name right after being asked.
  if (!replyTo && findCategoryByName(categories, text)) {
    const waiting = await store.getNewestUnsorted(db, member.spaceId);
    if (waiting) return fileUnder(context, await listWaitingWith(context, waiting), text);
  }

  // A short reply to a sorted file could be its new name, a category or a note. Don't guess.
  if (repliedTo && repliedTo.kind !== 'note' && isShort(text)) {
    if (findCategoryByName(categories, text)) return fileUnder(context, [repliedTo], text);
    return { itemId: repliedTo.id, reply: askWhatNameIsFor(repliedTo, text) };
  }

  return saveNote(context, text);
}

const isShort = (text: string) => text.length <= MAX_TITLE_LENGTH && !text.includes('\n');

function askWhatNameIsFor(item: Item, name: string): Question {
  const what = item.kind === 'photo' ? 'photo' : 'file';
  const inQuotes = `"${shorten(name, 40)}"`;
  return {
    type: 'choices',
    text: `What is "${name}"?`,
    choices: [
      {
        id: `rename:${item.id}:${name}`,
        title: `A name for this ${what}`,
        description: `Rename the ${what} to ${inQuotes}`,
      },
      {
        id: `file:${item.id}:${name}`,
        title: 'A category',
        description: `Move the ${what} to a new category, ${inQuotes}`,
      },
      { id: `note:${item.id}:${name}`, title: 'A new note', description: 'Save it as a note' },
    ],
  };
}

async function handleChoice(context: Context, choiceId: string): Promise<Answer> {
  const [action, id, ...rest] = choiceId.split(':');
  if (action === 'menu') {
    const item = findMenuItem(id);
    if (!item) return { reply: showMenu('That menu is out of date. Use this one.') };
    if (!item.draft) return handleText(context, item.command);
    const text = `Finish this and send it: *${item.draft.trim()}*`;
    return { reply: { type: 'draft', text, draft: item.draft } };
  }
  if (action === 'remove-category' || action === 'keep-category') {
    return answerRemoveCategory(context, action, Number(id), Number(rest[0]));
  }
  const item = await store.getItem(context.db, context.member.spaceId, Number(id));
  if (!item) return { reply: say("I can't find that any more.") };
  const text = rest.join(':');
  if (action === 'open') return open(context, item);
  if (action === 'rename') return renameItem(context, item, text);
  if (action === 'note') return saveNote(context, text);

  const waiting = action === 'batch' ? await listWaitingWith(context, item) : [];
  return fileUnder(context, waiting.length > 0 ? waiting : [item], text);
}

/** An unsorted item, with the unsorted files that arrived in the same batch. */
async function listWaitingWith({ db, member }: Context, item: Item | undefined): Promise<Item[]> {
  if (!item) return [];
  if (item.kind === 'note') return [item];
  const batch = await store.listBatch(db, member.spaceId, item.id, BATCH_GAP_SECONDS);
  return batch.filter((other) => other.categoryId === null);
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

type SavedFile = { itemId: number; isNew: boolean; sorted: Sorted };

/**
 * Downloads and uploads are slow, so many files can do them side by side. Only
 * the database step at the end takes turns. The item is recorded after its upload,
 * so everything Sorta knows about is really in Drive.
 */
async function saveFile(services: Services, message: IncomingFile): Promise<SavedFile | undefined> {
  const { pool, chat, files } = services;
  const member = await store.findMember(pool, message.from);
  if (!member) {
    warnAboutStranger(message);
    return undefined;
  }
  const bytes = await chat.download(message.mediaId);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const text = await extractText(bytes, message.mimeType);
  const described = [message.caption, message.name].filter(Boolean).join(' ');
  const categories = await store.listCategories(pool, member.spaceId);
  const votes = await store.countWordVotes(pool, member.spaceId, described);
  const sorted = sortFile({ ...message, text }, categories, votes);
  const name = message.name ?? nameForPhoto(message.caption, message.mimeType);

  // Sorta may know this file, but it could have been deleted in Drive since.
  // Then it goes back to where it was, under the same name.
  const known = await store.getItemByFile(pool, member.spaceId, sha256);
  const lost = known?.driveFileId && !(await files.exists(known.driveFileId)) ? known : undefined;

  let driveFileId: string | undefined;
  if (!known || lost) {
    const sortedInto = sorted.sure ? sorted.category.name : null;
    const category = lost ? lost.categoryName : sortedInto;
    const folder = splitCategoryName(category ?? UNSORTED_FOLDER);
    const folderId =
      (await files.findFolder(folder)) ??
      (await inTurn(services, message, () => files.makeFolder(folder)));
    if (!folderId) throw new Error(`Could not make the folder ${folder.join('/')}`);
    driveFileId = await files.save(folderId, {
      name: lost?.title ?? name,
      mimeType: message.mimeType,
      bytes,
    });
  }

  let saved: SavedFile | undefined;
  try {
    saved = await inTurn(services, message, async ({ db }) => {
      if (!(await store.acceptMessage(db, message.id))) return undefined;

      const existing = await store.getItemByFile(db, member.spaceId, sha256);
      if (existing) {
        await store.markSentAgain(db, existing.id);
        await store.linkMessage(db, message.id, existing.id);
        // If two copies arrive at once, only the first one replaces the lost file.
        const isReplaced = lost !== undefined && existing.driveFileId === lost.driveFileId;
        if (isReplaced && driveFileId) await store.setDriveFile(db, existing.id, driveFileId);
        return { itemId: existing.id, isNew: isReplaced, sorted };
      }
      if (!driveFileId) throw new Error('The saved copy was deleted while this one arrived');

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
        driveFileId,
        categoryId: sorted.sure ? sorted.category.id : null,
      });
      await store.linkMessage(db, message.id, itemId);
      return { itemId, isNew: true, sorted };
    });
  } finally {
    // The same file arrived twice at once, or the database failed: don't leave a stray copy.
    if (driveFileId && !saved?.isNew) await files.remove(driveFileId);
  }
  return saved;
}

/** Answers for a whole batch. Only the last file to arrive speaks up. */
async function reportBatch(
  { db, member }: Context,
  { itemId, isNew, sorted }: SavedFile,
): Promise<Answer | undefined> {
  const batch = await store.listBatch(db, member.spaceId, itemId, PAUSE_SECONDS);
  const last = batch.at(-1);
  if (last?.id !== itemId) return undefined;

  const unsorted = batch.filter((item) => item.categoryId === null);
  if (unsorted.length === 0) {
    if (batch.length > 1) return { reply: say(`${countByCategory(batch)}.`) };
    const reply = isNew
      ? say(`Saved ${last.title} to ${last.categoryName}.`)
      : say(`You already have this in ${last.categoryName}.`);
    return { itemId, reply };
  }

  // Files from a moment ago may still be waiting too, so ask about them all at once.
  const waiting = (await store.listBatch(db, member.spaceId, itemId, BATCH_GAP_SECONDS)).filter(
    (item) => item.categoryId === null,
  );
  const guesses = sorted.sure
    ? { guesses: await store.listCategories(db, member.spaceId) }
    : sorted;
  const [only] = waiting;
  const question =
    waiting.length === 1 && only
      ? askWhere(only.id, only.title, guesses)
      : askWhereAll(waiting, guesses);
  if (unsorted.length < batch.length) {
    const done = countByCategory(batch.filter((item) => item.categoryId !== null));
    question.text = `${done}.\n\n${question.text}`;
  }
  return { itemId: waiting.length === 1 && only ? only.id : null, reply: question };
}

/** "Sorted 9 files: GET209 (8), ENT211 (1)" */
function countByCategory(items: Item[]): string {
  const counts = new Map<string | null, number>();
  for (const { categoryName } of items) {
    counts.set(categoryName, (counts.get(categoryName) ?? 0) + 1);
  }
  const parts = [...counts].map(([name, count]) => `${name} (${count})`);
  return `Sorted ${items.length} file${items.length === 1 ? '' : 's'}: ${parts.join(', ')}`;
}

/** WhatsApp photos arrive without a name, so make one from the caption and date. */
function nameForPhoto(caption: string | undefined, mimeType: string): string {
  const now = new Date();
  const date = now.toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' }); // 2026-12-26
  const time = now.toLocaleTimeString('en-GB', { timeZone: 'Africa/Lagos' }).replaceAll(':', '-');
  const words = shorten((caption ?? 'Photo').replace(/[\\/\s]+/g, ' ').trim(), 60);
  return `${words} ${date} ${time}.${mimeType === 'image/png' ? 'png' : 'jpg'}`;
}

type Question = Extract<Reply, { type: 'choices' }>;
type Guesses = Omit<Extract<Sorted, { sure: false }>, 'sure'>;

function askWhere(itemId: number, title: string, guesses: Guesses): Question {
  return {
    type: 'choices',
    text: `Where should "${shorten(title, 80)}" go?\nPick a category, or reply to this message with a new category name.`,
    choices: listChoices(`file:${itemId}`, guesses),
  };
}

function askWhereAll(items: Item[], guesses: Guesses): Question {
  const what = items.every((item) => item.kind === 'photo') ? 'photos' : 'files';
  // Photos have no real names, so listing them wouldn't help.
  const names = items.filter((item) => item.kind !== 'photo').map((item) => item.title);
  const listed = names.slice(0, 5).map((name) => `• ${shorten(name, 60)}`);
  if (names.length > 5) listed.push(`• and ${names.length - 5} more`);
  return {
    type: 'choices',
    text: [
      `Where should these ${items.length} ${what} go?`,
      ...listed,
      'Pick a category for all of them, or reply to this message with a new category name.',
      '',
      'To put one somewhere else, reply to it with *move to* and the category.',
    ].join('\n'),
    choices: listChoices(`batch:${items.at(-1)?.id}`, guesses),
  };
}

function listChoices(action: string, { guesses, newCourse }: Guesses): Choice[] {
  return [
    ...(newCourse ? [{ title: newCourse, description: 'New course' }] : []),
    ...guesses.map(({ name }) => ({ title: name })),
  ]
    .slice(0, MAX_CHOICES)
    .map((choice) => {
      const id = `${action}:${choice.title}`;
      if (choice.title.length <= MAX_NAME_LENGTH) return { ...choice, id };
      // Too long for one row, so "Home / Repairs and quotes" goes on two lines.
      const [parent, inner = ''] = splitCategoryName(choice.title);
      return { id, title: inner, description: `in ${parent}` };
    });
}

// --- Moving ---

/** Puts items in a category, creating the category if it is new. */
async function fileUnder(
  { db, member, services }: Context,
  items: Item[],
  typedName: string,
): Promise<Answer> {
  const only = items.length === 1 ? items[0] : undefined;
  const problem = findNameProblem(typedName);
  if (problem) return { itemId: only?.id ?? null, reply: say(problem) };

  const categories = await store.listCategories(db, member.spaceId);
  const known = findCategoryByName(categories, typedName);
  const category = known ?? (await createCategory(db, member, categories, typedName));

  if (only?.categoryId === category.id) {
    return { itemId: only.id, reply: say(`That's already in ${category.name}.`) };
  }
  await store.setCategory(
    db,
    items.map((item) => item.id),
    category.id,
  );
  // If a move fails, the database change is undone. Trying again skips files already moved.
  const driveFileIds = items.flatMap((item) => item.driveFileId ?? []);
  if (driveFileIds.length > 0) {
    const folderId = await services.files.makeFolder(splitCategoryName(category.name));
    for (let i = 0; i < driveFileIds.length; i += MOVES_AT_ONCE) {
      const group = driveFileIds.slice(i, i + MOVES_AT_ONCE);
      await Promise.all(group.map((id) => services.files.move(id, folderId)));
    }
  }

  const isNew = known ? '' : ', a new category';
  const verb = items[0]?.categoryId === null ? 'Saved' : 'Moved';
  if (!only) return { reply: say(`${verb} all ${items.length} to ${category.name}${isNew}.`) };
  return { itemId: only.id, reply: say(`${verb} to ${category.name}${isNew}.`) };
}

function findNameProblem(typedName: string): string | undefined {
  const parts = splitCategoryName(readCategoryName(typedName));
  if (parts.length > 2) return 'I can only go one folder deep, like *Home / Repairs*. Try another?';
  if (parts.some((part) => !part || part.length > MAX_NAME_LENGTH)) {
    return `Category names can have up to ${MAX_NAME_LENGTH} characters. Try another?`;
  }
  return undefined;
}

/** For "Home / Repairs", also creates Home if it is new. */
async function createCategory(
  db: Db,
  member: Member,
  categories: Category[],
  typedName: string,
): Promise<Category> {
  const [first = '', inner] = splitCategoryName(readCategoryName(typedName));
  const { name, kind } = readNamePart(first);
  const existing = findCategoryByName(categories, name);
  const main = existing ?? {
    id: await store.createCategory(db, member.spaceId, name, kind),
    name,
    kind,
    parentId: null,
  };
  if (!inner) return main;
  return {
    id: await store.createCategory(db, member.spaceId, inner, 'general', main.id),
    name: readCategoryName(`${main.name}/${inner}`),
    kind: 'general',
    parentId: main.id,
  };
}

/** Moves everything in one category to another, and drops the empty one. */
async function moveCategory(context: Context, source: Category, to: string): Promise<Answer> {
  const items = await store.listItemsIn(context.db, source.id);
  if (items.length === 0)
    return { reply: say(`There's nothing in ${source.name} itself to move.`) };

  const { reply } = await fileUnder(context, items, to);
  await store.deleteCategoryIfEmpty(context.db, source.id);
  return { reply };
}

// --- Renaming ---

const noCategoryCalled = (name: string) =>
  `I don't have a category called "${shorten(name, 80)}". Send *list* to see them.`;

/** `kind` is what they said it was, as in "rename file scan to Week 3", if they did. */
async function renameByName(
  context: Context,
  kind: string | undefined,
  from: string,
  to: string,
): Promise<Answer> {
  const { db, member } = context;
  const categories = await store.listCategories(db, member.spaceId);
  const isFile = kind === 'file' || kind === 'photo';
  const category = isFile ? undefined : findCategoryByName(categories, from);
  if (category) return renameCategory(context, categories, category, to);
  if (kind && !isFile) return { reply: say(noCategoryCalled(from)) };

  const files = await store.listFilesNamed(db, member.spaceId, from);
  const [file] = files;
  const name = shorten(from, 80);
  if (!file) {
    return { reply: say(`I don't have a ${isFile ? '' : 'category or '}file called "${name}".`) };
  }
  if (files.length === 1) return renameItem(context, file, to);
  return {
    reply: say(
      `You have ${files.length} files called "${name}". Use "find", open the one you mean, then reply to it with *rename to ${shorten(to, 80)}*.`,
    ),
  };
}

async function renameItem({ db, services }: Context, item: Item, typed: string): Promise<Answer> {
  let title = typed.replace(/[\\/\s]+/g, ' ').trim();
  // Keep the ending, or the file might not open.
  const ending = item.kind === 'note' ? '' : (item.title.match(/\.[^. ]+$/)?.[0] ?? '');
  if (!title.toLowerCase().endsWith(ending.toLowerCase())) title += ending;
  if (title.length > MAX_TITLE_LENGTH) {
    const reply = say(`Names can have up to ${MAX_TITLE_LENGTH} characters. Try a shorter one?`);
    return { itemId: item.id, reply };
  }

  await store.setTitle(db, item.id, title);
  if (item.driveFileId) await services.files.rename(item.driveFileId, title);
  return {
    itemId: item.id,
    reply: say(
      `Renamed the ${item.kind === 'document' ? 'file' : item.kind} ${item.title} to ${title}.`,
    ),
  };
}

/** Renames a category and its Drive folder. An inner one stays inside its parent. */
async function renameCategory(
  { db, services }: Context,
  categories: Category[],
  category: Category,
  to: string,
): Promise<Answer> {
  const path = splitCategoryName(category.name);
  const parent = path.length > 1 ? path[0] : undefined;
  // "rename Home / Repairs to Painting" and "... to Home / Painting" mean the same.
  const newName = readCategoryName(parent && !to.includes('/') ? `${parent}/${to}` : to);
  const problem = findNameProblem(newName);
  if (problem) return { reply: say(problem) };

  const newPath = splitCategoryName(newName);
  const newParent = newPath.length > 1 ? newPath[0] : undefined;
  if (newParent?.toLowerCase() !== parent?.toLowerCase()) {
    return {
      reply: say(`To put it somewhere else, send *move category ${category.name} to ${newName}*.`),
    };
  }
  const taken = findCategoryByName(categories, newName);
  if (taken && taken.id !== category.id) {
    return {
      reply: say(
        `You already have ${taken.name}. To combine them, send *move category ${category.name} to ${taken.name}*.`,
      ),
    };
  }

  const { name, kind } = readNamePart(newPath.at(-1) ?? '');
  await store.renameCategory(db, category.id, name, parent ? 'general' : kind);
  // The folder only exists once a file has gone in it.
  const folderId = await services.files.findFolder(path);
  if (folderId) await services.files.rename(folderId, name);
  return { reply: say(`Renamed the category ${category.name} to ${newName}.`) };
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

/** Deleting a category can take many items with it, so it always needs a yes. */
async function askToRemoveCategory(
  { db }: Context,
  categories: Category[],
  category: Category,
): Promise<Answer> {
  const items = await store.listItemsUnder(db, category.id);
  const files = items.filter((item) => item.driveFileId).length;
  const notes = items.length - files;
  const inner = categories.filter((other) => other.parentId === category.id);

  const lines = [`Delete the category *${category.name}*?`];
  lines.push(items.length > 0 ? `It has ${describeCount(files, notes)}.` : "It's empty.");
  if (inner.length > 0) {
    const names = inner.map(({ name }) => splitCategoryName(name)[1]);
    lines.push(shorten(`That includes the categories inside it: ${names.join(', ')}.`, 500));
  }
  if (files > 0) lines.push("Its folder goes to Drive's trash, where it stays for 30 days.");
  if (notes > 0) lines.push("Notes are only kept here, so they can't be restored.");
  return {
    reply: {
      type: 'choices',
      text: lines.join('\n'),
      choices: [
        { id: `remove-category:${category.id}:${items.length}`, title: 'Yes, delete it' },
        { id: `keep-category:${category.id}`, title: 'No, keep it' },
      ],
    },
  };
}

/** `expected` is how many items the question mentioned. */
async function answerRemoveCategory(
  context: Context,
  action: 'remove-category' | 'keep-category',
  categoryId: number,
  expected: number,
): Promise<Answer> {
  const { db, member, services } = context;
  const categories = await store.listCategories(db, member.spaceId);
  const category = categories.find(({ id }) => id === categoryId);
  if (!category) return { reply: say("I can't find that any more.") };
  if (action === 'keep-category') return { reply: say(`OK, I kept ${category.name}.`) };

  // The question can be tapped days later. If more was saved since, ask again.
  const items = await store.listItemsUnder(db, category.id);
  if (items.length !== expected) return askToRemoveCategory(context, categories, category);

  await store.deleteCategory(db, category.id);
  // Drive last: if this fails, the database change is undone too. Trashing the
  // folder takes its files along, and lets them be restored together.
  const folderId = await services.files.findFolder(splitCategoryName(category.name));
  // Without a folder, because it was renamed in Drive, trash the files themselves.
  const doomed = folderId ? [folderId] : items.flatMap((item) => item.driveFileId ?? []);
  for (let i = 0; i < doomed.length; i += MOVES_AT_ONCE) {
    const group = doomed.slice(i, i + MOVES_AT_ONCE);
    await Promise.all(group.map((id) => services.files.remove(id)));
  }
  const inTrash = items.some((item) => item.driveFileId)
    ? " You can still restore its files from Drive's trash for 30 days."
    : '';
  return { reply: say(`Deleted the category ${category.name}.${inTrash}`) };
}

// --- Finding ---

/** "64 files, 2 notes". Notes are counted apart because they aren't in Drive. */
function describeCount(files: number, notes: number): string {
  const count = (n: number, what: string) => (n > 0 ? [`${n} ${what}${n === 1 ? '' : 's'}`] : []);
  return [...count(files, 'file'), ...count(notes, 'note')].join(', ');
}

async function list({ db, member }: Context): Promise<Answer> {
  const counts = await store.countItems(db, member.spaceId);
  if (counts.length === 0) return { reply: say("You haven't saved anything yet.") };

  // An inner category is listed under its parent, and counts towards it.
  const totals = new Map<string, { files: number; notes: number; inner: string[] }>();
  for (const { name, files, notes } of counts) {
    const [main = '', inner] = splitCategoryName(name ?? NOT_SORTED);
    const group = totals.get(main) ?? { files: 0, notes: 0, inner: [] };
    group.files += files;
    group.notes += notes;
    if (inner) group.inner.push(`   – ${inner}: ${describeCount(files, notes)}`);
    totals.set(main, group);
  }
  const lines = [...totals].flatMap(([main, { files, notes, inner }]) => [
    `• *${main}*: ${describeCount(files, notes)}`,
    ...inner,
  ]);
  const example = counts[0]?.name ?? 'laplace';
  const text = ['You have saved:', ...lines, '', `Send *find ${example}* to look inside.`];
  if (counts.some(({ name }) => name === null)) {
    text.push('Send *find not sorted* to see what still needs a category.');
  }
  return { reply: say(text.join('\n')) };
}

async function find(context: Context, query: string): Promise<Answer> {
  const { db, member } = context;
  const categories = await store.listCategories(db, member.spaceId);

  // "find GET207 laplace" means: search for "laplace" inside GET207. A category's
  // name can be several words, so try the longest match first.
  const words = query.trim().split(/\s+/);
  let inCategory: Category | undefined;
  let nameLength = words.length;
  for (; nameLength > 0; nameLength -= 1) {
    const typed = words.slice(0, nameLength).join(' ');
    inCategory =
      findCategoryByName(categories, typed) ??
      // "find Repairs" is enough when only one parent has a Repairs.
      findOnly(
        categories,
        (c) => splitCategoryName(c.name)[1]?.toLowerCase() === typed.toLowerCase(),
      );
    if (inCategory) break;
  }
  // "find not sorted" looks inside what `list` calls "Not sorted yet".
  const unsorted = inCategory
    ? null
    : query.trim().match(/^(?:not sorted(?: yet)?|unsorted)\b(.*)/is);
  const searchWords = unsorted?.[1] ?? words.slice(nameLength).join(' ');

  const found = await store.searchItems(
    db,
    member.spaceId,
    searchWords.replace(/[^\p{L}\p{N}]+/gu, ' '),
    unsorted ? 'unsorted' : inCategory?.id,
    MAX_CHOICES + 1, // one extra, to know if there are more
  );
  const items = found.slice(0, MAX_CHOICES);
  const [only] = items;
  if (!only && unsorted && !searchWords.trim()) {
    return { reply: say('Everything is sorted.') };
  }
  if (!only) return { reply: say(`I found nothing for "${shorten(query, 80)}".`) };
  if (items.length === 1) return open(context, only);

  // WhatsApp posts the tapped row in the chat, so a row is only a number. The
  // message itself has the details, and any links in it can be opened from there.
  const lines = items.map((item, i) => {
    const where =
      unsorted || item.categoryId === inCategory?.id
        ? ''
        : ` (${item.categoryName ?? 'not sorted yet'})`;
    return `${i + 1}. ${describeResult(item)}${where}`;
  });
  return {
    reply: {
      type: 'choices',
      text: [
        `Here's what matches "${shorten(query, 80)}":`,
        ...lines,
        '',
        ...(found.length > items.length
          ? [`There are more. These are the first ${items.length}.`]
          : []),
        'Which one should I open?',
      ].join('\n'),
      choices: items.map((item, i) => ({ id: `open:${item.id}`, title: `${i + 1}` })),
    },
  };
}

/** A note's first line, long enough to keep a link whole. A file's name. */
function describeResult(item: Item): string {
  const firstLine = item.kind === 'note' ? item.text?.split('\n')[0] : undefined;
  return shorten(firstLine ?? item.title, MAX_RESULT_LENGTH);
}

async function open({ services }: Context, item: Item): Promise<Answer> {
  if (!item.driveFileId || item.kind === 'note') {
    return { itemId: item.id, reply: say(item.text ?? item.title) };
  }
  if (!(await services.files.exists(item.driveFileId))) {
    const text = [
      `${item.title} was deleted in Drive.`,
      "If it is still in the trash there, you can restore it. Or send me the file again and I'll put it back.",
      'To make me forget it, reply *delete* to this message.',
    ].join('\n');
    return { itemId: item.id, reply: say(text) };
  }
  const file = {
    name: item.title,
    mimeType: item.mimeType ?? 'application/octet-stream',
    bytes: await services.files.read(item.driveFileId),
  };
  const link = services.files.link(item.driveFileId);
  return { itemId: item.id, reply: { type: 'file', kind: item.kind, file, link } };
}

function findOnly<T>(list: T[], matches: (value: T) => boolean): T | undefined {
  const found = list.filter(matches);
  return found.length === 1 ? found[0] : undefined;
}

function shorten(text: string, maxLength: number): string {
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;
}
