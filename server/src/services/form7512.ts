/**
 * CBP Form 7512 for an in-bond (docs/specs/native-inbond.md, P2-2).
 *
 * The page is CBP's own form (assets/form7512), which private parties may
 * print when it conforms to the official one. This only adds data. A box we
 * hold no data for stays empty, to be filled in by hand. It says "QP IN-BOND
 * AUTHORIZED" (CATAIR In-Bond, INB-8) only when CBP's production system holds
 * the in-bond.
 */
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import type { InbondAddInput, InbondBill } from '../abi-engine/index.js';
import { easternYmd } from './cbp/summaryDue.js';
import ports from './docExtraction/ports.generated.json' with { type: 'json' };

const page = (side: 'front' | 'back') => fileURLToPath(new URL(`../assets/form7512/${side}.png`, import.meta.url));

export type Authorization = 'AUTHORIZED' | 'TEST' | 'NONE';
const SAYS: Record<Authorization, string> = {
  AUTHORIZED: 'QP IN-BOND AUTHORIZED', TEST: 'TEST ONLY, NOT AUTHORIZED', NONE: 'NOT AUTHORIZED BY CBP',
};

export interface Form7512Args {
  /** As saved: a draft may lack anything. */
  payload: Omit<InbondAddInput, 'kind'>;
  authorization: Authorization;
  authorizedAt: Date | null;
  /** Who files it. */
  filer: string;
  /** The client chosen for it; irsNumber never a Social Security number. */
  client: { name: string; irsNumber: string | null } | null;
  /** Tests read the text back. */
  compress?: boolean;
}

/** `environment`: the CBP system that accepted it. */
export function authorizationOf(f: { status: string; cbpState: string; pendingAction: string | null; environment: string | null }): Authorization {
  const held = f.cbpState === 'ON_FILE' && ['AUTHORIZED', 'ARRIVED', 'EXPORTED'].includes(f.status) && f.pendingAction !== 'DELETE';
  if (!held) return 'NONE';
  return f.environment === 'PROD' ? 'AUTHORIZED' : 'TEST';
}

// ─── The data ───────────────────────────────────────────────────────

const CLASS: Record<string, string> = { '61': '61 IT', '62': '62 T&E', '63': '63 IE' };
/** ET and MT are both metric tons; LT is a long ton, ST a short one. */
const POUNDS: Record<string, number> = { LB: 1, KG: 2.20462, LT: 2240, ST: 2000, ET: 2204.62, MT: 2204.62 };

const words = (...parts: (string | number | undefined | null | false)[]) => parts.filter(Boolean).join(' ');
const pounds = (weight?: number, unit?: string) => (weight && unit && POUNDS[unit] ? Math.round(weight * POUNDS[unit]).toLocaleString('en-US') : '');
const billName = (b: Partial<InbondBill>) => words(`${b.issuerCode ?? ''}${b.billNumber ?? ''}`, b.houseBillNumber && `/ ${b.houseBillNumber}`);
const nameOf = (table: unknown, code?: string) => {
  const found = (table as [string, string][]).find(([c]) => c === code);
  return code ? words(code, found?.[1]) : '';
};
const isSsn = (id?: string) => /^\d{3}-?\d{2}-?\d{4}$/.test(id ?? '');

const LETTERS: Record<string, string> = { Ł: 'L', ł: 'l', Đ: 'D', đ: 'd', ı: 'i', Œ: 'OE', œ: 'oe', '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-', '\n': ' ', '\r': ' ', '\t': ' ' };
/** The PDF's own font holds the Latin-1 characters. Any other one would print as a wrong one. */
const printable = (text: string) => text.replace(/[^\x20-\x7E\xA0-\xFF]/gu, (c) => LETTERS[c] ?? (c.normalize('NFKD').replace(/[^\x20-\x7E]/g, '') || '?'));

export interface GoodsRow { marks?: string; goods: string; pounds?: string }

