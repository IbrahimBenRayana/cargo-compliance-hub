/**
 * Who files (native go-live Phase 2; audit BNA-01, FNA-04).
 *
 * OrgCbpConfig is the only source of a client's filer identity; nothing a
 * client types decides it. Rules (CBP, Michael Barela, 10/15/2026):
 *   - ISF in SIGMA mode goes out under S7P: Sigma is the ISF filer, so no
 *     client approval is needed.
 *   - ISF in CLIENT mode, and every entry, go out under the client's own
 *     filer code, and only after their CBP client rep added our queue as
 *     their service center.
 *   - In-bond also goes out under the client's own code. CBP approves it
 *     separately, so it has its own date (docs/specs/native-inbond.md).
 *   - Entry numbers must carry the client's filer code and a valid check
 *     digit; S7P or another org's code is refused.
 *   - No client row can hold S7P: /admin and the database both refuse it. The
 *     demo orgs named in CERT_DEMO_ORG_ID file under S7P, and only while this
 *     server is connected to CERT; the check at send time repeats that.
 */
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import { sigmaCodeAllowedForClients, type AbiTransportKind, type CbpEnvironment } from './environment.js';
import { computeEntryCheckDigit } from '../../abi-engine/ae/checkDigit.js';

export const SIGMA_FILER_CODE = 'S7P';
/** Our port code, which a client gives with S7P in question 7 of CBP's letter of intent. */
export const SIGMA_PORT_CODE = '1303';

export type IsfFilerMode = 'SIGMA' | 'CLIENT';

export interface OrgCbpConfigLike {
  filerCode: string | null;
  isfFilerModeDefault: string;
  serviceCenterApprovedAt: Date | null;
  /** When their rep approved us for in-bond, which is apart from entries and ISF. */
  inbondApprovedAt: Date | null;
  /** NATIVE | CC. */
  gateway?: string;
}

/** What this server is connected to; read at call time. */
export interface CbpConnection {
  transport: AbiTransportKind;
  environment: CbpEnvironment;
}
export const cbpConnection = (): CbpConnection => ({ transport: env.ABI_TRANSPORT, environment: env.CBP_ENVIRONMENT });

export type FilerRefusalCode =
  | 'CBP_SETUP_INCOMPLETE'
  | 'SERVICE_CENTER_NOT_APPROVED'
  | 'INBOND_NOT_APPROVED'
  | 'FILER_CODE_NOT_ALLOWED'
  | 'ENTRY_FILER_MISMATCH'
  | 'ENTRY_CHECK_DIGIT'
  | 'ENTRY_NUMBER_FORMAT';

export type FilerDecision =
  | { ok: true; filerCode: string; mode?: IsfFilerMode }
  | { ok: false; code: FilerRefusalCode; message: string };

const S7P_REFUSED: FilerDecision = {
  ok: false,
  code: 'FILER_CODE_NOT_ALLOWED',
  message: `Filer code ${SIGMA_FILER_CODE} belongs to MyCargoLens and can't be used for your filings. Contact MyCargoLens support to set up your own filer code.`,
};

/** The client's own filer code, whatever CBP approved it for. */
function clientCode(cfg: OrgCbpConfigLike | null, connection: CbpConnection): FilerDecision {
  if (!cfg?.filerCode) {
    return {
      ok: false,
      code: 'CBP_SETUP_INCOMPLETE',
      message: 'Your CBP filer code is not set up yet. Contact MyCargoLens support to complete your CBP setup.',
    };
  }
  // The CC gateway does not go to CERT, so S7P is refused through it too.
  if (cfg.filerCode === SIGMA_FILER_CODE && (cfg.gateway === 'CC' || !sigmaCodeAllowedForClients(connection))) return S7P_REFUSED;
  return { ok: true, filerCode: cfg.filerCode };
}

/** For entries, ISF under the client's own code, and air. */
function clientCodeReady(cfg: OrgCbpConfigLike | null, connection: CbpConnection): FilerDecision {
  const own = clientCode(cfg, connection);
  if (own.ok && !cfg?.serviceCenterApprovedAt) {
    return {
      ok: false,
      code: 'SERVICE_CENTER_NOT_APPROVED',
      message: `Your CBP client rep has not yet approved MyCargoLens as the service center for filer code ${own.filerCode}.`,
    };
  }
  return own;
}

