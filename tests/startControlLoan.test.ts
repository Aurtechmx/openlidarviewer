/**
 * The start screen's Open from URL field and public dataset picker are single
 * nodes. While a scan is open the palette shows them in a dialog by moving the
 * node there, and every way the dialog ends must put the node back in its
 * place, or the start screen loses the control after Close scan.
 */
import { describe, it, expect } from 'vitest';
import { createStartControlLoan, type LoanDialog } from '../src/ui/startControlLoan';

/** A node with just the tree moves the loan uses. */
class Node {
  parent: Node | null = null;
  readonly children: Node[] = [];
  readonly name: string;
  constructor(name: string) { this.name = name; }
  append(...kids: Node[]): void { for (const k of kids) { k.detach(); k.parent = this; this.children.push(k); } }
  before(n: Node): void {
    const p = this.parent!;
    n.detach();
    n.parent = p;
    p.children.splice(p.children.indexOf(this), 0, n);
  }
  replaceWith(n: Node): void {
    const p = this.parent!;
    n.detach();
    const i = p.children.indexOf(this);
    p.children.splice(i, 1, n);
    n.parent = p;
    this.parent = null;
  }
  detach(): void {
    if (!this.parent) return;
    const s = this.parent.children;
    s.splice(s.indexOf(this), 1);
    this.parent = null;
  }
}

/** A start screen holding the URL row between two siblings, and a dialog host. */
function setup() {
  const empty = new Node('empty');
  const url = new Node('url');
  const catalog = new Node('catalog');
  empty.append(new Node('card'), catalog, url, new Node('after'));
  const dialogs: { body: Node; onClose: () => void; close: () => void }[] = [];
  const open = (body: HTMLElement, onClose: () => void): LoanDialog => {
    const host = new Node('dialog');
    host.append(body as unknown as Node);
    let closed = false;
    const d = { body: body as unknown as Node, onClose, close: () => { if (closed) return; closed = true; onClose(); } };
    dialogs.push(d);
    return d;
  };
  const loan = createStartControlLoan(() => new Node('mark') as unknown as ChildNode);
  const names = (): string[] => empty.children.map((c) => c.name);
  return { empty, url, catalog, dialogs, open, loan, names, el: (n: Node) => n as unknown as HTMLElement };
}

describe('lending a start-screen control to a dialog', () => {
  it('moves the node into the dialog and holds its place', () => {
    const s = setup();
    s.loan.lend(s.el(s.url), s.open);
    expect(s.url.parent?.name).toBe('dialog');
    expect(s.names()).toEqual(['card', 'catalog', 'mark', 'after']);
    expect(s.loan.lent).toBe(s.el(s.url));
  });

  it('puts the node back when the dialog closes (Escape, backdrop or the close button)', () => {
    const s = setup();
    s.loan.lend(s.el(s.url), s.open);
    s.dialogs[0]!.close();
    expect(s.names()).toEqual(['card', 'catalog', 'url', 'after']);
    expect(s.loan.lent).toBeNull();
  });

  it('puts the node back when the loan is ended, as a scan attaching or the start screen returning does', () => {
    const s = setup();
    s.loan.lend(s.el(s.catalog), s.open);
    s.loan.end();
    expect(s.names()).toEqual(['card', 'catalog', 'url', 'after']);
    expect(s.loan.lent).toBeNull();
    s.loan.end();
    expect(s.names()).toEqual(['card', 'catalog', 'url', 'after']);
  });

  it('opens one dialog when asked twice for the same node, and never duplicates it', () => {
    const s = setup();
    s.loan.lend(s.el(s.url), s.open);
    s.loan.lend(s.el(s.url), s.open);
    expect(s.dialogs).toHaveLength(1);
    s.dialogs[0]!.close();
    expect(s.names()).toEqual(['card', 'catalog', 'url', 'after']);
  });

  it('returns the first node before lending another', () => {
    const s = setup();
    s.loan.lend(s.el(s.url), s.open);
    s.loan.lend(s.el(s.catalog), s.open);
    expect(s.dialogs).toHaveLength(2);
    expect(s.names()).toEqual(['card', 'mark', 'url', 'after']);
    s.loan.end();
    expect(s.names()).toEqual(['card', 'catalog', 'url', 'after']);
  });

  it('puts the node back even when the dialog never reports its close', () => {
    const s = setup();
    s.loan.lend(s.el(s.url), () => ({ close: () => { /* no onClose */ } }));
    s.loan.end();
    expect(s.names()).toEqual(['card', 'catalog', 'url', 'after']);
  });
});
