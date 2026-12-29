/**
 * fakeIdb.ts: a minimal IndexedDB for the recovery journal, with one object
 * store of entries keyed by `key`. As in a browser, transactions run one at a
 * time in the order they were opened, one ends when a task passes in which it
 * has nothing left to do, and the rows change only when it commits.
 */
import type { RecoveryEntry } from '../../src/app/recovery/recoveryJournal';

export interface FakeIdbOptions {
  /** The rows, by key. */
  rows?: Map<string, RecoveryEntry>;
  /** The error a transaction that stores an entry fails with, if any. */
  refuse?: Error | null;
  /** The requests and explicit commits, in the order they were asked for. */
  asked?: string[];
  /** Called after each commit that changed the rows. */
  onChange?(): void;
  /** False once the page has ended: nothing it does is committed. */
  live?(): boolean;
}

export function fakeIdb(opts: FakeIdbOptions = {}): IDBFactory {
  const rows = opts.rows ?? new Map<string, RecoveryEntry>();
  let turn: Promise<void> = Promise.resolve();
  const request = <T>(after: Promise<unknown>, run: () => T, then?: () => void) => {
    const r = { result: undefined as T | undefined, error: null, onsuccess: null as null | (() => void), onerror: null, onupgradeneeded: null };
    void after.then(() => { r.result = run(); r.onsuccess?.(); then?.(); });
    return r;
  };
  const transaction = () => {
    const mine = turn;
    let end!: () => void;
    turn = new Promise((resolve) => { end = resolve; });
    let left = 0;
    let ended = false;
    const did = new Set<string>();
    let own: Map<string, RecoveryEntry> | null = null;
    const t = { error: null as Error | null, oncomplete: null as null | (() => void), onabort: null as null | (() => void), commit: () => { opts.asked?.push('commit'); }, objectStore: () => objectStore };
    const finish = (): void => {
      if (left > 0 || ended) return;
      ended = true;
      if (opts.refuse && did.has('put')) {
        t.error = opts.refuse;
        t.onabort?.();
      } else {
        if (own && ['put', 'delete', 'clear'].some((x) => did.has(x)) && opts.live?.() !== false) {
          rows.clear();
          for (const [k, e] of own) rows.set(k, e);
          opts.onChange?.();
        }
        t.oncomplete?.();
      }
      end();
    };
    const ask = <T>(name: string, run: (r: Map<string, RecoveryEntry>) => T) => {
      if (ended) throw new Error('TransactionInactiveError');
      left += 1;
      did.add(name);
      opts.asked?.push(name);
      return request(mine, () => run(own ??= new Map(rows)), () => { left -= 1; setTimeout(finish, 0); });
    };
    const objectStore = {
      getAll: () => ask('getAll', (r) => [...r.values()]),
      get: (k: string) => ask('get', (r) => r.get(k)),
      put: (e: RecoveryEntry) => ask('put', (r) => { r.set(e.key, e); }),
      delete: (k: string) => ask('delete', (r) => { r.delete(k); }),
      clear: () => ask('clear', (r) => { r.clear(); }),
    };
    void mine.then(() => setTimeout(finish, 0));
    return t;
  };
  const db = { objectStoreNames: { contains: () => true }, transaction };
  return { open: () => request(Promise.resolve(), () => db) } as unknown as IDBFactory;
}
