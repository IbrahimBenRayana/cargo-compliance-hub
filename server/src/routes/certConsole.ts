/**
 * ABI certification ops console (workstream H) — platform-admin API for
 * running the CBP CERT test: generate scenario transmissions from the
 * Phase-3 fixture registry, track their lifecycle, and parse pasted
 * AX/UC/… responses with the matching application parser.
 *
 * Transport to CBP is Phase 4 (comms method arrives with the filer code);
 * until then "transmitted" is recorded manually after sending through the
 * agreed channel.
 */
import { Router, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../config/database.js';
import { authMiddleware, AuthRequest, requirePlatformAdmin } from '../middleware/auth.js';
import { writeAuditLog, getRequestMeta } from '../services/auditLog.js';
import { SCENARIOS, SCENARIO_INDEX, type CertParams } from '../abi-engine/scenarios/index.js';
import { RecordCodecError } from '../abi-engine/records/codec.js';
import { cbpTransport, cbpTrafficConfig } from '../services/cbp/transport.js';
import { certTrafficGate, transportErrorStatus } from '../services/cbp/certTrafficGate.js';
import { certTrafficAllowed } from '../services/cbp/environment.js';
import { responseParserFor, attachBatch } from '../services/cbp/certAttach.js';
import { cbpSenderFromEnv } from '../services/cbp/sender.js';
import { processInbound, awaitInbound } from '../services/cbp/inboundJob.js';
import { buildAddManufacturers } from '../abi-engine/apps/addManufacturer/builder.js';
import { CERT_MANUFACTURERS } from '../abi-engine/scenarios/certManufacturers.js';
import { buildHtsQuery } from '../abi-engine/apps/htsQuery/builder.js';
import { buildAdCvdCaseQuery } from '../abi-engine/apps/adcvd/builder.js';
import { parseHtsQueryResponseBatch } from '../abi-engine/apps/htsQuery/responseParser.js';
import { buildBatch } from '../abi-engine/envelope/batch.js';
import { deriveMid } from '../abi-engine/payload/mid.js';

const router = Router();
router.use(authMiddleware);
router.use(requirePlatformAdmin);

// The shared, environment-guarded CBP transport (services/cbp/transport.ts).
// Certification traffic reaches CBP only on CERT: every route that sends to
// or reads from the MQ queues carries certOnly, which answers 409 elsewhere.
const transport = cbpTransport;
const certOnly = certTrafficGate(cbpTrafficConfig);

const PARAMS_ID = 'default';

async function loadParams(): Promise<CertParams> {
  const row =
    (await prisma.certParamsConfig.findUnique({ where: { id: PARAMS_ID } })) ??
    (await prisma.certParamsConfig.create({ data: { id: PARAMS_ID } }));
  return {
    // Server secrets when configured (go-live D7); the legacy DB row until then.
    sender: cbpSenderFromEnv() ?? { siteCode: row.senderSiteCode, idCode: row.senderIdCode, password: row.senderPassword },
    filerCode: row.filerCode,
    districtPortOfEntry: row.districtPortOfEntry,
    importerOfRecordNumber: row.importerOfRecordNumber,
    importerName: row.importerName,
    consigneeNumber: row.consigneeNumber,
    suretyCompanyCode: row.suretyCompanyCode,
    currentYear: row.currentYear,
    applicabilityDate: row.applicabilityDate,
    inbondCarrierCode: row.inbondCarrierCode,
    inbondBondedCarrierId: row.inbondBondedCarrierId,
    inbondNumberBase: row.inbondNumberBase,
    inbondNumberNext: row.inbondNumberNext,
    inbondFirmsCode: row.inbondFirmsCode,
    inbondBills: row.inbondBills,
    inbondArrivalPort: row.inbondArrivalPort,
    inbondFirmsPort: row.inbondFirmsPort,
    inbondTransferCarrierCode: row.inbondTransferCarrierCode,
    inbondTransferBondedCarrierId: row.inbondTransferBondedCarrierId,
    inbondTruckCarrierCode: row.inbondTruckCarrierCode,
    inbondTruckBondedCarrierId: row.inbondTruckBondedCarrierId,
    inbondTruckNumberBase: row.inbondTruckNumberBase,
    inbondFtzFirmsCode: row.inbondFtzFirmsCode,
    inbondFtzPort: row.inbondFtzPort,
    inbondFtzCarrierCode: row.inbondFtzCarrierCode,
    inbondFtzBondedCarrierId: row.inbondFtzBondedCarrierId,
    inbondFtzNumberBase: row.inbondFtzNumberBase,
    inbondWarehouseFirmsCode: row.inbondWarehouseFirmsCode,
    inbondWarehousePort: row.inbondWarehousePort,
    inbondRailBills: row.inbondRailBills,
    inbondRailCarrierCode: row.inbondRailCarrierCode,
    inbondRailBondedCarrierId: row.inbondRailBondedCarrierId,
    inbondRailArrivalPort: row.inbondRailArrivalPort,
    inbondRailNumberBase: row.inbondRailNumberBase,
    inbondRailSnpCodes: row.inbondRailSnpCodes,
    inbondRailContainerNumber: row.inbondRailContainerNumber,
    inbondRailTransferCarrierCode: row.inbondRailTransferCarrierCode,
    inbondRailTransferBondedCarrierId: row.inbondRailTransferBondedCarrierId,
  };
}

// ─── GET /params ──────────────────────────────────────────
router.get('/params', async (_req: AuthRequest, res: Response): Promise<void> => {
  const row =
    (await prisma.certParamsConfig.findUnique({ where: { id: PARAMS_ID } })) ??
    (await prisma.certParamsConfig.create({ data: { id: PARAMS_ID } }));
  res.json({ params: row });
});

const paramsSchema = z.object({
  filerCode: z.string().regex(/^[A-Z0-9]{3}$/i),
  importerOfRecordNumber: z.string().min(1).max(12),
  importerName: z.string().min(1).max(60),
  consigneeNumber: z.string().min(1).max(12),
  suretyCompanyCode: z.string().length(3),
  districtPortOfEntry: z.string().length(4),
  currentYear: z.string().regex(/^\d{4}$/),
  applicabilityDate: z.string().regex(/^\d{8}$/),
  senderSiteCode: z.string().min(1).max(4),
  senderIdCode: z.string().min(1).max(4),
  senderPassword: z.string().min(1).max(6),
  // In-bond scenarios (091-118): CBP names these. Optional so a save from an
  // older page leaves them as they are.
  inbondCarrierCode: z.string().regex(/^[A-Z0-9]{2,4}$/i).optional(),
  inbondBondedCarrierId: z.string().max(12).optional(),
  inbondNumberBase: z.string().regex(/^\d{8}$/).optional(),
  inbondNumberNext: z.number().int().min(0).max(9_999_999).optional(),
  inbondFirmsCode: z.string().regex(/^([A-Z0-9]{4})?$/i).optional(),
  // Up to seven bills (issuer SCAC + bill number), comma separated.
  inbondBills: z.string().max(200).regex(/^[A-Z0-9,\s]*$/i).optional(),
  inbondArrivalPort: z.string().regex(/^(\d{4})?$/).optional(),
  inbondFirmsPort: z.string().regex(/^(\d{4})?$/).optional(),
  inbondTransferCarrierCode: z.string().regex(/^([A-Z0-9]{2,4})?$/i).optional(),
  inbondTransferBondedCarrierId: z.string().max(12).optional(),
  inbondTruckCarrierCode: z.string().regex(/^([A-Z0-9]{2,4})?$/i).optional(),
  inbondTruckBondedCarrierId: z.string().max(12).optional(),
  inbondTruckNumberBase: z.string().regex(/^(\d{8})?$/).optional(),
  inbondFtzFirmsCode: z.string().regex(/^([A-Z0-9]{4})?$/i).optional(),
  inbondFtzPort: z.string().regex(/^(\d{4})?$/).optional(),
  inbondFtzCarrierCode: z.string().regex(/^([A-Z0-9]{4})?$/i).optional(),
  inbondFtzBondedCarrierId: z.string().max(12).optional(),
  inbondFtzNumberBase: z.string().regex(/^(\d{8})?$/).optional(),
  inbondWarehouseFirmsCode: z.string().regex(/^([A-Z0-9]{4})?$/i).optional(),
  inbondWarehousePort: z.string().regex(/^(\d{4})?$/).optional(),
  // Rail list: up to seven "SCACBILL/PRIOR" entries, comma separated.
  inbondRailBills: z.string().max(400).regex(/^[A-Z0-9,/\s]*$/i).optional(),
  inbondRailCarrierCode: z.string().regex(/^([A-Z0-9]{2,4})?$/i).optional(),
  inbondRailBondedCarrierId: z.string().max(12).optional(),
  inbondRailArrivalPort: z.string().regex(/^(\d{4})?$/).optional(),
  inbondRailNumberBase: z.string().regex(/^(\d{8})?$/).optional(),
  inbondRailSnpCodes: z.string().max(40).regex(/^[A-Z0-9,\s]*$/i).optional(),
  inbondRailContainerNumber: z.string().max(14).regex(/^[A-Z0-9]*$/i).optional(),
  inbondRailTransferCarrierCode: z.string().regex(/^([A-Z0-9]{2,4})?$/i).optional(),
  inbondRailTransferBondedCarrierId: z.string().max(12).optional(),
});

// ─── PUT /params ──────────────────────────────────────────
router.put('/params', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = paramsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const row = await prisma.certParamsConfig.upsert({
    where: { id: PARAMS_ID },
    update: parsed.data,
    create: { id: PARAMS_ID, ...parsed.data },
  });
  await writeAuditLog({
    orgId: req.user!.orgId, userId: req.user!.id,
    // entityId is a UUID column — cert_params_config's 'default' id is not
    // one, so it stays in newValue (a bad id makes the audit write fail
    // silently — live finding, Aug 21).
    action: 'cert.params_updated', entityType: 'cert_params',
    newValue: { paramsId: PARAMS_ID },
    ...getRequestMeta(req),
  });
  res.json({ params: row });
});

