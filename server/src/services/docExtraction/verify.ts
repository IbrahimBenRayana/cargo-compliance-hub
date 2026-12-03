/**
 * Document extraction, step 3 (verify): every fact the reader reported is
 * checked against the page before anything else looks at it.
 *
 *   G1 located  the value is literally in the lines the reader cited;
 *   G2 labelled the cited label is on the page, is one we know for that
 *               field, and is the label nearest the value (so a value cannot
 *               be lifted from under one label and filed under another);
 *   G7 whole    a party's name and address parts all come from one block and
 *               together account for the block.
 *
 * Nothing here trusts the reader. A fact that fails is kept, marked, so the
 * user can still be offered it as something to check.
 */
import type { ColumnField, DocumentRead, DocumentType, ScalarField } from './facts.js';
import type { IngestedDocument, PageLine } from './ingest.js';
import { splitAddressBlock } from './address.js';
import { isColumnLabel, isScalarLabel, looksLikeLabel, foldLabel, partyRole, scalarFieldsForLabel, type PartyRole } from './labels.js';
import { countryCode, fold, splitVesselVoyage } from './normalize.js';
import type { Box, SourceRef } from './types.js';

interface Placed extends PageLine {
  page: number;
}

export interface Checked {
  /** As printed. */
  text: string;
  /** G1. */
  located: boolean;
  /** G2. */
  labelled: boolean;
  source: SourceRef;
}

export interface VerifiedScalar extends Checked {
  field: ScalarField;
}

export type PartyPart = 'name' | 'address1' | 'address2' | 'city' | 'state' | 'zip' | 'country';

export interface VerifiedParty {
  /** From the printed label; null when the block has no label or the label is not one we know. */
  role: PartyRole | null;
  /** The number of a numbered label ("Manufacturer 2"). */
  index: number | null;
  /** A block with no label at all, such as a letterhead. */
  unlabelled: boolean;
  parts: Partial<Record<PartyPart, string>>;
  /** Parts on which the fixed grammar and the reader's own split agree: only these may be Filled. */
  agreed: Partial<Record<PartyPart, boolean>>;
  located: boolean;
  labelled: boolean;
  /** G7: the grammar accounts for the whole block. */
  whole: boolean;
  source: SourceRef;
  /** Top of the block on its page, for ordering blocks as printed. */
  order: number;
}

export type CellField = 'description' | 'hsCode' | 'countryOfOrigin' | 'quantity' | 'unit' | 'grossWeight' | 'manufacturer';

export interface VerifiedCell extends Checked {
  /** The column header the cell sits under, as printed. */
  header: string | null;
}

export type VerifiedRow = Partial<Record<CellField, VerifiedCell>>;

