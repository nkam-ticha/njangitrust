// Pure layout helpers of the financial record's PDF (D34 extension): column widths and page breaks.
// No drawing and no money here; the PDF module measures text and calls these to decide where a table
// splits, so the rules (header repeated on every page, a total never alone on a page) can be tested.

/**
 * Whole-point column widths in proportion to `weights`, adding up to exactly `total` (largest
 * remainder), so a table always spans the full width with no gap on the right.
 */
export function columnWidths(weights: readonly number[], total: number): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (weights.length === 0 || sum <= 0 || weights.some((w) => !(w > 0))) {
    throw new RangeError('Column weights must be positive');
  }
  const exact = weights.map((w) => (w * total) / sum);
  const widths = exact.map(Math.floor);
  let left = total - widths.reduce((a, b) => a + b, 0);
  const byRemainder = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { index } of byRemainder) {
    if (left <= 0) break;
    widths[index]! += 1;
    left -= 1;
  }
  return widths;
}

export interface PageSpace {
  /** Where a fresh page starts writing. */
  pageTop: number;
  /** The lowest y a row may reach. */
  pageBottom: number;
}

export interface TableMeasure extends PageSpace {
  /** Where the table would start on the current page. */
  startY: number;
  /** Height of the title block above the header row (drawn once, on the first page of the table). */
  titleHeight: number;
  headerHeight: number;
  /** Height of every body row, in order. */
  rowHeights: readonly number[];
  /** Height of the totals row, or null when the table has none. */
  totalHeight: number | null;
}

export interface TableSegment {
  /** True when this piece begins on a new page (the first piece only when it did not fit). */
  newPage: boolean;
  /** Body rows drawn in this piece: [startRow, endRow). */
  startRow: number;
  endRow: number;
  /** The totals row follows the last body row of this piece. */
  withTotal: boolean;
  /** The title block is drawn above the header in this piece (the first one only). */
  withTitle: boolean;
}

export interface TablePlan {
  segments: TableSegment[];
  /** Where the next block starts on the last page used. */
  endY: number;
}

/**
 * Splits a table over pages. Every piece starts with the header row; the title stays with the
 * header and at least one row; the last body row travels with the totals row, so a total is never
 * alone at the top of a page. A row taller than a whole page is placed anyway on a page of its own.
 */
export function planTable(m: TableMeasure): TablePlan {
  const n = m.rowHeights.length;
  const total = m.totalHeight;
  const rows = [...m.rowHeights];
  if (n === 0) throw new RangeError('An empty table is never drawn');
  // The last row and the totals row form one block.
  const lastBlock = (): number => (total ?? 0) + rows[n - 1]!;

  const segments: TableSegment[] = [];
  let y = m.startY;
  let row = 0;
  let first = true;
  let newPage = false;

  // Keep the title with the header and the first block; otherwise start on a new page.
  const firstBlock = n === 1 ? lastBlock() : rows[0]!;
  if (m.startY + m.titleHeight + m.headerHeight + firstBlock > m.pageBottom) {
    y = m.pageTop;
    newPage = true;
  }

  for (;;) {
    const withTitle = first;
    y += (withTitle ? m.titleHeight : 0) + m.headerHeight;
    const start = row;
    while (row < n) {
      const isTail = total !== null && row === n - 1;
      const height = isTail ? lastBlock() : rows[row]!;
      const hasSomething = row > start;
      if (y + height > m.pageBottom && hasSomething) break;
      y += height;
      row += 1;
    }
    const done = row >= n;
    segments.push({
      newPage,
      startRow: start,
      endRow: row,
      withTotal: done && total !== null,
      withTitle,
    });
    if (done) break;
    first = false;
    newPage = true;
    y = m.pageTop;
  }
  return { segments, endY: y };
}
