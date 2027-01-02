/**
 * annotationAttachmentRow.ts: the Attachments row of the annotation card.
 *
 * Lists the photos and PDFs attached to the annotation, opens one on click,
 * removes one with ×, and adds files through a picker. The file's bytes are
 * kept by the caller's store; the row holds only references.
 */
import { el } from './dom';
import { MAX_ATTACHMENTS_PER_ANNOTATION, type AttachmentRef } from '../model/annotationAttachments';

export interface AttachmentRowSource {
  readonly list: readonly AttachmentRef[];
  /** Keep the file and return its reference, or a sentence saying why it was refused. */
  readonly add: (file: File) => Promise<AttachmentRef | string>;
  /** Whether the file's bytes are held in this session. */
  readonly held: (ref: AttachmentRef) => boolean;
  /** Open the file. The answer is null, or a sentence saying why it did not open. */
  readonly open: (ref: AttachmentRef) => Promise<string | null>;
}

/** What a listed file whose bytes are gone says, on hover and when clicked. */
export const notHeldMessage = (name: string): string => `${name} is not held in this session. Attach it again to open it.`;

export interface AttachmentRow {
  readonly element: HTMLElement;
  /** Show the row for this open; null hides it. */
  reset(source: AttachmentRowSource | null): void;
  /** The list as edited, or undefined when the row is hidden. */
  value(): AttachmentRef[] | undefined;
  /** True while chosen files are still being read in. */
  busy(): boolean;
}

export const ATTACHMENT_ACCEPT = 'image/png,image/jpeg,image/webp,application/pdf,.png,.jpg,.jpeg,.webp,.pdf';

export function buildAttachmentRow(onChange: () => void, onBusy: (busy: boolean) => void = () => {}): AttachmentRow {
  let source: AttachmentRowSource | null = null;
  let reading = 0;
  let list: AttachmentRef[] = [];
  const items = el('ul', { className: 'olv-anno-attach-list' });
  const note = el('div', { className: 'olv-anno-attach-note' });
  const input = el('input', { type: 'file', ariaLabel: 'Choose files to attach' });
  input.accept = ATTACHMENT_ACCEPT;
  input.multiple = true;
  input.hidden = true;
  const add = el('button', { className: 'olv-modal-btn olv-modal-cancel olv-modal-btn-small', text: 'Attach file', title: 'Attach photos (PNG, JPEG, WebP) or PDFs' });
  add.type = 'button';
  const element = el('div', { className: 'olv-anno-attach olv-hidden' }, [
    el('div', { className: 'olv-anno-attach-head' }, [el('span', { text: 'Attachments' }), add]),
    items,
    note,
    input,
  ]);

  const say = (message: string): void => {
    note.textContent = message;
    note.hidden = false;
  };

  const render = (): void => {
    items.replaceChildren(
      ...list.map((ref) => {
        const held = source?.held(ref) ?? false;
        const name = el('button', { className: 'olv-anno-attach-name', text: held ? ref.name : `${ref.name} (not held)`, title: held ? `Open ${ref.name}` : notHeldMessage(ref.name) });
        name.type = 'button';
        name.addEventListener('click', () => {
          const from = source;
          if (from?.held(ref)) {
            void from.open(ref).then((refused) => {
              if (refused !== null && source === from) say(refused);
            });
            return;
          }
          say(notHeldMessage(ref.name));
        });
        const remove = el('button', { className: 'olv-anno-attach-remove', text: '×', title: `Remove ${ref.name} from this annotation` });
        remove.type = 'button';
        remove.addEventListener('click', () => {
          list = list.filter((r) => r.sha256 !== ref.sha256);
          render();
          onChange();
        });
        return el('li', {}, [name, remove]);
      }),
    );
    items.hidden = list.length === 0;
  };

  add.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!source || files.length === 0) return;
    const from = source;
    reading++;
    add.disabled = true;
    onBusy(true);
    void (async () => {
      const refused: string[] = [];
      try {
        for (const f of files) {
          if (list.length >= MAX_ATTACHMENTS_PER_ANNOTATION) {
            refused.push(`An annotation holds at most ${MAX_ATTACHMENTS_PER_ANNOTATION} attachments.`);
            break;
          }
          const r = await from.add(f);
          if (source !== from) return;
          if (typeof r === 'string') refused.push(r);
          else if (!list.some((x) => x.sha256 === r.sha256)) list = [...list, r];
        }
        note.textContent = refused.join(' ');
        note.hidden = refused.length === 0;
        render();
        onChange();
      } finally {
        reading--;
        if (reading === 0) {
          add.disabled = false;
          onBusy(false);
        }
      }
    })();
  });

  return {
    element,
    reset(next) {
      source = next;
      list = next ? next.list.slice() : [];
      note.textContent = '';
      note.hidden = true;
      element.classList.toggle('olv-hidden', next === null);
      render();
    },
    value() {
      return source ? list.slice() : undefined;
    },
    busy() {
      return reading > 0;
    },
  };
}