export function resolveIsfFiler(
  cfg: OrgCbpConfigLike | null,
  filingMode: string | null | undefined,
  connection: CbpConnection = cbpConnection(),
): FilerDecision {
  const mode: IsfFilerMode = (filingMode ?? cfg?.isfFilerModeDefault ?? 'SIGMA') === 'CLIENT' ? 'CLIENT' : 'SIGMA';
  if (mode === 'SIGMA') return { ok: true, filerCode: SIGMA_FILER_CODE, mode };
  const ready = clientCodeReady(cfg, connection);
  return ready.ok ? { ...ready, mode } : ready;
}

/**
 * In-bond (QP/WP) filer: the client's own filer code, once their rep approved
 * us for in-bond. The approval for entries does not count, and is not needed.
 */
export function resolveInbondFiler(cfg: OrgCbpConfigLike | null, connection: CbpConnection = cbpConnection()): FilerDecision {
  const own = clientCode(cfg, connection);
  if (own.ok && !cfg?.inbondApprovedAt) {
    return {
      ok: false,
      code: 'INBOND_NOT_APPROVED',
      message: `Your CBP client rep has not yet approved MyCargoLens for in-bond under filer code ${own.filerCode}. The steps are in Settings, under CBP identity.`,
    };
  }
  return own;
}

/**
 * ACE Air Manifest house filer: the client broker's own ABI filer code, which
 * ACE Air knows as "BCBP" + that code (Line Identifiers, AGT Note 3), once
 * their rep approved our service center. S7P never files house bills itself:
 * only an ABI filer may (19 CFR 122.48a(c)(1)(i)).
 */
export function resolveAirAmsFiler(cfg: OrgCbpConfigLike | null, connection: CbpConnection = cbpConnection()): FilerDecision {
  if (cfg?.filerCode === SIGMA_FILER_CODE) return S7P_REFUSED;
  return clientCodeReady(cfg, connection);
}

export function checkEntryFiler(
  cfg: OrgCbpConfigLike | null,
  entryNumber: string,
  connection: CbpConnection = cbpConnection(),
): FilerDecision {
  const ready = clientCodeReady(cfg, connection);
  if (!ready.ok) return ready;
  const flat = entryNumber.replace(/-/g, '').toUpperCase();
  if (!/^[A-Z0-9]{3}\d{8}$/.test(flat)) {
    return { ok: false, code: 'ENTRY_NUMBER_FORMAT', message: `Entry number ${entryNumber} is not in CBP format (filer code, 7-digit sequence, check digit).` };
  }
  const filer = flat.slice(0, 3);
  if (filer !== ready.filerCode) {
    return {
      ok: false,
      code: 'ENTRY_FILER_MISMATCH',
      message: `Entry number ${entryNumber} uses filer code ${filer}; your entries must use your filer code ${ready.filerCode}.`,
    };
  }
  const expected = computeEntryCheckDigit(filer, flat.slice(3, 10));
  if (Number(flat[10]) !== expected) {
    return { ok: false, code: 'ENTRY_CHECK_DIGIT', message: `Entry number ${entryNumber} has an invalid check digit (expected ${expected}).` };
  }
  return { ok: true, filerCode: filer };
}

/** The org's setup, with S7P filled in for a demo org while connected to CERT. */
export function withDemoFilerCode<T extends { filerCode: string | null }>(
  orgId: string,
  cfg: T,
  connection: CbpConnection = cbpConnection(),
): T {
  const demoOrgIds = env.CERT_DEMO_ORG_ID.split(',').map((id) => id.trim()).filter(Boolean);
  const demo = demoOrgIds.includes(orgId) && sigmaCodeAllowedForClients(connection);
  return demo && !cfg.filerCode ? { ...cfg, filerCode: SIGMA_FILER_CODE } : cfg;
}

export async function loadOrgCbpConfig(
  orgId: string,
): Promise<(OrgCbpConfigLike & { gateway: string; airAmsOriginator: string | null }) | null> {
  const cfg = await prisma.orgCbpConfig.findUnique({
    where: { orgId },
    select: { filerCode: true, isfFilerModeDefault: true, serviceCenterApprovedAt: true, inbondApprovedAt: true, gateway: true, airAmsOriginator: true },
  });
  return cfg && withDemoFilerCode(orgId, cfg);
}
