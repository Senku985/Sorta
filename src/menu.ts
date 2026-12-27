import type { Reply } from './messages.ts';

/** Tapping a command runs it, unless it needs more words. Then `hint` says what to type. */
const MENU: { command: string; hint?: string }[] = [
  { command: 'list' },
  { command: 'find', hint: 'Send *find* and what you want, like *find beach*' },
  { command: 'find not sorted' },
  { command: 'rename file', hint: 'Send *rename file OLD NAME to NEW NAME*' },
  { command: 'rename category', hint: 'Send *rename category OLD NAME to NEW NAME*' },
  { command: 'move category', hint: 'Send *move category FROM to INTO*' },
  {
    command: 'delete category',
    hint: 'Send *delete category* and its name, like *delete category Food*',
  },
  { command: 'help' },
];

export const showMenu = (text: string): Reply => ({
  type: 'choices',
  text,
  button: 'Menu',
  choices: MENU.map(({ command }) => ({ id: `menu:${command}`, title: command })),
});

export const findMenuItem = (command: string | undefined) =>
  MENU.find((item) => item.command === command);
