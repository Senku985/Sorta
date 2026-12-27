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
  expect(bot.lastText()).toContain('1. GET207 Fourier.txt\n2. GET207 Laplace_slides.txt\n');
  await bot.tap('1');
  expect(bot.lastText()).toBe('[GET207 Fourier.txt]');

  await bot.text('rice, eggs, milk');
  await bot.text('find egg');
  expect(bot.lastText()).toBe('rice, eggs, milk');

  await bot.text("find o'brien & (sons) !");
  expect(bot.lastText()).toContain('I found nothing');
});

test('shows what is not sorted yet, so it can be sorted', async () => {
  await bot.text('Groceries: rice');
  await bot.text('find not sorted');
  expect(bot.lastText()).toBe('Everything is sorted.');

  for (let i = 1; i <= 11; i += 1) await bot.text(`mystery ${i}`);
  await bot.text('find Not sorted yet');
  expect(bot.lastText()).toContain('1. mystery 11\n2. mystery 10\n');
  expect(bot.lastText()).toContain('There are more. These are the first 10.');
  expect(bot.lastText()).not.toContain('rice');

  await bot.text('find unsorted 7');
  expect(bot.lastText()).toContain('mystery 7');
});

test('lists links in full, and a tap sends only the number', async () => {
  const link = `https://example.com/${'path/'.repeat(20)}`;
  await bot.text(`Phone numbers: ${link}`);
  await bot.text('Groceries: https://example.com/shop');
  await bot.text('find example.com');
  expect(bot.lastText()).toContain(`${link} (Phone numbers)`);
  expect(bot.last().reply).toMatchObject({ choices: [{ title: '1' }, { title: '2' }] });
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

test('deletes a whole category, but only after a yes', async () => {
  await bot.files({ contents: 'page 1' }, { contents: 'page 2' });
  await bot.text('Home / Repairs', bot.last().id);
  await bot.text('Home: call the landlord');
  await bot.text('Groceries: rice');

  await bot.text('delete category home');
  expect(bot.lastText()).toContain('*Home*?\nIt has 2 files, 1 note.\n');
  expect(bot.lastText()).toContain('inside it: Repairs.');
  await bot.tap('No, keep it');
  expect(await bot.countItems()).toBe(4);

  await bot.text('delete home');
  const question = bot.last().reply;
  await bot.text('Home: pay the plumber');
  if (question.type !== 'choices') throw new Error('Expected a question');
  const choiceId = question.choices[0]?.id ?? '';
  await bot.receive({ id: 'late', from: OWNER, type: 'choice', choiceId });
  expect(bot.lastText()).toContain('It has 2 files, 2 notes.');

  const folder = await bot.services.files.findFolder(['Home']);
  expect(folder).toBeDefined();
  await bot.tap('Yes, delete it');
  expect(bot.lastText()).toContain('Deleted the category Home. You can still restore');
  expect(await bot.services.files.findFolder(['Home'])).toBeUndefined();
  await bot.text('list');
  expect(bot.lastText()).toContain('You have saved:\n• *Groceries*: 1 note\n\n');

  await bot.text('delete category home');
  expect(bot.lastText()).toContain('I don\'t have a category called "home"');
  await bot.text('delete old emails');
  expect(bot.lastText()).toContain('Where should');
});

test('keeps the whole category if Drive cannot delete its folder', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await bot.files({ contents: 'page 1' }, { contents: 'page 2' });
  await bot.text('Home', bot.last().id);
  await bot.text('delete category Home');
  vi.spyOn(bot.services.files, 'remove').mockRejectedValueOnce(new Error('down'));
  await bot.tap('Yes, delete it');
  expect(bot.lastText()).toContain('Something went wrong');
  expect(await bot.countItems()).toBe(2);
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
    'You have saved:\n• *Groceries*: 2 notes\n• *Workouts*: 1 note\n• *Not sorted yet*: 1 note\n\nSend *find Groceries* to look inside.\nSend *find not sorted* to see what still needs a category.',
  );
});

