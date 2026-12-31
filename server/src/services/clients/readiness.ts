/**
 * What a client's file says against sending a filing now: the app, a bulk send
 * and the public API all ask here, just before the send. The client is found by
 * the importer number, which is what CBP gets; the one a person chose says whose
 * filing it is when the broker files under its own number. What is not on file is called that, never expired and
 * never fine. A broker that keeps no client files is asked nothing.
 *
 * Single transaction bonds are not checked: nothing says which filing one is for.
 */
import type { ClientPowerOfAttorney, Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import { seesRollout } from '../rollout.js';
import { bondStatus } from './bonds.js';
import { importerNumberOf, maskNumber, type Actor, type Answer } from './clients.js';
import { company } from './fromFilings.js';
import { lastDay, statusOf } from './powerDates.js';

export interface ClientWarning {
  code:
    | 'CLIENT_NOT_NAMED' | 'CLIENT_NOT_ON_FILE' | 'CLIENT_DIFFERS' | 'CLIENT_ARCHIVED'
    | 'POWER_NOT_ON_FILE' | 'POWER_EXPIRED' | 'POWER_REVOKED' | 'POWER_UNSURE' | 'POWER_LIMITED'
    | 'BOND_NOT_ON_FILE' | 'BOND_ENDED' | 'BOND_NOT_STARTED' | 'BOND_SURETY_DIFFERS'
    | 'IMPORTER_CHECK_DIFFERS';
  message: string;
  /** Whose file to open. */
  clientId?: string;
  /** This broker lets nobody send despite it. */
  stops?: true;
}

/** What a broker can turn from a question into a stop. Only what is plain: the rest is for a person to judge. */
export const STOPS = {
  CLIENT: ['CLIENT_NOT_ON_FILE'],
  POWER: ['POWER_NOT_ON_FILE', 'POWER_EXPIRED', 'POWER_REVOKED'],
  BOND: ['BOND_NOT_ON_FILE', 'BOND_ENDED', 'BOND_NOT_STARTED'],
} as const satisfies Record<string, ReadonlyArray<ClientWarning['code']>>;
type Stop = keyof typeof STOPS;

export interface AboutToSend {
  /** The client a person chose for it. */
  clientId?: string | null;
  importerNumber: string;
  /** Entries: the broker is the importer of record, for the client with this number. */
  forPrincipal?: { number?: string };
  /** The filing uses a continuous bond; the surety when it names one. */
  continuousBond?: { suretyCode?: string };
  /** Entries: declared to CBP as a U.S. importer of record. */
  declaredUs?: boolean;
}

/** Not a surety company (AE Table 4): there is no surety bond to look up. */
const NO_SURETY = ['998', '999'];
const say = (d: Date) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(d);

type Said = Pick<ClientWarning, 'code' | 'message'>;

function aboutPower(name: string, powers: ClientPowerOfAttorney[], legalForm: string | null): Said | null {
  const all = powers.map((p) => ({ ...p, status: statusOf(p, legalForm) }));
  const usable = all.filter((p) => p.status === 'valid' || p.status === 'ending');
  if (usable.some((p) => p.kind === 'GENERAL')) return null;
  const unsure = all.filter((p) => p.status === 'unsure');
  if (unsure.some((p) => p.kind === 'GENERAL') || (unsure.length > 0 && usable.length === 0)) {
    return { code: 'POWER_UNSURE', message: `The power of attorney from ${name} is over two years old. If the client is a partnership it has expired. Say on the client's page which kind of company it is.` };
  }
  if (usable.length > 0) return { code: 'POWER_LIMITED', message: `The power of attorney from ${name} is limited to: ${usable.map((p) => p.scope).join('; ')}. Check that it covers this filing.` };
  // The one that ended last says why there is none now.
  const [last] = all.map((p) => ({ revoked: !!p.revokedOn, on: p.revokedOn ?? lastDay(p, legalForm)!.on })).sort((a, b) => b.on.getTime() - a.on.getTime());
  if (!last) return { code: 'POWER_NOT_ON_FILE', message: `No power of attorney from ${name} is on file.` };
  return last.revoked
    ? { code: 'POWER_REVOKED', message: `The power of attorney from ${name} was revoked on ${say(last.on)}.` }
    : { code: 'POWER_EXPIRED', message: `The power of attorney from ${name} expired on ${say(last.on)}.` };
}

type Bond = Parameters<typeof bondStatus>[0] & { suretyCode: string };
function aboutBond(who: string, bonds: Bond[], suretyCode?: string): Said | null {
  const all = bonds.map((b) => ({ ...b, status: bondStatus(b) }));
  const usable = all.filter((b) => b.status === 'active' || b.status === 'ending');
  if (usable.length > 0) {
    if (!suretyCode || usable.some((b) => b.suretyCode === suretyCode)) return null;
    return { code: 'BOND_SURETY_DIFFERS', message: `This filing names surety ${suretyCode}, but the continuous bond on file for ${who} is with surety ${[...new Set(usable.map((b) => b.suretyCode))].join(' or ')}.` };
  }
  const upcoming = all.filter((b) => b.status === 'upcoming').sort((a, b) => a.effectiveOn.getTime() - b.effectiveOn.getTime())[0];
  if (upcoming) return { code: 'BOND_NOT_STARTED', message: `The continuous bond on file for ${who} only starts on ${say(upcoming.effectiveOn)}.` };
  const ended = all.sort((a, b) => b.terminatedOn!.getTime() - a.terminatedOn!.getTime())[0];
  if (ended) return { code: 'BOND_ENDED', message: `The continuous bond on file for ${who} ended on ${say(ended.terminatedOn!)}.` };
  return { code: 'BOND_NOT_ON_FILE', message: `No continuous import bond for ${who} is on file.` };
}

/** Nothing was sent: somebody has to say that they saw these. The one answer for every warning before a send. */
export const warningsRefusal = (warnings: Array<{ code: string; message: string }>) => ({
  error: 'Not sent. Check these warnings first. Send anyway only if you are sure.', code: 'CBP_WARNINGS_UNACKNOWLEDGED', warnings,
});

/** Who saw what: everything there is (the API), or the warnings with these codes (the app, which showed them). */
export type Acknowledged = boolean | string[];
export function acknowledged(value: unknown): Acknowledged | undefined {
  if (value === true) return true;
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : undefined;
}
export const allSeen = (warnings: Array<{ code: string }>, seen?: Acknowledged) => seen === true || warnings.every((w) => Array.isArray(seen) && seen.includes(w.code));

/** Nothing was sent, and saying that one saw it does not help. Null when nothing stops it. */
export function stopped(warnings: ClientWarning[]) {
  const why = warnings.filter((w) => w.stops);
  if (why.length === 0) return null;
  return { httpStatus: 422, body: { error: `Not sent. ${why.map((w) => w.message).join(' ')} Your company's rules do not allow sending until this is fixed.`, code: 'STOPPED_BY_CLIENT_FILE', warnings: why } };
}

export async function clientWarnings(sender: { orgId: string; userId: string }, filing: AboutToSend): Promise<ClientWarning[]> {
  const found = await look(sender, filing);
  if (found.length === 0) return found;
  const { sendStops } = await prisma.organization.findUniqueOrThrow({ where: { id: sender.orgId }, select: { sendStops: true } });
  const stops: string[] = sendStops.flatMap((s) => STOPS[s as Stop] ?? []);
  return found.map((w) => (stops.includes(w.code) ? { ...w, stops: true } : w));
}

async function look({ orgId, userId }: { orgId: string; userId: string }, filing: AboutToSend): Promise<ClientWarning[]> {
  if (env.CLIENT_FILES === 'off') return [];
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { isPlatformAdmin: true } });
  if (!seesRollout(env.CLIENT_FILES, !!user?.isPlatformAdmin)) return [];
  if (!(await prisma.client.findFirst({ where: { orgId }, select: { id: true } }))) return [];

  const { forPrincipal } = filing;
  const chosen = filing.clientId ? await prisma.client.findFirst({ where: { id: filing.clientId, orgId }, include: { ...FILE, numbers: { select: { number: true } } } }) : null;
  const typed = forPrincipal ? forPrincipal.number : filing.importerNumber;
  const number = typed ? importerNumberOf(typed)?.number : undefined;

  const org = await prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { iorNumber: true, einNumber: true } });
  const ours = [org.iorNumber, org.einNumber].flatMap((n) => (n && importerNumberOf(n)?.number) || []);
  const isOurs = (n: string) => ours.some((own) => company(own) === company(n));
  // The broker's file on itself names no client.
  const theirs = chosen && !chosen.numbers.some((n) => isOurs(n.number)) ? chosen : null;
  if (!typed && !theirs) {
    return [{ code: 'CLIENT_NOT_NAMED', message: 'You are the importer of record here and the entry does not name your client, so the power of attorney could not be checked.' }];
  }
  const declaredUs = !!filing.declaredUs;
  if (!typed || (number && isOurs(number))) {
    // Nobody gives themselves a power of attorney. The bond is then the broker's own, and so is a declaration not made for a principal.
    return theirs ? aboutClient(theirs, { declaredUs: declaredUs && !!forPrincipal }) : [];
  }

  const row = number && await prisma.clientImporterNumber.findUnique({
    where: { orgId_number: { orgId, number } },
    include: {
      client: { include: FILE },
      // Activity 1, importer: the one our entries and ISFs name.
      bonds: { where: { deletedAt: null, type: 'CONTINUOUS', activity: '1' } },
    },
  });
  if (!row) {
    const shown = maskNumber(number ?? typed);
    if (!chosen) return [{ code: 'CLIENT_NOT_ON_FILE', message: `None of your clients has the importer number ${shown}, so ${forPrincipal ? 'the power of attorney' : 'the power of attorney and the bond'} could not be checked.` }];
    return [
      { code: 'CLIENT_NOT_ON_FILE', message: `${chosen.name} does not have the importer number ${shown} on file${forPrincipal ? '' : ', so the bond could not be checked'}.`, clientId: chosen.id },
      ...aboutClient(chosen, { declaredUs }),
    ];
  }

  const { client, bonds } = row;
  const bond = forPrincipal ? undefined : filing.continuousBond;
  return [
    ...(chosen && chosen.id !== client.id ? [{ code: 'CLIENT_DIFFERS' as const, message: `${chosen.name} is chosen as the client, but the importer number ${maskNumber(row.number)} belongs to ${client.name}.`, clientId: client.id }] : []),
    ...aboutClient(client, {
      declaredUs,
      bond: bond && !NO_SURETY.includes(bond.suretyCode ?? '') ? aboutBond(`${client.name} (${maskNumber(row.number)})`, bonds, bond.suretyCode) : null,
    }),
  ];
}

