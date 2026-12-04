const CELLS = [
  ["a1", "a2", "a3"],
  ["b1", "b2", "b3"],
  ["c1", "c2", "c3"],
] as const;
export const BIVARIATE_CELLS = Object.freeze(CELLS.flat());
export const BIVARIATE_GRID = Object.freeze([...CELLS[2], ...CELLS[1], ...CELLS[0]]);

const LEVELS = ["low", "mid", "high"] as const;

/** Volume uses thirds of the largest group, or individual counts for maxima of one or two.
 * Action share uses fixed breaks at 15% (inclusive low) and 50% (inclusive high).
 */
export function classifyBivariateCell(volume: number, maxVolume: number, ratio: number) {
  let x: 0 | 1 | 2 = 0;
  if (volume > 0 && maxVolume > 0) {
    const first = maxVolume <= 2 ? 1 : maxVolume / 3;
    const second = maxVolume <= 2 ? 2 : (maxVolume * 2) / 3;
    x = volume <= first ? 0 : volume <= second ? 1 : 2;
  }
  const y = ratio <= 0.15 ? 0 : ratio < 0.5 ? 1 : 2;
  const code = CELLS[y][x];
  return { code, label: code.toUpperCase(), xLevel: LEVELS[x], yLevel: LEVELS[y] };
}
