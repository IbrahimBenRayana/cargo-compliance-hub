/** A line of a filing's history in words: who, what else there is to say, and each change. */
import { INBOND_EVENT_ACTION_MAP } from '@/data/inbondEnums';
import type { HistoryLine } from '@/types/history';
import { formatDay } from './calendarDay';
import { isfFieldLabel } from './isfAmendment';

const FIELDS: Record<string, string> = { client_id: 'Client', filing_type: 'Filing type', isf_filer_mode: 'ISF filer', entry_type: 'Entry type', mawb_prefix: 'Master air waybill prefix', mawb_serial: 'Master air waybill number', hawb_number: 'House air waybill', place_of_delivery: 'Place of delivery' };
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

export function valueWords(v: unknown): string {
  if (v === null || v === undefined || v === '') return 'empty';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (Array.isArray(v)) return v.map(valueWords).join('; ') || 'empty';
  if (typeof v === 'object') {
    const given = Object.entries(v).filter(([, x]) => x !== null && x !== undefined && x !== '');
    if (given.length > 0 && given.every(([k]) => ADDRESS.includes(k))) return given.sort(([a], [b]) => ADDRESS.indexOf(a) - ADDRESS.indexOf(b)).map(([, x]) => String(x)).join(', ');
    return given.map(([k, x]) => `${spaced(k)} ${valueWords(x)}`).join(', ') || 'empty';
  }
  // Midnight in UTC is a day without a time.
  if (typeof v === 'string' && /^\d{4}-\d\d-\d\d(T00:00(:00(\.0+)?)?(Z|\+00(:00)?)?)?$/.test(v)) return formatDay(v);
  return String(v);
}

export function whoDid({ by, via, apiKey, action }: Pick<HistoryLine, 'by' | 'via' | 'apiKey' | 'action'>): string {
  if (via === 'STAFF') return 'MyCargoLens';
  if (action === 'cbp.answered') return 'CBP';
  if (via === 'API') return `API key ${apiKey ?? 'that is gone'}${by ? `, made by ${by}` : ''}`;
  return by ?? (via === 'SYSTEM' ? 'The app' : 'Someone whose account is gone');
}

/** What there is to say beside the changes. */
export function factWords({ facts: f }: Pick<HistoryLine, 'facts'>): string[] {
  const event = f.event && INBOND_EVENT_ACTION_MAP[f.event as keyof typeof INBOND_EVENT_ACTION_MAP];
  return [
    f.verdict && `${VERDICTS[f.verdict] ?? capital(spaced(f.verdict))}.`,
    event && `${event.label}.`,
    f.files?.join(', '),
    f.sentAs && LET_GO[f.sentAs],
    f.withWarnings && `Sent with ${f.withWarnings} ${f.withWarnings === 1 ? 'warning' : 'warnings'} on it.`,
    f.note && `“${f.note}”`,
  ].filter((s): s is string => !!s);
}
