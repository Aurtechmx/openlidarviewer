/** `survey.las` as `survey.laz`; a name with no `.las` extension gets `.laz` added. */
export function lazFileName(filename: string): string {
  return /\.las$/i.test(filename) ? filename.replace(/\.las$/i, '.laz') : `${filename}.laz`;
}
