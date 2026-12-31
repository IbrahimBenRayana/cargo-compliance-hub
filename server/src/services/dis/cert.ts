/**
 * DIS certification tests (docs/specs/dis.md, "Certification"): each builds one
 * message from a made-up file, shows it, and sends it to CBP's test system.
 *
 * Never to production, and not at all until DIS_CERT_SEND is set. The caller
 * only fills in numbers; what a test sends is decided here.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { buildDisMessage, DisValidationError, type BuiltDis, type DisAction, type DisIssue, type DisSubmission as DisMessage } from '../../abi-engine/dis/index.js';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import { DIS_APPLICATION } from '../cbp/dispatcher.js';
import { transmitNative } from '../cbp/nativeTransmit.js';
import { CbpSenderMissingError, requireCbpSender } from '../cbp/sender.js';
import { cbpDisTransport, cbpTrafficConfig } from '../cbp/transport.js';
import { seesRollout } from '../rollout.js';
import { DIS_ENTITY } from './answers.js';
import { testFile, type TestFile } from './certFiles.js';
import { sha256 } from './file.js';

type Needs = 'entry' | 'bill' | 'request' | 'reference' | 'earlier';

interface Test {
  title: string;
  expected: string;
  needs: Needs[];
  label: string;
  file?: TestFile;
  action?: DisAction;
  request?: 'unknown';
  /** Sent in place of the label, to be refused. */
  badLabel?: string;
}

const PASSED = 'CBP receives it';
/** In the order of the spec's list. Its test 11 is an answer from CBP: nothing to send. */
const TESTS = {
  'invoice-pdf': { title: '1. Invoice nobody asked for, PDF', expected: PASSED, needs: ['entry'], label: 'COMMERCIAL_INVOICE' },
  'invoice-jpg': { title: '2. The same, JPG', expected: PASSED, needs: ['entry'], label: 'COMMERCIAL_INVOICE', file: 'jpg' },
  'invoice-png': { title: '2. The same, PNG', expected: PASSED, needs: ['entry'], label: 'COMMERCIAL_INVOICE', file: 'png' },
  request: { title: '3. Answer to a request, with its number', expected: PASSED, needs: ['entry', 'request'], label: 'COMMERCIAL_INVOICE' },
  'request-unknown': { title: '4. Answer to a request without a number', expected: PASSED, needs: ['entry'], label: 'COMMERCIAL_INVOICE', request: 'unknown' },
  'packing-list': { title: '5. Packing list for a bill', expected: PASSED, needs: ['bill'], label: 'PACKING_LIST' },
  replace: { title: '6. Replace a document', expected: PASSED, needs: ['earlier'], label: '', action: 'REPLACE' },
  withdraw: { title: '6. Withdraw a document', expected: PASSED, needs: ['earlier'], label: '', action: 'DELETE' },
  aphis: { title: '7. APHIS document', expected: PASSED, needs: ['entry'], label: 'APH_CERT_STAT_DOCS' },
  reference: { title: '8. Document before a release correction', expected: `${PASSED}. Then send the correction with the same reference`, needs: ['entry', 'reference'], label: 'COMMERCIAL_INVOICE' },
  'bad-label': { title: '9. Label CBP does not know', expected: 'CBP refuses it and says why', needs: ['entry'], label: 'OTHER', badLabel: 'NOT_A_LABEL' },
  'repeated-id': { title: '9. Document number used before', expected: 'CBP refuses it and says why', needs: ['earlier'], label: '' },
  'unknown-entry': { title: '9. Entry CBP does not have', expected: 'CBP refuses it and says why', needs: ['entry'], label: 'COMMERCIAL_INVOICE' },
  large: { title: '10. File of almost 10 MB', expected: PASSED, needs: ['entry'], label: 'COMMERCIAL_INVOICE', file: 'large pdf' },
} satisfies Record<string, Test>;
type TestId = keyof typeof TESTS;
const TEST_IDS = Object.keys(TESTS) as [TestId, ...TestId[]];

