/**
 * CAMIR-Air codec: the ACE Air Import Manifest syntax and its Type-B
 * envelope. Separate from the 80-column CATAIR codec (records/codec.ts):
 * CAMIR-Air lines are variable length, slash-delimited and CRLF-terminated.
 *
 * Sources (docs/specs/air-ams-native.md):
 *   - Message Overview (Nov 2016): CRLF ends a line, "/" separates fields, and
 *     a "/" typed inside free text must be replaced by a space before sending.
 *   - Appendix D Header Data (June 2014): the Type-B envelope.
 *       to CBP:   CR LF SOH <CBP address> CR LF . <originator> SP CR LF STX <text> CR LF ETX
 *       from CBP: CR LF SOH QK SP <originator> CR LF . <CBP address> SP DDHHMMSS CR LF STX <text> CR LF ETX
 *     The CBP address differs between certification and production; it is
 *     derived from the environment, never chosen by a caller.
 *   - Appendix A, Error Codes, note 1: the IATA Cargo-IMP special characters
 *     > : # , & " = * are not used.
 */

export const CRLF = '\r\n';
export const SOH = '\x01';
export const STX = '\x02';
export const ETX = '\x03';

/** CBP's Type-B address per environment (Appendix D, outbound header notes). */
export function cbpAirAddress(environment: 'CERT' | 'PROD'): string {
  return environment === 'PROD' ? 'WASUCCR' : 'WASUSCR';
}

/** Every Standard Message Identifier in the Line Identifiers SMI table. */
export const STANDARD_MESSAGE_IDENTIFIERS = [
  'FRI', 'FRC', 'FRX', 'FXI', 'FXC', 'FXX', 'FSN', 'FSI', 'FDM', 'FER', 'FSQ', 'FSC',
] as const;
export type Smi = (typeof STANDARD_MESSAGE_IDENTIFIERS)[number];

export function isSmi(line: string): line is Smi {
  return (STANDARD_MESSAGE_IDENTIFIERS as readonly string[]).includes(line);
}

export class CamirCodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CamirCodecError';
  }
}

// ── envelope ──────────────────────────────────────────────────────────────

/** A 7-character originator code assigned by CBP (Appendix D). */
export function assertOriginator(originator: string): string {
  const o = originator.trim().toUpperCase();
  if (!/^[A-Z0-9]{7}$/.test(o)) {
    throw new CamirCodecError(`the Air AMS originator code must be 7 letters or digits, got '${originator}'`);
  }
  return o;
}

/** Wrap message lines in the trade-to-CBP Type-B header (Appendix D, D-1). */
export function wrapTypeB(opts: { cbpAddress: string; originator: string; lines: string[] }): string {
  const originator = assertOriginator(opts.originator);
  if (!/^[A-Z]{7}$/.test(opts.cbpAddress)) throw new CamirCodecError(`bad CBP address '${opts.cbpAddress}'`);
  if (opts.lines.length === 0) throw new CamirCodecError('a message needs at least its SMI line');
  for (const l of opts.lines) {
    if (['\r', '\n', SOH, STX, ETX].some((ch) => l.includes(ch))) throw new CamirCodecError(`line contains a control character: ${JSON.stringify(l)}`);
  }
  return `${CRLF}${SOH}${opts.cbpAddress}${CRLF}.${originator} ${CRLF}${STX}${opts.lines.join(CRLF)}${CRLF}${ETX}`;
}

export interface TypeBMessage {
  /** "QK" on CBP output (IATA Cargo-IMP priority, normal). */
  priority?: string;
  /** Address line: our originator on CBP output, CBP's address on our input. */
  address?: string;
  /** The sender after the period: CBP's address on its output, our originator on input. */
  sender?: string;
  /** DDHHMMSS in GMT on CBP output. */
  timestamp?: string;
  /** Message text lines, between STX and ETX. */
  lines: string[];
}

/**
 * Read one Type-B message. Tolerant on purpose: the MQ layer may convert
 * CRLF to LF, and a test harness may hand us the bare text with no header
 * at all. Missing pieces come back undefined; the text lines are always there.
 */
export function unwrapTypeB(raw: string): TypeBMessage {
  const text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const stx = text.indexOf(STX);
  const header = stx >= 0 ? text.slice(0, stx) : '';
  let body = stx >= 0 ? text.slice(stx + 1) : text;
  const etx = body.indexOf(ETX);
  if (etx >= 0) body = body.slice(0, etx);

  const out: TypeBMessage = { lines: splitLines(body) };
  if (header) {
    const parts = header.replace(SOH, '').split('\n').map((p) => p.trim()).filter(Boolean);
    for (const p of parts) {
      if (p.startsWith('.')) {
        const [sender, timestamp] = p.slice(1).trim().split(/\s+/);
        out.sender = sender || undefined;
        out.timestamp = timestamp || undefined;
      } else {
        const tokens = p.split(/\s+/);
        if (tokens.length >= 2 && /^Q[A-Z]$/.test(tokens[0])) {
          out.priority = tokens[0];
          out.address = tokens[1];
        } else {
          out.address = tokens[0];
        }
      }
    }
  }
  return out;
}