test('files a batch in a folder inside a folder', async () => {
  const makeFolder = vi.spyOn(bot.services.files, 'makeFolder');
  await bot.files({ contents: 'page 1' }, { contents: 'page 2' });
  await bot.text('home/repairs and quotes', bot.last().id);
  expect(bot.lastText()).toBe('Saved all 2 to Home / Repairs and quotes, a new category.');
  expect(makeFolder).toHaveBeenLastCalledWith(['Home', 'Repairs and quotes']);

  await bot.text('Home: buy light bulbs');
  expect(bot.lastText()).toBe('Saved to Home.');
  await bot.text('list');
  expect(bot.lastText()).toContain(
    '• *Home*: 2 files, 1 note\n   – Repairs and quotes: 2 files\n\n',
  );

  await bot.text('find home');
  expect(bot.last().reply).toMatchObject({ choices: { length: 3 } });
  for (const query of ['find Home / Repairs and quotes', 'find repairs and quotes']) {
    await bot.text(query);
    expect(bot.last().reply).toMatchObject({ choices: { length: 2 } });
  }

  await bot.timePasses(600);
  await bot.file(undefined, 'page 3');
  await bot.tap('Repairs and quotes');
  expect(bot.lastText()).toBe('Saved to Home / Repairs and quotes.');

  await bot.text('mysterious thing');
  await bot.text('a / b / c', bot.last().id);
  expect(bot.lastText()).toContain('one folder deep');
});

test('courses can each have a folder with the same name', async () => {
  await bot.text('question one', undefined);
  await bot.text('GET209 / Past questions', bot.last().id);
  await bot.text('question two');
  await bot.text('GET207 / Past questions', bot.last().id);
  expect(bot.lastText()).toBe('Saved to GET207 / Past questions, a new category.');
});

test('moves everything in a category, then drops the empty one', async () => {
  await bot.files({ contents: 'page 1' }, { contents: 'page 2' });
  await bot.text('House stuff', bot.last().id);
  await bot.text('move house stuff to Home / Repairs');
  expect(bot.lastText()).toBe('Moved all 2 to Home / Repairs, a new category.');
  await bot.text('list');
  expect(bot.lastText()).toContain('• *Home*: 2 files\n   – Repairs: 2 files\n\n');

  await bot.text('something unclear');
  expect(JSON.stringify(bot.last().reply)).not.toContain('House stuff');
  await bot.text('move groceries to Sunday');
  expect(bot.lastText()).toContain('Where should "move groceries to Sunday" go?');
  await bot.text('move home / repairs to a / b / c');
  expect(bot.lastText()).toContain('one folder deep');
});

test('renames a category and its folder', async () => {
  await bot.files({ contents: 'page 1' }, { contents: 'page 2' });
  await bot.text('Home / Repairs', bot.last().id);
  await bot.text('rename home / repairs to painting');
  expect(bot.lastText()).toBe('Renamed the category Home / Repairs to Home / Painting.');
  await bot.text('rename Home to Ada');
  await bot.text('list');
  expect(bot.lastText()).toContain('• *Ada*: 2 files\n   – Painting: 2 files\n\n');

  // The files are where the new names say, so later ones join them.
  await bot.timePasses(600);
  await bot.files({ contents: 'page 3', caption: 'Ada / Painting' });
  expect(await bot.services.files.findFolder(['Ada', 'Painting'])).toBeDefined();
  await bot.text('find Ada');
  expect(bot.last().reply).toMatchObject({ choices: { length: 3 } });

  await bot.text('rename Ada to Groceries');
  expect(bot.lastText()).toContain('You already have Groceries');
  await bot.text('rename Workouts to Ada / Workouts');
  expect(bot.lastText()).toContain('send *move category Workouts to Ada / Workouts*');
  await bot.text('rename nothing to Something');
  expect(bot.lastText()).toContain('I don\'t have a category or file called "nothing"');
});

test('renames a file, keeping its ending', async () => {
  const rename = vi.spyOn(bot.services.files, 'rename');
  const [photo] = await bot.files({ contents: 'board' });
  await bot.text('rename to Circuit / diagram', photo);
  expect(bot.lastText()).toMatch(/^Renamed the photo Photo .*\.jpg to Circuit diagram\.jpg\.$/);
  expect(rename).toHaveBeenLastCalledWith(expect.any(String), 'Circuit diagram.jpg');

  await bot.text('rename circuit diagram to Ohms law.jpg');
  await bot.text('find ohms');
  expect(bot.lastText()).toBe('[Ohms law.jpg]');

  await bot.files({ contents: 'x' }, { contents: 'y' });
  await bot.text('rename to Something', bot.last().id);
  expect(bot.lastText()).toContain("can't tell which item");

  await bot.files({ name: 'scan.txt', contents: '1' }, { name: 'scan.txt', contents: '2' });
  await bot.text('rename scan.txt to Notes');
  expect(bot.lastText()).toContain('You have 2 files called "scan.txt"');
});

