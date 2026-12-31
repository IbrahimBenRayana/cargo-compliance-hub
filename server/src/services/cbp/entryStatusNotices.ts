/**
 * CBP cargo release status notices (SO) for an entry (BUG-043; spec
 * docs/specs/cbp-status-and-statements.md, Phase 1).
 *
 * CBP sends these on its own: holds, exams, documents it needs, and the
 * cancellation of an entry whose bill never matched (25 = will cancel in
 * 7 days, then 26 + 23 = cancelled). Only 23 changes the entry; SX stays the
 * only source of the release verdict. Everything else that needs the filer
 * alerts once (deduped on entry, code and CBP's date and time). The notices
 * themselves stay on the entry's CBP record (the matched inbound row).
 *
 * The people of an entry are told about its entry summary status notices (UC)
 * here too; summaryStatus.ts says about which ones, entryVerdicts what they
 * change on the entry.
 */
import { createHash } from 'node:crypto';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import { asksForDocument } from '../dis/requests.js';
import { notifyIn, notifyOrThrow, type NotifyEvent } from '../notifications.js';
import { cancelRelease } from './releaseVerdicts.js';
import { RELEASE_STATUS_GUIDANCE } from './conditions.js';
import { emitWebhook } from '../webhooks.js';
import { cbpDate, formatCbpDate, type ResponseSummary, type StatusNotice } from './responses.js';

const HOLD = new Set(['03', '04', '29', '33', '34', '90', '99']);
const DOCUMENT = new Set(['84', '85', '96']);
const REQUEST_REJECTED = new Set(['86', '87']);
const PROBLEM = new Set(['71', '74', '75', '76', '79', '80', '81', '82', '89']);

const hash = (words: string[]) => createHash('sha256').update(JSON.stringify(words)).digest('hex').slice(0, 16);

/** To where a request for a document is answered, once that is possible (docs/specs/dis.md). */
const linkTo = (docId: string, application: string, code: string) => `/abi-documents/${docId}${env.DIS_NATIVE !== 'off' && asksForDocument(application, code) ? '#documents' : ''}`;

/**
 * Tells the entry's people what CBP did to its summary (UC), once, and the
 * webhook when CBP rejected the version it holds. Throws when that cannot be
 * stored, so the message is handled again.
 */
