// The text of a PDF made without compression (pdfkit's `compress: false`): the built-in fonts write
// their text as hex strings in `[<..> n <..>] TJ` operators, one byte per character (Windows-1252).
// Enough to prove what a document does and does not say; not a general PDF reader.
export function pdfPlainText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const parts: string[] = [];
  for (const operator of raw.matchAll(/\[([^\]]*)\]\s*TJ|<([0-9a-fA-F]+)>\s*Tj/g)) {
    const chunks = operator[1] !== undefined ? [...operator[1].matchAll(/<([0-9a-fA-F]*)>/g)] : [];
    const hexes = operator[2] !== undefined ? [operator[2]] : chunks.map((c) => c[1]!);
    parts.push(hexes.map((hex) => Buffer.from(hex, 'hex').toString('latin1')).join(''));
  }
  return parts.join('\n');
}