test('a name sent as a reply to a sorted file is not saved as a note by mistake', async () => {
  const [photo] = await bot.files({ contents: 'page' }, { contents: 'other page' });
  await bot.text('Recipes', bot.last().id);

  await bot.text('Jollof: page 1', photo);
  expect(bot.lastText()).toBe('What is "Jollof: page 1"?');
  expect(await bot.countItems()).toBe(2);
  await bot.tap('A name for this photo');
  expect(bot.lastText()).toMatch(/to Jollof: page 1\.jpg\.$/);

  await bot.text('Baking', photo);
  await bot.tap('A category');
  expect(bot.lastText()).toBe('Moved to Baking, a new category.');
  await bot.text('recipes', photo);
  expect(bot.lastText()).toBe('Moved to Recipes.');
  expect(await bot.countItems()).toBe(2);

  await bot.text('groceries: more rice', photo);
  await bot.tap('A new note');
  expect(bot.lastText()).toBe('Saved to Groceries.');
});

test('saying "category" or "file" settles which one is meant', async () => {
  await bot.files({ name: 'Groceries.txt', contents: 'receipt' });
  await bot.tap('Groceries');
  await bot.text('rename file groceries to Receipt');
  expect(bot.lastText()).toBe('Renamed the file Groceries.txt to Receipt.txt.');
  await bot.text('move category groceries to Shopping');
  expect(bot.lastText()).toBe('Moved to Shopping, a new category.');
  await bot.text('rename category receipt to Bills');
  expect(bot.lastText()).toContain('I don\'t have a category called "receipt"');
  await bot.text('move category nothing to Shopping');
  expect(bot.lastText()).toContain('I don\'t have a category called "nothing"');
});

test('keeps one copy of the same file', async () => {
  await bot.file('GET209.txt', 'same');
  await bot.tap('GET209');
  await bot.file('renamed.txt', 'same');
  expect(bot.lastText()).toBe('You already have this in GET209.');
  expect(await bot.countItems()).toBe(1);
});

test('notices a file that was deleted in Drive, and puts it back when sent again', async () => {
  const save = vi.spyOn(bot.services.files, 'save');
  await bot.file('scan.txt', 'laplace');
  await bot.text('Maths', bot.last().id);
  await bot.text('rename scan to Week 1');
  const firstId = await save.mock.results[0]?.value;
  await bot.services.files.remove(firstId);

  await bot.text('find week 1');
  expect(bot.lastText()).toContain('Week 1.txt was deleted in Drive.');
  await bot.text('move to Physics', bot.last().id);
  expect(bot.lastText()).toBe('Moved to Physics, a new category.');

  await bot.files(
    { name: 'scan.txt', contents: 'laplace' },
    { name: 'b.txt', contents: 'laplace' },
  );
  expect(await bot.countItems()).toBe(1);
  const text = await bot.text('find week 1').then(bot.lastText);
  expect(text).toBe('[Week 1.txt]');
  await bot.file('scan.txt', 'laplace');
  expect(bot.lastText()).toBe('You already have this in Physics.');

  await bot.services.files.remove(await save.mock.results.at(-1)?.value);
  await bot.services.files.remove(await save.mock.results.at(-2)?.value);
  await bot.file('scan.txt', 'laplace');
  expect(bot.lastText()).toBe('Saved Week 1.txt to Physics.');
});

test('handles a message once, even if WhatsApp delivers it twice at the same time', async () => {
  const message = { id: 'twice', from: OWNER, type: 'text', text: 'rice, eggs' } as const;
  await Promise.all([bot.receive(message), bot.receive(message)]);
  expect(bot.sent).toHaveLength(1);
  expect(await bot.countItems()).toBe(1);
});

const photos = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ contents: `photo ${i}` }));

test('asks once about a batch, and one tap files all of it', async () => {
  await bot.files(...photos(64));
  expect(bot.sent).toHaveLength(1);
  expect(bot.lastText()).toContain('Where should these 64 photos go?');

  await bot.tap('Groceries');
  expect(bot.lastText()).toBe('Saved all 64 to Groceries.');
  await bot.text('list');
  expect(bot.lastText()).toContain('• *Groceries*: 64 files\n\n');
});

test('a batch can go to a new category, except the ones you move yourself', async () => {
  const [first] = await bot.files(...photos(5));
  const question = bot.last().id;
  await bot.text('move to GET207', first);
  expect(bot.lastText()).toBe('Saved to GET207, a new category.');

  await bot.text('delete', question);
  expect(bot.lastText()).toContain("can't tell which item");
  await bot.text('move to ENT211', question);
  expect(bot.lastText()).toBe('Saved all 4 to ENT211, a new category.');
  await bot.text('list');
  expect(bot.lastText()).toContain('• *ENT211*: 4 files\n• *GET207*: 1 file\n\n');
});

