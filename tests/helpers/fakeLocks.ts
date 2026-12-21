/** fakeLocks.ts: an in-memory Web Locks manager with shared and exclusive grants and `ifAvailable`. */
import type { LockManagerLike } from '../../src/io/heavy/oocStoreLiveness';

export function fakeLocks(): LockManagerLike {
  const held = new Map<string, { shared: number; exclusive: boolean }>();
  return {
    async request(name, options, cb) {
      const shared = options.mode === 'shared';
      const h = held.get(name) ?? { shared: 0, exclusive: false };
      if (h.exclusive || (!shared && h.shared > 0)) {
        if (options.ifAvailable) return cb(null);
        throw new Error(`the fake does not queue a blocked lock: ${name}`);
      }
      if (shared) h.shared += 1;
      else h.exclusive = true;
      held.set(name, h);
      try {
        return await cb({ name });
      } finally {
        if (shared) h.shared -= 1;
        else h.exclusive = false;
        if (h.shared === 0 && !h.exclusive) held.delete(name);
      }
    },
    async query() {
      return { held: [...held.keys()].map((name) => ({ name })) };
    },
  };
}