export const listTests = () => TEST_IDS.map((id) => { const { title, expected, needs } = TESTS[id]; return { id, title, expected, needs: needs as Needs[] }; });

const line = (max: number) => z.string().trim().toUpperCase().min(1).max(max);
export const certTestSchema = z.object({
  test: z.enum(TEST_IDS),
  /** With or without hyphens. */
  entryNumber: z.string().trim().toUpperCase().transform((v) => v.replace(/[-\s]/g, '')).pipe(z.string().regex(/^[A-Z0-9]{3}\d{8}$/, 'must be a filer code and 8 digits')).optional(),
  scac: line(4).optional(),
  billNumber: line(30).regex(/^[A-Z0-9-]+$/, 'must be letters and digits').optional(),
  requestId: line(30).optional(),
  reference: line(50).optional(),
  /** The submission to replace, to withdraw, or whose number to repeat. */
  earlierId: z.string().uuid().optional(),
}).strict();
export type CertTestRequest = z.infer<typeof certTestSchema>;

export interface Caller { id: string; orgId: string; email: string }
export interface Outcome { httpStatus: number; body: Record<string, unknown> }
const outcome = (httpStatus: number, code: string, error: string, issues?: DisIssue[]): Outcome => ({ httpStatus, body: { code, error, ...(issues && { issues }) } });
class Refused extends Error {
  constructor(readonly result: Outcome) { super(result.body.error as string); }
}

export const disVisible = (isPlatformAdmin: boolean): boolean => seesRollout(env.DIS_NATIVE, isPlatformAdmin);

/** Why a test cannot be sent from this server now, or null. */
export function sendRefusal(): Outcome | null {
  if (cbpTrafficConfig.environment === 'PROD') return outcome(409, 'DIS_CERT_ONLY', 'Tests go to CBP\'s test system only; this server talks to production.');
  if (cbpTrafficConfig.transport === 'mock' && env.NODE_ENV === 'production') return outcome(503, 'CBP_NOT_CONNECTED', 'This server is not connected to CBP.');
  if (cbpTrafficConfig.transport !== 'mock' && !env.DIS_CERT_SEND) return outcome(409, 'DIS_CERT_SEND_OFF', 'Sending is off until CBP is ready for our tests. You can look at each message.');
  return null;
}

interface Prepared {
  id: string;
  disDocumentId: string;
  message: DisMessage;
  file: { bytes: Buffer; sha256: string } | null;
  build: (messageId: string) => BuiltDis;
}