export interface VerifiedDocument {
  id: string;
  type: DocumentType;
  title: string | null;
  scalars: VerifiedScalar[];
  parties: VerifiedParty[];
  rows: VerifiedRow[];
  containers: Checked[];
  /** The reader flagged text addressed to software. */
  addressedToSoftware: boolean;
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const overlap = (a: Box, b: Box) => Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
const height = (b: Box) => b[3] - b[1];
const sameRow = (a: Placed, b: Placed) => a.page === b.page && Math.abs(a.box[1] - b.box[1]) <= Math.max(height(a.box), height(b.box)) * 0.6;
/** Left edges line up, or the two overlap horizontally: the same column. */
const sameColumn = (a: Box, b: Box) => Math.abs(a[0] - b[0]) <= 0.035 || overlap(a, b) > 0;

/** Fields of the voyage and the bill that may be read off a line of their own when the reader left them out. */
const PAGE_FIELDS: ScalarField[] = ['bill_number', 'master_bill_reference', 'scac', 'vessel', 'voyage', 'vessel_and_voyage', 'port_of_discharge', 'etd', 'eta', 'on_board_date'];

const CELL_COLUMNS: Record<CellField, ColumnField> = {
  description: 'description', hsCode: 'hs_code', countryOfOrigin: 'country_of_origin', quantity: 'quantity',
  unit: 'unit', grossWeight: 'gross_weight', manufacturer: 'manufacturer',
};

/** "HS CODE: 8471.30" printed inside a goods description, as bills of lading do. */
const INLINE_HS = /\bH\.?\s?S\.?\s?(?:CODE|NO\.?)?\s*[:#]\s*(\d[\d.\s]{4,12}\d)/i;

type Parts = Partial<Record<PartyPart, string>>;
const ADDRESS_ORDER = ['address1', 'city', 'state', 'zip', 'country'] as const;

/**
 * How the reader's split of an address stands to the grammar's, part by part.
 *
 *   same     the reader has this part, with the same text;
 *   unsplit  the reader has the same text and did not cut it here: its part runs
 *            on over two or more of the grammar's ("Edison, NJ 08837" as one).
 *
 * A part with neither is one the reader left out, cut differently or put under
 * another name. `covered` says the reader's parts, read in order, are the
 * grammar's address and nothing else: only then can a part be `unsplit`.
 */
export function relateSplits(grammar: Parts, reader: Parts): { relation: Partial<Record<PartyPart, 'same' | 'unsplit'>>; covered: boolean } {
  // Two street lines are one street: the grammar does not tell them apart.
  const street = [reader.address1, reader.address2].filter(Boolean).join(' ');
  // The same country in other words ("P.R. China" and "China") is the same country.
  const sameCountry = !!grammar.country && !!reader.country && !!countryCode(grammar.country) && countryCode(grammar.country) === countryCode(reader.country);
  const theirs: Parts = { ...reader, address1: street || undefined, country: sameCountry ? grammar.country : reader.country };
  const ours = ADDRESS_ORDER.filter((key) => grammar[key]).map((key) => ({ key, text: fold(grammar[key]!) }));
  const units = ADDRESS_ORDER.map((key) => ({ key, text: fold(theirs[key] ?? '') })).filter((u) => u.text);

  const walked: Partial<Record<PartyPart, 'same' | 'unsplit'>> = {};
  let at = 0;
  let covered = units.length > 0;
  for (const unit of units) {
    const start = at;
    let text = '';
    while (at < ours.length && text.length < unit.text.length) {
      text = text ? `${text} ${ours[at].text}` : ours[at].text;
      at += 1;
    }
    if (text !== unit.text) { covered = false; break; }
    const run = ours.slice(start, at);
    if (run.length > 1) for (const part of run) walked[part.key] = 'unsplit';
    else if (run[0].key === unit.key) walked[unit.key] = 'same';
  }
  if (covered && at === ours.length) return { relation: walked, covered: true };

  // The reader's parts do not add up to the address as the grammar read it: part by part, the same text or nothing.
  const relation: Partial<Record<PartyPart, 'same' | 'unsplit'>> = {};
  for (const key of ADDRESS_ORDER) {
    const a = grammar[key];
    const b = key === 'address1' ? reader.address1 : theirs[key];
    if (a && b && fold(a) === fold(b)) relation[key] = 'same';
  }
  return { relation, covered: false };
}

export function verifyDocument(doc: IngestedDocument, read: DocumentRead): VerifiedDocument {
  const lines = new Map<string, Placed>();
  for (const page of doc.pages) for (const line of page.lines) lines.set(line.id, { ...line, page: page.number });
  const labelLines = [...lines.values()].filter((l) => looksLikeLabel(l.text));

  const get = (ids: string[]): Placed[] => ids.map((id) => lines.get(id)).filter((l): l is Placed => !!l);
  const source = (placed: Placed[], label: string | null): SourceRef => ({
    documentId: doc.id, page: placed[0]?.page ?? 1, label: label ?? '', boxes: placed.map((l) => l.box),
  });

  /**
   * The label a value sits under: the nearest known label above it in its
   * column, or to its left on its row, or on its own line before a colon.
   */
  const nearestLabel = (value: Placed): Placed | null => {
    if (looksLikeLabel(value.text) && value.text.includes(':')) return value;
    const candidates = labelLines.filter((l) => l.page === value.page && l.id !== value.id && (
      (sameRow(l, value) && l.box[0] < value.box[0]) ||
      (l.box[1] <= value.box[1] && sameColumn(l.box, value.box))
    ));
    if (candidates.length === 0) return null;
    // Closest above wins; a label on the same row counts as distance zero.
    return candidates.reduce((best, l) => {
      const distance = (x: Placed) => (sameRow(x, value) ? 0 : value.box[1] - x.box[1]);
      return distance(l) < distance(best) ? l : best;
    });
  };

  const labelIsPrinted = (label: string | null, labelLine: string | null): Placed | null => {
    if (!label || !labelLine) return null;
    const line = lines.get(labelLine);
    return line && squash(line.text).includes(squash(label.replace(/:\s*$/, ''))) ? line : null;
  };

  /**
   * The label a value is judged by: the one the reader cited when it really is
   * on the page, otherwise the label nearest the value. Either way it is text
   * from the page, and the tables decide what it means.
   */
  const labelFor = (label: string | null, labelLine: string | null, first: Placed | undefined): { line: Placed; text: string } | null => {
    const cited = labelIsPrinted(label, labelLine);
    if (cited) return { line: cited, text: label! };
    const near = first ? nearestLabel(first) : null;
    return near ? { line: near, text: near.text.split(':')[0].trim() } : null;
  };

  // ─── Scalars ────────────────────────────────────────────
  // The printed label decides which field a value is, not the reader: a date under
  // "Sailing Date" is the departure whatever the reader called it.
  const afterLabel = (l: Placed, label: Placed | null) => (label && l.id === label.id ? l.text.slice(l.text.indexOf(':') + 1) : l.text);
  const scalars: VerifiedScalar[] = [];
  const combined = new Map<string, { label: Placed; cited: Placed[]; printed: string | null }>();
  for (const s of read.scalars) {
    const cited = get(s.valueLines);
    const found = s.field === 'document_title' ? null : labelFor(s.label, s.labelLine, cited[0]);
    const label = found?.line ?? null;
    const fromLabel = found ? scalarFieldsForLabel(found.text) : [];
    const field = fromLabel.length > 0 && !fromLabel.includes(s.field) ? fromLabel[0] : s.field;
    const located = cited.length === s.valueLines.length && cited.length > 0 && squash(cited.map((l) => l.text).join(' ')).includes(squash(s.value));
    const labelled = located && !!found && isScalarLabel(field, found.text) && nearestLabel(cited[0])?.id === found.line.id;
    if (field === 'vessel_and_voyage' && label && located) {
      // Reported as two values under one label, or wrapped over two lines: put the field back together.
      const entry = combined.get(label.id) ?? { label, cited: [], printed: null };
      for (const l of cited) if (!entry.cited.some((x) => x.id === l.id)) entry.cited.push(l);
      if (s.field === 'vessel_and_voyage') entry.printed = s.value;
      combined.set(label.id, entry);
      continue;
    }
    scalars.push({ field, text: s.value, located, labelled, source: source(cited, found?.text ?? s.label) });
  }
  // A field of the voyage or the bill that the reader did not report, printed on a line of its own behind its
  // label ("SAILING DATE: Dec 20, 2026"), is read off that line. The label is in the table, the value is the rest
  // of the line, and the rules for the field still decide whether it is one. Only where the page is plain about
  // it: one such line for the field, nothing else labelled on it, and not a line the reader flagged.
  const vesselFields: ScalarField[] = ['vessel', 'voyage', 'vessel_and_voyage'];
  const reported = new Set<ScalarField>(scalars.map((s) => s.field));
  if (combined.size > 0 || vesselFields.some((f) => reported.has(f))) for (const f of vesselFields) reported.add(f);
  const flagged = new Set(read.anomalyLines);
  const behindLabel = new Map<ScalarField, Placed[]>();
  for (const l of lines.values()) {
    const colon = l.text.indexOf(':');
    const value = l.text.slice(colon + 1).trim();
    if (colon < 0 || !value || value.includes(':') || flagged.has(l.id)) continue;
    const fields = scalarFieldsForLabel(l.text.slice(0, colon));
    if (fields.length === 1) behindLabel.set(fields[0], [...(behindLabel.get(fields[0]) ?? []), l]);
  }
  for (const field of PAGE_FIELDS) {
    const found = behindLabel.get(field) ?? [];
    if (found.length !== 1 || reported.has(field)) continue;
    const [l] = found;
    if (field === 'vessel_and_voyage') combined.set(l.id, { label: l, cited: [l], printed: null });
    else scalars.push({ field, text: afterLabel(l, l).trim(), located: true, labelled: true, source: source([l], l.text.split(':')[0].trim()) });
    if (vesselFields.includes(field)) for (const f of vesselFields) reported.add(f);
  }

  for (const { label, cited, printed } of combined.values()) {
    const ordered = [...cited].sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
    const joined = (from: Placed[]) => from.map((l) => afterLabel(l, label)).join(' ').replace(/\s+/g, ' ').trim();
    // The field may wrap ("JIN HE YUAN 7" over "V.UH512A") with only its first line cited. The line beneath is
    // taken as the rest of it when the field has no voyage without that line and has one with it.
    if (!splitVesselVoyage(joined(ordered))?.certain) {
      const last = ordered[ordered.length - 1];
      const below = [...lines.values()]
        .filter((l) => l.page === last.page && !ordered.includes(l) && Math.abs(l.box[0] - last.box[0]) <= 0.012 && l.box[1] > last.box[1] &&
          l.box[1] - last.box[3] <= height(last.box) * 0.6 && !l.text.includes(':') && !looksLikeLabel(l.text))
        .sort((a, b) => a.box[1] - b.box[1])[0];
      if (below && splitVesselVoyage(joined([...ordered, below]))?.certain) ordered.push(below);
    }
    const text = joined(ordered);
    scalars.push({
      field: 'vessel_and_voyage', text: printed && squash(text).includes(squash(printed)) && ordered.length === 1 ? printed : text,
      located: true, labelled: nearestLabel(ordered[0])?.id === label.id, source: source(ordered, label.text.split(':')[0]),
    });
  }

  /**
   * G7 by position: a party block is one run of lines in one column. If the reader cited a line
   * from the next column, or skipped a line that sits inside the block (the second half of a wrapped
   * name, say), then what it read is not the block as printed, and nothing from it may be filled.
   */
  const oneBlock = (block: Placed[]): boolean => {
    if (block.length < 2) return true;
    const first = block[0];
    const sameColumn = (l: Placed) => l.page === first.page && Math.min(l.box[2], first.box[2]) - Math.max(l.box[0], first.box[0]) > 0;
    if (!block.every(sameColumn)) return false;
    const top = Math.min(...block.map((l) => l.box[1]));
    const bottom = Math.max(...block.map((l) => l.box[3]));
    const cited = new Set(block.map((l) => l.id));
    for (const l of lines.values()) {
      const middle = (l.box[1] + l.box[3]) / 2;
      if (!cited.has(l.id) && sameColumn(l) && middle > top && middle < bottom) return false;
    }
    return true;
  };

  /**
   * The block as printed: the run of lines under a party label, in its column, down to the next label or
   * the first gap. Used when the lines the reader cited turn out not to be one block.
   */
  const blockUnder = (label: Placed): Placed[] => {
    const column = [...lines.values()]
      .filter((l) => l.page === label.page && Math.abs(l.box[0] - label.box[0]) <= 0.012 && l.box[1] >= label.box[1])
      .sort((a, b) => a.box[1] - b.box[1]);
    const tightBelow = (above: Placed, below: Placed) => below.box[1] - above.box[3] <= height(above.box) * 0.6;
    // "SHIPPER: Acme Co" carries the name on the label's own line; otherwise the name is the line beneath the label.
    const inline = label.text.includes(':') && label.text.slice(label.text.indexOf(':') + 1).trim() !== '';
    const out: Placed[] = [];
    let above = label;
    for (const l of column) {
      if (l.id === label.id) { if (inline) out.push(l); continue; }
      if (!tightBelow(above, l) || looksLikeLabel(l.text) || out.length >= 12) break;
      out.push(l);
      above = l;
    }
    return out;
  };

  // ─── Parties ────────────────────────────────────────────
  const parties: VerifiedParty[] = read.parties.map((p) => {
    const cited = get(p.blockLines);
    const found = labelFor(p.label, p.labelLine, cited[0]);
    // Only a party label counts: a letterhead has other labels somewhere above it and is still unlabelled.
    const named = found ? partyRole(found.text) : null;
    const label = named ? found!.line : null;
    const raw: Partial<Record<PartyPart, string | null>> = {
      name: p.name, address1: p.address1, address2: p.address2, city: p.city, state: p.state, zip: p.postalCode, country: p.country,
    };
    /** The reader's parts held to a set of lines: a part counts only when it is literally in them. */
    const readIn = (from: Placed[], complete: boolean) => {
      // An inline label ("SHIPPER: Acme Co") shares the name's line: take it off before comparing.
      const lineTexts = from.map((l) => afterLabel(l, label).trim());
      const joined = squash(lineTexts.join(' '));
      const parts: Partial<Record<PartyPart, string>> = {};
      let allThere = complete && from.length > 0;
      for (const [key, value] of Object.entries(raw) as Array<[PartyPart, string | null]>) {
        if (!value) continue;
        if (joined.includes(squash(value))) parts[key] = value.trim();
        else allThere = false;
      }
      return { texts: lineTexts, fromReader: parts, located: allThere };
    };
    const underLabel = (from: Placed[]) => !!label && from.length > 0 && nearestLabel(from[0])?.id === label.id &&
      from.every((l) => l.id === label.id || nearestLabel(l)?.id === label.id);

    let block = cited;
    let reading = readIn(cited, cited.length === p.blockLines.length);
    const sound = reading.located && oneBlock(cited) && underLabel(cited);
    if (label && !(sound && splitAddressBlock(reading.texts)?.confident)) {
      // The cited lines are not the block (a line from the next column, a line skipped, a line too many or
      // too few). Read the block off the page and hold the reader's parts to that instead.
      const printed = blockUnder(label);
      const again = printed.length > 0 ? readIn(printed, true) : null;
      if (again?.located && (!sound || splitAddressBlock(again.texts)?.confident)) {
        block = printed;
        reading = again;
      }
    }
    const { texts, fromReader, located } = reading;

    // The fixed grammar splits the same block on its own. Where it fits, its parts are the
    // ones used, and a part is eligible to be Filled only when the reader's split says the same.
    const grammar = located ? splitAddressBlock(texts) : null;
    const whole = !!grammar?.confident && oneBlock(block);
    const fromGrammar: Partial<Record<PartyPart, string>> = grammar
      ? { name: grammar.name, address1: grammar.address1, city: grammar.city, state: grammar.state, zip: grammar.zip, country: grammar.country }
      : {};
    const parts: Partial<Record<PartyPart, string>> = {};
    const agreed: Partial<Record<PartyPart, boolean>> = {};
    const { relation, covered } = whole ? relateSplits(fromGrammar, fromReader) : { relation: {}, covered: false };
    for (const key of ['name', 'address1', 'address2', 'city', 'state', 'zip', 'country'] as const) {
      const a = fromGrammar[key];
      const b = fromReader[key];
      const value = whole ? a ?? undefined : b ?? a;
      if (!value) {
        // The reader saw a part the grammar says is not there: offered, never filled. A second street
        // line whose text the grammar has already placed is not offered a second time.
        if (whole && b && !(key === 'address2' && covered)) { parts[key] = b; agreed[key] = false; }
        continue;
      }
      parts[key] = value;
      // Agreement is not enough for a part the print itself leaves open: there the two can be wrong together.
      const open = (grammar?.doubt as string[] | undefined)?.includes(key) ?? false;
      // A US "City, ST 12345" ending fixes some cuts by itself: for those the reader need only have read the same text.
      const settled = key === 'name' ? !!a && !!b && fold(a) === fold(b)
        : relation[key] === 'same' || (relation[key] === 'unsplit' && !!(grammar?.settled as string[] | undefined)?.includes(key));
      agreed[key] = whole && !open && settled;
    }

    const labelled = located && !!named && underLabel(block);
    return {
      role: named?.role ?? null, index: named?.index ?? null, unlabelled: !named && !p.label, parts, agreed, located, labelled, whole,
      source: source(block, named ? found!.text : p.label), order: (block[0]?.page ?? 1) * 10 + (block[0]?.box[1] ?? 0),
    };
  });

  // ─── Table rows ─────────────────────────────────────────
  // The reader points at the column headers. Every row is then read here, off the
  // page: a line belongs to the column whose header it sits under and to the row
  // it shares a baseline with. No row can be skipped, repeated or shifted.

  /** `label` is the whole header cell as printed, units included ("Gross Weight (KG)"). `box` spans its wrapped lines. */
  const headers = new Map<ColumnField, { label: string; line: Placed; box: Box }>();
  /**
   * A header cell may wrap ("Country of" over "Origin"), and the reader may
   * cite either line. The cell is the cited line plus the lines stacked
   * directly above and below it in the same column.
   */
  const headerCell = (cited: Placed): Placed[] => {
    const column = [...lines.values()]
      // A right-aligned header wraps with its right edges in line, a left-aligned one with its left edges.
      .filter((l) => l.page === cited.page && (Math.abs(l.box[0] - cited.box[0]) <= 0.01 || Math.abs(l.box[2] - cited.box[2]) <= 0.01))
      .sort((a, b) => a.box[1] - b.box[1]);
    const at = column.findIndex((l) => l.id === cited.id);
    const touching = (a: Placed, b: Placed) => b.box[1] - a.box[3] <= height(a.box) * 0.8;
    let first = at;
    let last = at;
    while (first > 0 && at - first < 2 && touching(column[first - 1], column[first])) first -= 1;
    while (last < column.length - 1 && last - at < 2 && touching(column[last], column[last + 1])) last += 1;
    return column.slice(first, last + 1);
  };
  for (const c of read.columns) {
    const cited = lines.get(c.line);
    if (!cited || headers.has(c.field)) continue;
    const stack = headerCell(cited);
    // The reader may give one line of a wrapped header as the label ("GROSS" of "GROSS" over "WEIGHT (KG)"). The
    // label is then the run of the printed cell that holds the cited line and is a header for this kind of column.
    let label: string | null = isColumnLabel(c.field, c.label) ? c.label : null;
    const at0 = stack.indexOf(cited);
    for (let i = 0; i <= at0 && !label; i += 1) {
      for (let j = stack.length; j > at0 && !label; j -= 1) {
        const printed = stack.slice(i, j).map((l) => l.text).join(' ');
        if (isColumnLabel(c.field, printed)) label = printed;
      }
    }
    if (!label) continue;
    // Headers are compared without their units and brackets: "Gross Weight" is "GROSS WEIGHT (KG)".
    const key = (t: string) => foldLabel(t).replace(/\b(kg|kgs|lb|lbs|usd)\b/g, ' ').replace(/\s+/g, ' ').trim();
    const wanted = key(label);
    // The label must be the header cell itself (or a run of its wrapped lines), not a word inside some longer line.
    let run: Placed[] | null = key(cited.text) === wanted ? [cited] : null;
    for (let i = 0; i < stack.length && !run; i += 1) {
      for (let j = i + 1; j <= stack.length && !run; j += 1) {
        if (key(stack.slice(i, j).map((l) => l.text).join(' ')) === wanted) run = stack.slice(i, j);
      }
    }
    if (run) {
      // Units printed in the header cell ride along ("Gross Weight" over "(KG)"); other words do not.
      const last = stack.indexOf(run[run.length - 1]);
      const withUnits = [...run, ...stack.slice(last + 1, last + 2)].map((l) => l.text).join(' ');
      const cellLines = isColumnLabel(c.field, withUnits) ? [...run, ...stack.slice(last + 1, last + 2)] : run;
      headers.set(c.field, {
        label: cellLines.map((l) => l.text).join(' '),
        line: cellLines[cellLines.length - 1],
        box: [Math.min(...cellLines.map((l) => l.box[0])), cellLines[0].box[1], Math.max(...cellLines.map((l) => l.box[2])), cellLines[cellLines.length - 1].box[3]],
      });
      continue;
    }
    // Tightly set headers can come through as one line ("NO. DESCRIPTION OF GOODS"). The header is then
    // the part of that line the label occupies, so a cell under "NO." is not taken for a description.
    const at = cited.text.toLowerCase().indexOf(label.toLowerCase());
    if (at >= 0 && fold(cited.text).split(' ').length <= 6 && !/\d/.test(cited.text)) {
      const width = cited.box[2] - cited.box[0];
      const left = cited.box[0] + (at / cited.text.length) * width;
      const right = cited.box[0] + ((at + label.length) / cited.text.length) * width;
      headers.set(c.field, { label, line: cited, box: [left, cited.box[1], right, cited.box[3]] });
    }
  }

  // "QTY UOM" is one header over one column of "169 CTNS" cells. Read as two headers side by side, a cell
  // falls under one half or the other by its width, and a row whose cell falls under the unit is lost.
  const quantityHeader = headers.get('quantity');
  if (quantityHeader && headers.get('unit')?.line.id === quantityHeader.line.id) {
    headers.set('quantity', { label: quantityHeader.line.text, line: quantityHeader.line, box: quantityHeader.line.box });
    headers.delete('unit');
  }

  const rows: VerifiedRow[] = [];
  if (headers.size > 0) {
    const all = [...headers.values()];
    const first = all.reduce((a, b) => (a.line.page * 10 + a.box[1] <= b.line.page * 10 + b.box[1] ? a : b));
    const headerIds = new Set(all.map((h) => h.line.id));
    /** The column a line sits under: the header it overlaps most, or whose left or right edge it shares. */
    const columnOf = (l: Placed): ColumnField | null => {
      let best: ColumnField | null = null;
      let bestScore = 0;
      for (const [field, h] of headers) {
        // Text that starts well to the left of a header and does not end with it runs across the page: a remark, not a cell.
        if (l.box[0] < h.box[0] - 0.1 && Math.abs(l.box[2] - h.box[2]) > 0.015) continue;
        const shared = overlap(l.box, h.box);
        const edge = Math.min(Math.abs(l.box[0] - h.box[0]), Math.abs(l.box[2] - h.box[2]));
        const score = shared > 0 ? 1 + shared : edge <= 0.015 ? 1 - edge : 0;
        if (score > bestScore) { best = field; bestScore = score; }
      }
      return best;
    };
    // Everything after the header row, on its page and the pages after it. A header repeated on a later page is not a row.
    const body = [...lines.values()]
      .filter((l) => (l.page > first.line.page || (l.page === first.line.page && l.box[1] > first.box[3])) && !headerIds.has(l.id))
      .filter((l) => !all.some((h) => squash(l.text) === squash(h.line.text) && Math.abs(l.box[0] - h.line.box[0]) <= 0.02))
      .map((l) => ({ line: l, column: columnOf(l) }))
      .filter((x): x is { line: Placed; column: ColumnField } => x.column !== null);
    const inColumn = (field: ColumnField) => body.filter((x) => x.column === field).map((x) => x.line);

    // One column anchors the rows: a cell in it means a row. HS codes first, then quantities, then descriptions.
    const looksLikeHs = (t: string) => /^\d[\d.\s]{5,13}$/.test(t.trim());
    const looksLikeNumber = (t: string) => /^[\d.,]+(\s+[A-Za-z]+)?$/.test(t.trim());
    const anchors: Placed[] = headers.has('hs_code') && inColumn('hs_code').some((l) => looksLikeHs(l.text)) ? inColumn('hs_code').filter((l) => looksLikeHs(l.text))
      : headers.has('quantity') && inColumn('quantity').some((l) => looksLikeNumber(l.text)) ? inColumn('quantity').filter((l) => looksLikeNumber(l.text))
      : inColumn('description').filter((l) => fold(l.text) !== 'total' && !/^total\b/i.test(l.text));
    anchors.sort((a, b) => a.page - b.page || a.box[1] - b.box[1]);
    if (anchors.length > 0 && anchors.every((l) => columnOf(l) === 'description')) {
      // Anchored on descriptions, a wrapped second line must not start a row of its own.
      for (let i = anchors.length - 1; i > 0; i -= 1) {
        const above = anchors[i - 1];
        if (above.page === anchors[i].page && anchors[i].box[1] - above.box[3] <= height(above.box) * 0.35) anchors.splice(i, 1);
      }
    }

    const onRow = (anchor: Placed, l: Placed) => l.page === anchor.page && Math.abs(l.box[1] - anchor.box[1]) <= Math.max(height(l.box), height(anchor.box)) * 0.6;
    const starts = anchors.map((anchor) => {
      const cells = new Map<ColumnField, Placed>();
      for (const [field] of headers) {
        const candidates = inColumn(field).filter((l) => onRow(anchor, l));
        if (candidates.length > 0) cells.set(field, candidates.reduce((a, b) => (Math.abs(a.box[1] - anchor.box[1]) <= Math.abs(b.box[1] - anchor.box[1]) ? a : b)));
      }
      return cells;
    });
    const claimed = new Set(starts.flatMap((cells) => [...cells.values()].map((l) => l.id)));
    // A totals row sits right under the last row and is no part of it.
    const totals = [...lines.values()].filter((l) => /^(sub|grand )?total\b/i.test(l.text.trim()));
    for (const x of body) if (totals.some((t) => onRow(t, x.line))) claimed.add(x.line.id);
    /**
     * A cell's text may wrap ("Republic of" over "Korea"). The cell is its first
     * line plus the lines of the same column sitting tight beneath it that start
     * no row of their own.
     */
    const withWrapped = (firstLine: Placed, field: ColumnField): Placed[] => {
      const out = [firstLine];
      const column = inColumn(field);
      for (;;) {
        const last = out[out.length - 1];
        const below = column.find((l) => !claimed.has(l.id) && !out.includes(l) && l.page === last.page &&
          l.box[1] >= last.box[3] - height(last.box) * 0.3 && l.box[1] - last.box[3] <= height(last.box) * 0.35);
        if (!below || out.length >= 8) return out;
        out.push(below);
      }
    };
    for (const cells of starts) {
      const row: VerifiedRow = {};
      for (const [cellField, columnField] of Object.entries(CELL_COLUMNS) as Array<[CellField, ColumnField]>) {
        const firstLine = cells.get(columnField);
        if (!firstLine) continue;
        const placed = withWrapped(firstLine, columnField);
        const header = headers.get(columnField)!.label;
        row[cellField] = { text: placed.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim(), located: true, labelled: true, header, source: source(placed, header) };
      }
      // A bill of lading prints "HS CODE: ..." inside the description: the label is in the cell itself.
      const inline = row.description && INLINE_HS.exec(row.description.text);
      if (inline && !row.hsCode) row.hsCode = { text: inline[1].trim(), located: true, labelled: true, header: 'HS Code', source: row.description!.source };
      rows.push(row);
    }
  }

  // ─── Containers ─────────────────────────────────────────
  // A list of numbers that wraps ("FCIU8951080, HLXU8142209," / "MSCU2731443"): the line below a trailing
  // comma continues the list, whether the reader cited one line, gave one number, or gave them all as one value.
  const listLines = (start: Placed): Placed[] => {
    const out = [start];
    while (/,\s*$/.test(out[out.length - 1].text)) {
      const above = out[out.length - 1];
      const below = [...lines.values()]
        .filter((l) => l.page === above.page && l.box[1] > above.box[1] && l.box[1] - above.box[3] < 2 * (above.box[3] - above.box[1]) && overlap(l.box, above.box) > 0)
        .sort((x, y) => x.box[1] - y.box[1])[0];
      if (!below) break;
      out.push(below);
    }
    return out;
  };
  const tight = (text: string) => squash(text).replace(/[\s-]/g, '');
  const containers: Checked[] = read.containers.map((c) => {
    const line = lines.get(c.line);
    const printed = line ? listLines(line) : [];
    const text = printed.map((l) => l.text).join(' ');
    const located = !!line && tight(text).includes(tight(c.value));
    // The label is whatever the page prints above the number, whether or not the reader cited it.
    const found = labelFor(c.label, c.labelLine, line);
    const known = !!found && isColumnLabel('container_number', found.text);
    const attached = !!line && !!found && (
      found.line.id === line.id ||
      nearestLabel(line)?.id === found.line.id ||
      (line.page > found.line.page && sameColumn(line.box, found.line.box))
    );
    // Across a wrapped list every number printed is taken (each still has to pass its check digit).
    return { text: located && printed.length > 1 ? text : c.value, located, labelled: located && known && attached, source: source(printed, found?.text ?? c.label) };
  });

  const title = scalars.find((s) => s.field === 'document_title' && s.located)?.text ?? null;
  return {
    id: doc.id, type: read.documentType, title, scalars, parties, rows, containers,
    addressedToSoftware: read.anomalyLines.some((id) => lines.has(id)),
  };
}

export { foldLabel };
