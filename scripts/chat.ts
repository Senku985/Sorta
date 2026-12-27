/**
 * Chat with Sorta in the terminal. It uses the real bot and database, but no
 * WhatsApp and no Google Drive: files go in ./local-files instead.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { handleMessage } from '../src/bot.ts';
import { setting } from '../src/config.ts';
import { connect } from '../src/db/connect.ts';
import { localFiles } from '../src/local-files.ts';
import type { Chat, Choice, Incoming } from '../src/messages.ts';

const mimeTypes: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.txt': 'text/plain',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
};

let choices: Choice[] = [];
let lastReplyId = '';

const chat: Chat = {
  download: async (path) => new Uint8Array(await readFile(path)),
  send: async (_to, reply) => {
    if (reply.type === 'file') console.log(`Sorta: [sends ${reply.file.name}]`);
    else console.log(`Sorta: ${reply.text}`);
    if (reply.type === 'draft') console.log(`  [types "${reply.draft}" for you]`);
    choices = reply.type === 'choices' ? reply.choices : [];
    choices.forEach((choice, i) => {
      console.log(
        `  ${i + 1}. ${choice.title}${choice.description ? ` (${choice.description})` : ''}`,
      );
    });
    lastReplyId = randomUUID();
    return lastReplyId;
  },
};

function read(line: string): Incoming {
  const base = { id: randomUUID(), from: setting('OWNER_WHATSAPP_NUMBER') };
  const choice = choices[Number(line) - 1];
  if (choice) return { ...base, type: 'choice', choiceId: choice.id };

  const file = line.match(/^\/file\s+(?:"([^"]+)"|(\S+))\s*(.*)$/);
  if (file) {
    const path = file[1] ?? file[2] ?? '';
    const mimeType = mimeTypes[extname(path).toLowerCase()] ?? 'application/octet-stream';
    const isPhoto = mimeType.startsWith('image/');
    return {
      ...base,
      type: 'file',
      kind: isPhoto ? 'photo' : 'document',
      mediaId: path,
      mimeType,
      name: isPhoto ? undefined : basename(path),
      caption: file[3] || undefined,
    };
  }
  const reply = line.match(/^\/reply\s+(.+)$/)?.[1];
  if (reply) return { ...base, replyTo: lastReplyId, type: 'text', text: reply };
  return { ...base, type: 'text', text: line };
}

const pool = connect(setting('DATABASE_URL'));
// You type one file at a time here, so there is no batch to wait for.
const afterPause = (work: () => Promise<void>) => work();
const services = { pool, chat, files: localFiles('local-files'), afterPause };

console.log(`Type a note, or:
  /file notes.pdf optional caption   send a file (put "quotes" round a path with spaces)
  /reply move to GET207              reply to Sorta's last message
  1, 2, 3...                         tap a choice
Press Ctrl+D to stop.\n`);

const terminal = createInterface({ input: process.stdin, output: process.stdout, prompt: 'You: ' });
terminal.prompt();
for await (const line of terminal) {
  if (line.trim()) await handleMessage(services, read(line.trim()));
  terminal.prompt();
}
await pool.end();
