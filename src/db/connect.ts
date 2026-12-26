import pg from 'pg';

// Postgres ids are 64-bit, which pg returns as strings. Ours stay far below the
// point where a JavaScript number loses accuracy, so read them as numbers.
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

export type Db = pg.Pool | pg.PoolClient;

export function connect(connectionString: string): pg.Pool {
  const pool = new pg.Pool({ connectionString });
  // An idle connection can drop when the database goes to sleep. The pool
  // replaces it, so this only needs logging, not a crash.
  pool.on('error', (error) => console.error('Idle database connection lost:', error.message));
  return pool;
}

/** Runs `work` so that either all of its changes are saved or none are. */
export async function transaction<T>(
  pool: pg.Pool,
  work: (db: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
