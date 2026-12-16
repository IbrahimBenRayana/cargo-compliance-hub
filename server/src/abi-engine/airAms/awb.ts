/**
 * Air waybill numbers (CAMIR-Air Line Identifiers, Feb 2026, AWB line,
 * MLI-5 to MLI-8; Appendix A error codes 023 to 025).
 *
 *   prefix   3AN: IATA numeric (NNN), ICAO 3-letter (AAA), or a legacy CBP
 *            carrier code (ANN)
 *   serial   8N: a 7-digit serial number and a mod-7 check digit
 *   house    1 to 12 letters or digits, as printed on the house document
 *
 * The check digit: Appendix A error 024 says ACE validates it only when the
 * AWB is used as an in-bond control number, and CBP's own Appendix B
 * examples carry serials that fail it (999-12345678). So a bad check digit is
 * a warning for the filer to look at, never a reason to refuse the filing.
 */

export interface AwbNumber {
  prefix: string;
  serial: string;
}

export interface AwbLine extends AwbNumber {
  /** House air waybill number. */
  hawb?: string;
  /** "-M": the consolidation (master) identifier. */
  consolidation?: boolean;
  /** FSQ/FSC form only: part arrival reference of a split shipment. */
  partRef?: string;
  /** Optional package tracking identifier (not FSQ/FSC). */
  trackingId?: string;
}

export const AWB_PREFIX = /^(\d{3}|[A-Z]{3}|[A-Z]\d{2})$/;
export const AWB_SERIAL = /^\d{8}$/;
export const HAWB_NUMBER = /^[A-Z0-9]{1,12}$/;

/** Mod-7 check digit of the first 7 digits of an AWB serial. */
export function awbCheckDigit(serial7: string): number {
  if (!/^\d{7}$/.test(serial7)) throw new Error(`AWB serial must start with 7 digits, got '${serial7}'`);
  return Number(serial7) % 7;
}

/** True when an 8-digit serial carries the mod-7 check digit of its first 7. */
export function awbCheckDigitOk(serial: string): boolean {
  return AWB_SERIAL.test(serial) && Number(serial[7]) === awbCheckDigit(serial.slice(0, 7));
}

/** IATA-issued prefixes are numeric; only those carry a mod-7 serial by convention. */
export function isIataPrefix(prefix: string): boolean {
  return /^\d{3}$/.test(prefix);
}

/**
 * Split typed input ("999 1234 5675", "999-12345675") into prefix and serial.
 * Returns null when it is not 3 + 8 characters once separators are removed.
 */
export function parseAwbNumber(input: string): AwbNumber | null {
  const flat = input.toUpperCase().replace(/[\s-]/g, '');
  if (flat.length !== 11) return null;
  const prefix = flat.slice(0, 3);
  const serial = flat.slice(3);
  if (!AWB_PREFIX.test(prefix) || !AWB_SERIAL.test(serial)) return null;
  return { prefix, serial };
}

/** The correlation key stored on transmissions: PPP-SSSSSSSS or PPP-SSSSSSSS-HAWB. */
export function awbKey(ref: { prefix: string; serial: string; hawb?: string | null }): string {
  return ref.hawb ? `${ref.prefix}-${ref.serial}-${ref.hawb}` : `${ref.prefix}-${ref.serial}`;
}

/** Normalise a house number the way it must be sent: upper case, letters and digits only. */
export function normaliseHawb(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Parse an AWB line. `form` picks the layout: 'standard' for FRI/FRC/FRX/FSN/
 * FSI/FER, 'query' for FSQ/FSC, where a trailing "-X" is a part arrival
 * reference and "-M" is a part reference too, not the consolidation flag
 * (MLI-7 Note 4).
 */
export function parseAwbLine(line: string, form: 'standard' | 'query'): AwbLine {
  const [main, ...tracking] = line.split('/');
  const parts = main.split('-');
  if (parts.length < 2) throw new Error(`not an AWB line: '${line}'`);
  const out: AwbLine = { prefix: parts[0], serial: parts[1] };
  if (form === 'standard') {
    if (parts.length >= 3) {
      if (parts[2] === 'M' && parts.length === 3) out.consolidation = true;
      else out.hawb = parts.slice(2).join('-');
    }
    const t = tracking.join('/');
    if (t) out.trackingId = t;
  } else {
    // query form: -HAWB, -part, or -HAWB-part. A single letter alone is a part reference.
    if (parts.length === 3) {
      if (/^[A-Z]$/.test(parts[2])) out.partRef = parts[2];
      else out.hawb = parts[2];
    } else if (parts.length >= 4) {
      out.hawb = parts[2];
      out.partRef = parts[3];
    }
  }
  return out;
}

/** Format an AWB line (no validation; see the builder). */
export function formatAwbLine(ref: AwbLine, form: 'standard' | 'query'): string {
  let s = `${ref.prefix}-${ref.serial}`;
  if (form === 'standard') {
    if (ref.consolidation) s += '-M';
    else if (ref.hawb) s += `-${ref.hawb}`;
    if (ref.trackingId) s += `/${ref.trackingId}`;
  } else {
    if (ref.hawb) s += `-${ref.hawb}`;
    if (ref.partRef) s += `-${ref.partRef}`;
  }
  return s;
}
