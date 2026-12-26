/** Days of a survey search: the calendar, the UTC range sent, and the closing midnight kept out. */
import { describe, expect, test } from 'vitest';
import { acquiredIn, acquisitionOf, dayRange, statedDay, type DayRange, type StatedDates } from '../src/io/catalog/surveyDates';

const range = (a: string, b: string): DayRange => {
  const r = dayRange(a, b);
  if ('refusal' in r) throw new Error(r.refusal);
  return r;
};
const refusal = (a: string, b: string): string => {
  const r = dayRange(a, b);
  return 'refusal' in r ? r.refusal : '';
};
const within = (dates: StatedDates, r: DayRange): boolean => {
  const a = acquisitionOf(dates);
  if (a.kind !== 'stated') throw new Error(a.kind);
  return acquiredIn(a, r);
};

describe('dayRange', () => {
  test('runs from the first midnight to the midnight after the last day', () => {
    expect(range('2020-05-01', '2020-05-31')).toEqual({
      from: Date.UTC(2020, 4, 1), before: Date.UTC(2020, 5, 1), datetime: '2020-05-01T00:00:00Z/2020-06-01T00:00:00Z',
    });
    expect(range('2020-02-29', '2020-02-29').datetime).toBe('2020-02-29T00:00:00Z/2020-03-01T00:00:00Z');
    expect(range('2019-12-31', '2019-12-31').datetime).toBe('2019-12-31T00:00:00Z/2020-01-01T00:00:00Z');
  });

  test('takes either end alone, or neither', () => {
    expect(range('2020-05-01', '').datetime).toBe('2020-05-01T00:00:00Z/..');
    expect(range('', '2020-05-31').datetime).toBe('../2020-06-01T00:00:00Z');
    expect(range('', '')).toEqual({ from: null, before: null, datetime: null });
  });

  test('refuses days the calendar does not have, other forms and an inverted range', () => {
    for (const bad of ['2021-02-29', '2020-04-31', '2020-13-01', '2020-00-10', '2020-5-1', '01/05/2020', '2020-05-01T00:00:00Z', 'x']) {
      expect(refusal(bad, ''), bad).toMatch(/first day .* is not a day of the calendar/);
      expect(refusal('', bad), bad).toMatch(/last day .* is not a day of the calendar/);
    }
    expect(refusal('1899-12-31', '')).toMatch(/years 1900 to 2100/);
    expect(refusal('', '2101-01-01')).toMatch(/years 1900 to 2100/);
    expect(refusal('2020-05-02', '2020-05-01')).toBe('The last day, 2020-05-01, is before the first day, 2020-05-02.');
    for (const [a, b] of [['2020-02-30', ''], ['', '2101-01-01'], ['2020-05-02', '2020-05-01']] as const) expect(dayRange(a, b)).toMatchObject({ code: 'dates.invalid' });
  });
});

describe('acquisition dates', () => {
  test('the first midnight is in, the closing midnight is out', () => {
    const may = range('2020-05-01', '2020-05-31');
    expect(within({ datetime: '2020-05-01T00:00:00Z' }, may)).toBe(true);
    expect(within({ datetime: '2020-04-30T23:59:59.999Z' }, may)).toBe(false);
    expect(within({ datetime: '2020-05-31T23:59:59.999Z' }, may)).toBe(true);
    expect(within({ datetime: '2020-06-01T00:00:00Z' }, may)).toBe(false);
    expect(within({ datetime: '2020-06-01T01:30:00+02:00' }, may)).toBe(true);
  });

  test('a period is in when any of it is', () => {
    const may = range('2020-05-01', '2020-05-31');
    const period = (start: string, end: string): boolean => within({ datetime: '2015-01-01T00:00:00Z', start, end }, may);
    expect(period('2020-01-01T00:00:00Z', '2020-12-31T00:00:00Z')).toBe(true);
    expect(period('2020-01-01T00:00:00Z', '2020-05-01T00:00:00Z')).toBe(true);
    expect(period('2020-06-01T00:00:00Z', '2020-07-01T00:00:00Z')).toBe(false);
    expect(period('2020-01-01T00:00:00Z', '2020-04-30T00:00:00Z')).toBe(false);
  });

  test('an hour of 24 is not a time, so a period that ends with one is not put in the next month', () => {
    // RFC 3339 hours run from 00 to 23.
    expect(acquisitionOf({ datetime: '2020-05-31T24:00:00Z' })).toMatchObject({ kind: 'unclear' });
    expect(acquisitionOf({ start: '2020-05-01T00:00:00Z', end: '2020-05-31T24:00:00Z' })).toMatchObject({ kind: 'unclear' });
    expect(statedDay('2020-05-31T24:00:00Z')).toBeNull();
    // Control: the last hour of the day, and the first of the next.
    expect(statedDay('2020-05-31T23:00:00Z')).toBe('2020-05-31');
    expect(statedDay('2020-06-01T00:00:00Z')).toBe('2020-06-01');
  });

  test('a missing date is absent, whatever the entry dates say', () => {
    expect(acquisitionOf(undefined)).toEqual({ kind: 'absent' });
    expect(acquisitionOf({ created: '2024-01-01T00:00:00Z', updated: '2024-01-02T00:00:00Z' })).toEqual({ kind: 'absent' });
  });

  test('a date that cannot be placed is unclear, with the text as written', () => {
    const why = (d: StatedDates): string => {
      const a = acquisitionOf(d);
      return a.kind === 'unclear' ? a.why : a.kind;
    };
    expect(why({ datetime: '2020' })).toMatch(/"2020" is not a date with a time and time zone/);
    expect(why({ datetime: '2020-05-01' })).toMatch(/time zone/);
    expect(why({ datetime: '2020-05-01T00:00:00' })).toMatch(/time zone/);
    expect(why({ datetime: '2020-02-30T00:00:00Z' })).toMatch(/not a date/);
    expect(why({ datetime: '2020-05-01T25:00:00Z' })).toMatch(/not a date/);
    expect(why({ start: '2020-05-01T00:00:00Z' })).toMatch(/no end/);
    expect(why({ end: '2020-05-01T00:00:00Z' })).toMatch(/no start/);
    expect(why({ start: '2020-05-02T00:00:00Z', end: '2020-05-01T00:00:00Z' })).toMatch(/is before its start/);
  });
});
