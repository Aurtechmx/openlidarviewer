/**
 * modeHome.ts
 *
 * The Continue row at the top of each mode home (spec CE-1, CE-MODE-01). A mode
 * tab opens the home; when the mode remembers a page, the home's first row is
 * `Continue: <page> · <state>` and opens that page again. The remembered page is
 * the router's (`olv.workspace.left.page`), so no preference changes meaning.
 * While a pointer tool is on, the row names that tool's page instead
 * (`activePage`), so it never offers a different tool than the one in use; the
 * remembered page is not rewritten and comes back when the tool is off.
 *
 * On Tools the row is the home's one bright button: a go pill, the mark at
 * its left and the text in a label span. Every other home has its own bright
 * button (Analyse: the terrain run, Export: the export) or is a reading tab
 * with none (Data), so there the row is quiet text.
 *
 * Presentation only: the state text is read from what is already on screen or
 * from a count the host passes in, never computed here.
 */
import { el } from '../../ui/dom';
import { goLabel } from '../../ui/litGo';
import type { WorkspaceMode } from '../../ui/workspace/DesktopWorkspace';
import type { WorkspacePage, WorkspaceRouter } from './workspaceRouter';

type Pages = Partial<Record<WorkspaceMode, Record<string, WorkspacePage>>>;

export interface ModeHomeDeps {
  readonly router: WorkspaceRouter;
  readonly pages: Pages;
  readonly host: (m: WorkspaceMode) => HTMLElement;
  /** Open a page the way its own entry does (a tool page turns its tool on). */
  readonly open: (m: WorkspaceMode, page: string) => void;
  /** One short state for a page, for example "3 measurements"; null for none. */
  readonly stateOf: (m: WorkspaceMode, page: string) => string | null;
  /** The page of the pointer tool in use in this mode, or null. It leads the remembered page. */
  readonly activePage?: (m: WorkspaceMode) => string | null;
}

/** The row's text: `Continue: Measure · 3 measurements`. */
export function continueLabel(title: string, state: string | null): string {
  return state ? `Continue: ${title} · ${state}` : `Continue: ${title}`;
}

/** The one home whose Continue row is its bright button: Tools. */
const BRIGHT_MODE: WorkspaceMode = 'work';

export interface ModeHome {
  refresh(): void;
}

export function createModeHome(d: ModeHomeDeps): ModeHome {
  const rows = new Map<WorkspaceMode, HTMLButtonElement>();
  const labels = new Map<WorkspaceMode, HTMLElement>();
  /** The page the row names: the active tool's when the mode has it, else the remembered one. */
  const target = (m: WorkspaceMode): string | null => {
    const active = d.activePage?.(m) ?? null;
    return active && d.pages[m]?.[active] ? active : d.router.remembered(m);
  };
  function row(m: WorkspaceMode): HTMLButtonElement {
    let b = rows.get(m);
    if (!b) {
      const bright = m === BRIGHT_MODE;
      b = el('button', { className: bright ? 'olv-mode-continue olv-lt-go is-wide' : 'olv-mode-continue olv-lt-quiet', type: 'button' });
      let label: HTMLElement;
      if (bright) {
        label = goLabel(b, '');
      } else {
        label = el('span', { text: '' });
        b.append(label);
      }
      label.classList.add('olv-mode-continue-label');
      labels.set(m, label);
      b.dataset.mode = m;
      b.addEventListener('click', () => {
        const page = target(m);
        if (page) d.open(m, page);
      });
      rows.set(m, b);
    }
    return b;
  }
  return {
    refresh() {
      for (const m of Object.keys(d.pages) as WorkspaceMode[]) {
        const host = d.host(m);
        const page = target(m);
        const b = row(m);
        const p = page ? d.pages[m]?.[page] : undefined;
        b.hidden = !p;
        b.classList.toggle('olv-ws-off', host.classList.contains('has-page'));
        if (p && page) {
          const text = continueLabel(p.title, d.stateOf(m, page));
          const label = labels.get(m);
          if (label && label.textContent !== text) label.textContent = text;
        }
        // First on the home, just after the task header the router keeps first.
        const first = Array.from(host.children).find((c) => !c.classList.contains('olv-ws-task')) ?? null;
        if (first !== b) host.insertBefore(b, first);
      }
    },
  };
}