/** Text lines with trailing whitespace and blank lines dropped. */
export function splitLines(body: string): string[] {
  return body
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l !== '');
}

/**
 * One transmission can hold more than one message (Appendix B shows a run of
 * FSC answers to one FSQ/05). A line that is exactly an SMI starts a message.
 */
export function splitMessages(lines: string[]): string[][] {
  const out: string[][] = [];
  for (const line of lines) {
    if (isSmi(line) || out.length === 0) out.push([line]);
    else out[out.length - 1].push(line);
  }
  return out;
}

/** Unwrap every Type-B message in a raw MQ payload and split it into CAMIR messages. */
export function readMessages(raw: string): Array<{ envelope: Omit<TypeBMessage, 'lines'>; lines: string[] }> {
  const normalised = raw.replace(/\r\n/g, '\n');
  // Several Type-B messages may be concatenated: split before each SOH.
  const chunks = normalised.includes(SOH) ? normalised.split(SOH).filter((c) => c.trim() !== '').map((c) => SOH + c) : [normalised];
  const out: Array<{ envelope: Omit<TypeBMessage, 'lines'>; lines: string[] }> = [];
  for (const chunk of chunks) {
    const { lines, ...envelope } = unwrapTypeB(chunk);
    for (const m of splitMessages(lines)) out.push({ envelope, lines: m });
  }
  return out;
}

// ── free text ─────────────────────────────────────────────────────────────

/**
 * Make user text safe for a CAMIR-Air field: upper case, "/" to space
 * (Message Overview), "&" to "AND", and every character outside letters,
 * digits, space, period, hyphen and parentheses to a space (Appendix A
 * note 1 lists > : # , & " = * as not IATA Cargo-IMP). Spaces collapse.
 */
export function sanitizeText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9 .\-()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Letters and digits only (postal codes, HTS numbers). */
export function alphanumericOnly(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Split text into lines of at most `width` characters, breaking at spaces
 * where possible. Used for the WBL cargo description (35 + 13 x 35).
 */
export function wrapText(value: string, width: number): string[] {
  const out: string[] = [];
  let rest = value.trim();
  while (rest.length > width) {
    let cut = rest.lastIndexOf(' ', width);
    if (cut <= 0) cut = width;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// ── dates ─────────────────────────────────────────────────────────────────

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/**
 * NNAAA: two-digit day and the first three letters of the month, e.g. 10DEC
 * (Line Identifiers, WBL and ARR). Accepts a Date (UTC), an ISO date
 * (YYYY-MM-DD) or an NNAAA string, which is checked and returned as is.
 */
export function formatCamirDate(value: Date | string): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new CamirCodecError('invalid date');
    return `${String(value.getUTCDate()).padStart(2, '0')}${MONTHS[value.getUTCMonth()]}`;
  }
  const v = value.trim().toUpperCase();
  if (/^\d{2}[A-Z]{3}$/.test(v)) {
    parseCamirDate(v);
    return v;
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (iso) {
    const d = new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
    if (d.getUTCMonth() !== Number(iso[2]) - 1) throw new CamirCodecError(`invalid date '${value}'`);
    return formatCamirDate(d);
  }
  throw new CamirCodecError(`date must be NNAAA (e.g. 10DEC) or YYYY-MM-DD, got '${value}'`);
}

/** Day and month (1-12) of an NNAAA date; throws when it cannot be a date. */
export function parseCamirDate(value: string): { day: number; month: number } {
  const m = /^(\d{2})([A-Z]{3})$/.exec(value);
  const month = m ? MONTHS.indexOf(m[2]) + 1 : 0;
  const day = m ? Number(m[1]) : 0;
  const maxDay = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  if (!m || month === 0 || day < 1 || day > maxDay) throw new CamirCodecError(`'${value}' is not an NNAAA date`);
  return { day, month };
}

/**
 * Turn an NNAAA date into a full date, choosing the year that puts it
 * closest to `near` (CBP sends no year; a December query can be answered
 * with a January arrival).
 */
export function resolveCamirDate(value: string, near: Date): Date {
  const { day, month } = parseCamirDate(value);
  const year = near.getUTCFullYear();
  const candidates = [year - 1, year, year + 1].map((y) => new Date(Date.UTC(y, month - 1, day)));
  return candidates.reduce((best, c) =>
    Math.abs(c.getTime() - near.getTime()) < Math.abs(best.getTime() - near.getTime()) ? c : best,
  );
}