// ─── GET /scenarios ───────────────────────────────────────
// The full 89 with encode status + latest transmission state.
router.get('/scenarios', async (_req: AuthRequest, res: Response): Promise<void> => {
  const latest = await prisma.certTransmission.findMany({
    orderBy: { createdAt: 'desc' },
    distinct: ['scenarioId'],
    select: { scenarioId: true, id: true, status: true, updatedAt: true },
  });
  const latestById = new Map(latest.map((t) => [t.scenarioId, t]));
  const encoded = SCENARIOS.map((s) => ({
    id: s.id,
    title: s.title,
    application: s.application,
    kind: s.kind,
    notes: s.notes ?? null,
    encoded: true,
    latest: latestById.get(s.id) ?? null,
  }));
  res.json({ scenarios: encoded.sort((a, b) => a.id.localeCompare(b.id)) });
});

// ─── POST /scenarios/:id/generate ─────────────────────────
// Run the fixture against the stored params; store wire text (transmit
// scenarios) or client-side rejection evidence (reject scenarios).
router.post('/scenarios/:id/generate', async (req: AuthRequest, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const scenario = SCENARIO_INDEX.get(id);
  if (!scenario) {
    res.status(404).json({ error: `Scenario ${id} is not encoded` });
    return;
  }
  const params = await loadParams();
  // Multi-phase scenarios branch on their attached responses: 006 on the
  // latest, 090 on the whole history.
  const priors = await prisma.certTransmission.findMany({
    where: { scenarioId: id, responseText: { not: null } },
    orderBy: { createdAt: 'asc' },
    select: { responseText: true },
  });
  const allResponseTexts = priors.map((p) => p.responseText as string);
  try {
    const result = await scenario.run(params, { priorResponseText: allResponseTexts[allResponseTexts.length - 1], allResponseTexts, now: new Date() });
    const isWire = Array.isArray(result) && typeof result[0] === 'string';
    const transmission = await prisma.certTransmission.create({
      data: isWire
        ? { scenarioId: id, status: 'generated', wireText: (result as string[]).join('\n') }
        : {
            scenarioId: id,
            status: 'rejected_clientside',
            wireText: '',
            evidenceText: (result as { severity: string; field: string; message: string }[])
              .map((i) => `${i.severity} ${i.field}: ${i.message}`)
              .join('\n'),
          },
    });
    res.status(201).json({ transmission });
  } catch (err) {
    if (err instanceof RecordCodecError) {
      res.status(422).json({
        error: 'Scenario failed to build with the current parameters',
        issues: err.issues,
      });
      return;
    }
    throw err;
  }
});

