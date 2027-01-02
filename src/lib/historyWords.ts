/** A line of a filing's history in words: who, what else there is to say, and each change. */
import { INBOND_EVENT_ACTION_MAP } from '@/data/inbondEnums';
import type { HistoryLine } from '@/types/history';
import { auditWords } from './auditWords';
import { formatDay } from './calendarDay';
import { isfFieldLabel } from './isfAmendment';

const FIELDS: Record<string, string> = { client_id: 'Client', filing_type: 'Filing type', isf_filer_mode: 'ISF filer', entry_type: 'Entry type', mawb_prefix: 'Master air waybill prefix', mawb_serial: 'Master air waybill number', hawb_number: 'House air waybill', place_of_delivery: 'Place of delivery', scope: 'What needs approval', emergencySend: 'Sending without approval in an emergency', licenceNumber: 'Licence number', stops: 'Warnings that stop a send', numbers: 'Importer numbers', inbondApprovedAt: 'In-bond approval by CBP' };
const VERDICTS: Record<string, string> = { ACCEPTED: 'Accepted', REJECTED: 'Rejected', WARNINGS: 'Accepted with warnings', CONDITIONAL: 'Not final yet' };
const LET_GO: Record<string, string> = { APPROVAL: 'With approval.', OWN_SEND: 'Approved by the sender, who may approve.', EMERGENCY: 'Without approval, as an emergency.' };
const ABBREVIATIONS = /\b(isf|hts|scac|bol|mid|ior|cbp|fda|uom|us|id|pga|usd|spi|cvd|ein|duns|fei)\b/gi;

/** "carrierVesselName" and "carrier_vessel_name" are "carrier vessel name". */
const spaced = (key: string) => key.replace(/_/g, ' ').replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').toLowerCase().replace(ABBREVIATIONS, (w) => w.toUpperCase());
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const camel = (key: string) => key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** "payload.manifest.1.carrier.vesselName" is "Manifest 1, carrier, vessel name". */
export function fieldWords(path: string): string {
  if (FIELDS[path]) return FIELDS[path];
  const words: string[] = [];
  for (const key of path.replace(/^(payload|isf5_data)\./, '').split('.')) {
    if (/^\d+$/.test(key) && words.length > 0) words[words.length - 1] += ` ${key}`;
    else words.push((words.length === 0 && isfFieldLabel(camel(key))) || spaced(key));
  }
  return capital(words.join(', '));
}

/** An address reads as one. The database gives keys back in an order of its own. */
const ADDRESS = ['name', 'address1', 'address2', 'city', 'state', 'zip', 'country'];

/** Codes that say nothing on their own. */
const CODES: Record<string, Record<string, string>> = {
  scope: { OFF: 'nothing', ENTRIES: 'entries, releases and in-bonds', ALL: 'everything' },
  stops: { CLIENT: 'the client is not on file', POWER: 'no valid power of attorney', BOND: 'no active continuous bond' },
};

export function valueWords(v: unknown, field = ''): string {
  if (v === null || v === undefined || v === '') return 'empty';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (Array.isArray(v)) return v.map((x) => valueWords(x, field)).join('; ') || 'empty';
  if (typeof v === 'object') {
    const given = Object.entries(v).filter(([, x]) => x !== null && x !== undefined && x !== '');
    if (given.length > 0 && given.every(([k]) => ADDRESS.includes(k))) return given.sort(([a], [b]) => ADDRESS.indexOf(a) - ADDRESS.indexOf(b)).map(([, x]) => String(x)).join(', ');
    return given.map(([k, x]) => `${spaced(k)} ${valueWords(x)}`).join(', ') || 'empty';
  }
  // Midnight in UTC is a day without a time.
  if (typeof v === 'string' && /^\d{4}-\d\d-\d\d(T00:00(:00(\.0+)?)?(Z|\+00(:00)?)?)?$/.test(v)) return formatDay(v);
  return CODES[field]?.[String(v)] ?? String(v);
}

export function whoDid({ by, via, apiKey, action }: Pick<HistoryLine, 'by' | 'via' | 'apiKey' | 'action'>): string {
  if (via === 'STAFF') return 'MyCargoLens';
  if (action === 'cbp.answered') return 'CBP';
  if (via === 'API') return `API key ${apiKey ?? 'that is gone'}${by ? `, made by ${by}` : ''}`;
  return by ?? (via === 'SYSTEM' ? 'The app' : 'Someone whose account is gone');
}

