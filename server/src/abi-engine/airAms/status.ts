/**
 * What a CBP Air AMS message means for one house air waybill.
 *
 * CAMIR-Air has no positive acknowledgement: a message that passes
 * validation gets no reply at all; one that fails gets a FER (Message Types,
 * FER). So:
 *   - FER whose first error is 000: nothing was accepted (Appendix A, 000)
 *   - FER whose first error is 999: the FSQ was rejected; the bill is unchanged
 *   - any other FER: accepted, with warnings (e.g. 134 description truncated)
 *   - FSN / FSI: a CBP disposition on a bill that is on file
 *   - FSC: the answer to our FSQ, or the unsolicited FSC/10 sent when the
 *     carrier's master links our house (CCL Note 1, FSC code 10)
 *
 * The bill's state is kept in two parts: `status`, what the filer sees, and
 * `aceRecord`, whether ACE holds a record for it (decides FRI versus FRC).
 */
import type { CamirMessage, CamirError, CamirStatusNotification } from './parser.js';
import { DISPOSITION_CODES, FSC_CODES, type DispositionKind } from './codes.js';

export type HouseStatus =
  | 'DRAFT'
  | 'SENDING'
  | 'SENT'
  | 'WARNINGS'
  | 'ON_FILE'
  | 'REJECTED'
  | 'CANCEL_SENT'
  | 'CANCELLED';

export type HouseAction = 'FRI' | 'FRC' | 'FRX' | 'FSQ';

export interface HouseState {
  status: HouseStatus;
  aceRecord: boolean;
  /** The last report or cancel we sent (FSQ never changes the bill). */
  lastAction: Exclude<HouseAction, 'FSQ'> | null;
}

export type AirEffect =
  | { kind: 'rejected'; errors: CamirError[] }
  | { kind: 'warnings'; errors: CamirError[] }
  | { kind: 'query_rejected'; errors: CamirError[] }
  | { kind: 'disposition'; source: 'FSN' | 'FSI'; csn: CamirStatusNotification; dispositionKind: DispositionKind; text: string }
  | { kind: 'condition'; code: string; text: string[]; description: string; onFile: boolean }
  | { kind: 'ignored'; reason: string };

/** What one parsed inbound message says, before it is applied to a bill. */
export function classifyAirMessage(msg: CamirMessage): AirEffect {
  if (msg.smi === 'FER') {
    const first = msg.errors[0]?.code;
    if (first === '000') return { kind: 'rejected', errors: msg.errors.slice(1) };
    if (first === '999') return { kind: 'query_rejected', errors: msg.errors.slice(1) };
    return { kind: 'warnings', errors: msg.errors };
  }
  if ((msg.smi === 'FSN' || msg.smi === 'FSI') && msg.csn) {
    const code = DISPOSITION_CODES[msg.csn.action];
    return {
      kind: 'disposition',
      source: msg.smi,
      csn: msg.csn,
      dispositionKind: code?.kind ?? 'info',
      text: code?.text ?? `CBP status ${msg.csn.action}`,
    };
  }
  if (msg.smi === 'FSC' && msg.fsc) {
    return {
      kind: 'condition',
      code: msg.fsc,
      text: msg.text,
      description: FSC_CODES[msg.fsc] ?? `Freight status condition ${msg.fsc}`,
      onFile: !['00', '01', '03'].includes(msg.fsc),
    };
  }
  return { kind: 'ignored', reason: `${msg.smi} is not a message CBP sends to a house filer` };
}

/** State right after we hand a message to the transport and it is SENT. */
export function stateOnSent(prev: HouseState, action: HouseAction): HouseState {
  switch (action) {
    case 'FRI':
      // No positive acknowledgement exists: a sent FRI is presumed on file until a FER says otherwise.
      return { status: 'SENT', aceRecord: true, lastAction: 'FRI' };
    case 'FRC':
      return { status: 'SENT', aceRecord: true, lastAction: 'FRC' };
    case 'FRX':
      return { ...prev, status: 'CANCEL_SENT', lastAction: 'FRX' };
    case 'FSQ':
      return prev;
  }
}

/** The bill's new state after CBP's message. Pure; the caller records the event either way. */
export function applyAirEffect(prev: HouseState, effect: AirEffect): HouseState {
  switch (effect.kind) {
    case 'rejected': {
      const codes = effect.errors.map((e) => e.code);
      // 040: an FRI was refused because ACE already holds the bill (amend by FRC).
      // 061: an FRC/FRX named a bill ACE does not have.
      const aceRecord = codes.includes('040') ? true : codes.includes('061') ? false : prev.lastAction === 'FRI' ? false : prev.aceRecord;
      return { ...prev, status: 'REJECTED', aceRecord };
    }
    case 'warnings':
      return prev.lastAction === 'FRX' ? prev : { ...prev, status: 'WARNINGS', aceRecord: true };
    case 'query_rejected':
    case 'ignored':
      return prev;
    case 'disposition':
      return prev.status === 'CANCEL_SENT' || prev.status === 'CANCELLED' ? prev : { ...prev, status: 'ON_FILE', aceRecord: true };
    case 'condition':
      if (effect.code === '01') return { ...prev, status: 'CANCELLED', aceRecord: false };
      if (effect.code === '00') {
        return prev.lastAction === 'FRX' ? { ...prev, status: 'CANCELLED', aceRecord: false } : { ...prev, aceRecord: false };
      }
      if (effect.code === '03') return prev;
      return prev.status === 'CANCEL_SENT' || prev.status === 'CANCELLED' ? prev : { ...prev, status: 'ON_FILE', aceRecord: true };
  }
}

/** Which messages a bill in this state may send next. */
export function allowedHouseActions(state: HouseState): HouseAction[] {
  if (state.status === 'SENDING') return [];
  const out: HouseAction[] = [];
  if (!state.aceRecord && state.status !== 'CANCEL_SENT' && state.status !== 'CANCELLED') out.push('FRI');
  if (state.aceRecord && state.status !== 'CANCEL_SENT') out.push('FRC', 'FRX');
  if (state.status !== 'DRAFT') out.push('FSQ');
  return out;
}
