/**
 * The server stops a second live ISF or entry for a bill and asks for a
 * reason (409 SAME_BILL_LIVE). This asks the person and sends again with it.
 * The dialog is components/SameBillDialog, mounted once in App.
 */
export interface SameBillMatch { id: string; status: string; createdAt: string; bill: string; entryNumber?: string | null }
export interface SameBillQuestion {
  kind: 'isf' | 'entry';
  matches: SameBillMatch[];
  total: number;
  /** The reason, or null when the person decides not to send. */
  answer: (reason: string | null) => void;
}

let ask: ((question: SameBillQuestion | null) => void) | null = null;
export function onSameBillQuestion(show: typeof ask): () => void {
  ask = show;
  return () => { if (ask === show) ask = null; };
}

type ServerError = { status?: number; body?: { code?: string; matches?: SameBillMatch[]; total?: number } };

export async function withSameBillReason<T>(kind: SameBillQuestion['kind'], send: (duplicateReason?: string) => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (err) {
    const body = (err as ServerError)?.body;
    if (body?.code !== 'SAME_BILL_LIVE' || !ask) throw err;
    const show = ask;
    const reason = await new Promise<string | null>((answer) => show({ kind, matches: body.matches ?? [], total: body.total ?? 0, answer }));
    show(null);
    if (reason === null) throw err;
    return send(reason);
  }
}