const SENT: Record<string, string> = { SF: 'the ISF', AE: 'the entry', SE: 'the cargo release', QP: 'the in-bond', WP: 'the in-bond event', FRI: 'the air waybill', FRC: 'the air waybill', FRX: 'the air waybill', FSQ: 'our question about the air waybill', DIS: 'the document' };
const DECIDED: Record<string, [string, string]> = { ACCEPTED: ['CBP accepted', ''], REJECTED: ['CBP rejected', ''], WARNINGS: ['CBP accepted', ', with warnings'], CONDITIONAL: ['CBP answered about', ', but not finally'], QUERY_REJECTED: ['CBP rejected', ''],
  // Of a document: received is no approval, and refused came before anybody looked at it.
  RECEIVED: ['CBP received', ''], REFUSED: ['CBP refused', ''], UNDER_REVIEW: ['CBP is reviewing', ''], UNCLEAR: ['CBP answered about', ', but not clearly'] };

/** What happened. An answer says to what: an accepted cancellation is not an accepted entry. */
export function whatWords({ action, facts: { answer, answerTo, verdict = '' } }: Pick<HistoryLine, 'action' | 'facts'>): string {
  if (action !== 'cbp.answered') return auditWords(action);
  const decided = DECIDED[verdict];
  if (!decided) return 'Notice from CBP';
  // The answer about the release that was asked for with the entry.
  const what = answer === 'SX' ? SENT.SE : SENT[answerTo?.application ?? ''];
  if (!what) return auditWords(action);
  const change = answer === 'SX' || answer === 'DIS' ? '' : /^(D|FRX)$/.test(answerTo!.action) ? 'the cancellation of ' : /^(R|FRC)$/.test(answerTo!.action) ? 'the change to ' : '';
  return `${decided[0]} ${change}${what}${decided[1]}`;
}

const ASKED: Record<string, string> = { SEND: 'To send it to CBP.', CORRECT: 'To send a change to CBP.', CANCEL: 'To cancel it at CBP.', RELEASE: 'To ask CBP for the cargo release.', EVENT: 'To report an event to CBP.', DOCUMENT: 'To send a document to CBP.' };

/** What there is to say beside the changes. */
export function factWords({ facts: f }: Pick<HistoryLine, 'facts'>): string[] {
  const event = f.event && INBOND_EVENT_ACTION_MAP[f.event as keyof typeof INBOND_EVENT_ACTION_MAP];
  return [
    // Older answers do not say what they are about.
    f.verdict && !f.answerTo && f.answer !== 'SX' && VERDICTS[f.verdict] && `${VERDICTS[f.verdict]}.`,
    f.asked && ASKED[f.asked],
    f.says?.join('; '),
    event && `${event.label}.`,
    f.names?.join(', '),
    f.sentAs && LET_GO[f.sentAs],
    f.withWarnings && `Sent with ${f.withWarnings} ${f.withWarnings === 1 ? 'warning' : 'warnings'} on it.`,
    f.note && `“${f.note}”`,
  ].filter((s): s is string => !!s);
}

const ABOUT = { filing: ['ISF', '/shipments/'], abi_document: ['Entry', '/abi-documents/'], inbond_filing: ['In-bond', '/inbond/'], air_house_waybill: ['Air waybill', null], client: ['Client', '/clients/'] } as const;
export function aboutWords(about: NonNullable<HistoryLine['about']>): { text: string; to: string | null } {
  const [what, path] = ABOUT[about.kind];
  return { text: `${what} ${about.label ?? 'without a number yet'}`, to: path && path + about.id };
}

/** Older rows can name the field and nothing else. */
export const valuesMissing = (c: HistoryLine['changes'][number]) => c.from === undefined && c.to === undefined;

const HOW: Record<string, string> = { APP: 'App', API: 'API key', STAFF: 'MyCargoLens', SYSTEM: 'Automatic' };
/** A spreadsheet runs a cell that starts like a formula; the apostrophe makes it text. */
const cell = (s: string) => `"${(/^\s*[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
export function historyCsv(lines: HistoryLine[]): string {
  const rows = lines.map((l) => [
    l.at, whoDid(l), l.via ? HOW[l.via] : '', whatWords(l), l.about ? aboutWords(l.about).text : '',
    [...l.changes.map((c) => (valuesMissing(c) ? `${fieldWords(c.field)} changed` : `${fieldWords(c.field)}: ${c.from === undefined ? '' : `was ${valueWords(c.from, c.field)}, `}now ${valueWords(c.to, c.field)}`)), ...(l.more > 0 ? [`and ${l.more} more changes`] : [])].join('\n'),
    factWords(l).join(' '),
  ]);
  // The mark makes Excel read the accents.
  return '\uFEFF' + [['Time (UTC)', 'Who', 'Through', 'What', 'About', 'Changes', 'Details'], ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}
