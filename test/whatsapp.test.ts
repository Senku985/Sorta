import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createApp } from '../src/routes.ts';
import { parseWebhook, whatsAppChat } from '../src/whatsapp.ts';
import { OWNER, startBot } from './helpers.ts';

let bot: Awaited<ReturnType<typeof startBot>>;
beforeEach(async () => {
  bot = await startBot();
});
afterEach(() => bot.stop());

const webhook = (...messages: object[]) =>
  JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: { messages } }] }] });

const sign = (body: string) =>
  `sha256=${createHmac('sha256', 'app-secret').update(body).digest('hex')}`;

const app = () => createApp(bot.services, { appSecret: 'app-secret', verifyToken: 'verify' });

test('answers a signed message and rejects an unsigned one', async () => {
  const body = webhook({ id: '1', from: OWNER, type: 'text', text: { body: 'rice, eggs' } });

  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const forged = await app().request('/webhook', { method: 'POST', body });
  expect(forged.status).toBe(401);
  expect(warn).toHaveBeenCalledOnce();
  warn.mockRestore();
  expect(bot.sent).toHaveLength(0);

  const headers = { 'x-hub-signature-256': sign(body) };
  const real = await app().request('/webhook', { method: 'POST', body, headers });
  expect(real.status).toBe(200);
  expect(bot.lastText()).toBe('Saved to Groceries.');
});

test("passes Meta's webhook check only with the right token", async () => {
  const right = await app().request('/webhook?hub.verify_token=verify&hub.challenge=42');
  expect(await right.text()).toBe('42');
  const wrong = await app().request('/webhook?hub.verify_token=nope&hub.challenge=42');
  expect(wrong.status).toBe(403);
});

test('understands each kind of WhatsApp message', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const base = { id: '1', from: OWNER };
  const document = { id: 'm1', mime_type: 'application/pdf', filename: 'a.pdf', caption: 'GET209' };
  const [file, tap, contact, sticker, ...rest] = parseWebhook(
    webhook(
      { ...base, type: 'document', document, context: { id: 'earlier' } },
      { ...base, type: 'interactive', interactive: { list_reply: { id: 'open:1', title: 'x' } } },
      {
        ...base,
        type: 'contacts',
        contacts: [{ name: { formatted_name: 'Ada' }, phones: [{ phone: '+234 803 123 4567' }] }],
      },
      { ...base, type: 'sticker' },
      { ...base, type: 'reaction' },
      { ...base, type: 'unsupported', errors: [{ code: 131051 }] },
    ),
  );
  expect(file).toMatchObject({ kind: 'document', mediaId: 'm1', replyTo: 'earlier' });
  expect(tap).toMatchObject({ type: 'choice', choiceId: 'open:1' });
  expect(contact).toMatchObject({ type: 'text', text: 'Ada +234 803 123 4567' });
  expect(sticker).toMatchObject({ type: 'unsupported' });
  expect(rest).toHaveLength(0);
  expect(warn).toHaveBeenCalledOnce();
  warn.mockRestore();
});

test('skips delivery receipts', () => {
  const receipt = { entry: [{ changes: [{ value: { statuses: [{ status: 'read' }] } }] }] };
  expect(parseWebhook(JSON.stringify(receipt))).toEqual([]);
});

test('a draft becomes a link to the chat with the text typed in', async () => {
  const bodies: string[] = [];
  let lookups = 0;
  vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
    if (options.method === 'POST') {
      bodies.push(JSON.parse(options.body as string).text.body);
      return Response.json({ messages: [{ id: 'sent' }] });
    }
    lookups += 1;
    if (lookups === 1) return new Response('Try later', { status: 500 });
    return Response.json({ display_phone_number: '+1 555-010-0000' });
  });
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const chat = whatsAppChat('phone-id', 'token');
    const reply = { type: 'draft', text: 'Finish this', draft: 'find ' } as const;
    for (let i = 0; i < 3; i += 1) await chat.send(OWNER, reply);
  } finally {
    vi.unstubAllGlobals();
    error.mockRestore();
  }
  const withLink = 'Finish this\n\nhttps://wa.me/15550100000?text=find%20';
  // The first lookup failed, the second worked, and the third wasn't needed.
  expect(bodies).toEqual(['Finish this', withLink, withLink]);
  expect(lookups).toBe(2);
});
