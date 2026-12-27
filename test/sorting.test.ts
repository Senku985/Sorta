import { describe, expect, test } from 'vitest';
import {
  type Category,
  findCourseCodes,
  readCategoryName,
  sortFile,
  sortNote,
  type WordVotes,
} from '../src/sorting.ts';

const get209: Category = { id: 1, name: 'GET209', kind: 'course', parentId: null };
const eee213: Category = { id: 2, name: 'LAG-EEE213', kind: 'course', parentId: null };
const groceries: Category = { id: 3, name: 'Groceries', kind: 'general', parentId: null };
const workouts: Category = { id: 4, name: 'Workouts', kind: 'general', parentId: null };
const all = [get209, eee213, groceries, workouts];

const votes = (words: Record<string, Record<number, number>>): WordVotes =>
  new Map(
    Object.entries(words).map(([word, uses]) => [
      word,
      new Map(Object.entries(uses).map(([id, count]) => [Number(id), count])),
    ]),
  );
const none = votes({});

describe('course codes', () => {
  test.each([
    ['GET209 notes', ['GET209']],
    ['get209_week-3.pdf', ['GET209']],
    ['LAG-EEE 213 and GET 209', ['LAG-EEE213', 'GET209']],
    ['add 200 grams', []],
    ['08031234567', []],
  ])('%s', (text, codes) => expect(findCourseCodes(text)).toEqual(codes));
});

test('typed names are tidied', () => {
  expect(readCategoryName('get 207.')).toBe('GET207');
  expect(readCategoryName(' recipes ')).toBe('Recipes');
  expect(readCategoryName('get 207/ past  questions')).toBe('GET207 / Past questions');
});

describe('files', () => {
  test('the caption beats the file name, which beats the contents', () => {
    const file = { caption: 'eee213 handout', name: 'GET209.pdf', text: 'GET209 GET209' };
    expect(sortFile(file, all, none)).toEqual({ sure: true, category: eee213 });
    expect(sortFile({ ...file, caption: undefined }, all, none)).toMatchObject({
      category: get209,
    });
  });

  test('naming an inner folder picks it over its parent', () => {
    const sister: Category = { id: 5, name: 'Sister', kind: 'general', parentId: null };
    const maths: Category = { id: 6, name: 'Sister / Maths', kind: 'general', parentId: 5 };
    const both = [...all, sister, maths];
    expect(sortFile({ caption: 'sister/maths page 1' }, both, none)).toMatchObject({
      category: maths,
    });
    expect(sortFile({ caption: 'for my sister' }, both, none)).toMatchObject({ category: sister });
  });

  test('a prerequisite mentioned once does not confuse it', () => {
    const text = 'GET 209 lecture. Prerequisite: LAG-EEE 213. GET 209 week 1. GET 209';
    expect(sortFile({ text }, all, none)).toEqual({ sure: true, category: get209 });
  });

  test('two courses in one caption means asking, with both first', () => {
    const sorted = sortFile({ caption: 'EEE213 and GET209' }, all, none);
    expect(sorted).toEqual({ sure: false, guesses: [get209, eee213, groceries, workouts] });
  });

  test('an unknown course is offered, not created', () => {
    expect(sortFile({ name: 'MEE301.pdf' }, all, none)).toMatchObject({
      sure: false,
      newCourse: 'MEE301',
    });
  });

  test('familiar words only order the guesses', () => {
    const sorted = sortFile({ name: 'squats.pdf' }, all, votes({ squat: { 4: 2 } }));
    expect(sorted.sure).toBe(false);
    expect(!sorted.sure && sorted.guesses[0]).toEqual(workouts);
  });
});

describe('notes', () => {
  test('a label decides', () => {
    expect(sortNote('workouts: buy a mat', all, none)).toEqual({ sure: true, category: workouts });
  });

  test('familiar words decide when they agree', () => {
    const words = votes({ rice: { 3: 4 }, egg: { 3: 1 }, tin: {} });
    expect(sortNote('rice, eggs, tin', all, words)).toEqual({ sure: true, category: groceries });
  });

  test('split votes, or mostly new words, mean asking', () => {
    const split = votes({ rice: { 3: 1 }, squat: { 4: 1 } });
    expect(sortNote('rice squats', all, split).sure).toBe(false);
    const unfamiliar = votes({ rice: { 3: 1 }, egg: { 3: 1 }, a: {}, b: {}, c: {} });
    expect(sortNote('rice eggs a b c', all, unfamiliar).sure).toBe(false);
  });
});
