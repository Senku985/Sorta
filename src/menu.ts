import type { Reply } from './messages.ts';

/**
 * Tapping a command sends it straight away, unless it needs more words. Then
 * `draft` is typed into the message box, for the person to finish.
 */
const MENU: { command: string; draft?: string }[] = [
  { command: 'list' },
  { command: 'find', draft: 'find ' },
  { command: 'find not sorted' },
  { command: 'rename file', draft: 'rename file OLD NAME to NEW NAME' },
  { command: 'rename category', draft: 'rename category OLD NAME to NEW NAME' },
  { command: 'move category', draft: 'move category FROM to INTO' },
  { command: 'delete category', draft: 'delete category ' },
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
