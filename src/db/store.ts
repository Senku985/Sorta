import type { Category, WordVotes } from '../sorting.ts';
import type { Db } from './connect.ts';

export type Member = { userId: number; spaceId: number };

export type ItemKind = 'note' | 'document' | 'photo';

export type Item = {
  id: number;
  kind: ItemKind;
  title: string;
  text: string | null;
  createdAt: Date;
  categoryId: number | null;
  categoryName: string | null;
  driveFileId: string | null;
  mimeType: string | null;
};

/** An inner category is named with its parent: "Home / Repairs". */
const fullName = `coalesce(p.name || ' / ', '') || c.name`;

const selectItem = `
  select i.id, i.kind, i.title, i.text, i.created_at as "createdAt",
         i.category_id as "categoryId", ${fullName} as "categoryName",
         i.drive_file_id as "driveFileId", f.mime_type as "mimeType"
  from items i
  left join categories c on c.id = i.category_id
  left join categories p on p.id = c.parent_id
  left join files f on f.id = i.file_id`;

const selectMember = `
  select u.id as "userId", s.id as "spaceId"
  from users u
  join space_members m on m.user_id = u.id and m.role = 'owner'
  join spaces s on s.id = m.space_id and s.kind = 'personal'
  where u.whatsapp_number = $1`;

export async function findMember(db: Db, whatsappNumber: string): Promise<Member | undefined> {
  const { rows } = await db.query<Member>(selectMember, [whatsappNumber]);
  return rows[0];
}

/**
 * Finds who sent a message, and locks their row until the transaction ends.
 * The lock means one person's messages are handled one at a time, so forwarding
 * ten PDFs at once can't save one twice or create the same Drive folder twice.
 */
export async function lockMember(db: Db, whatsappNumber: string): Promise<Member | undefined> {
  const { rows } = await db.query<Member>(`${selectMember} for update of u`, [whatsappNumber]);
  return rows[0];
}

/** Records an incoming message. Returns false if it was already handled. */
export async function acceptMessage(db: Db, messageId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    'insert into messages (whatsapp_message_id) values ($1) on conflict do nothing',
    [messageId],
  );
  return rowCount === 1;
}

/**
 * Remembers that a message is about an item, so a reply to it can find the item.
 * An empty item means the message asked about a whole batch.
 */
export async function linkMessage(db: Db, messageId: string, itemId: number | null): Promise<void> {
  await db.query(
    `insert into messages (whatsapp_message_id, item_id) values ($1, $2)
     on conflict (whatsapp_message_id) do update set item_id = excluded.item_id`,
    [messageId, itemId],
  );
}

/** Most recently used first, so the likeliest ones are easy to tap. */
export async function listCategories(db: Db, spaceId: number): Promise<Category[]> {
  const { rows } = await db.query<Category>(
    `select c.id, ${fullName} as name, c.kind, c.parent_id as "parentId" from categories c
     left join categories p on p.id = c.parent_id
     left join items i on i.category_id = c.id
     where c.space_id = $1
     group by c.id, p.id
     order by max(i.created_at) desc nulls last, ${fullName}`,
    [spaceId],
  );
  return rows;
}

export async function createCategory(
  db: Db,
  spaceId: number,
  name: string,
  kind: Category['kind'],
  parentId?: number,
): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    'insert into categories (space_id, name, kind, parent_id) values ($1, $2, $3, $4) returning id',
    [spaceId, name, kind, parentId],
  );
  return (rows[0] as { id: number }).id;
}

export async function renameCategory(
  db: Db,
  categoryId: number,
  name: string,
  kind: Category['kind'],
): Promise<void> {
  await db.query('update categories set name = $2, kind = $3 where id = $1', [
    categoryId,
    name,
    kind,
  ]);
}

/** Removes a category if nothing is in it: no items, and no inner categories. */
export async function deleteCategoryIfEmpty(db: Db, categoryId: number): Promise<void> {
  await db.query(
    `delete from categories where id = $1
       and not exists (select 1 from items where category_id = $1)
       and not exists (select 1 from categories where parent_id = $1)`,
    [categoryId],
  );
}

/** Deletes a category, the categories inside it, and every item in them. */
export async function deleteCategory(db: Db, categoryId: number): Promise<void> {
  for (const item of await listItemsUnder(db, categoryId)) await deleteItem(db, item.id);
  await db.query('delete from categories where $1 in (id, parent_id)', [categoryId]);
}

/**
 * For each word in `text`, counts how often each category has used it before.
 * Postgres reduces words to their stem, so "eggs" and "egg" count as one word.
 * Items in an inner category vote for its parent, because choosing between
 * "Notes" and "Past questions" by their words would often be wrong.
 */
