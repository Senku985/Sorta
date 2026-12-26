/**
 * Checks each connection in .env and says what is wrong, without printing any
 * secrets. It also links the Meta app to the WhatsApp account: Meta verifies a
 * webhook without that link, then never sends it any messages.
 */
import { setting } from '../src/config.ts';
import { connect } from '../src/db/connect.ts';

const API = 'https://graph.facebook.com/v26.0';

async function check(name: string, run: () => Promise<string>): Promise<void> {
  try {
    console.log(`OK    ${name}: ${await run()}`);
  } catch (error) {
    console.log(`FAIL  ${name}: ${(error as Error).message}`);
  }
}

async function meta<T>(
  path: string,
  options: RequestInit = {},
  token = setting('WHATSAPP_ACCESS_TOKEN'),
): Promise<T> {
  const headers = { authorization: `Bearer ${token}` };
  const response = await fetch(`${API}/${path}`, { ...options, headers });
  const body = (await response.json()) as T & { error?: { message: string } };
  if (!response.ok) throw new Error(body.error?.message ?? `Meta said ${response.status}`);
  return body;
}

type TokenInfo = {
  data: {
    app_id: string;
    scopes?: string[];
    expires_at?: number;
    granular_scopes?: { scope: string; target_ids?: string[] }[];
  };
};

const readTokenInfo = () =>
  meta<TokenInfo>(
    `debug_token?${new URLSearchParams({ input_token: setting('WHATSAPP_ACCESS_TOKEN') })}`,
  );

/** The WhatsApp account id can be given as an argument if the token doesn't reveal it. */
async function findAccountIds(): Promise<string[]> {
  if (process.argv[2]) return [process.argv[2]];
  const { data } = await readTokenInfo();
  const ids = (data.granular_scopes ?? [])
    .filter((scope) => scope.scope.startsWith('whatsapp_business_'))
    .flatMap((scope) => scope.target_ids ?? []);
  if (ids.length === 0) {
    throw new Error(
      'could not find your WhatsApp account id. Copy it from API Setup and run: npm run check -- <id>',
    );
  }
  return [...new Set(ids)];
}

const pool = connect(setting('DATABASE_URL'));

await check('Your number', async () => {
  const number = setting('OWNER_WHATSAPP_NUMBER');
  if (!/^[1-9]\d{9,14}$/.test(number)) {
    throw new Error('it must start with the country code, digits only, like 2348012345678');
  }
  const { rowCount } = await pool.query('select 1 from users where whatsapp_number = $1', [number]);
  if (!rowCount) throw new Error('it is not in the database. Run: npm run db:setup');
  return 'is in the database';
});

await check('WhatsApp token', async () => {
  const { data } = await readTokenInfo();
  if (data.expires_at) {
    const date = new Date(data.expires_at * 1000).toLocaleString();
    throw new Error(`expires ${date}. Make a permanent one under System users`);
  }
  const needed = ['whatsapp_business_messaging', 'whatsapp_business_management'];
  const missing = needed.filter((scope) => !data.scopes?.includes(scope));
  if (missing.length) {
    throw new Error(`is missing ${missing.join(' and ')}. Generate it again with both ticked`);
  }
  return 'works, does not expire and has both permissions';
});

type Subscription = {
  object: string;
  callback_url: string;
  active: boolean;
  fields: { name: string }[];
};

await check('Webhook', async () => {
  const { data } = await readTokenInfo();
  // Asking as the app itself also proves that the app secret is right.
  const appToken = `${data.app_id}|${setting('WHATSAPP_APP_SECRET')}`;
  const subscriptions = await meta<{ data: Subscription[] }>(
    `${data.app_id}/subscriptions`,
    {},
    appToken,
  );
  const webhook = subscriptions.data.find((s) => s.object === 'whatsapp_business_account');
  if (!webhook) throw new Error('is not set up. Add it in Meta under Configuration');
  if (!webhook.active) throw new Error(`${webhook.callback_url} is turned off`);
  if (!webhook.fields.some((field) => field.name === 'messages')) {
    throw new Error(`${webhook.callback_url} is set, but "messages" is not subscribed`);
  }
  return `the app secret is right, and Meta sends messages to ${webhook.callback_url}`;
});

await check('WhatsApp number', async () => {
  const id = setting('WHATSAPP_PHONE_NUMBER_ID');
  const phone = await meta<{ display_phone_number: string }>(`${id}?fields=display_phone_number`);
  return `Sorta will send from ${phone.display_phone_number}`;
});

await check('WhatsApp link', async () => {
  for (const id of await findAccountIds()) {
    await meta(`${id}/subscribed_apps`, { method: 'POST' });
  }
  return 'your Meta app is linked to your WhatsApp account';
});

await check('Google login', async () => {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: setting('GOOGLE_CLIENT_ID'),
      client_secret: setting('GOOGLE_CLIENT_SECRET'),
      refresh_token: setting('GOOGLE_REFRESH_TOKEN'),
      grant_type: 'refresh_token',
    }),
  });
  if (!response.ok) throw new Error('Google refused it. Run: npm run google:login');
  return 'works';
});

await check('Messages received', async () => {
  // Real WhatsApp ids start with "wamid."; the terminal chat's don't.
  const { rows } = await pool.query<{ count: number }>(
    `select count(*) from messages where whatsapp_message_id like 'wamid.%'`,
  );
  const count = rows[0]?.count ?? 0;
  if (!count) throw new Error('none from WhatsApp have reached Sorta yet');
  return `${count} from WhatsApp, counting replies`;
});

await pool.end();
