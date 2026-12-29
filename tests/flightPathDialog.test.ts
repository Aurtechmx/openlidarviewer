/**
 * flightPathDialog.test.ts: choosing a CSV in the flight path dialog, and
 * closing the dialog while the file is read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Opened { body: unknown; onClose?: () => void }
const opened = vi.hoisted(() => [] as Opened[]);
vi.mock('../src/ui/Modal', () => ({ openModal: (o: Opened) => { opened.push(o); return { element: null, close: () => o.onClose?.() }; } }));

import { openFlightPathDialog } from '../src/ui/flightPathDialog';
import { installFakeDom, uninstallFakeDom, type FakeEl } from './support/measurePanelDom';

beforeEach(() => { opened.length = 0; installFakeDom(); });
afterEach(uninstallFakeDom);

const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

function dialog() {
  const reads: { name: string; signal: AbortSignal; done: (line: string) => void }[] = [];
  const notOpened: string[] = [];
  const handle = openFlightPathDialog({
    open: (file, signal) => new Promise((done) => { reads.push({ name: file.name, signal: signal!, done }); }),
    current: () => null, remove: () => {}, notOpened: (name) => { notOpened.push(name); },
  });
  const [, input, status] = (opened.at(-1)!.body as FakeEl).children as FakeEl[];
  const choose = (name: string): void => { Object.assign(input!, { files: [{ name }] }); input!.dispatchEvent({ type: 'change' }); };
  return { reads, notOpened, choose, close: () => handle.close(), status: () => status!.textContent };
}

describe('the flight path dialog', () => {
  it('shows the status line of the file it read, and closes without a message', async () => {
    const d = dialog();
    d.choose('a.csv');
    expect(d.status()).toBe('Reading the file…');
    d.reads[0]!.done('a.csv: 2 points.');
    await settle();
    expect(d.status()).toBe('a.csv: 2 points.');
    d.close();
    expect(d.notOpened).toEqual([]);
  });

  it('stops the read and names the file when it is closed before the file is read', () => {
    const d = dialog();
    d.choose('a.csv');
    d.close();
    expect(d.reads[0]!.signal.aborted).toBe(true);
    expect(d.notOpened).toEqual(['a.csv']);
  });

  it('stops the first read when a second file is chosen, and shows the status of the second', async () => {
    const d = dialog();
    d.choose('a.csv');
    d.choose('b.csv');
    expect(d.reads.map((r) => [r.name, r.signal.aborted])).toEqual([['a.csv', true], ['b.csv', false]]);
    d.reads[1]!.done('b.csv: 3 points.');
    d.reads[0]!.done('a.csv: 2 points.');
    await settle();
    expect(d.status()).toBe('b.csv: 3 points.');
  });
});
