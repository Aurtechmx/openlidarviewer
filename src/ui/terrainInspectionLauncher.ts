/**
 * terrainInspectionLauncher.ts: the Inspect terrain button beside a terrain
 * result. While it cannot run, the reason stands under it.
 */
import { el } from './dom';

export interface InspectionLauncher {
  readonly element: HTMLElement;
  refresh(): void;
}

export function createInspectionLauncher(host: { readonly refusal: () => string | null; readonly open: () => void }): InspectionLauncher {
  const button = el('button', { className: 'olv-inspection-launch', text: 'Inspect terrain', title: 'See which terrain cells need a check, and why' });
  button.type = 'button';
  const why = el('p', { className: 'olv-inspection-launch-note' });
  why.id = 'olv-inspection-launch-note';
  button.setAttribute('aria-describedby', why.id);
  const refresh = (): void => {
    const reason = host.refusal();
    button.disabled = reason !== null;
    why.textContent = reason ?? 'Groups of cells that need a check, with the reason for each group.';
  };
  button.addEventListener('click', () => { refresh(); if (!button.disabled) host.open(); });
  refresh();
  return { element: el('div', { className: 'olv-inspection-launcher' }, [button, why]), refresh };
}
