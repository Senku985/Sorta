import { readdir, readFile } from 'node:fs/promises';
import type pg from 'pg';
import { transaction } from './connect.ts';

const folder = new URL('../../migrations/', import.meta.url);

/** Applies each SQL file in migrations/ once, in name order. */
export async function migrate(pool: pg.Pool): Promise<string[]> {
  return transaction(pool, async (db) => {
    await db.query('create table if not exists migrations (name text primary key)');
    const { rows } = await db.query<{ name: string }>('select name from migrations');
    const done = new Set(rows.map((row) => row.name));
    const pending = (await readdir(folder)).filter((name) => !done.has(name)).sort();

    for (const name of pending) {
      await db.query(await readFile(new URL(name, folder), 'utf8'));
      await db.query('insert into migrations (name) values ($1)', [name]);
    }
    return pending;
  });
}
