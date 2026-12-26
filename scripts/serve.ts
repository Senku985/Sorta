import { serve } from '@hono/node-server';
import app from '../src/index.ts';

serve({ fetch: app.fetch, port: 3000 }, ({ port }) =>
  console.log(`Sorta is listening on http://localhost:${port}`),
);
