import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Chat, FileContent, Incoming, Reply } from './messages.ts';

const API = 'https://graph.facebook.com/v26.0';

// --- Receiving ---

/** Checks Meta's signature, so nobody else can post fake messages to the bot. */
export function isFromMeta(body: string, signature: string | undefined, appSecret: string) {
  const expected = `sha256=${createHmac('sha256', appSecret).update(body).digest('hex')}`;
  const given = Buffer.from(signature ?? '');
  return given.length === expected.length && timingSafeEqual(given, Buffer.from(expected));
}

type Media = { id: string; mime_type: string; caption?: string; filename?: string };

/** The parts of a WhatsApp message that Sorta reads. */
type WhatsAppMessage = {
  id: string;
  from?: string;
  type: string;
  context?: { id?: string };
  text?: { body: string };
  image?: Media;
  document?: Media;
  contacts?: { name?: { formatted_name?: string }; phones?: { phone?: string }[] }[];
  interactive?: { list_reply?: { id: string } };
  unsupported?: { type?: string };
  errors?: { code?: number }[];
};

type Webhook = { entry?: { changes?: { value?: { messages?: WhatsAppMessage[] } }[] }[] };

/** Turns Meta's nested JSON into simple messages. Delivery receipts are skipped. */
export function parseWebhook(body: string): Incoming[] {
  const webhook = JSON.parse(body) as Webhook;
  return (webhook.entry ?? [])
    .flatMap((entry) => entry.changes ?? [])
    .flatMap((change) => change.value?.messages ?? [])
    .flatMap((message) => parseMessage(message) ?? []);
}

function parseMessage(message: WhatsAppMessage): Incoming | undefined {
  // Reactions aren't something to keep, and answering them would waste a reply.
  if (message.type === 'reaction') return undefined;
  // WhatsApp sends one of these ahead of an album. Its photos follow as normal messages.
  if (message.type === 'unsupported') {
    const details = JSON.stringify({ kind: message.unsupported, errors: message.errors });
    console.warn(`Ignored message ${message.id}: WhatsApp could not pass it on. ${details}`);
    return undefined;
  }
  // WhatsApp can hide the number of someone with a username, so Sorta can't tell who it is.
  if (!message.from) {
    console.warn(`Ignored message ${message.id}: WhatsApp did not include the sender's number.`);
    return undefined;
  }
  const base = { id: message.id, from: message.from, replyTo: message.context?.id };

  const media = message.document ?? message.image;
  if (media) {
    return {
      ...base,
      type: 'file',
      kind: message.document ? 'document' : 'photo',
      mediaId: media.id,
      mimeType: media.mime_type.split(';')[0] ?? media.mime_type,
      name: media.filename,
      caption: media.caption,
    };
  }
  if (message.text) return { ...base, type: 'text', text: message.text.body };
  if (message.interactive?.list_reply) {
    return { ...base, type: 'choice', choiceId: message.interactive.list_reply.id };
  }
  // A shared contact card becomes a note like "Ada 0803 123 4567".
  if (message.contacts) {
    const lines = message.contacts.map((contact) =>
      [contact.name?.formatted_name, ...(contact.phones ?? []).map((p) => p.phone)]
        .filter(Boolean)
        .join(' '),
    );
    return { ...base, type: 'text', text: lines.join('\n') };
  }
  return { ...base, type: 'unsupported' };
}

// --- Sending ---

export function whatsAppChat(phoneNumberId: string, accessToken: string): Chat {
  async function call(url: string, options: RequestInit = {}): Promise<Response> {
    const headers = { ...options.headers, authorization: `Bearer ${accessToken}` };
    const response = await fetch(url, { ...options, headers });
    if (!response.ok) {
      throw new Error(`WhatsApp said ${response.status}: ${await response.text()}`);
    }
    return response;
  }

  async function upload(file: FileContent): Promise<string> {
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', file.mimeType);
    form.set('file', new Blob([file.bytes], { type: file.mimeType }), file.name);
    const response = await call(`${API}/${phoneNumberId}/media`, { method: 'POST', body: form });
    return ((await response.json()) as { id: string }).id;
  }

  // Looked up once, because the setting only holds the number's id.
  let ownNumber: Promise<string> | undefined;
  async function lookUpOwnNumber(): Promise<string> {
    const response = await call(`${API}/${phoneNumberId}?fields=display_phone_number`);
    const phone = (await response.json()) as { display_phone_number: string };
    return phone.display_phone_number.replace(/\D/g, '');
  }

  /**
   * WhatsApp has no "type this" button, but a link to a chat can carry a draft.
   * The link is only a shortcut, so without it the message is still sent.
   */
  async function addDraftLink(text: string, draft: string): Promise<string> {
    ownNumber ??= lookUpOwnNumber();
    try {
      return `${text}\n\nhttps://wa.me/${await ownNumber}?text=${encodeURIComponent(draft)}`;
    } catch (error) {
      console.error('Could not look up the number that Sorta sends from:', error);
      ownNumber = undefined; // so the next tap tries again
      return text;
    }
  }

  async function describe(reply: Reply): Promise<object> {
    switch (reply.type) {
      case 'text':
        return { type: 'text', text: { body: reply.text } };
      case 'choices':
        return {
          type: 'interactive',
          interactive: {
            type: 'list',
            body: { text: reply.text },
            action: {
              button: reply.button ?? 'Choose',
              sections: [{ title: 'Choices', rows: reply.choices }],
            },
          },
        };
      case 'draft':
        // Not a link button, because those open the phone's browser first, which is slow.
        return { type: 'text', text: { body: await addDraftLink(reply.text, reply.draft) } };
      case 'file': {
        const id = await upload(reply.file);
        return reply.kind === 'photo'
          ? { type: 'image', image: { id } }
          : { type: 'document', document: { id, filename: reply.file.name } };
      }
    }
  }

  return {
    async download(mediaId) {
      const media = await call(`${API}/${mediaId}`);
      const { url } = (await media.json()) as { url: string };
      const file = await call(url);
      return new Uint8Array(await file.arrayBuffer());
    },

    async send(to, reply) {
      const response = await call(`${API}/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', to, ...(await describe(reply)) }),
      });
      const sent = (await response.json()) as { messages: [{ id: string }] };
      return sent.messages[0].id;
    },
  };
}
