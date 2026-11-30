// Draws the financial record (account.money-report.ts) as a black-and-white A4 PDF with real tables:
// a header row repeated on every page, right-aligned amounts, a totals row, "Page x / y" in the foot
// of every page. It only draws; no amount is computed or formatted here. The look and the text
// encoding are the statements' (statements.pdf.ts). The file is deterministic: its creation date is
// the issue time, and it is built in memory inside the request, with no file kept anywhere.
import PDFDocument from 'pdfkit';
import { interpolate } from '@njangi/shared';
import { pdfText } from '../statements/statements.pdf';
import type {
  MoneyReportDocument,
  ReportColumn,
  ReportSection,
  ReportTable,
} from './account.money-report';
import { columnWidths, planTable } from './account.money-report.layout';

const LEFT = 50;
const RIGHT = 545;
const WIDTH = RIGHT - LEFT;
const PAGE_TOP = 48;
const BODY_BOTTOM = 768;
const FOOTER_Y = 806;
const PAD_X = 4;
const PAD_Y = 3;
const BODY_SIZE = 8.5;
const BLACK = '#000000';
const GREY = '#555555';
const HEADER_FILL = '#E8E8E8';
const HAIRLINE = '#BBBBBB';

type Doc = PDFKit.PDFDocument;

function put(
  doc: Doc,
  text: string,
  x: number,
  y: number,
  width: number,
  style: { bold?: boolean; size?: number; color?: string; align?: 'left' | 'right' } = {},
): void {
  doc
    .font(style.bold ? 'Helvetica-Bold' : 'Helvetica')
    .fontSize(style.size ?? BODY_SIZE)
    .fillColor(style.color ?? BLACK);
  doc.text(pdfText(text), x, y, { width, align: style.align ?? 'left' });
}

function heightOf(doc: Doc, text: string, width: number, bold: boolean, size: number): number {
  doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
  return doc.heightOfString(pdfText(text) || ' ', { width });
}

/** A totals row writes its label across the empty cells that follow it. */
function totalCells(
  widths: number[],
  total: string[],
): { x: number; width: number; text: string; column: number }[] {
  const cells: { x: number; width: number; text: string; column: number }[] = [];
  let x = LEFT;
  let column = 0;
  while (column < widths.length) {
    let span = 1;
    if (column === 0) {
      while (column + span < widths.length && total[column + span] === '') span += 1;
    }
    const width = widths.slice(column, column + span).reduce((a, b) => a + b, 0);
    cells.push({ x, width, text: total[column] ?? '', column });
    x += width;
    column += span;
  }
  return cells;
}

function rowHeight(doc: Doc, cells: { text: string; width: number }[], bold: boolean): number {
  const text = Math.max(
    ...cells.map((c) => heightOf(doc, c.text, c.width - 2 * PAD_X, bold, BODY_SIZE)),
  );
  return text + 2 * PAD_Y;
}

function line(doc: Doc, y: number, color: string, weight: number): void {
  doc.moveTo(LEFT, y).lineTo(RIGHT, y).lineWidth(weight).strokeColor(color).stroke();
}

function drawTable(doc: Doc, table: ReportTable): void {
  const widths = columnWidths(
    table.columns.map((c: ReportColumn) => c.weight),
    WIDTH,
  );
  const xs = widths.map((_, i) => LEFT + widths.slice(0, i).reduce((a, b) => a + b, 0));
  const cellsOf = (row: string[]) => row.map((text, i) => ({ text, width: widths[i]! }));

  const titleHeight =
    heightOf(doc, table.title, WIDTH, true, 10) +
    (table.caption ? 2 + heightOf(doc, table.caption, WIDTH, false, 7.5) : 0) +
    5;
  const headerHeight = rowHeight(
    doc,
    table.columns.map((c, i) => ({ text: c.header, width: widths[i]! })),
    true,
  );
  const rowHeights = table.rows.map((row) => rowHeight(doc, cellsOf(row), false));
  const totalLayout = table.total ? totalCells(widths, table.total) : null;
  const totalHeight = totalLayout ? rowHeight(doc, totalLayout, true) : null;

  const plan = planTable({
    startY: doc.y,
    pageTop: PAGE_TOP,
    pageBottom: BODY_BOTTOM,
    titleHeight,
    headerHeight,
    rowHeights,
    totalHeight,
  });

  let y = doc.y;
  for (const segment of plan.segments) {
    if (segment.newPage) {
      doc.addPage();
      y = PAGE_TOP;
    }
    if (segment.withTitle) {
      put(doc, table.title, LEFT, y, WIDTH, { bold: true, size: 10 });
      y += heightOf(doc, table.title, WIDTH, true, 10);
      if (table.caption) {
        y += 2;
        put(doc, table.caption, LEFT, y, WIDTH, { size: 7.5, color: GREY });
        y += heightOf(doc, table.caption, WIDTH, false, 7.5);
      }
      y += 5;
    }
    // The header row, repeated on every page of the table.
    doc.rect(LEFT, y, WIDTH, headerHeight).fill(HEADER_FILL);
    table.columns.forEach((column, i) => {
      put(doc, column.header, xs[i]! + PAD_X, y + PAD_Y, widths[i]! - 2 * PAD_X, {
        bold: true,
        align: column.align,
      });
    });
    y += headerHeight;
    line(doc, y, BLACK, 0.8);

    for (let r = segment.startRow; r < segment.endRow; r++) {
      const row = table.rows[r]!;
      row.forEach((text, i) => {
        put(doc, text, xs[i]! + PAD_X, y + PAD_Y, widths[i]! - 2 * PAD_X, {
          align: table.columns[i]!.align,
        });
      });
      y += rowHeights[r]!;
      line(doc, y, HAIRLINE, 0.4);
    }

    if (segment.withTotal && totalLayout && totalHeight !== null) {
      line(doc, y, BLACK, 0.8);
      for (const cell of totalLayout) {
        const align = cell.column === 0 ? 'left' : table.columns[cell.column]!.align;
        put(doc, cell.text, cell.x + PAD_X, y + PAD_Y, cell.width - 2 * PAD_X, {
          bold: true,
          align,
        });
      }
      y += totalHeight;
      line(doc, y, BLACK, 0.8);
    }
  }
  doc.x = LEFT;
  doc.y = plan.endY + 14;
}