export async function applySummaryStatusNotice(opts: {
  docId: string; messageId: string; summary: ResponseSummary; standing: { current: boolean; onFile: true | null } | null;
}): Promise<void> {
  const [n] = opts.summary.notices ?? [];
  if (!n?.title) return;
  const doc = await prisma.abiDocument.findUnique({ where: { id: opts.docId } });
  if (!doc) return;
  const text = opts.summary.conditions[0].guidance ?? n.narrative;
  const on = cbpDate(n.date);
  // CBP sends a courtesy copy of some requests. Each rejection is its own: two versions can be rejected on one day.
  const dedupeKey = `uc_${doc.id}_${n.code}_${n.date}_${hash([n.code === '4' ? opts.messageId : text])}`;
  const told = await prisma.notification.findFirst({ where: { dedupeKey }, select: { id: true } });
  await notifyOrThrow({
    kind: 'entry_cbp_notice',
    ...(n.code === 'C' && { severity: 'info' as const }), // the detention ended
    audience: { orgId: doc.orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
    title: n.title,
    message: `${text}${doc.mbolNumber ? ` Bill ${doc.mbolNumber}.` : ''}${on ? ` Dated ${formatCbpDate(on)}.` : ''}`,
    linkUrl: linkTo(doc.id, 'UC', n.code),
    metadata: { entryNumber: doc.entryNumber, entryType: doc.entryType, mbolNumber: doc.mbolNumber, cbpCode: n.code, cbpNarrative: n.narrative },
    abiDocumentId: doc.id,
    dedupeKey,
  });
  if (n.code === '4' && !told && opts.standing?.current) {
    emitWebhook(doc.orgId, 'entry.rejected', { abiDocumentId: doc.id, entryNumber: doc.entryNumber, entryType: doc.entryType, mbolNumber: doc.mbolNumber, onFile: opts.standing.onFile });
  }
}

/** `number`: the entry number it is about. After a rejection the entry can have another one, and then CBP cancelling the old one is not about the entry. */
export async function applyEntryStatusNotice(opts: { docId: string; summary: ResponseSummary; number: string | null }): Promise<void> {
  const notices = opts.summary.notices ?? [];
  if (notices.length === 0) return;
  const doc = await prisma.abiDocument.findUnique({ where: { id: opts.docId } });
  if (!doc) return;

  const bare = (number?: string | null) => number?.replace(/-/g, '').toUpperCase();
  const other = opts.number && doc.entryNumber && bare(doc.entryNumber) !== opts.number ? opts.number : null;
  // An entry on file keeps the number CBP accepted, whatever was typed into it since for a replacement.
  const held = bare((doc.acceptedVersion as { payload?: { entryNumber?: string } } | null)?.payload?.entryNumber);
  const former = doc.cbpState === 'ON_FILE' && (!held || held === other) ? null : other;
  const ref = other || doc.entryNumber || doc.mbolNumber || doc.id.slice(0, 8);
  const bill = doc.mbolNumber ? ` (bill ${doc.mbolNumber})` : '';
  let cancelled = doc.cargoReleaseStatus === 'CANCELLED';

  /** CBP can send the same code twice in a minute, about different things. Only what people get to read counts. */
  const wording = (n: StatusNotice) => hash([DOCUMENT.has(n.code) ? n.documentType ?? '' : '', n.code === '25' ? '' : n.narrative, REQUEST_REJECTED.has(n.code) ? opts.summary.reason ?? '' : '']);
  // A notice that cannot be stored throws: the message is then handled again, and each notice is stored once.
  const notice = (n: StatusNotice, title: string, message: string): NotifyEvent => ({
    kind: 'entry_cbp_notice',
    audience: { orgId: doc.orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
    title,
    message,
    linkUrl: linkTo(doc.id, 'SO', n.code),
    metadata: { entryNumber: ref, entryType: doc.entryType, mbolNumber: doc.mbolNumber, cbpCode: n.code, cbpNarrative: n.narrative },
    abiDocumentId: doc.id,
    dedupeKey: `so_${doc.id}_${n.code}_${n.date}${n.time}_${wording(n)}`,
  });
  const alert = (n: StatusNotice, title: string, message: string) => notifyOrThrow(notice(n, title, message));

  for (const n of notices) {
    if (n.code === '23') {
      if (cancelled) continue;
      if (former) {
        await alert(n, 'CBP cancelled an entry number you no longer use', `CBP cancelled entry number ${former}, which this entry had before. The entry has another number now and is not affected.`);
        return;
      }
      cancelled = true;
      const why = notices.filter((x) => x.code === '26' || x.code === '28').map((x) => x.narrative.toLowerCase());
      // Together: a cancelled entry is not announced again, so its notice must not get lost.
      const lastError = `Cancelled by CBP: ${n.narrative}${why.length ? ` (${why.join('; ')})` : ''}`;
      const publish = await prisma.$transaction(async (tx) => {
        await tx.abiDocument.update({
          where: { id: doc.id },
          data: {
            cargoReleaseStatus: 'CANCELLED',
            status: 'CANCELLED',
            pendingAction: null,
            lastError,
          },
        });
        await cancelRelease(tx, doc.id, lastError);
        return notifyIn(tx, notice(n, `CBP cancelled entry ${ref}`,
          `CBP cancelled entry ${ref}${bill}${why.length ? ` because of ${why.join('; ')}` : ''}. It cannot be changed; file a new entry if the goods still need one.`));
      });
      publish();
    } else if (n.code === '25') {
      if (cancelled) continue;
      const warned = cbpDate(n.date);
      const on = warned ? ` on ${formatCbpDate(new Date(warned.getTime() + 7 * 86_400_000))}` : ' in 7 days';
      await alert(n, `CBP will cancel entry ${ref}`,
        `CBP will cancel entry ${ref}${on} because no carrier bill has matched it${bill}. Check the bill number with the carrier or forwarder now.`);
    } else if (HOLD.has(n.code)) {
      await alert(n, `CBP hold on entry ${ref}`, `CBP: ${n.narrative} on entry ${ref}${bill}. The cargo is not released while this stands.`);
    } else if (DOCUMENT.has(n.code)) {
      const type = n.documentType ? ` (document type ${n.documentType})` : '';
      await alert(n, `CBP needs a document for entry ${ref}`,
        `CBP: ${n.narrative}${type} on entry ${ref}${bill}. ${RELEASE_STATUS_GUIDANCE[n.code]}`);
    } else if (REQUEST_REJECTED.has(n.code)) {
      const reason = opts.summary.reason ? `: ${opts.summary.reason}` : '';
      await alert(n, `CBP rejected a request on entry ${ref}`, `CBP: ${n.narrative} on entry ${ref}${reason}.`);
    } else if (PROBLEM.has(n.code)) {
      await alert(n, `CBP flagged a problem on entry ${ref}`, `CBP: ${n.narrative} on entry ${ref}${bill}.`);
    }
    // 01, 22, 26, 28, 30, 70, 72, 73, 83, 88, 97, 98 and unknown codes: on the record only.
  }
}