export async function countWordVotes(db: Db, spaceId: number, text: string): Promise<WordVotes> {
  const { rows } = await db.query<{ word: string; categoryId: number | null; votes: number }>(
    `with message as (
       select word from unnest(tsvector_to_array(to_tsvector('english', $2))) word
       where word !~ '^[0-9]'
     ), seen as (
       select coalesce(c.parent_id, c.id) as category_id,
              unnest(tsvector_to_array(i.search)) as word
       from items i join categories c on c.id = i.category_id
       where i.space_id = $1 and i.kind = 'note'
       union all
       select id, unnest(tsvector_to_array(to_tsvector('english', name || ' ' || starter_words)))
       from categories where space_id = $1 and parent_id is null
     )
     select message.word, seen.category_id as "categoryId", count(seen.word) as votes
     from message left join seen using (word)
     group by message.word, seen.category_id`,
    [spaceId, text],
  );
  const votes: WordVotes = new Map();
  for (const row of rows) {
    const word = votes.get(row.word) ?? new Map<number, number>();
    if (row.categoryId !== null) word.set(row.categoryId, row.votes);
    votes.set(row.word, word);
  }
  return votes;
}

export async function saveFileRecord(
  db: Db,
  file: { sha256: string; name: string; mimeType: string; sizeBytes: number },
): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `insert into files (sha256, name, mime_type, size_bytes) values ($1, $2, $3, $4)
     on conflict (sha256) do update set sha256 = excluded.sha256
     returning id`,
    [file.sha256, file.name, file.mimeType, file.sizeBytes],
  );
  return (rows[0] as { id: number }).id;
}

export async function createItem(
  db: Db,
  member: Member,
  item: {
    kind: ItemKind;
    title: string;
    categoryId: number | null;
    caption?: string | undefined;
    text?: string | undefined;
    fileId?: number;
    driveFileId?: string;
  },
): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `insert into items (space_id, added_by, kind, title, category_id, caption, text, file_id,
                        drive_file_id, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, clock_timestamp()) returning id`,
    [
      member.spaceId,
      member.userId,
      item.kind,
      item.title,
      item.categoryId,
      item.caption,
      item.text,
      item.fileId,
      item.driveFileId,
    ],
  );
  return (rows[0] as { id: number }).id;
}

/** Counts an item as just sent, so a file sent again joins the batch it came with. */
export async function markSentAgain(db: Db, itemId: number): Promise<void> {
  await db.query('update items set created_at = clock_timestamp() where id = $1', [itemId]);
}

export async function setDriveFile(db: Db, itemId: number, driveFileId: string): Promise<void> {
  await db.query('update items set drive_file_id = $2 where id = $1', [itemId, driveFileId]);
}

export async function setTitle(db: Db, itemId: number, title: string): Promise<void> {
  await db.query('update items set title = $2 where id = $1', [itemId, title]);
}

export async function setCategory(db: Db, itemIds: number[], categoryId: number): Promise<void> {
  await db.query('update items set category_id = $2 where id = any($1)', [itemIds, categoryId]);
}

/** Deletes an item, and the record of its file if no other item uses it. */
export async function deleteItem(db: Db, itemId: number): Promise<void> {
  // Keep the message ids: if WhatsApp delivers one again, the item must not come back.
  await db.query('update messages set item_id = null where item_id = $1', [itemId]);
  const { rows } = await db.query<{ fileId: number | null }>(
    'delete from items where id = $1 returning file_id as "fileId"',
    [itemId],
  );
  await db.query(
    'delete from files where id = $1 and not exists (select 1 from items where file_id = $1)',
    [rows[0]?.fileId],
  );
}

type Count = { name: string | null; files: number; notes: number };

/** How much each category holds, fullest first. A null name means unsorted. */
export async function countItems(db: Db, spaceId: number): Promise<Count[]> {
  const { rows } = await db.query<Count>(
    `select ${fullName} as name, count(i.file_id) as files,
            count(*) - count(i.file_id) as notes
     from items i
     left join categories c on c.id = i.category_id
     left join categories p on p.id = c.parent_id
     where i.space_id = $1
     group by c.id, p.id
     order by c.id is null, count(*) desc, ${fullName}`,
    [spaceId],
  );
  return rows;
}

export async function getItem(db: Db, spaceId: number, itemId: number): Promise<Item | undefined> {
  const { rows } = await db.query<Item>(`${selectItem} where i.space_id = $1 and i.id = $2`, [
    spaceId,
    itemId,
  ]);
  return rows[0];
}