function drawSection(doc: Doc, section: ReportSection): void {
  // The heading stays with at least the start of what follows it.
  const headingHeight =
    heightOf(doc, section.heading, WIDTH, true, 13) +
    section.lines.reduce((sum, l) => sum + heightOf(doc, l, WIDTH, false, 9) + 1, 0);
  if (doc.y + headingHeight + 70 > BODY_BOTTOM) doc.addPage();

  let y = doc.y;
  put(doc, section.heading, LEFT, y, WIDTH, { bold: true, size: 13 });
  y += heightOf(doc, section.heading, WIDTH, true, 13) + 2;
  for (const text of section.lines) {
    put(doc, text, LEFT, y, WIDTH, { size: 9, color: GREY });
    y += heightOf(doc, text, WIDTH, false, 9) + 1;
  }
  y += 6;
  if (section.none) {
    put(doc, section.none, LEFT, y, WIDTH, { size: 9, color: GREY });
    doc.y = y + heightOf(doc, section.none, WIDTH, false, 9) + 14;
    return;
  }
  doc.y = y;
  for (const table of section.tables) drawTable(doc, table);
}

function drawFooters(doc: Doc, report: MoneyReportDocument): void {
  const pages = doc.bufferedPageRange();
  for (let i = pages.start; i < pages.start + pages.count; i++) {
    doc.switchToPage(i);
    // The footer sits in the bottom margin; without this, writing there would add a page.
    doc.page.margins.bottom = 0;
    line(doc, FOOTER_Y - 6, HAIRLINE, 0.4);
    put(doc, report.footerNote, LEFT, FOOTER_Y, WIDTH - 90, { size: 7, color: GREY });
    put(
      doc,
      interpolate(report.pageTemplate, { page: i + 1, pages: pages.count }),
      RIGHT - 90,
      FOOTER_Y,
      90,
      { size: 7, color: GREY, align: 'right' },
    );
  }
}

/** The PDF bytes of the record. `issuedAt` dates the file, so the same record gives the same file. */
export function renderMoneyReportPdf(
  report: MoneyReportDocument,
  issuedAt: Date,
  options: { compress?: boolean } = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: PAGE_TOP, bottom: 40, left: LEFT, right: 50 },
      bufferPages: true,
      compress: options.compress ?? true,
      lang: report.lang,
      info: {
        Title: pdfText(report.title),
        Creator: 'NjangiTrust',
        Producer: 'NjangiTrust',
        CreationDate: issuedAt,
        ModDate: issuedAt,
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));

    try {
      put(doc, report.title, LEFT, PAGE_TOP, WIDTH, { bold: true, size: 20 });
      put(doc, report.note, LEFT, PAGE_TOP + 28, WIDTH, { size: 9, color: GREY });
      doc.y = PAGE_TOP + 28 + 20;
      for (const item of report.header) {
        const y = doc.y;
        put(doc, item.label, LEFT, y, 80, { bold: true, size: 10 });
        put(doc, item.value, LEFT + 86, y, WIDTH - 86, { size: 10 });
        doc.y = y + heightOf(doc, item.value, WIDTH - 86, false, 10) + 3;
      }
      doc.y += 12;
      if (report.summary) drawTable(doc, report.summary);
      for (const section of report.sections) drawSection(doc, section);
      drawFooters(doc, report);
      doc.end();
    } catch (error) {
      doc.end();
      reject(error instanceof Error ? error : new Error('PDF rendering failed'));
    }
  });
}
