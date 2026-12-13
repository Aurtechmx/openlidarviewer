import { FakeEl } from './catalogPanelDomFake';

/** A document good enough for the area progress strip. */
export function analysePanelDom(): void {
  (globalThis as unknown as { document: unknown }).document = { createElement: (tag: string) => new FakeEl(tag) };
}
