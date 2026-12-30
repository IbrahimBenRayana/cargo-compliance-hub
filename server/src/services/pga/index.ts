/**
 * The app's PGA engine and its entry-level glue (FDA PGA spec, task 4):
 * read each item's `pga` declarations from the entry payload, check them,
 * and turn them into the AE builder's per-line `pga` input.
 *
 * Switches: `FDA_PGA` (off | staff | all) decides who may save or send PGA
 * data; `FDA_PGA_PROD_ENABLED` keeps it away from CBP's production
 * environment until our client rep confirms FDA authorization (spec C1).
 */
import { buildPgaLine, type PgaLineInput } from '../../abi-engine/pga/builder.js';
import { RecordCodecError } from '../../abi-engine/records/codec.js';
import { wireText } from '../../abi-engine/payload/wireText.js';
import { env } from '../../config/env.js';
import { seesRollout } from '../rollout.js';
import type { AbiDocumentBody, AbiItem } from '../abi/types.js';
import { createPgaEngine } from './engine.js';
import { fdaAdapter } from './fda/adapter.js';
import type { PgaDeclaration, PgaEntryContext, PgaIssue } from './types.js';

export const pgaEngine = createPgaEngine([fdaAdapter]);

/** Items in payload order: the order of the AE lines the migrator builds. */
function itemsOf(body: Pick<AbiDocumentBody, 'manifest'> | undefined): Partial<AbiItem>[] {
  return (body?.manifest ?? []).flatMap((m) => (m?.invoices ?? []).flatMap((inv) => inv?.items ?? []));
}

/** True when any item carries a PGA declaration (drafts included). */
export function payloadHasPga(body: unknown): boolean {
  return itemsOf(body as AbiDocumentBody).some((it) => Array.isArray(it?.pga) && it.pga.length > 0);
}

/** Whether FDA_PGA lets this user save and send PGA data. */
export function pgaEnabledFor(isPlatformAdmin: boolean): boolean {
  return seesRollout(env.FDA_PGA, isPlatformAdmin);
}

/** Refusal for a save that carries PGA data while FDA_PGA is off for the user. */
export function pgaSaveRefusal(payload: unknown, isPlatformAdmin: boolean): { httpStatus: number; body: Record<string, unknown> } | undefined {
  if (!payloadHasPga(payload) || pgaEnabledFor(isPlatformAdmin)) return undefined;
  return { httpStatus: 403, body: { error: 'Agency (PGA) data on entries is not switched on for your account yet.', code: 'PGA_NOT_ENABLED' } };
}

/** MMDDCCYY from the payload's YYYYMMDD. */
function mmddccyy(date8: string | undefined): string | undefined {
  return date8 && /^\d{8}$/.test(date8) ? `${date8.slice(4, 6)}${date8.slice(6, 8)}${date8.slice(0, 4)}` : undefined;
}

/** The entry's own facts the agency adapters read instead of asking again. */
export function pgaEntryContext(body: AbiDocumentBody, opts: { flagsEnforced?: boolean; now?: Date } = {}): PgaEntryContext {
  const first = body.manifest?.[0];
  const arrival = mmddccyy(body.dates?.arrivalDate);
  return {
    entryType: body.entryType,
    modeOfTransport: body.modeOfTransport,
    carrierCode: first?.carrier?.code || undefined,
    vesselName: first?.carrier?.vesselName || undefined,
    portOfUnlading: first?.ports?.portOfUnlading || undefined,
    arrival: arrival ? { dateMMDDCCYY: arrival } : undefined,
    flagsEnforced: opts.flagsEnforced,
    now: opts.now,
  };
}

