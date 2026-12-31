/**
 * Until when a broker must keep the papers of a filing: five years from the
 * date of entry (19 CFR 111.23(b), 163.4). It is information: nothing is ever
 * erased here. "At least", because some papers must be kept for longer.
 */
import type { Prisma } from '@prisma/client';
import { asDay, today } from '../clients/powerDates.js';
import type { FilingKind } from '../deleteDraft.js';

export function fiveYearsOn(d: Date) {
  const then = new Date(d);
  // February 29 becomes March 1: never a day short.
  then.setUTCFullYear(d.getUTCFullYear() + 5);
  return then;
}

/** What the five years are counted from. */
export type KeepUntil = { on: string; from: 'entry' | 'arrival' | 'sent' };

/** YYYYMMDD as typed. Null for what is no date. */
function typed(day: string | null | undefined): Date | null {
  const iso = day?.replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');
  const d = iso ? new Date(`${iso}T00:00:00Z`) : null;
  return d && !Number.isNaN(d.getTime()) && asDay(d) === iso ? d : null;
}
type Maybe = Date | null | undefined;
const latest = (days: Maybe[]) => days.reduce<Date | null>((a, d) => (d && (!a || d > a) ? d : a), null);
/** The day it was in Washington. */
const dayOf = (at: Maybe) => (at ? today(at) : null);

const ENTRY_DATES = { entryDate: true, importDate: true, arrivalDate: true, cargoRelease: { select: { releaseDate: true } } } as const;
interface EntryDates { entryDate: string | null; importDate: string | null; arrivalDate: string | null; cargoRelease: { releaseDate: string | null } | null }
const entryDay = (e: EntryDates) => latest([typed(e.entryDate), typed(e.cargoRelease?.releaseDate)]);

async function daysOf(db: Prisma.TransactionClient, kind: FilingKind, id: string): Promise<{ entry?: Maybe; arrival?: Maybe; sent: Maybe }> {
  const where = { id };
  if (kind === 'abi_document') {
    const e = await db.abiDocument.findUniqueOrThrow({ where, select: { ...ENTRY_DATES, sentAt: true } });
    return { entry: entryDay(e), arrival: latest([typed(e.arrivalDate), typed(e.importDate)]), sent: dayOf(e.sentAt) };
  }
  if (kind === 'filing') {
    const f = await db.filing.findUniqueOrThrow({ where, select: { estimatedArrival: true, submittedAt: true, abiDocuments: { select: ENTRY_DATES } } });
    // Its papers are those of the entries made from it.
    return { entry: latest(f.abiDocuments.map(entryDay)), arrival: f.estimatedArrival, sent: dayOf(f.submittedAt) };
  }
  if (kind === 'inbond_filing') {
    const i = await db.inbondFiling.findUniqueOrThrow({ where, select: { arrivedAt: true, exportedAt: true, submittedAt: true } });
    return { arrival: dayOf(latest([i.arrivedAt, i.exportedAt])), sent: dayOf(i.submittedAt) };
  }
  return { sent: dayOf((await db.airHouseWaybill.findUniqueOrThrow({ where, select: { sentAt: true } })).sentAt) };
}

/** For a filing that was sent. */
export async function keepUntil(db: Prisma.TransactionClient, kind: FilingKind, id: string): Promise<KeepUntil | null> {
  const days = await daysOf(db, kind, id);
  // An expected arrival can be wrong or long past: never less than from the send.
  if (days.arrival && days.sent && days.arrival < days.sent) days.arrival = null;
  for (const from of ['entry', 'arrival', 'sent'] as const) {
    const day = days[from];
    if (day) return { on: asDay(fiveYearsOn(day)), from };
  }
  const release = kind === 'abi_document' ? await db.cargoRelease.findUnique({ where: { abiDocumentId: id }, select: { id: true } }) : null;
  // A send that failed leaves no date on the filing itself.
  const last = await db.cbpTransmission.findFirst({ where: { OR: [{ entityType: kind, entityId: id }, ...(release ? [{ entityType: 'cargo_release', entityId: release.id }] : [])] }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
  return last && { on: asDay(fiveYearsOn(today(last.createdAt))), from: 'sent' };
}
