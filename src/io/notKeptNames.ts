/**
 * Names taken from a file, listed in a load warning about data the cloud does
 * not keep. A file can hold thousands of names of any length, so the list and
 * each name are cut, and the cut is stated. A name with nothing to see is quoted.
 */

const MOST_NAMES = 20;
const MOST_CHARACTERS = 60;

/** "Height, Name", or the first twenty names "and 5 more". */
export function listNotKeptNames(names: readonly string[]): string {
  const shown = names.slice(0, MOST_NAMES).map((name) => {
    if (name.length <= MOST_CHARACTERS && name.trim() === '') return JSON.stringify(name);
    const characters = [...name.slice(0, 2 * MOST_CHARACTERS + 2)];
    return characters.length > MOST_CHARACTERS ? `${characters.slice(0, MOST_CHARACTERS).join('')}...` : name;
  });
  const more = names.length - shown.length;
  return shown.join(', ') + (more > 0 ? ` and ${more} more` : '');
}