/** The goods table, one short row at a time so that any of them can start a new sheet. */
export function goodsRows(payload: Form7512Args['payload']): GoodsRow[] {
  return (payload.bills ?? []).flatMap((b): GoodsRow[] => {
    const d = b.details;
    const head = `B/L ${billName(b)}${b.previousInBondNumber ? `, in-bond ${b.previousInBondNumber}` : ''}`;
    const references = (b.references ?? []).map((r) => ({ goods: words(r.qualifier, r.value) }));
    if (!d) return [{ goods: `${head}: ${b.inBondQuantity ? `${b.inBondQuantity} pieces` : 'full quantity'}` }, ...references];
    return [
      { goods: d.manifestQuantity ? `${head}: ${words(d.manifestQuantity, d.manifestUnits)}` : head, pounds: pounds(d.weight, d.weightUnit) },
      ...references,
      ...(d.containers ?? []).flatMap((c): GoodsRow[] => [
        { goods: `Container ${c.containerNumber ?? ''}${c.sealNumber1 ? `, seal ${words(c.sealNumber1, c.sealNumber2)}` : ''}` },
        ...(c.cargo ?? []).flatMap((g): GoodsRow[] => {
          const marks = g.marksAndNumbers ?? [];
          const lines = g.descriptions ?? [];
          return [
            ...Array.from({ length: Math.max(marks.length, lines.length) }, (_, i) => ({
              marks: marks[i], goods: words(lines[i]?.pieceCount, lines[i]?.pieceCount && lines[i]?.manifestUnitCode, lines[i]?.description),
            })),
            // 19 CFR 18.1(d)(1) asks for the six-digit number.
            ...(g.commodities ?? []).filter((h) => h.htsNumber).map((h) => ({ goods: `HTS ${h.htsNumber.slice(0, 4)}.${h.htsNumber.slice(4, 6)}` })),
          ];
        }),
        ...(c.hazmat ?? []).map((h) => ({ goods: `Hazardous: ${h.code}${h.hazmatClass ? `, class ${h.hazmatClass}` : ''}${h.description ? `, ${h.description}` : ''}` })),
      ]),
    ];
  });
}

/** Every box above the goods table: text, left edge, top, width (points). */
function boxes({ payload: p, client, filer, authorizedAt, authorization }: Form7512Args): [string, number, number, number][] {
  const c = p.conveyance;
  const bills = p.bills ?? [];
  const d = bills.length === 1 ? bills[0].details : undefined;
  const eta = /^\d{6}$/.test(c?.estimatedDateOfArrival ?? '') ? c!.estimatedDateOfArrival!.replace(/(..)(..)(..)/, '$1/$2/$3 est.') : '';
  const day = authorizedAt && authorization !== 'NONE' ? easternYmd(authorizedAt).replace(/(....)(..)(..)/, '$2/$3/$1') : '';
  return [
    [p.inBondNumber ?? '', 491, 46, 94],
    [CLASS[p.entryType] ?? '', 516, 63, 70],
    [c?.portOfArrival ?? '', 230, 98, 40],
    [p.ftzWithdrawal ? '' : c?.portOfArrival ?? '', 362, 98, 130],
    [nameOf(ports.scheduleD, c?.portOfArrival), 280, 115, 158],
    [day, 480, 115, 108],
    [client?.name ?? '', 118, 132, 230],
    [client?.irsNumber ?? '', 419, 132, 106],
    [words(p.carrierCode, !isSsn(p.bondedCarrierId) && p.bondedCarrierId), 187, 150, 130],
    [nameOf(ports.scheduleD, p.usPortOfDestination), 101, 174, 208],
    [nameOf(ports.scheduleK, p.portOfForeignDestination), 422, 174, 167],
    [d?.consignee?.name ?? '', 72, 196, 515],
    [nameOf(ports.scheduleK, d?.foreignPortOfLading), 112, 218, 180],
    [bills.length > 1 ? 'SEE BELOW' : bills.length ? billName(bills[0]) : '', 331, 218, 118],
    [words(c?.conveyanceName, c?.voyageFlightTripNumber), 90, 241, 196],
    [c?.countryCode ?? '', 293, 241, 66],
    [eta, 377, 241, 92],
    [c?.ftzFirmsCode ? `FIRMS ${c.ftzFirmsCode}` : '', 373, 265, 215],
    [filer, 412, 546, 176],
  ];
}

