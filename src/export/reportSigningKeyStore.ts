/**
 * reportSigningKeyStore.ts
 *
 * Holds the browser's report-signing key. The private key is generated
 * non-extractable and stays a CryptoKey object from creation to use: it is
 * stored in IndexedDB by structured clone, and no code path reads its bytes, so
 * it cannot appear in a file, a log or an error message. The key lives in this
 * browser profile only; clearing site data deletes it.
 *
 * No network access, no key upload. The backend is injectable so tests run
 * without IndexedDB.
 */

import { SigningError, publicKeyThumbprint, toPublicKeyJwk, type PublicKeyJwk, type SigningKey } from './reportSignature';

export interface StoredSigningKey {
  readonly privateKey: CryptoKey;
  readonly publicKey: PublicKeyJwk;
  readonly keyId: string;
  readonly createdAt: string;
}

export interface SigningKeyBackend {
  load(): Promise<StoredSigningKey | null>;
  /** Store the record only if none exists. Resolves false when one already does. Atomic. */
  add(record: StoredSigningKey): Promise<boolean>;
  clear(): Promise<void>;
}

const DB_NAME = 'olv-report-signing';
const STORE = 'keys';
const RECORD = 'default';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      // Missing, or refused: with site data blocked, even naming it throws.
      req = indexedDB.open(DB_NAME, 1);
    } catch {
      reject(new SigningError('This browser does not allow key storage here, which private browsing or blocked site data can cause. Turn off "Sign this report" or use a normal window.'));
      return;
    }
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new SigningError('This browser would not open its key storage, which private browsing can cause. Turn off "Sign this report" or use a normal window.'));
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(new Error('The signing-key store failed.'));
      tx.onabort = () => reject(new Error('The signing-key store failed.'));
    });
  } finally {
    db.close();
  }
}

/** The IndexedDB backend used by the app. */
export const indexedDbBackend: SigningKeyBackend = {
  async load() {
    const rec = await run<unknown>('readonly', (s) => s.get(RECORD));
    return isStoredKey(rec) ? rec : null;
  },
  async add(record) {
    const db = await openDb();
    try {
      return await new Promise<boolean>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        const req = tx.objectStore(STORE).add(record, RECORD);
        let exists = false;
        req.onerror = (e) => {
          // add() fails with ConstraintError when the record id is taken, which
          // is another tab having created its key first.
          if (req.error?.name === 'ConstraintError') { exists = true; e.preventDefault(); }
        };
        tx.oncomplete = () => resolve(!exists);
        // A ConstraintError reaches the transaction too, and the transaction
        // then completes: settle there, and reject only for another failure.
        tx.onerror = () => { if (!exists) reject(new Error('store')); };
        tx.onabort = () => (exists ? resolve(false) : reject(new Error('store')));
      });
    } finally {
      db.close();
    }
  },
  async clear() {
    await run('readwrite', (s) => s.delete(RECORD));
  },
};

function isStoredKey(v: unknown): v is StoredSigningKey {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Partial<StoredSigningKey>;
  return typeof r.keyId === 'string' && typeof r.createdAt === 'string' && !!r.privateKey && typeof r.privateKey === 'object' && r.privateKey.extractable === false && !!r.publicKey;
}

/** The existing key, or null when none was created in this profile. */
export async function loadSigningKey(backend: SigningKeyBackend = indexedDbBackend): Promise<SigningKey | null> {
  const rec = await backend.load();
  return rec ? { privateKey: rec.privateKey, publicKey: rec.publicKey, keyId: rec.keyId } : null;
}

/**
 * Create and store the key, or return the one that exists. The store is written
 * with an add that fails when a record exists, so two tabs creating at once end
 * with one key: the loser discards its own and returns the winner's.
 */
export async function createSigningKey(
  createdAt: string,
  backend: SigningKeyBackend = indexedDbBackend,
): Promise<SigningKey> {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new SigningError('This browser cannot sign reports.');
  const existing = await loadSigningKey(backend);
  if (existing) return existing;
  const pair = await s.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const jwk = toPublicKeyJwk(await s.exportKey('jwk', pair.publicKey));
  if (!jwk) throw new SigningError('The generated key was not usable.');
  const keyId = await publicKeyThumbprint(jwk);
  let stored: boolean;
  try {
    stored = await backend.add({ privateKey: pair.privateKey, publicKey: jwk, keyId, createdAt });
  } catch (e) {
    throw storeFailure(e);
  }
  if (!stored) {
    const winner = await loadSigningKey(backend);
    if (winner) return winner;
    throw new SigningError('The signing key could not be saved. Try again.');
  }
  // Ask the browser to keep this origin's storage. Best-effort storage can be
  // cleared under pressure, and Safari clears script-written storage of a site
  // not visited for seven days; a lost key means later reports carry a new key
  // ID. The answer does not change what happens next, so it is not awaited.
  void requestPersistentStorage();
  return { privateKey: pair.privateKey, publicKey: jwk, keyId };
}

/**
 * The error to show when the store would not take the new key. Some browsers
 * cannot store a CryptoKey at all: WebKit on macOS throws DataCloneError from
 * the IndexedDB add.
 */
function storeFailure(e: unknown): SigningError {
  if (e instanceof SigningError) return e;
  if ((e as { name?: unknown } | null)?.name === 'DataCloneError') {
    return new SigningError('This browser cannot keep a signing key: its storage refused the key. Reports stay unsigned.');
  }
  return new SigningError('The signing key could not be saved in this browser. Reports stay unsigned.');
}

/**
 * Ask for persistent storage where the browser offers it. Resolves to the
 * browser's answer, or false where the call is missing or refused.
 */
export async function requestPersistentStorage(
  storage: { persist?: () => Promise<boolean> } | undefined = globalThis.navigator?.storage,
): Promise<boolean> {
  try {
    return typeof storage?.persist === 'function' ? await storage.persist() : false;
  } catch {
    return false;
  }
}

/** Delete the stored key. */
export async function deleteSigningKey(backend: SigningKeyBackend = indexedDbBackend): Promise<void> {
  await backend.clear();
}

/** The public key as the text "Copy public key" puts on the clipboard. */
export function publicKeyText(key: { readonly publicKey: PublicKeyJwk }): string {
  return JSON.stringify({ kty: key.publicKey.kty, crv: key.publicKey.crv, x: key.publicKey.x, y: key.publicKey.y });
}