/** Everything about the message but its MessageID. Throws Refused when something is missing or wrong. */
async function prepare(caller: Caller, request: CertTestRequest): Promise<Prepared> {
  const test: Test = TESTS[request.test];
  const has: Record<Needs, boolean> = { entry: !!request.entryNumber, bill: !!request.scac && !!request.billNumber, request: !!request.requestId, reference: !!request.reference, earlier: !!request.earlierId };
  const missing = test.needs.filter((n) => !has[n]);
  if (missing.length > 0) {
    const words: Record<Needs, string> = { entry: 'the entry number', bill: 'the bill issuer and number', request: 'CBP\'s request number', reference: 'the reference', earlier: 'the document sent before' };
    throw new Refused(outcome(422, 'DIS_DATA_INCOMPLETE', `This test needs ${missing.map((n) => words[n]).join(' and ')}.`));
  }
  const earlier = request.earlierId && test.needs.includes('earlier') ? await earlierSubmission(caller.orgId, request.earlierId) : null;
  const user = await prisma.user.findUniqueOrThrow({ where: { id: caller.id }, select: { firstName: true, lastName: true, email: true } });
  const { siteCode, idCode } = requireCbpSender();

  const id = randomUUID();
  const action = test.action ?? 'ADD';
  const label = earlier?.label ?? test.label;
  const file = action === 'DELETE' ? null : testFile(test.file ?? 'pdf');
  // The guide does not say which field names the document to replace or withdraw; CBP is asked (docs/specs/dis.md, question 8).
  const disDocumentId = earlier?.disDocumentId ?? id;
  const extension = file?.extension ?? 'PDF';
  // Never used twice, as CBP wants, but for a withdrawal: that names the file it takes back.
  const fileName = file ? `${label}-${id.slice(0, 8).toUpperCase()}.${extension.toLowerCase()}` : earlier!.fileName;
  const number = request.entryNumber ?? '';
  const message: DisMessage = {
    messageId: '', sentAt: new Date(),
    transmitter: { filer: idCode, port: siteCode }, preparer: { filer: idCode, port: siteCode },
    action,
    transaction: earlier?.transaction ?? (test.needs.includes('bill')
      ? { kind: 'bill', scac: request.scac!, number: request.billNumber! }
      : { kind: 'entry', filer: number.slice(0, 3), number: number.slice(3), ...(test.needs.includes('reference') && { reference: request.reference }) }),
    request: earlier?.request ?? (test.needs.includes('request') ? { kind: 'number', id: request.requestId! } : { kind: test.request ?? 'unsolicited' }),
    sender: { name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.email, email: user.email },
    document: { id: disDocumentId, label, fileName, extension: extensionOf(fileName) },
  };
  const build = (messageId: string) => withLabel(buildDisMessage({ ...message, messageId }), label, test.badLabel);
  build('CHECK');
  return { id, disDocumentId, message, file: file && { bytes: file.bytes, sha256: sha256(file.bytes) }, build };
}

const extensionOf = (fileName: string) => fileName.split('.').pop()!.toUpperCase() as DisMessage['document']['extension'];

/** The builder refuses a label that is not CBP's, so the one test that needs it puts it in afterwards. */
function withLabel(built: BuiltDis, label: string, bad?: string): BuiltDis {
  if (!bad) return built;
  const swap = (xml: string) => xml.replace(`<DIS:DocumentLabel>${label}<`, `<DIS:DocumentLabel>${bad}<`);
  return { withFile: (file) => swap(built.withFile(file)), forLog: (file) => swap(built.forLog(file)) };
}

/** What it was about is on its transmission. */
async function earlierSubmission(orgId: string, id: string): Promise<{ disDocumentId: string; label: string; fileName: string; transaction: DisMessage['transaction']; request: DisMessage['request'] }> {
  const s = await prisma.disSubmission.findFirst({ where: { id, orgId, certTest: { not: null } } });
  const send = s && await prisma.cbpTransmission.findFirst({ where: { entityType: DIS_ENTITY, entityId: s.id, status: { notIn: ['FAILED', 'NOT_RECEIVED'] } }, select: { entryNumber: true, reference: true } });
  if (!s || !send) throw new Refused(outcome(404, 'DIS_EARLIER_NOT_FOUND', 'That document was not sent from here.'));
  const [scac, number] = send.reference?.split(' ') ?? [];
  return {
    disDocumentId: s.disDocumentId, label: s.label, fileName: s.fileName,
    transaction: send.entryNumber ? { kind: 'entry', filer: send.entryNumber.slice(0, 3), number: send.entryNumber.slice(3), ...(s.reference && { reference: s.reference }) } : { kind: 'bill', scac, number },
    request: s.requestId === 'UNSOLICITED' ? { kind: 'unsolicited' } : s.requestId === 'UNKNOWN' ? { kind: 'unknown' } : { kind: 'number', id: s.requestId },
  };
}

/** Passes the message on, or gives the reason there is none. */
async function withMessage(caller: Caller, request: CertTestRequest, run: (p: Prepared) => Promise<Outcome>): Promise<Outcome> {
  try {
    return await run(await prepare(caller, request));
  } catch (err) {
    if (err instanceof Refused) return err.result;
    if (err instanceof DisValidationError) return outcome(422, 'DIS_DATA_INCOMPLETE', 'CBP would refuse this message.', err.issues);
    if (err instanceof CbpSenderMissingError) return outcome(409, err.code, 'Our CBP site and filer code are not set on this server.');
    throw err;
  }
}