export async function getItemByMessage(
  db: Db,
  spaceId: number,
  messageId: string,
): Promise<Item | undefined> {
  const { rows } = await db.query<Item>(
    `${selectItem} join messages m on m.item_id = i.id
     where i.space_id = $1 and m.whatsapp_message_id = $2`,
    [spaceId, messageId],
  );
  return rows[0];
}

export async function getItemByFile(
  db: Db,
  spaceId: number,
  sha256: string,
): Promise<Item | undefined> {
  const { rows } = await db.query<Item>(`${selectItem} where i.space_id = $1 and f.sha256 = $2`, [
    spaceId,
    sha256,
  ]);
  return rows[0];
}

export async function listItemsIn(db: Db, categoryId: number): Promise<Item[]> {
  const { rows } = await db.query<Item>(`${selectItem} where i.category_id = $1`, [categoryId]);
  return rows;
}

/** Everything in a category and in the categories inside it. */
export async function listItemsUnder(db: Db, categoryId: number): Promise<Item[]> {
  const { rows } = await db.query<Item>(`${selectItem} where $1 in (c.id, c.parent_id)`, [
    categoryId,
  ]);
  return rows;
}

/** Files with this name. The ending, like ".pdf", can be left out. */
export async function listFilesNamed(db: Db, spaceId: number, name: string): Promise<Item[]> {
  const { rows } = await db.query<Item>(
    `${selectItem}
     where i.space_id = $1 and i.file_id is not null
       and lower($2) in (lower(i.title), lower(regexp_replace(i.title, '\\.[^. ]+$', '')))`,
    [spaceId, name],
  );
  return rows;
}

/** The newest item that is still waiting for a category. */
export async function getNewestUnsorted(db: Db, spaceId: number): Promise<Item | undefined> {
  const { rows } = await db.query<Item>(
    `${selectItem} where i.space_id = $1 and i.category_id is null order by i.id desc limit 1`,
    [spaceId],
  );
  return rows[0];
}

/**
 * The files that arrived in the same batch as this one, oldest first.
 * A batch ends when no file follows within `maxGapSeconds`.
 */
export async function listBatch(
  db: Db,
  spaceId: number,
  itemId: number,
  maxGapSeconds: number,
): Promise<Item[]> {
  const { rows } = await db.query<Item>(
    `with gaps as (
       select id, created_at,
              created_at - lag(created_at) over (order by created_at, id)
                > make_interval(secs => $3) as starts_batch
       from items where space_id = $1 and file_id is not null
     ), batches as (
       select id, count(*) filter (where starts_batch) over (order by created_at, id) as batch
       from gaps
     )
     ${selectItem} join batches b on b.id = i.id
     where b.batch = (select batch from batches where id = $2)
     order by i.created_at, i.id`,
    [spaceId, itemId, maxGapSeconds],
  );
  return rows;
}

/** If this message asked about a whole batch, the newest file still waiting from it. */
export async function getItemAskedAbout(
  db: Db,
  spaceId: number,
  messageId: string,
): Promise<Item | undefined> {
  const { rows } = await db.query<Item>(
    `${selectItem} join messages m on m.whatsapp_message_id = $2 and m.item_id is null
     where i.space_id = $1 and i.file_id is not null and i.category_id is null
       and i.created_at <= m.created_at
     order by i.created_at desc limit 1`,
    [spaceId, messageId],
  );
  return rows[0];
}

/**
 * Finds items holding all the words, or any of them if nothing holds them all.
 * With no words, returns the newest items.
 */
export async function searchItems(
  db: Db,
  spaceId: number,
  words: string,
  category: number | 'unsorted' | undefined,
  limit: number,
): Promise<Item[]> {
  // plainto_tsquery joins words with "&" (and). Swapping in "|" (or) widens the search.
  for (const operator of ['&', '|']) {
    const { rows } = await db.query<Item>(
      `with q as (
         select replace(plainto_tsquery('english', $2)::text, '&', $5)::tsquery as query
       )
       ${selectItem} cross join q
       where i.space_id = $1
         and ($3::bigint is null or $3 in (c.id, c.parent_id))
         and (not $6 or i.category_id is null)
         and (numnode(q.query) = 0 or i.search @@ q.query)
       order by ts_rank(i.search, q.query) desc, i.id desc
       limit $4`,
      [
        spaceId,
        words,
        category === 'unsorted' ? null : category,
        limit,
        operator,
        category === 'unsorted',
      ],
    );
    if (rows.length > 0) return rows;
  }
  return [];
}
