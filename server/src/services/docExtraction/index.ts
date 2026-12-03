/**
 * Document extraction: the pipeline (docs/specs/document-extraction.md,
 * "How it works").
 *
 *   ingest (code) → read (model) → verify (code) → map (code) → compare (code)
 *
 * It returns proposals and nothing else. It does not write to a filing and
 * has no way to send anything to CBP.
 */
import logger from '../../config/logger.js';
import { compareDocuments } from './compare.js';
import { IngestError, ingestDocument, MAX_FILES_PER_EXTRACTION, MAX_PAGES_PER_EXTRACTION } from './ingest.js';
import { mapDocument, type MappedDocument } from './mapIsf.js';
import { configuredOcr, ocrPages, type Ocr } from './ocr.js';
import { ReadError, readDocumentFacts } from './read.js';
import type { ExtractionOutput, FieldResult, InputDocument, FilingType } from './types.js';
import type { IngestedDocument } from './ingest.js';
import { verifyDocument } from './verify.js';

export class ExtractionRefused extends Error {
  constructor(public readonly code: 'TOO_MANY_FILES' | 'TOO_MANY_PAGES', message: string) {
    super(message);
    this.name = 'ExtractionRefused';
  }
}

/**
 * Reads up to six documents and proposes ISF field values. A document that
 * cannot be read is reported in `notices` and the rest carry on; a failure of
 * the model provider is thrown, so the caller can tell "try again" from
 * "this file is no good".
 */
export interface ExtractionHooks {
  /** Called with each file once its pages exist: the caller keeps the page images for the source viewer. */
  ingested?: (doc: IngestedDocument) => Promise<void>;
  /** True when the six-digit subheading is in the current US schedule. Without it, HS codes are checked for shape only. */
  htsExists?: (hts6: string) => Promise<boolean>;
  /** OCR for pages with no text layer. Defaults to the configured service; null turns it off. */
  ocr?: Ocr | null;
}

/** G4 for HS codes: a subheading that is not in the schedule is never offered as a value. */
async function checkSchedule(fields: FieldResult[], htsExists: NonNullable<ExtractionHooks['htsExists']>): Promise<FieldResult[]> {
  const known = new Map<string, boolean>();
  const inSchedule = async (code: string) => {
    if (!known.has(code)) known.set(code, await htsExists(code));
    return known.get(code)!;
  };
  return Promise.all(fields.map(async (f): Promise<FieldResult> => {
    if (!/^commodities\[\d+\]\.htsCode$/.test(f.path) || !f.value || (f.state !== 'filled' && f.state !== 'check')) return f;
    if (await inSchedule(f.value)) return f;
    return {
      path: f.path, state: 'not_found', reason: 'RULE_FAILED', candidates: f.candidates,
      ruleMessage: `HS subheading ${f.value.slice(0, 4)}.${f.value.slice(4)} is not in the current US tariff schedule.`,
    };
  }));
}

export async function extractForIsf(
  documents: InputDocument[],
  opts: { filingType: FilingType; userId?: string; model?: string },
  hooks: ExtractionHooks = {},
): Promise<ExtractionOutput> {
  if (documents.length > MAX_FILES_PER_EXTRACTION) {
    throw new ExtractionRefused('TOO_MANY_FILES', `Up to ${MAX_FILES_PER_EXTRACTION} documents can be read at once.`);
  }
  const notices: Record<string, string[]> = {};
  const note = (id: string, code: string) => { notices[id] = [...(notices[id] ?? []), code]; };

  const ocr = hooks.ocr === undefined ? configuredOcr() : hooks.ocr;
  let ocrPagesRead = 0;
  const ingested = (await Promise.all(documents.map(async (d) => {
    try {
      let doc = await ingestDocument(d);
      // A scan or photo has no text layer: its lines come from OCR. An OCR failure is thrown, like a reader failure.
      if (ocr && doc.pages.some((p) => p.textSource === 'none')) {
        const read = await ocrPages(doc, ocr);
        doc = read.doc;
        ocrPagesRead += read.pagesRead;
        if (!doc.pages.some((p) => p.lines.length > 0)) note(d.id, 'OCR_NO_TEXT');
      }
      // G6: text in the file that does not show on the page was left out. The user is told it was there.
      if (doc.pages.some((p) => (p.hiddenLines ?? 0) > 0)) note(d.id, 'TEXT_HIDDEN');
      await hooks.ingested?.(doc);
      return doc;
    } catch (err) {
      if (!(err instanceof IngestError)) throw err;
      note(d.id, err.code);
      return null;
    }
  }))).filter((d): d is NonNullable<typeof d> => d !== null);

  const pages = ingested.reduce((n, d) => n + d.pages.length, 0);
  if (pages > MAX_PAGES_PER_EXTRACTION) {
    throw new ExtractionRefused('TOO_MANY_PAGES', `These documents have ${pages} pages together. The limit is ${MAX_PAGES_PER_EXTRACTION}.`);
  }

  let inputTokens = 0;
  let outputTokens = 0;
  const mapped = (await Promise.all(ingested.map(async (doc): Promise<MappedDocument | null> => {
    // OCR ran and found nothing: already reported, nothing to read.
    if (notices[doc.id]?.includes('OCR_NO_TEXT')) return null;
    try {
      const result = await readDocumentFacts(doc, { userId: opts.userId ?? 'system', model: opts.model });
      inputTokens += result.inputTokens;
      outputTokens += result.outputTokens;
      const verified = verifyDocument(doc, result.read);
      if (verified.addressedToSoftware) note(doc.id, 'TEXT_ADDRESSED_TO_SOFTWARE');
      if (verified.type === 'other') note(doc.id, 'NOT_A_SHIPPING_DOCUMENT');
      return mapDocument(verified, opts.filingType);
    } catch (err) {
      if (!(err instanceof ReadError)) throw err;
      note(doc.id, err.code);
      return null;
    }
  }))).filter((d): d is MappedDocument => d !== null);

  const compared = compareDocuments(mapped, opts.filingType);
  if (hooks.htsExists) compared.fields = await checkSchedule(compared.fields, hooks.htsExists);
  // Counts only: never document content.
  logger.info({
    documents: documents.length, read: mapped.length, pages, ocrPages: ocrPagesRead, inputTokens, outputTokens,
    filled: compared.fields.filter((f) => f.state === 'filled').length,
    check: compared.fields.filter((f) => f.state === 'check').length,
    conflict: compared.fields.filter((f) => f.state === 'conflict').length,
  }, '[DocExtraction] extracted');

  return {
    fields: compared.fields,
    notices,
    usage: { inputTokens, outputTokens, pages, ...(ocrPagesRead ? { ocrPages: ocrPagesRead } : {}) },
    documents: ingested.map((d) => ({ id: d.id, kind: mapped.find((m) => m.id === d.id)?.kind ?? 'not_read', pages: d.pages.length })),
    missing: compared.missing,
    crossChecks: compared.crossChecks,
  };
}