// ─── The page ───────────────────────────────────────────────────────

const GOODS = { top: 322, bottom: 474, marks: [23, 65], text: [94, 220], pounds: [320, 72], value: [398, 62] } as const;

export async function renderForm7512(args: Form7512Args): Promise<Buffer> {
  const pdf = new PDFDocument({ size: 'LETTER', margin: 0, autoFirstPage: false, compress: args.compress ?? true, info: { Title: `CBP Form 7512 ${args.payload.inBondNumber ?? ''}`.trim() } });
  const chunks: Buffer[] = [];
  pdf.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => { pdf.on('end', () => resolve(Buffer.concat(chunks))); pdf.on('error', reject); });

  /** One line that always fits its box: smaller first, then cut. */
  const put = (raw: string, x: number, y: number, width: number, options: { align?: 'right' } = {}) => {
    const text = printable(raw);
    if (!text) return;
    let size = 9;
    while (size > 6 && pdf.fontSize(size).widthOfString(text) > width) size -= 0.5;
    let shown = text;
    if (pdf.fontSize(size).widthOfString(shown) > width) {
      while (pdf.widthOfString(`${shown}...`) > width) shown = shown.slice(0, -1);
      shown += '...';
    }
    pdf.text(shown, x, y + (9 - size) * 0.7, { width: width + 1, lineBreak: false, ...options });
  };

  pdf.font('Helvetica').fontSize(8);
  const heightOf = (r: GoodsRow) => Math.max(
    pdf.heightOfString(r.goods || ' ', { width: GOODS.text[1] }), pdf.heightOfString(r.marks || ' ', { width: GOODS.marks[1] }),
  ) + 1.5;
  const sheets: GoodsRow[][] = [[]];
  let used = 0;
  for (const raw of goodsRows(args.payload)) {
    const row = { ...raw, goods: printable(raw.goods), marks: raw.marks && printable(raw.marks) };
    const height = heightOf(row);
    if (used + height > GOODS.bottom - GOODS.top && used > 0) { sheets.push([]); used = 0; }
    sheets.at(-1)!.push(row);
    used += height;
  }

  sheets.forEach((rows, i) => {
    pdf.addPage().image(page('front'), 0, 0, { width: 612, height: 792 });
    pdf.font('Helvetica').fillColor('#000000');
    for (const [text, x, y, width] of boxes(args)) put(text, x, y, width);
    if (i === 0 && args.payload.valueDollars) put(args.payload.valueDollars.toLocaleString('en-US'), GOODS.value[0], GOODS.top, GOODS.value[1], { align: 'right' });
    let y: number = GOODS.top;
    pdf.fontSize(8);
    for (const row of rows) {
      if (row.marks) pdf.text(row.marks, GOODS.marks[0], y, { width: GOODS.marks[1] });
      pdf.text(row.goods, GOODS.text[0], y, { width: GOODS.text[1] });
      if (row.pounds) pdf.text(row.pounds, GOODS.pounds[0], y, { width: GOODS.pounds[1], align: 'right' });
      y += heightOf(row);
    }
    pdf.font('Helvetica-Bold').fontSize(14).text(SAYS[args.authorization], GOODS.text[0] - 2, 482, { width: 224, align: 'center', lineBreak: false });
    if (sheets.length > 1) pdf.font('Helvetica').fontSize(8).text(`Sheet ${i + 1} of ${sheets.length}`, 256, 762, { width: 100, align: 'center', lineBreak: false });
    pdf.addPage().image(page('back'), 0, 0, { width: 612, height: 792 });
  });
  pdf.end();
  return done;
}