const FILE = {
  powers: { where: { deletedAt: null } },
  checks: { where: { deletedAt: null }, orderBy: [{ checkedOn: 'desc' }, { createdAt: 'desc' }], take: 1 },
} satisfies Prisma.ClientInclude;

function aboutClient(client: Prisma.ClientGetPayload<{ include: typeof FILE }>, { bond, declaredUs }: { bond?: Said | null; declaredUs: boolean }): ClientWarning[] {
  const [check] = client.checks;
  const said: Array<Said | null | undefined> = [
    client.archivedAt ? { code: 'CLIENT_ARCHIVED', message: `${client.name} is in your archived clients.` } : null,
    aboutPower(client.name, client.powers, client.legalForm),
    bond,
    declaredUs && check?.result === 'NOT_PROVEN'
      ? { code: 'IMPORTER_CHECK_DIFFERS', message: `This entry declares a U.S. importer of record, but your check of ${client.name} on ${say(check.checkedOn)} did not prove that.` } : null,
  ];
  return said.flatMap((s) => (s ? [{ ...s, clientId: client.id }] : []));
}

export const stopsSchema = z.object({ stops: z.array(z.enum(Object.keys(STOPS) as [Stop, ...Stop[]])).transform((chosen) => [...new Set(chosen)].sort()) });

export async function getStops({ orgId }: Actor): Promise<Answer> {
  const { sendStops } = await prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { sendStops: true } });
  return { httpStatus: 200, body: { stops: sendStops } };
}

export const setStops = ({ id: userId, orgId }: Actor, stops: string[]): Promise<Answer> => prisma.$transaction(async (tx) => {
  await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
  const { sendStops: was } = await tx.organization.findUniqueOrThrow({ where: { id: orgId }, select: { sendStops: true } });
  if (was.join() !== stops.join()) {
    await tx.organization.update({ where: { id: orgId }, data: { sendStops: stops } });
    await tx.auditLog.create({ data: { orgId, userId, via: 'APP', action: 'organization.send_stops_changed', entityType: 'organization', entityId: orgId, oldValue: { stops: was }, newValue: { stops } } });
  }
  return { httpStatus: 200, body: { stops } };
});
