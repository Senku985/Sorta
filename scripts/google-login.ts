/**
 * Signs in to Google once and prints the refresh token that Sorta uses from
 * then on. Google sends the browser back to this computer, which is why it
 * starts a small server.
 */
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { setting } from '../src/config.ts';

const clientId = setting('GOOGLE_CLIENT_ID');
const clientSecret = setting('GOOGLE_CLIENT_SECRET');
const redirectUri = 'http://localhost:4000';
const state = randomBytes(16).toString('hex'); // proves the answer belongs to this login

const loginUrl = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
  client_id: clientId,
  redirect_uri: redirectUri,
  response_type: 'code',
  scope: 'https://www.googleapis.com/auth/drive.file',
  access_type: 'offline',
  prompt: 'consent',
  state,
})}`;

const server = createServer(async (request, response) => {
  const answer = new URL(request.url ?? '/', redirectUri).searchParams;
  const code = answer.get('code');
  if (!code || answer.get('state') !== state) {
    response.writeHead(400).end('That is not a finished Google sign-in.');
    return;
  }
  const result = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  const body = (await result.json()) as { refresh_token?: string; error?: string };
  response.end('Done. You can close this tab and go back to the terminal.');
  console.log(
    body.refresh_token
      ? `\nAdd this to .env and keep it secret:\nGOOGLE_REFRESH_TOKEN=${body.refresh_token}`
      : `\nGoogle refused the login: ${body.error}`,
  );
  server.close();
});

server.listen(4000, () => console.log(`Open this link and sign in:\n\n${loginUrl}`));