/** "(SG Table 9-7)", "(role MF, SG Table 6-11)", "(PG10)": for whoever checks the rule, not for whoever fills in the form. */
const CITATION = / ?\((?=[^()]*\b(?:SG|CFR|PG\d\d|AoC)\b)(?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g;
const plain = (message: string) => message.replace(CITATION, '');

export interface EntryPgaResult {
  /** Issues with paths rooted at the AE line, e.g. 'lines[2].pga[0].data.productCode'. */
  issues: PgaIssue[];
  /** The AE builder's `pga` input per line index; only lines with declarations. */
  lines: Map<number, PgaLineInput>;
}

/**
 * Check every item's PGA declarations; when nothing is an error, also map
 * them. Flags are not on the payload yet (task 6), so the flag table runs
 * only once they are.
 */
export function entryPga(body: AbiDocumentBody, opts: { flagsEnforced?: boolean; now?: Date } = {}): EntryPgaResult {
  const ctx = pgaEntryContext(body, opts);
  const issues: PgaIssue[] = [];
  const lines = new Map<number, PgaLineInput>();
  const items = itemsOf(body);
  items.forEach((item, i) => {
    const declarations = (item.pga ?? []) as PgaDeclaration[];
    if (declarations.length === 0) return;
    for (const issue of pgaEngine.check({ declarations }, ctx)) {
      // The app shows a full sentence without its path, so the message names the line.
      if (!issue.path.startsWith('entry.')) issues.push({ ...issue, path: `lines[${i}].${issue.path}`, message: `Line ${i + 1}: ${plain(issue.message)}` });
      else if (!issues.some((said) => said.path === issue.path && said.code === issue.code)) issues.push({ ...issue, message: plain(issue.message) });
    }
  });
  if (issues.some((i) => i.severity === 'error')) return { issues, lines };
  items.forEach((item, i) => {
    const declarations = (item.pga ?? []) as PgaDeclaration[];
    const input = pgaEngine.toLineInput({ commercialDescription: wireText(item.description).slice(0, 70), declarations }, ctx);
    if (input) lines.set(i, input);
  });
  return { issues, lines };
}

/** One thing to complete or correct, where the wizard shows it. */
export interface DraftPgaIssue {
  /** The entry line, from 0; null when it is about the entry itself. */
  line: number | null;
  /** Which of the line's declarations. */
  declaration: number | null;
  /** Inside the declaration: 'data.productCode', 'data.parties[0].party.city', 'data.parties.MF' (none yet), 'program'. */
  field: string;
  severity: PgaIssue['severity'];
  code: string;
  message: string;
}

/** Where a text the records refuse was typed. */
const TYPED_IN: [RegExp, string][] = [
  [/tradeName/, 'data.tradeName'], [/commodityCharacteristicDescription/, 'data.commonName'], [/affirmation/, 'data.affirmations'],
  [/lot/i, 'data.lotNumbers'], [/containerDimension/, 'data.containerDimensions'], [/container/, 'data.priorNotice.containers'], [/quantities/, 'data.packaging'],
  [/entities|entity|address|city|individualName|telephone|email/i, 'data.parties'],
];

/**
 * The same checks as before a send, on a draft that may be half filled in,
 * line by line: a line that is right is not held up by one that is not.
 */
export function checkDraftPga(body: AbiDocumentBody, opts: { now?: Date } = {}): DraftPgaIssue[] {
  const ctx = pgaEntryContext(body, opts);
  const found: DraftPgaIssue[] = [];
  itemsOf(body).forEach((item, line) => {
    const declarations = (item?.pga ?? []) as PgaDeclaration[];
    if (declarations.length === 0) return;
    const issues = pgaEngine.check({ declarations }, ctx);
    for (const { path, severity, code, message } of issues) {
      const [, declaration, field] = /^pga\[(\d+)\]\.?(.*)$/.exec(path) ?? [];
      const said = { severity, code, message: plain(message) };
      if (declaration !== undefined) found.push({ line, declaration: Number(declaration), field, ...said });
      else if (!found.some((f) => f.line === null && f.code === code)) found.push({ line: null, declaration: null, field: path, ...said });
    }
    if (issues.some((i) => i.severity === 'error' && !i.path.startsWith('entry.'))) return;
    // What only the records can tell: a text that does not fit, or is not in the letters CBP reads.
    declarations.forEach((d, declaration) => {
      try {
        const input = pgaEngine.toLineInput({ commercialDescription: 'GOODS', declarations: [d] }, ctx);
        if (input) buildPgaLine(input);
      } catch (err) {
        if (!(err instanceof RecordCodecError)) throw err;
        for (const i of err.issues) found.push({ line, declaration, field: TYPED_IN.find(([name]) => name.test(i.field))?.[1] ?? 'data', severity: 'error', code: 'PGA_TEXT', message: /exceeds|at most/.test(i.message) ? 'This is too long to send. Shorten it.' : i.message });
      }
    });
  });
  return found;
}

/** An agency warning in the shape of every other pre-send warning (services/clients/readiness.ts). */
export interface PgaSendWarning {
  code: string;
  message: string;
}

/**
 * The warnings to confirm before a send, one per code: "send anyway" is
 * given by code, so everything one code covers is shown under it.
 */
export function pgaSendWarnings(issues: readonly PgaIssue[]): PgaSendWarning[] {
  const byCode = new Map<string, Set<string>>();
  for (const i of issues) if (i.severity === 'warning') byCode.set(i.code, (byCode.get(i.code) ?? new Set()).add(i.message));
  return [...byCode].map(([code, messages]) => ({ code, message: [...messages].join(' ') }));
}
