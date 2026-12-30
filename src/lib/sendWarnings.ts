/**
 * The server stops an ISF when the client's file says something against it
 * (409 CBP_WARNINGS_UNACKNOWLEDGED). This asks the person and sends again when
 * they say so. The dialog is components/SendWarningsDialog, mounted once in App.
 * The entry pages ask for themselves (abi-wizard/SendAnywayDialog).
 */
import { inTurn } from './sameBill';

export interface SendWarning { code: string; message: string; clientId?: string }
export interface WarningsQuestion {
  warnings: SendWarning[];
  /** Which one of several it is about. */
  about?: string;
  /** Approval is being asked for: nothing is sent yet. */
  asking?: boolean;
  answer: (sendAnyway: boolean) => void;
}

/** The warnings in a failed send, or null when it failed for another reason. */
export function warningsFrom(err: unknown): SendWarning[] | null {
  const body = (err as { body?: { code?: string; warnings?: SendWarning[] } } | null)?.body;
  return body?.code === 'CBP_WARNINGS_UNACKNOWLEDGED' && Array.isArray(body.warnings) ? body.warnings : null;
}

let ask: ((question: WarningsQuestion | null) => void) | null = null;
export function onWarningsQuestion(show: typeof ask): () => void {
  ask = show;
  return () => { if (ask === show) ask = null; };
}

export const askWarnings = (warnings: SendWarning[], about?: string, asking = false): Promise<boolean> => inTurn(async () => {
  const show = ask;
  if (!show) return false;
  const yes = await new Promise<boolean>((answer) => show({ warnings, about, asking, answer }));
  show(null);
  return yes;
});

/** A yes is only for what was shown: the server asks again when something else came up. */
export const seenCodes = (warnings: SendWarning[]) => warnings.map((w) => w.code);

/** `send` gets what the next try has to carry. */
export async function withWarningsSeen<T>(send: (seen: { acknowledgeWarnings?: string[] }) => Promise<T>, about?: string, shown?: SendWarning[], asking = false): Promise<T> {
  try {
    return await send(shown ? { acknowledgeWarnings: seenCodes(shown) } : {});
  } catch (err) {
    const warnings = warningsFrom(err);
    if (!warnings || !(await askWarnings(warnings, about, asking))) throw err;
    return withWarningsSeen(send, about, warnings, asking);
  }
}
