/**
 * pointFieldRows.ts: the Extra Bytes section of the Inspect card, and the same
 * fields as copied text. The values come from `io/pointFieldRead.ts`; this
 * module only words them.
 */
import type { PointField, PointFieldsAnswer } from '../io/lasScalarFields';
import { fieldName, fieldsNotListed } from './pointInfo';
import './pointFieldRows.css';

/** Fields listed on the card; the copied text has every field. */
export const FIELD_ROWS_SHOWN = 12;

/** Shown when the reader itself could not run. */
export const FIELDS_FAILED: PointFieldsAnswer = { reason: 'Not read: the stored record could not be read.' };
/** Copied in place of the fields while their record is being read. */
export const FIELDS_PENDING: PointFieldsAnswer = { reason: 'Not copied: the stored record was still being read.' };
/** Shown when the scan was closed while its record was being read. */
export const FIELDS_CLOSED: PointFieldsAnswer = { reason: 'Not shown: the scan of this point is closed.' };

function box(className: string, ...parts: HTMLElement[]): HTMLElement {
  const node = document.createElement('div');
  node.className = className;
  node.append(...parts);
  return node;
}

/** Text that is set as text, never parsed as markup. */
function line(tag: 'div' | 'span', className: string, text: string, title = ''): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  if (title !== '') node.title = title;
  return node;
}

const note = (text: string): HTMLElement => line('div', 'olv-inspect-field-note', text);

function fieldRow(f: PointField): HTMLElement {
  const name = fieldName(f);
  return box(
    'olv-inspect-field',
    box('olv-inspect-row', line('span', 'olv-inspect-row-label', name, name), line('span', 'olv-inspect-row-value', f.value, f.value)),
    note(f.description ? `Producer's text: ${f.description}` : 'Unit not stated'),
  );
}

/** The section's content: the heading, then the reading line, the rows or the reason. */
export function pointFieldRows(state: PointFieldsAnswer | 'reading'): HTMLElement[] {
  const head = line('div', 'olv-inspect-group', 'Extra Bytes');
  if (state === 'reading') return [head, note('Reading the stored record')];
  if ('reason' in state) return [head, note(state.reason)];
  const more = state.fields.length - FIELD_ROWS_SHOWN;
  return [
    head,
    ...state.fields.slice(0, FIELD_ROWS_SHOWN).map(fieldRow),
    ...(more > 0 ? [note(`${more} more ${more === 1 ? 'field is' : 'fields are'} not listed. Copy has them all.`)] : []),
    ...fieldsNotListed(state).map(note),
  ];
}