const about = ({ message, file }: Prepared) => ({
  fileName: message.document.fileName,
  file: file && { bytes: file.bytes.length, sha256: file.sha256 },
});

/** The dry run: the message as it would leave, with the file named by its checksum. Its own numbers and time are new for every send. */
export const previewTest = (caller: Caller, request: CertTestRequest): Promise<Outcome> => withMessage(caller, request, async (p) => {
  const built = p.build(`MCL${randomBytes(9).toString('hex').toUpperCase()}`);
  return { httpStatus: 200, body: { ...about(p), xml: built.forLog(p.file && { sha256: p.file.sha256, bytes: p.file.bytes.length }), messageBytes: Buffer.byteLength(built.withFile(p.file?.bytes ?? null)) } };
});

export async function sendTest(caller: Caller, request: CertTestRequest): Promise<Outcome> {
  const refused = sendRefusal();
  if (refused) return refused;
  return withMessage(caller, request, async (p) => {
    const { message: m, file } = p;
    const t = m.transaction;
    await prisma.disSubmission.create({
      data: {
        id: p.id, orgId: caller.orgId, createdById: caller.id, certTest: request.test,
        disDocumentId: p.disDocumentId, action: m.action, label: m.document.label, fileName: m.document.fileName,
        fileSha256: file?.sha256, fileBytes: file?.bytes.length,
        requestId: m.request.kind === 'number' ? m.request.id : m.request.kind.toUpperCase(), reference: t.reference,
      },
    });
    const sent = await transmitNative({
      transport: cbpDisTransport,
      orgId: caller.orgId,
      environment: cbpTrafficConfig.transport === 'mock' ? 'MOCK' : 'CERT',
      application: DIS_APPLICATION,
      action: m.action[0],
      entityType: DIS_ENTITY,
      entityId: p.id,
      filerCode: m.transmitter.filer,
      ...(t.kind === 'entry' ? { entryNumber: t.filer + t.number } : { reference: `${t.scac} ${t.number}` }),
      buildWire: (tag) => {
        const built = p.build(tag);
        return { sent: [built.withFile(file?.bytes ?? null)], stored: [built.forLog(file && { sha256: file.sha256, bytes: file.bytes.length })] };
      },
      noClaim: 'certification',
    });
    return {
      httpStatus: sent.status === 'FAILED' ? 502 : 202,
      body: { ...about(p), submissionId: p.id, transmissionId: sent.id, status: sent.status, ...(sent.status !== 'SENT' && { error: sent.status === 'FAILED' ? 'Nothing was sent.' : 'We do not know whether CBP has it. Do not send it again.', reason: sent.lastError }) },
    };
  });
}

/** The latest tests with what became of them. */
export async function sentTests(orgId: string) {
  const rows = await prisma.disSubmission.findMany({ where: { orgId, certTest: { not: null } }, orderBy: { createdAt: 'desc' }, take: 100 });
  const sends = await prisma.cbpTransmission.findMany({
    where: { entityType: DIS_ENTITY, entityId: { in: rows.map((r) => r.id) } },
    select: { entityId: true, status: true, lastError: true, entryNumber: true, reference: true, wireText: true, inbound: { orderBy: { receivedAt: 'asc' }, select: { id: true, receivedAt: true, rawText: true } } },
  });
  const sendOf = new Map(sends.map((s) => [s.entityId, s]));
  return rows.map((r) => {
    const send = sendOf.get(r.id);
    return {
      id: r.id, test: r.certTest, fileName: r.fileName, label: r.label, action: r.action, state: r.state, cbpTexts: r.cbpTexts, createdAt: r.createdAt,
      about: send?.entryNumber ?? send?.reference ?? null,
      // Without one it was never sent.
      sendStatus: send?.status ?? 'FAILED', lastError: send?.lastError ?? null, xml: send?.wireText ?? null, answers: send?.inbound ?? [],
    };
  });
}