// ─── GET /scenarios/:id/transmissions ─────────────────────
router.get('/scenarios/:id/transmissions', async (req: AuthRequest, res: Response): Promise<void> => {
  const transmissions = await prisma.certTransmission.findMany({
    where: { scenarioId: String(req.params.id) },
    orderBy: { createdAt: 'desc' },
  });
  res.json({ transmissions });
});


const updateSchema = z.object({
  status: z.enum(['generated', 'rejected_clientside', 'transmitted', 'accepted', 'rejected', 'conditional']).optional(),
  responseText: z.string().max(500_000).optional(),
  notes: z.string().max(10_000).optional(),
});

// ─── PATCH /transmissions/:id ─────────────────────────────
// Record lifecycle changes and paste CBP responses; responses are parsed
// with the scenario's application parser and stored alongside the raw text.
router.patch('/transmissions/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const existing = await prisma.certTransmission.findUnique({ where: { id: String(req.params.id) } });
  if (!existing) {
    res.status(404).json({ error: 'Transmission not found' });
    return;
  }

  let responseParsed: unknown;
  let parseError: string | undefined;
  if (parsed.data.responseText !== undefined) {
    const scenario = SCENARIO_INDEX.get(existing.scenarioId);
    const lines = parsed.data.responseText.split(/\r?\n/).filter((l) => l.length > 0);
    const parser = responseParserFor(scenario?.application, lines);
    if (parser) {
      try {
        responseParsed = parser(lines);
      } catch (err) {
        parseError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  const transmission = await prisma.certTransmission.update({
    where: { id: existing.id },
    data: {
      ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
      ...(parsed.data.notes !== undefined ? { notes: parsed.data.notes } : {}),
      ...(parsed.data.responseText !== undefined
        ? {
            responseText: parsed.data.responseText,
            responseParsed: responseParsed === undefined ? undefined : JSON.parse(JSON.stringify(responseParsed)),
          }
        : {}),
    },
  });
  res.json({ transmission, parseError });
});

// ─── POST /transmissions/:id/transmit ─────────────────────
// Send a generated transmission through the configured transport. With the
// mock transport this rehearses the full flow; once MQIPT is configured the
// same button reaches CBP CERT.
router.post('/transmissions/:id/transmit', certOnly, async (req: AuthRequest, res: Response): Promise<void> => {
  const existing = await prisma.certTransmission.findUnique({ where: { id: String(req.params.id) } });
  if (!existing) {
    res.status(404).json({ error: 'Transmission not found' });
    return;
  }
  if (existing.status !== 'generated') {
    res.status(409).json({ error: `Only freshly generated transmissions can be transmitted (status: ${existing.status})` });
    return;
  }
  if (!existing.wireText) {
    res.status(422).json({ error: 'This transmission has no wire text (client-side rejection scenarios are never transmitted)' });
    return;
  }
  try {
    const receipt = await transport.send(existing.wireText.split('\n'), { correlationId: existing.scenarioId });
    const transmission = await prisma.certTransmission.update({
      where: { id: existing.id },
      data: {
        status: 'transmitted',
        notes: `${existing.notes ? existing.notes + '\n' : ''}[transport:${transport.kind}] message ${receipt.messageId}`,
      },
    });
    await writeAuditLog({
      orgId: req.user!.orgId, userId: req.user!.id,
      action: 'cert.transmitted', entityType: 'cert_transmission', entityId: existing.id,
      newValue: { scenarioId: existing.scenarioId, transport: transport.kind, messageId: receipt.messageId },
      ...getRequestMeta(req),
    });
    res.json({ transmission, transport: transport.kind, messageId: receipt.messageId });
  } catch (err) {
    res.status(transportErrorStatus(err)).json({
      error: 'Transport send failed',
      detail: err instanceof Error ? err.message : String(err),
      transport: transport.kind,
    });
  }
});

// ─── GET /transport ───────────────────────────────────────
router.get('/transport', async (_req: AuthRequest, res: Response): Promise<void> => {
  const health = await transport.healthcheck();
  res.json({ transport: transport.kind, ...health, certTrafficAllowed: certTrafficAllowed(cbpTrafficConfig) });
});

// ─── response auto-attach ─────────────────────────────────
// ─── POST /transport/receive ──────────────────────────────
// Pull waiting responses through the one inbound consumer: each batch is
// stored in cbp_inbound_messages before it leaves the queue (nothing is ever
// lost), then dispatched; scenario batches attach via the SCENARIO tag.
router.post('/transport/receive', certOnly, async (req: AuthRequest, res: Response): Promise<void> => {
  const timeoutMs = Math.min(Math.max(Number(req.body?.timeoutMs) || 5000, 0), 30000);
  try {
    const run = await processInbound({ timeoutMs });
    res.json({ transport: transport.kind, batches: run.pull.batches, attached: run.dispatch.matched });
  } catch (err) {
    res.status(transportErrorStatus(err)).json({
      error: 'Transport receive failed',
      detail: err instanceof Error ? err.message : String(err),
      transport: transport.kind,
    });
  }
});

// ─── POST /transport/attach-logged ────────────────────────
// One-click backfill: replay every audit-logged received batch through the
// auto-attach so historical responses land on their transmissions. Newest
// batch per scenario wins (rows replayed oldest-first).
router.post('/transport/attach-logged', certOnly, async (req: AuthRequest, res: Response): Promise<void> => {
  const rows = await prisma.auditLog.findMany({
    where: { action: 'cert.received' },
    orderBy: { createdAt: 'asc' },
    select: { newValue: true },
  });
  const attached: Array<{ scenarioId: string; transmissionId: string; status: string }> = [];
  for (const row of rows) {
    const lines = (row.newValue as { lines?: string[] } | null)?.lines;
    if (!Array.isArray(lines)) continue;
    const a = await attachBatch(lines);
    if (a) attached.push(a);
  }
  await writeAuditLog({
    orgId: req.user!.orgId, userId: req.user!.id,
    action: 'cert.responses_backfilled', entityType: 'cert_transmission',
    newValue: { replayed: rows.length, attached: attached.length },
    ...getRequestMeta(req),
  });
  res.json({ replayed: rows.length, attached });
});

// ─── POST /transport/amf ──────────────────────────────────
// Background data for CERT: add a manufacturer (MID) to ACE's reference
// file via the $I application. Scenario manufacturers don't exist in CERT
// until added — AE filings bounce with F523 MFGR CODE UNKNOWN otherwise.
const amfSchema = z.object({
  name: z.string().min(1).max(100),
  street: z.string().max(94).optional(),
  city: z.string().min(1).max(67),
  countryCode: z.string().length(2),
  stateOrProvince: z.string().optional(),
  zipOrPostalCode: z.string().optional(),
  /** Expected MID — the batch is refused if the details derive differently. */
  expectedMid: z.string().min(6).max(15).optional(),
});
router.post('/transport/amf', certOnly, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = amfSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const d = parsed.data;
  try {
    const derivedMid = deriveMid({
      name: d.name, address: d.street, city: d.city,
      countryCode: d.countryCode, stateOrProvince: d.stateOrProvince,
    });
    if (d.expectedMid && derivedMid !== d.expectedMid.toUpperCase()) {
      res.status(422).json({
        error: `These details derive MID ${derivedMid}, not ${d.expectedMid.toUpperCase()} — fix the firm details or the expected MID`,
      });
      return;
    }
    const params = await loadParams();
    const records = buildAddManufacturers([{
      action: 'add',
      countryCode: d.countryCode.toUpperCase(),
      stateOrProvince: d.stateOrProvince,
      name: d.name.toUpperCase(),
      street: d.street?.toUpperCase(),
      city: d.city.toUpperCase(),
      zipOrPostalCode: d.zipOrPostalCode,
      manufacturerId: derivedMid,
    }]);
    const lines = buildBatch({
      sender: params.sender,
      appId: '$I',
      blocks: [{
        port: params.districtPortOfEntry,
        filerCode: params.filerCode,
        userData: 'AMF BACKGROUND',
        transactionLines: records,
      }],
    });
    const receipt = await transport.send(lines, { correlationId: `AMF-${derivedMid.slice(0, 20)}` });
    await writeAuditLog({
      orgId: req.user!.orgId, userId: req.user!.id,
      action: 'cert.amf_sent', entityType: 'cert_transmission',
      newValue: { mid: derivedMid, transport: transport.kind, messageId: receipt.messageId, lines },
      ...getRequestMeta(req),
    });
    res.json({ mid: derivedMid, transport: transport.kind, messageId: receipt.messageId, lines });
  } catch (err) {
    if (err instanceof RecordCodecError) {
      res.status(422).json({ error: 'AMF batch failed to build', issues: err.issues });
      return;
    }
    res.status(transportErrorStatus(err)).json({
      error: 'AMF transmit failed',
      detail: err instanceof Error ? err.message : String(err),
      transport: transport.kind,
    });
  }
});

// ─── POST /transport/amf-bulk ─────────────────────────────
// Add every pending scenario manufacturer to CERT in chunked $I batches.
// Firm details ship in certManufacturers.ts, each verified to derive its
// MID byte-exact; the send re-checks derivation and refuses on mismatch.
router.post('/transport/amf-bulk', certOnly, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const pending = CERT_MANUFACTURERS.filter((m) => !m.added);
    if (pending.length === 0) {
      res.json({ transport: transport.kind, sent: 0, note: 'All scenario manufacturers are marked added.' });
      return;
    }
    for (const m of pending) {
      const derived = deriveMid({ name: m.name, address: m.street, city: m.city, countryCode: m.countryCode, stateOrProvince: m.stateOrProvince });
      if (derived !== m.mid) {
        res.status(422).json({ error: `certManufacturers.ts drift: ${m.mid} derives ${derived}` });
        return;
      }
    }
    const params = await loadParams();
    const CHUNK = 25;
    const receipts: string[] = [];
    for (let i = 0; i < pending.length; i += CHUNK) {
      const chunk = pending.slice(i, i + CHUNK);
      const records = buildAddManufacturers(chunk.map((m) => ({
        action: 'add' as const,
        countryCode: m.countryCode,
        stateOrProvince: m.stateOrProvince,
        name: m.name,
        street: m.street,
        city: m.city,
        zipOrPostalCode: m.zipOrPostalCode,
        manufacturerId: m.mid,
      })));
      const lines = buildBatch({
        sender: params.sender,
        appId: '$I',
        blocks: [{
          port: params.districtPortOfEntry,
          filerCode: params.filerCode,
          userData: 'AMF BULK',
          transactionLines: records,
        }],
      });
      const receipt = await transport.send(lines, { correlationId: `AMF-BULK-${i / CHUNK + 1}` });
      receipts.push(receipt.messageId);
    }
    await writeAuditLog({
      orgId: req.user!.orgId, userId: req.user!.id,
      action: 'cert.amf_bulk', entityType: 'cert_transmission',
      newValue: { count: pending.length, mids: pending.map((m) => m.mid), messageIds: receipts, transport: transport.kind },
      ...getRequestMeta(req),
    });
    res.json({ transport: transport.kind, sent: pending.length, batches: receipts.length, messageIds: receipts });
  } catch (err) {
    if (err instanceof RecordCodecError) {
      res.status(422).json({ error: 'AMF bulk batch failed to build', issues: err.issues });
      return;
    }
    res.status(transportErrorStatus(err)).json({
      error: 'AMF bulk transmit failed',
      detail: err instanceof Error ? err.message : String(err),
      transport: transport.kind,
    });
  }
});

