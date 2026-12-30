/**
 * The server stops a second live ISF or entry for a bill and asks for a
 * reason (409 SAME_BILL_LIVE), and also before sending one again that CBP may
 * have already (409 EARLIER_SEND_UNKNOWN). This asks the person and sends again with it.
 * The dialog is components/SameBillDialog, mounted once in App.
 */
export interface SameBillMatch { id: string; status: string; createdAt: string; bill: string; entryNumber?: string | null }
export interface SameBillQuestion {
  kind: 'isf' | 'entry';
  matches: SameBillMatch[];
  total: number;
  /** An earlier send of this same one got no clear answer. */
  earlier?: boolean;
  /** Approval is being asked for: nothing is sent yet. */
  asking?: boolean;
  /** The reason, or null when the person decides not to send. */
  answer: (reason: string | null) => void;
}

let ask: ((question: SameBillQuestion | null) => void) | null = null;
export function onSameBillQuestion(show: typeof ask): () => void {
  ask = show;
  return () => { if (ask === show) ask = null; };
}

type Refused = { matches?: SameBillMatch[]; total?: number; earlier?: boolean };
let line: Promise<unknown> = Promise.resolve();
/** Several sends can be stopped at once: one question after the other. */
export function inTurn<T>(question: () => Promise<T>): Promise<T> {
  const turn = line.then(question);
  line = turn.catch(() => undefined);
  return turn;
}

/** Null when the person decides not to send. */
export function askSameBill(kind: SameBillQuestion['kind'], refused: Refused, asking = false): Promise<string | null> {
  return inTurn(async () => {
    const show = ask;
    if (!show) return null;
    const reason = await new Promise<string | null>((answer) => show({ kind, matches: refused.matches ?? [], total: refused.total ?? 0, earlier: refused.earlier, asking, answer }));
    show(null);
    return reason;
  });
}

export async function withSameBillReason<T>(kind: SameBillQuestion['kind'], send: (duplicateReason?: string) => Promise<T>, asking = false): Promise<T> {
  try {
    return await send();
  } catch (err) {
    const body = (err as { body?: Refused & { code?: string } })?.body;
    const earlier = body?.code === 'EARLIER_SEND_UNKNOWN';
    const reason = body && (earlier || body.code === 'SAME_BILL_LIVE') ? await askSameBill(kind, { ...body, earlier }, asking) : null;
    if (reason === null) throw err;
    return send(reason);
  }
}
