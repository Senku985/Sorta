import type { Db } from './connect.ts';

const starterCategories = [
  {
    name: 'Groceries',
    words:
      'buy market shop rice beans garri yam plantain bread eggs milk sugar salt oil tomatoes ' +
      'pepper onions chicken fish meat noodles spaghetti cereal butter fruit vegetables soap',
  },
  {
    name: 'Workouts',
    words:
      'workout gym exercise sets reps push ups pull ups squats plank deadlift bench press ' +
      'lunges cardio run jog stretch legs chest back arms abs',
  },
  { name: 'Phone numbers', words: 'phone number contact call' },
];

/** Creates the owner, their "just me" space and a few categories. Safe to run again. */
export async function setUpOwner(db: Db, name: string, whatsappNumber: string): Promise<void> {
  const user = await db.query<{ id: number }>(
    `insert into users (name, whatsapp_number) values ($1, $2)
     on conflict (whatsapp_number) do update set name = excluded.name
     returning id`,
    [name, whatsappNumber],
  );
  const userId = user.rows[0]?.id;

  const existing = await db.query(
    `select 1 from space_members m join spaces s on s.id = m.space_id
     where m.user_id = $1 and s.kind = 'personal'`,
    [userId],
  );
  if (existing.rowCount) return;

  const space = await db.query<{ id: number }>(
    `insert into spaces (name, kind) values ('Just me', 'personal') returning id`,
  );
  const spaceId = space.rows[0]?.id;
  await db.query(`insert into space_members (space_id, user_id, role) values ($1, $2, 'owner')`, [
    spaceId,
    userId,
  ]);
  for (const category of starterCategories) {
    await db.query(
      `insert into categories (space_id, name, kind, starter_words) values ($1, $2, 'general', $3)`,
      [spaceId, category.name, category.words],
    );
  }
}