test('typing a known category files the newest batch, but not older ones', async () => {
  await bot.files(...photos(3));
  await bot.timePasses(600);
  await bot.files({ contents: 'a' }, { contents: 'b' });
  await bot.text('groceries');
  expect(bot.lastText()).toBe('Saved all 2 to Groceries.');
});

test('sums up a batch it can sort, and asks about the rest', async () => {
  await bot.file('GET209.txt', 'first');
  await bot.tap('GET209');
  await bot.timePasses(600);

  await bot.files(
    { name: 'GET209 a.txt', contents: 'a' },
    { name: 'GET209 b.txt', contents: 'b' },
    { name: 'scan.txt', contents: 'c' },
  );
  expect(bot.lastText()).toMatch(/^Sorted 2 files: GET209 \(2\)\.\n\nWhere should "scan.txt" go/);
  await bot.tap('GET209');
  await bot.timePasses(600);

  // The same files again: one reply, and nothing saved twice.
  const before = bot.sent.length;
  await bot.files({ name: 'x.txt', contents: 'a' }, { name: 'y.txt', contents: 'b' });
  expect(bot.lastText()).toBe('Sorted 2 files: GET209 (2).');
  expect(bot.sent).toHaveLength(before + 1);
  expect(await bot.countItems()).toBe(4);
});

test('offers every category, even if the last file sorted itself', async () => {
  await bot.file('scan.txt', 'unclear');
  await bot.files({ name: 'other.txt', contents: 'x' }, { contents: 'y', caption: 'groceries' });
  expect(bot.last().reply).toMatchObject({ type: 'choices', choices: { length: 3 } });
  await bot.tap('Workouts');
  expect(bot.lastText()).toBe('Saved all 2 to Workouts.');
});

test('the same file twice in one batch is saved once, with no stray copy', async () => {
  const save = vi.spyOn(bot.services.files, 'save');
  const remove = vi.spyOn(bot.services.files, 'remove');
  await bot.files({ contents: 'same' }, { contents: 'same' });
  expect(await bot.countItems()).toBe(1);
  expect(save.mock.calls.length - remove.mock.calls.length).toBe(1);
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

test('the menu sends finished commands and drafts the rest', async () => {
  await bot.text('rice, eggs, milk');
  await bot.text('menu');
  await bot.tap('See my categories');
  expect(bot.lastText()).toContain('Groceries');

  await bot.text('help');
  await bot.tap('Find something');
  expect(bot.last().reply).toMatchObject({ type: 'draft', draft: 'find ' });
  expect(await bot.countItems()).toBe(1);
});

test("doesn't save a draft that was sent unfinished", async () => {
  const drafts = [
    'find ',
    'delete category ',
    'rename file OLD NAME to NEW NAME',
    'rename category OLD NAME to NEW NAME',
    'move category FROM to INTO',
  ];
  for (const draft of drafts) await bot.text(draft);
  expect(bot.sent).toHaveLength(drafts.length);
  expect(await bot.countItems()).toBe(0);
});

test("the menu fits WhatsApp's limits", async () => {
  await bot.text('help');
  const { reply } = bot.last();
  if (reply.type !== 'choices') throw new Error('Expected a menu');
  expect(reply.text.length).toBeLessThanOrEqual(4096);
  expect(reply.choices.length).toBeLessThanOrEqual(10);
  for (const { title, description = '' } of reply.choices) {
    expect(title.length).toBeLessThanOrEqual(24);
    expect(description.length).toBeLessThanOrEqual(72);
  }
});

test('sends back a long note in full, in several messages', async () => {
  const lines = Array.from({ length: 400 }, (_, i) => `${i + 1}. rice, eggs and milk`);
  await bot.text(`Groceries:\n${lines.join('\n')}`);
  const before = bot.sent.length;
  await bot.text('find milk');

  const parts = bot.sent
    .slice(before)
    .map(({ reply }) => (reply.type === 'text' ? reply.text : ''));
  expect(parts.length).toBeGreaterThan(1);
  for (const part of parts) expect(part.length).toBeLessThanOrEqual(4096);
  expect(parts.join('\n')).toContain(lines.join('\n'));

  // Replying to any of the parts is about the whole note.
  await bot.text('delete', bot.sent[before]?.id);
  expect(await bot.countItems()).toBe(0);
});

test('saves a drafted email that starts with "Find"', async () => {
  await bot.text('Find attached my report.\n\nKind regards');
  expect(await bot.countItems()).toBe(1);
});
