// Vercel needs to see "hono" imported here to recognise the entry file.
import type { Hono } from 'hono';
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
  },
  { appSecret: setting('WHATSAPP_APP_SECRET'), verifyToken: setting('WHATSAPP_VERIFY_TOKEN') },
);

export default app;
