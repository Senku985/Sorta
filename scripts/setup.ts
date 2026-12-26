import { setting } from '../src/config.ts';
import { connect, transaction } from '../src/db/connect.ts';
import { setUpOwner } from '../src/db/owner.ts';

const pool = connect(setting('DATABASE_URL'));
const name = setting('OWNER_NAME');
await transaction(pool, (db) => setUpOwner(db, name, setting('OWNER_WHATSAPP_NUMBER')));
console.log(`${name} is set up.`);
await pool.end();
