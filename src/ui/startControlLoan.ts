/**
 * startControlLoan.ts
 *
 * The start screen's Open from URL field and public dataset picker are single
 * nodes inside the empty state. While a scan is open the command palette shows
 * them in a dialog by moving the node there, so the field keeps its own
 * checks, messages and open path. A marker holds the node's place, and every
 * way the loan ends puts the node back there: the dialog closing (Escape, the
 * backdrop, the close button) and the Stage ending it when a scan attaches or
 * the start screen returns.
 */

/** The dialog the node is lent to. Closing it must call the `onClose` it was given. */
export interface LoanDialog {
  close(): void;
}

export interface StartControlLoan {
  /** The node now in a dialog, or null. */
  readonly lent: HTMLElement | null;
  /**
   * Move `node` into the dialog `open` builds. Asked again for the node already
   * lent, nothing happens; another lent node is returned first.
   */
  lend(node: HTMLElement, open: (node: HTMLElement, onClose: () => void) => LoanDialog): void;
  /** Close the dialog and put the node back. Does nothing when nothing is lent. */
  end(): void;
}

interface Loan {
  readonly node: HTMLElement;
  readonly marker: ChildNode;
  dialog: LoanDialog | null;
}

export function createStartControlLoan(
  marker: () => ChildNode = () => document.createComment('start control'),
): StartControlLoan {
  let current: Loan | null = null;
  const giveBack = (loan: Loan): void => {
    if (current !== loan) return;
    current = null;
    loan.marker.replaceWith(loan.node);
  };
  const end = (): void => {
    const loan = current;
    if (!loan) return;
    loan.dialog?.close();
    // A dialog that did not report its close still gives the node back.
    giveBack(loan);
  };
  return {
    get lent() { return current?.node ?? null; },
    lend(node, open) {
      if (current?.node === node) return;
      end();
      const loan: Loan = { node, marker: marker(), dialog: null };
      node.before(loan.marker);
      current = loan;
      loan.dialog = open(node, () => giveBack(loan));
    },
    end,
  };
}
