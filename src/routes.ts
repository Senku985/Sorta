import { Hono } from 'hono';
import { handleMessage, type Services } from './bot.ts';
import { isFromMeta, parseWebhook } from './whatsapp.ts';

export function createApp(
  services: Services,
  secrets: { appSecret: string; verifyToken: string },
): Hono {
  const app = new Hono();

  app.get('/', (c) => c.text('Sorta is running.'));

  // Meta calls this once, when you register the webhook, to check it is yours.
  app.get('/webhook', (c) => {
    const isMeta = c.req.query('hub.verify_token') === secrets.verifyToken;
    return isMeta ? c.text(c.req.query('hub.challenge') ?? '') : c.text('Wrong token', 403);
  });

  app.post('/webhook', async (c) => {
    const body = await c.req.text();
    if (!isFromMeta(body, c.req.header('x-hub-signature-256'), secrets.appSecret)) {
      console.warn('Rejected a webhook call: its signature does not match WHATSAPP_APP_SECRET.');
      return c.text('Bad signature', 401);
    }
    // Work before answering: a serverless host may stop as soon as we respond.
    // If Meta gets impatient and sends a message again, it is only counted once.
    for (const message of parseWebhook(body)) await handleMessage(services, message);
    return c.text('OK');
  });

  return app;
}
