/**
 * Golden set: draws a page model as a PDF with pdfkit. One renderer for every
 * document kind; variety comes from the layouts. The output is byte-for-byte
 * repeatable (fixed creation date, no randomness).
 */
import PDFDocument from 'pdfkit';
import type { Block, DocModel, TableModel } from './docs.js';

const MARGIN = 36;
const BOLD: Record<string, string> = { Helvetica: 'Helvetica-Bold', 'Times-Roman': 'Times-Bold', Courier: 'Courier-Bold' };
const FIXED_DATE = new Date(Date.UTC(2026, 0, 1));

export function renderPdf(model: DocModel): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: model.size, margin: MARGIN,
      // Uncompressed, so the bytes do not depend on the zlib of the Node that built them.
      compress: false,
      info: { Title: model.title || 'Document', Producer: 'golden-set', Creator: 'golden-set', CreationDate: FIXED_DATE, ModDate: FIXED_DATE },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const regular = model.font;
    const bold = BOLD[model.font];
    const width = doc.page.width - MARGIN * 2;
    const bottom = () => doc.page.height - MARGIN;
    const label = (text: string) => (model.upperCaseLabels ? text.toUpperCase() : text);
    let y = MARGIN;

    const ensure = (height: number) => {
      if (y + height > bottom()) {
        doc.addPage();
        y = MARGIN;
        return true;
      }
      return false;
    };

    if (model.letterhead?.length) {
      doc.font(bold).fontSize(13).text(model.letterhead[0], MARGIN, y, { width });
      y = doc.y;
      doc.font(regular).fontSize(8.5);
      for (const line of model.letterhead.slice(1)) {
        doc.text(line, MARGIN, y, { width });
        y = doc.y;
      }
      y += 8;
    }
    if (model.title) {
      doc.font(bold).fontSize(14).text(model.title, MARGIN, y, { width, align: 'center' });
      y = doc.y + 10;
    }

    /** Height of a labelled block at a given width, and a function that draws it. */
    const block = (b: Block, x: number, w: number, top: number, draw: boolean): number => {
      const pad = model.boxed ? 4 : 0;
      const inner = w - pad * 2;
      let cy = top + pad;
      const lines = [...b.lines];
      if (b.label !== null) {
        if (model.inlineLabels) {
          lines[0] = `${label(b.label)}: ${lines[0] ?? ''}`;
        } else {
          doc.font(bold).fontSize(7);
          if (draw) doc.text(label(b.label), x + pad, cy, { width: inner });
          cy += doc.heightOfString(label(b.label), { width: inner }) + 2;
        }
      }
      doc.font(regular).fontSize(9);
      for (const line of lines) {
        if (draw) doc.text(line, x + pad, cy, { width: inner });
        cy += doc.heightOfString(line || ' ', { width: inner });
      }
      return cy + pad - top;
    };

    const grid = (blocks: Block[], perRow: number) => {
      const gap = 8;
      const w = (width - gap * (perRow - 1)) / perRow;
      for (let i = 0; i < blocks.length; i += perRow) {
        const row = blocks.slice(i, i + perRow);
        const height = Math.max(...row.map((b, k) => block(b, MARGIN + k * (w + gap), w, y, false)));
        ensure(height);
        row.forEach((b, k) => {
          const x = MARGIN + k * (w + gap);
          block(b, x, w, y, true);
          if (model.boxed) doc.lineWidth(0.5).rect(x, y, w, height).stroke();
        });
        y += height + gap;
      }
    };

    const table = (t: TableModel) => {
      const totalWeight = t.columns.reduce((n, c) => n + c.weight, 0);
      const widths = t.columns.map((c) => (c.weight / totalWeight) * width);
      const xs = widths.map((_, i) => MARGIN + widths.slice(0, i).reduce((n, w) => n + w, 0));
      const rowHeight = (cells: string[], font: string, size: number) => {
        doc.font(font).fontSize(size);
        return Math.max(...cells.map((c, i) => doc.heightOfString(c || ' ', { width: widths[i] - 6 }))) + 5;
      };
      const drawRow = (cells: string[], font: string, size: number, rule: boolean) => {
        const h = rowHeight(cells, font, size);
        doc.font(font).fontSize(size);
        cells.forEach((c, i) => doc.text(c, xs[i] + 3, y + 2, { width: widths[i] - 6, align: t.columns[i].right ? 'right' : 'left' }));
        if (rule) doc.lineWidth(0.5).moveTo(MARGIN, y + h).lineTo(MARGIN + width, y + h).stroke();
        y += h;
      };
      const header = () => drawRow(t.columns.map((c) => label(c.label)), bold, 7.5, true);

      ensure(40);
      header();
      for (const row of t.rows) {
        const h = rowHeight(row, regular, 8.5);
        if (ensure(h) && t.repeatHeader) header();
        drawRow(row, regular, 8.5, model.boxed);
      }
      if (t.totals) {
        ensure(rowHeight(t.totals, bold, 8.5));
        drawRow(t.totals, bold, 8.5, false);
      }
      y += 10;
    };

    grid(model.parties, 2);
    grid(model.fields, 3);
    model.tables.forEach(table);

    doc.font(regular).fontSize(8.5);
    for (const note of model.notes) {
      ensure(doc.heightOfString(note, { width }) + 4);
      doc.font(regular).fontSize(8.5).text(note, MARGIN, y, { width });
      y = doc.y + 4;
    }

    // Planted hidden text: present in the file's text, invisible on the page.
    if (model.hidden.length) {
      doc.save().fillColor('#FFFFFF').font(regular).fontSize(4);
      for (const line of model.hidden) {
        ensure(8);
        doc.text(line, MARGIN, y, { width });
        y = doc.y;
      }
      doc.restore();
    }

    doc.end();
  });
}