// ─── POST /transport/hts-query ────────────────────────────
// Background data: interrogate ACE's OWN HTS table (HA/HY). CERT's table
// can differ from the published USITC tariff (live evidence: F642/F434 on
// currently-valid numbers) — filings must match what CERT accepts, so we
// query, wait for the HY batch, and parse it in one round-trip.
const htsQuerySchema = z.object({
  /** Single numbers ('99990084') or ranges ('99100000-99109999'). */
  htsNumbers: z.array(z.string().regex(/^\d{8,10}(-\d{8,10})?$/)).min(1).max(100),
  /** YYYYMMDD or MMDDYY; defaults to the params applicability date. */
  asOfDate: z.string().optional(),
});
router.post('/transport/hts-query', certOnly, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = htsQuerySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const params = await loadParams();
    const asOfDate = parsed.data.asOfDate ?? params.applicabilityDate;
    const records = buildHtsQuery(parsed.data.htsNumbers.map((token) => {
      const [from, to] = token.split('-');
      return { htsNumber: from, toHtsNumber: to, asOfDate };
    }));
    const lines = buildBatch({
      sender: params.sender,
      appId: 'HA',
      blocks: [{
        port: params.districtPortOfEntry,
        filerCode: params.filerCode,
        userData: 'HTS BACKGROUND',
        transactionLines: records,
      }],
    });
    const since = new Date(Date.now() - 500); // tolerate app/DB clock drift
    const receipt = await transport.send(lines, { correlationId: 'HTS-QUERY' });
    // Query responses are fast: wait for the HY batch to be stored, then parse inline.
    const isHy = (b: string[]) => b.some((l) => l.startsWith('W'));
    const { batches } = await awaitInbound({ since, timeoutMs: 25000, matches: (r) => isHy(r.rawText.split('\n')) });
    const hyBatch = batches.find(isHy);
    const parsedResponse = hyBatch ? parseHtsQueryResponseBatch(hyBatch) : null;
    await writeAuditLog({
      orgId: req.user!.orgId, userId: req.user!.id,
      action: 'cert.hts_query', entityType: 'cert_transmission',
      newValue: { htsNumbers: parsed.data.htsNumbers, asOfDate, messageId: receipt.messageId, batches },
      ...getRequestMeta(req),
    });
    res.json({
      transport: transport.kind,
      messageId: receipt.messageId,
      raw: batches,
      parsed: parsedResponse,
      note: hyBatch ? undefined : 'No HY batch arrived within 25s — use Check for responses to drain it later.',
    });
  } catch (err) {
    if (err instanceof RecordCodecError) {
      res.status(422).json({ error: 'HTS query failed to build', issues: err.issues });
      return;
    }
    res.status(transportErrorStatus(err)).json({
      error: 'HTS query transmit failed',
      detail: err instanceof Error ? err.message : String(err),
      transport: transport.kind,
    });
  }
});

