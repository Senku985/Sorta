import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleMessage, type Services } from '../src/bot.ts';
import { connect } from '../src/db/connect.ts';
import { migrate } from '../src/db/migrate.ts';
import { setUpOwner } from '../src/db/owner.ts';
import { localFiles } from '../src/local-files.ts';
import type { Incoming, Reply } from '../src/messages.ts';

export const OWNER = '2348000000001';

const databaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgres://sorta:sorta@localhost:5432/sorta_test';

/** A bot with an empty database, a fake chat, and files in a temporary folder. */
export async function startBot() {
  // The database is wiped, so refuse to run against anything but a test one.
  if (!new URL(databaseUrl).pathname.endsWith('_test')) {
    throw new Error('TEST_DATABASE_URL must name a database ending in _test');
  }
  const pool = connect(databaseUrl);
  await pool.query('drop schema public cascade; create schema public');
  await migrate(pool);
  await setUpOwner(pool, 'Owner', OWNER);

  const uploads = new Map<string, Uint8Array<ArrayBuffer>>();
  const sent: { id: string; reply: Reply }[] = [];
  const services: Services = {
    pool,
    files: localFiles(await mkdtemp(join(tmpdir(), 'sorta-'))),
    chat: {
      download: async (mediaId) => {
        const bytes = uploads.get(mediaId);
        if (!bytes) throw new Error('No such upload');
        return bytes;
      },
      send: async (_to, reply) => {
        const id = randomUUID();
        sent.push({ id, reply });
        return id;
      },
    },
  };

  const last = () => {
    const message = sent.at(-1);
    if (!message) throw new Error('The bot has not said anything');
    return message;
  };

  return {
    services,
    sent,
    last,
    lastText: () => {
      const { reply } = last();
      return reply.type === 'file' ? `[${reply.file.name}]` : reply.text;
    },
    receive: (message: Incoming) => handleMessage(services, message),
    text: (text: string, replyTo?: string) =>
      handleMessage(services, { id: randomUUID(), from: OWNER, type: 'text', text, replyTo }),
    file: (name: string | undefined, contents: string, caption?: string) => {
      const mediaId = randomUUID();
      uploads.set(mediaId, new TextEncoder().encode(contents));
      return handleMessage(services, {
        id: randomUUID(),
        from: OWNER,
        type: 'file',
        kind: name ? 'document' : 'photo',
        mediaId,
        mimeType: name ? 'text/plain' : 'image/jpeg',
        name,
        caption,
      });
    },
    tap: (title: string) => {
      const { reply } = last();
      const choice = reply.type === 'choices' && reply.choices.find((c) => c.title === title);
      if (!choice) throw new Error(`No choice called ${title}`);
      return handleMessage(services, {
        id: randomUUID(),
        from: OWNER,
        type: 'choice',
        choiceId: choice.id,
      });
    },
    countItems: async () => (await pool.query('select 1 from items')).rowCount,
    stop: () => pool.end(),
  };
}
