import type { Reply } from './messages.ts';

type MenuItem = { id: string; title: string; description: string } & (
  | { sends: string }
  | { types: string; hint: string }
);

/**
 * Tapping an item either sends its command straight away, or offers to type the
 * start of it, so the person can finish it before sending.
 */
const MENU: MenuItem[] = [
  {
    id: 'find',
    title: 'Find something',
    description: 'Search your notes, photos and files',
    types: 'find ',
    hint: "I'll type *find* for you. Add what you're looking for, then send it.",
  },
  {
    id: 'list',
    title: 'See my categories',
    description: "And how much is in each one. I'll answer straight away",
    sends: 'list',
  },
  {
    id: 'not-sorted',
    title: "See what's not sorted",
    description: "What still needs a category. I'll answer straight away",
    sends: 'find not sorted',
  },
  {
    id: 'rename-file',
    title: 'Rename a file',
    description: 'Give a file a new name',
    types: 'rename file OLD NAME to NEW NAME',
    hint: "I'll type the message for you. Put in the real names, then send it.",
  },
  {
    id: 'rename-category',
    title: 'Rename a category',
    description: 'Give a category a new name',
    types: 'rename category OLD NAME to NEW NAME',
    hint: "I'll type the message for you. Put in the real names, then send it.",
  },
  {
    id: 'move-category',
    title: 'Combine two categories',
    description: 'Put everything in one category into another',
    types: 'move category FROM to INTO',
    hint: "I'll type the message for you. Put in the real names, then send it.",
  },
  {
    id: 'delete-category',
    title: 'Delete a category',
    description: "And everything in it. I'll check with you first",
    types: 'delete category ',
    hint: "I'll type *delete category* for you. Add its name, then send it. I'll still ask you to confirm.",
  },
  {
    id: 'help',
    title: 'How Sorta works',
    description: 'Everything you can send me',
    sends: 'help',
  },
];

export const showMenu = (text: string): Reply => ({
  type: 'choices',
  text,
  button: 'Menu',
  choices: MENU.map(({ id, title, description }) => ({ id: `menu:${id}`, title, description })),
});

export const findMenuItem = (id: string | undefined) => MENU.find((item) => item.id === id);