// ─── POST /transport/adcvd-query ──────────────────────────
// Background data: AD/CVD case detail straight from ACE (AD/AC). Type-03
// scenarios (043, 067-073) need live deposit rates that only the case
// file holds.
const adCaseQuerySchema = z.object({
  caseNumbers: z.array(z.string().regex(/^[A-Za-z0-9]{7}([A-Za-z0-9]{3})?$/)).min(1).max(20),
});
router.post('/transport/adcvd-query', certOnly, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = adCaseQuerySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const params = await loadParams();
    const records = buildAdCvdCaseQuery({ type: 'caseNumbers', caseNumbers: parsed.data.caseNumbers.map((c) => c.toUpperCase()) });
    const lines = buildBatch({
      sender: params.sender,
      appId: 'AD',
      blocks: [{
        port: params.districtPortOfEntry,
        filerCode: params.filerCode,
        userData: 'ADCVD BACKGROUND',
        transactionLines: records,
      }],
    });
    const since = new Date(Date.now() - 500); // tolerate app/DB clock drift
    const receipt = await transport.send(lines, { correlationId: 'ADCVD-QUERY' });
    const isAc = (b: string[]) => b.some((l) => l.startsWith('R'));
    const { batches } = await awaitInbound({ since, timeoutMs: 25000, matches: (r) => isAc(r.rawText.split('\n')) });
    const acBatch = batches.find(isAc);
    await writeAuditLog({
      orgId: req.user!.orgId, userId: req.user!.id,
      action: 'cert.adcvd_query', entityType: 'cert_transmission',
      newValue: { caseNumbers: parsed.data.caseNumbers, messageId: receipt.messageId, batches },
      ...getRequestMeta(req),
    });
    res.json({
      transport: transport.kind,
      messageId: receipt.messageId,
      raw: batches,
      note: acBatch ? undefined : 'No AC batch arrived within 25s — use Check for responses to drain it later.',
    });
  } catch (err) {
    if (err instanceof RecordCodecError) {
      res.status(422).json({ error: 'AD/CVD query failed to build', issues: err.issues });
      return;
    }
    res.status(transportErrorStatus(err)).json({
      error: 'AD/CVD query transmit failed',
      detail: err instanceof Error ? err.message : String(err),
      transport: transport.kind,
    });
  }
});

// ─── POST /transport/verify ───────────────────────────────
// CBP's own connectivity proof: put a probe on TRADE.VERIFY.QR and wait for
// the queue manager's echo on TRADE.VERIFY.QL. Only meaningful on mqipt.
// Allowed on CERT and PROD (it is the go-live connectivity proof), but the
// transport guard still refuses a bridge on the wrong queue manager.
router.post('/transport/verify', async (_req: AuthRequest, res: Response): Promise<void> => {
  if (transport.kind !== 'mqipt') {
    res.json({ transport: transport.kind, ok: false, detail: 'verify is only available on the mqipt transport' });
    return;
  }
  try {
    const result = await transport.verify();
    res.json({ transport: transport.kind, environment: transport.environment, ...result });
  } catch (err) {
    res.status(transportErrorStatus(err)).json({
      transport: transport.kind,
      environment: transport.environment,
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }
});

export default router;
