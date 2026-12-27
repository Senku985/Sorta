// Vercel needs to see "hono" imported here to recognise the entry file.
import { setTimeout as sleep } from 'node:timers/promises';
import { waitUntil } from '@vercel/functions';
import type { Hono } from 'hono';
import { PAUSE_SECONDS } from './bot.ts';
import { setting } from './config.ts';
import { connect } from './db/connect.ts';
import { googleDrive } from './google-drive.ts';
import { createApp } from './routes.ts';
import { whatsAppChat } from './whatsapp.ts';

const app: Hono = createApp(
  {
    pool: connect(setting('DATABASE_URL')),
    chat: whatsAppChat(setting('WHATSAPP_PHONE_NUMBER_ID'), setting('WHATSAPP_ACCESS_TOKEN')),
    files: googleDrive({
      clientId: setting('GOOGLE_CLIENT_ID'),
      clientSecret: setting('GOOGLE_CLIENT_SECRET'),
      refreshToken: setting('GOOGLE_REFRESH_TOKEN'),
    }),
    // Vercel stops a function once it has answered, unless told to wait for something.
    afterPause: (work) => waitUntil(sleep(PAUSE_SECONDS * 1000).then(work)),
  },
  { appSecret: setting('WHATSAPP_APP_SECRET'), verifyToken: setting('WHATSAPP_VERIFY_TOKEN') },
);

export default app;
