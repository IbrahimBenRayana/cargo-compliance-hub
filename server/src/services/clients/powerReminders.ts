/**
 * Tells a broker that a power of attorney ends: 60, 30 and 7 days before, and
 * once it has. Each organization gets one notice a day at most, however many
 * end. No reminder for one that another power of attorney outlasts.
 */
import type { ClientPowerOfAttorney } from '@prisma/client';
import { env } from '../../config/env.js';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { notifyIn, type AudienceSpec } from '../notifications.js';
import { asDay, daysBetween, lastDay, today } from './powerDates.js';

/** Days before the last day, nearest first. -1: it is over. */
const STEPS = [-1, 7, 30, 60];
/** Named in one notice. The rest wait for the next day's. */
const LISTED = 20;

type Power = ClientPowerOfAttorney & { client: { id: string; name: string; legalForm: string | null } };
interface Due { power: Power; ends: Date; days: number; step: number }

const shown = (d: Date) => d.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
const inWords = ({ power, ends, days }: Due) =>
  `${power.client.name}: ${days < 0 ? `ended ${shown(ends)}` : days === 0 ? `ends today, ${shown(ends)}` : `ends ${shown(ends)}, in ${days} ${days === 1 ? 'day' : 'days'}`}`;

/** A general one stands in for any other; a limited one only for itself. */
function outlasted(p: Power, ends: Date, all: Power[]) {
  return all.some((o) => {
    if (o.id === p.id || o.clientId !== p.clientId || o.kind !== 'GENERAL') return false;
    const last = lastDay(o, o.client.legalForm);
    return !last || last.on > ends;
  });
}

function dueFor(all: Power[], on: Date): Due[] {
  return all.flatMap((power) => {
    const ends = lastDay(power, power.client.legalForm)?.on;
    if (!ends || outlasted(power, ends, all)) return [];
    const days = daysBetween(on, ends);
    const step = STEPS.find((s) => days <= s);
    if (step === undefined) return [];
    // Over before it was added here, or long over (what replaced it was revoked, say): kept for the record, no news.
    if (step === -1 && (asDay(ends) < asDay(today(power.createdAt)) || days < -60)) return [];
    const told = power.remindedFor && asDay(power.remindedFor) === asDay(ends) && power.remindedDays !== null && power.remindedDays <= step;
    return told ? [] : [{ power, ends, days, step }];
  }).sort((a, b) => a.days - b.days);
}

/** Who there can act on it and sees client records (CLIENT_FILES). Null: nobody today, so it waits. */
async function audienceIn(orgId: string): Promise<AudienceSpec | null> {
  const people = await prisma.user.findMany({
    where: { orgId, isActive: true, role: { in: ['operator', 'admin', 'owner'] }, ...(env.CLIENT_FILES === 'staff' && { isPlatformAdmin: true }) }, select: { id: true },
  });
  return people.length > 0 ? { orgId, userIds: people.map((u) => u.id) } : null;
}

export async function remindOfPowers(now = new Date()): Promise<number> {
  if (env.CLIENT_FILES === 'off') return 0;
  const orgs = await prisma.clientPowerOfAttorney.groupBy({ by: ['orgId'], where: { deletedAt: null, revokedOn: null } });
  let sent = 0;
  for (const { orgId } of orgs) {
    try {
      const audience = await audienceIn(orgId);
      if (audience && await remindOrg(audience, today(now))) sent += 1;
    } catch (err) {
      // The next run tries again.
      logger.error({ err, orgId }, '[Clients] Power of attorney reminder failed');
    }
  }
  return sent;
}

async function remindOrg(audience: AudienceSpec, on: Date): Promise<boolean> {
  const publish = await prisma.$transaction(async (db) => {
    const all = await db.clientPowerOfAttorney.findMany({
      where: { orgId: audience.orgId, deletedAt: null, revokedOn: null, client: { archivedAt: null } },
      include: { client: { select: { id: true, name: true, legalForm: true } } },
    });
    const allDue = dueFor(all, on);
    if (allDue.length === 0) return null;
    const due = allDue.slice(0, LISTED);
    for (const { power, ends, step } of due) await db.clientPowerOfAttorney.update({ where: { id: power.id }, data: { remindedFor: ends, remindedDays: step } });
    const over = due.every((d) => d.days < 0);
    const one = due.length === 1;
    const clients = new Set(due.map((d) => d.power.clientId));
    return notifyIn(db, {
      kind: 'poa_expiring', audience,
      title: one ? `A power of attorney ${over ? 'has ended' : 'ends soon'}` : `${due.length} powers of attorney ${over ? 'have ended' : 'have ended or end soon'}`,
      message: `${due.map(inWords).join('. ')}.${allDue.length > LISTED ? ` ${allDue.length - LISTED} more follow tomorrow.` : ''}`,
      linkUrl: clients.size === 1 ? `/clients/${due[0].power.clientId}#powers` : '/clients',
    });
  });
  publish?.();
  return !!publish;
}
