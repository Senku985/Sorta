/**
 * Decides which category something belongs to. Everything here is plain logic
 * with no database or network, so each rule is easy to test and explain.
 */

/** The name of an inner category includes its parent: "Sister / Maths". */
export type Category = {
  id: number;
  name: string;
  kind: 'course' | 'general';
  parentId: number | null;
};

const SEPARATOR = ' / ';

/** "Sister / Maths" is the folder Maths inside the folder Sister. */
export function splitCategoryName(name: string): string[] {
  return name.split(SEPARATOR);
}

/** For each word in a message: how often each category (by id) has used it. */
export type WordVotes = Map<string, Map<number, number>>;

export type Sorted =
  | { sure: true; category: Category }
  /** Not sure: categories with the best guesses first, and a course it could create. */
  | { sure: false; guesses: Category[]; newCourse?: string };

// "GET209", "GET 209", "LAG-EEE213". A space is only allowed after capitals,
// otherwise "add 200 grams" would look like a course called ADD200.
const courseCode = /\b(?:[A-Z]{3}-)?[A-Z]{3}[ -]?\d{3}\b|\b(?:[a-z]{3}-)?[a-z]{3}\d{3}\b/gi;
const isAllCapitals = /^[^a-z]*$/;

/** Every course code in the text, tidied to look like GET209 or LAG-EEE213. */
export function findCourseCodes(text: string): string[] {
  const matches = text.replaceAll('_', ' ').match(courseCode) ?? [];
  return matches
    .filter((match) => !/[ -]\d/.test(match) || isAllCapitals.test(match))
    .map(tidyCourseCode);
}

function tidyCourseCode(code: string): string {
  return code.toUpperCase().replace(/[ -](?=\d)/, '');
}

/** "EEE213" and "LAG-EEE213" are the same course: people often drop the prefix. */
function isSameCourse(a: string, b: string): boolean {
  return a === b || a.endsWith(`-${b}`) || b.endsWith(`-${a}`);
}

function escapeForRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Tidies a name someone typed, like "sister/maths", into "Sister / Maths". */
export function readCategoryName(typed: string): string {
  return typed
    .replace(/[.!\s]+$/, '')
    .split('/')
    .map((part) => readNamePart(part).name)
    .filter(Boolean)
    .join(SEPARATOR);
}

/** Tidies a name without a slash, and works out whether it is a course. */
export function readNamePart(typed: string): Pick<Category, 'name' | 'kind'> {
  const name = typed.trim().replace(/\s+/g, ' ');
  if (/^(?:[a-z]{3}-)?[a-z]{3}[ -]?\d{3}$/i.test(name)) {
    return { name: tidyCourseCode(name), kind: 'course' };
  }
  return { name: name.charAt(0).toUpperCase() + name.slice(1), kind: 'general' };
}

export function findCategoryByName(categories: Category[], typed: string): Category | undefined {
  const name = readCategoryName(typed);
  const exact = categories.find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (exact) return exact;

  // "EEE213 / Notes" should find "LAG-EEE213 / Notes".
  const [main = '', ...inner] = splitCategoryName(name);
  if (readNamePart(main).kind === 'general') return undefined;
  return categories.find((c) => {
    const [otherMain = '', ...otherInner] = splitCategoryName(c.name);
    return (
      isSameCourse(otherMain, main) &&
      otherInner.join().toLowerCase() === inner.join().toLowerCase()
    );
  });
}

/** Notes: a label or course code decides, otherwise the words vote. */
export function sortNote(text: string, categories: Category[], votes: WordVotes): Sorted {
  const label = text.match(/^([^:\n]{1,24}):/)?.[1];
  const labelled = label && findCategoryByName(categories, label);
  if (labelled) return { sure: true, category: labelled };

  const byCode = sortByCode(findCourseCodes(text), categories);
  if (byCode) return byCode;

  const { ranked, isClear } = countVotes(categories, votes);
  const winner = ranked[0];
  return winner && isClear ? { sure: true, category: winner } : { sure: false, guesses: ranked };
}

/**
 * Files: trust what you wrote about it, then its name, then what is inside.
 * Word votes only order the guesses, because a misfiled PDF is hard to notice.
 */
export function sortFile(
  file: { caption?: string | undefined; name?: string | undefined; text?: string | undefined },
  categories: Category[],
  votes: WordVotes,
): Sorted {
  const { ranked } = countVotes(categories, votes);

  const caption = (file.caption ?? '').replace(/\s*\/\s*/g, SEPARATOR);
  const mentioned = categories.filter(
    (c) =>
      c.kind === 'general' &&
      new RegExp(`\\b${escapeForRegex(c.name.replace(/(?<=..)s$/i, ''))}s?\\b`, 'i').test(caption),
  );
  // "Sister / Maths" also mentions "Sister", so the inner folder wins.
  const inner = mentioned.filter((c) => c.parentId !== null);
  const named = inner.length > 0 ? inner : mentioned;
  if (named.length === 1 && named[0]) return { sure: true, category: named[0] };

  return (
    sortByCode(findCourseCodes(file.caption ?? ''), categories) ??
    sortByCode(findCourseCodes(file.name ?? ''), categories) ??
    sortByCode(mainCourseCode(file.text ?? ''), categories) ?? { sure: false, guesses: ranked }
  );
}

/** One known course: sure. A new course, or several: ask, with those first. */
function sortByCode(codes: string[], categories: Category[]): Sorted | undefined {
  const distinct = [...new Set(codes)];
  if (distinct.length === 0) return undefined;

  const known = categories.filter((c) => distinct.some((code) => isSameCourse(c.name, code)));
  if (distinct.length === 1 && known.length === 1 && known[0]) {
    return { sure: true, category: known[0] };
  }
  const guesses = [...known, ...categories.filter((c) => !known.includes(c))];
  const newCourse = distinct.find((code) => !known.some((c) => isSameCourse(c.name, code)));
  return { sure: false, guesses, ...(newCourse && { newCourse }) };
}

/**
 * A handout can mention other courses, such as a prerequisite. Its own code
 * should be most of the mentions; if none is, the text doesn't settle it.
 */
function mainCourseCode(text: string): string[] {
  const codes = findCourseCodes(text);
  const counts = new Map<string, number>();
  for (const code of codes) counts.set(code, (counts.get(code) ?? 0) + 1);
  const [top] = [...counts].sort((a, b) => b[1] - a[1]);
  return top && top[1] > codes.length / 2 ? [top[0]] : [];
}

/**
 * Each word has one vote, split between the categories that have used it.
 * The result is clear when at least half the words are familiar and one
 * category takes at least 70% of their votes.
 */
function countVotes(categories: Category[], votes: WordVotes) {
  const scores = new Map<number, number>();
  let familiarWords = 0;
  for (const uses of votes.values()) {
    const total = [...uses.values()].reduce((sum, count) => sum + count, 0);
    if (total === 0) continue;
    familiarWords += 1;
    for (const [categoryId, count] of uses) {
      scores.set(categoryId, (scores.get(categoryId) ?? 0) + count / total);
    }
  }
  const score = (category: Category | undefined) => (category && scores.get(category.id)) ?? 0;
  const ranked = [...categories].sort((a, b) => score(b) - score(a));
  const isClear =
    familiarWords > 0 &&
    // One familiar word is only enough when it is the whole message, like "milk".
    (familiarWords > 1 || votes.size === 1) &&
    familiarWords >= votes.size / 2 &&
    score(ranked[0]) >= familiarWords * 0.7;
  return { ranked, isClear };
}
