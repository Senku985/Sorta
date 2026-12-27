import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { OWNER, startBot } from './helpers.ts';

let bot: Awaited<ReturnType<typeof startBot>>;
beforeEach(async () => {
  bot = await startBot();
});
afterEach(() => bot.stop());

test('sorts everyday notes on day one', async () => {
  await bot.text('rice, eggs, milk');
  expect(bot.lastText()).toBe('Saved to Groceries.');
  await bot.text('push ups 3 sets of 10 reps');
  expect(bot.lastText()).toBe('Saved to Workouts.');
  await bot.text('Tunde 0803 123 4567');
  expect(bot.lastText()).toBe('Saved to Phone numbers.');
});

test('asks when unsure, then learns from the answer', async () => {
  await bot.text('jollof recipe: blend tatashe, fry, simmer');
  expect(bot.lastText()).toContain('Where should');
  await bot.text('Recipes', bot.last().id);
  expect(bot.lastText()).toBe('Saved to Recipes, a new category.');

  await bot.text('fry then simmer tatashe');
  expect(bot.lastText()).toBe('Saved to Recipes.');
});

test('offers a new course once, then files it without asking', async () => {
  await bot.file('GET209 week 1.txt', 'one');
  await bot.tap('GET209');
  expect(bot.lastText()).toBe('Saved to GET209, a new category.');

  await bot.file(undefined, 'photo bytes', 'get209 board');
  expect(bot.lastText()).toMatch(/^Saved get209 board .*\.jpg to GET209\.$/);
});

test('typing a known category right after the question answers it', async () => {
  await bot.text('something mysterious');
  await bot.text('groceries');
  expect(bot.lastText()).toBe('Saved to Groceries.');
  expect(await bot.countItems()).toBe(1);
});

test('moves an item you reply to', async () => {
  await bot.file('GET209.txt', 'laplace');
  await bot.tap('GET209');
  await bot.text('move to get 207', bot.last().id);
  expect(bot.lastText()).toBe('Moved to GET207, a new category.');

  await bot.text('move to GET207', 'a message it never saw');
  expect(bot.lastText()).toContain("can't tell which item");
});

test('finds files and notes', async () => {
  await bot.file('GET207 Laplace_slides.txt', 'transforms');
  await bot.tap('GET207');
  await bot.file('GET207 Fourier.txt', 'series');

  await bot.text('find GET207 laplace slides');
  expect(bot.lastText()).toBe('[GET207 Laplace_slides.txt]');

  await bot.text('find get207');
  expect(bot.last().reply).toMatchObject({ type: 'choices', choices: { length: 2 } });
  await bot.tap('GET207 Fourier.txt');
  expect(bot.lastText()).toBe('[GET207 Fourier.txt]');

  await bot.text('rice, eggs, milk');
  await bot.text('find egg');
  expect(bot.lastText()).toBe('rice, eggs, milk');

  await bot.text("find o'brien & (sons) !");
  expect(bot.lastText()).toContain('I found nothing');
});

test('deletes a note, and a redelivered message does not bring it back', async () => {
  const message = { id: 'note', from: OWNER, type: 'text', text: 'rice, eggs' } as const;
  await bot.receive(message);
  await bot.text('delete', bot.last().id);
  expect(bot.lastText()).toBe('Deleted "rice, eggs".');
  expect(await bot.countItems()).toBe(0);

  await bot.receive(message);
  expect(await bot.countItems()).toBe(0);

  await bot.text('delete');
  expect(bot.lastText()).toContain("can't tell which item");
});

test('deletes a file everywhere, so it can be saved again', async () => {
  const remove = vi.spyOn(bot.services.files, 'remove');
  await bot.file('GET209.txt', 'laplace');
  await bot.tap('GET209');
  await bot.text('delete', bot.last().id);
  expect(bot.lastText()).toContain("Drive's trash");
  await expect(bot.services.files.read(remove.mock.calls[0]?.[0] ?? '')).rejects.toThrow();

  await bot.file('GET209.txt', 'laplace');
  expect(bot.lastText()).toBe('Saved GET209.txt to GET209.');
});

test('keeps the item if Drive cannot delete its file', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await bot.file('GET209.txt', 'laplace');
  vi.spyOn(bot.services.files, 'remove').mockRejectedValueOnce(new Error('down'));
  await bot.text('delete', bot.last().id);
  expect(bot.lastText()).toContain('Something went wrong');
  expect(await bot.countItems()).toBe(1);
});

test('lists categories with how much is in each', async () => {
  await bot.text('list');
  expect(bot.lastText()).toBe("You haven't saved anything yet.");

  await bot.text('Groceries: rice');
  await bot.text('Groceries: milk');
  await bot.text('Workouts: squats');
  await bot.text('something mysterious');
  await bot.text('list');
  expect(bot.lastText()).toBe(
    'You have saved:\n• Groceries: 2\n• Workouts: 1\n• Not sorted yet: 1\n\nSend *find Groceries* to look inside.',
  );
});

test('keeps one copy of the same file', async () => {
  await bot.file('GET209.txt', 'same');
  await bot.tap('GET209');
  await bot.file('renamed.txt', 'same');
  expect(bot.lastText()).toBe('You already have this in GET209.');
  expect(await bot.countItems()).toBe(1);
});

test('handles a message once, even if WhatsApp delivers it twice at the same time', async () => {
  const message = { id: 'twice', from: OWNER, type: 'text', text: 'rice, eggs' } as const;
  await Promise.all([bot.receive(message), bot.receive(message)]);
  expect(bot.sent).toHaveLength(1);
  expect(await bot.countItems()).toBe(1);
});

test('copes with many files forwarded at once', async () => {
  await Promise.all(Array.from({ length: 25 }, (_, i) => bot.file(`${i}.txt`, `file ${i}`)));
  expect(bot.sent).toHaveLength(25);
  expect(await bot.countItems()).toBe(25);
});

test('ignores strangers and never keeps passwords', async () => {
  await bot.receive({ id: 'x', from: '15550001111', type: 'text', text: 'hello' });
  expect(bot.sent).toHaveLength(0);
  await bot.text('wifi password: hunter2');
  expect(bot.lastText()).toContain("don't keep passwords");
  expect(await bot.countItems()).toBe(0);
});

test('if Drive is down, nothing is half saved and it says so', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const save = vi.spyOn(bot.services.files, 'save').mockRejectedValueOnce(new Error('down'));
  await bot.file('GET209.txt', 'laplace');
  expect(bot.lastText()).toContain('Please send it again');
  expect(await bot.countItems()).toBe(0);

  await bot.file('GET209.txt', 'laplace');
  expect(bot.lastText()).toContain('Where should');
  expect(save).toHaveBeenCalledTimes(2);
  log.mockRestore();
});
