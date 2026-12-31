/** The data copy of an entry summary, as the app holds the entry now. Not for a cancelled one: such a copy would mislead. */
import type { Prisma } from '@prisma/client';
import { DbHtsRateSource } from '../abi-engine/refdata/dbRateSource.js';
import { loadHtsUnits } from '../abi-engine/refdata/htsUnits.js';
import { prisma } from '../config/database.js';
import type { AbiDocumentBody } from './abi/types.js';
import { convertInvoiceValuesToUsd } from './cbp/currency.js';
import { loadOrgCbpConfig } from './cbp/filerIdentity.js';
import { estimateDutyForBody } from './dutyEstimate.js';
import { renderEntry7501Pdf } from './entryPdf.js';

export const WITH_FILER = { organization: { select: { name: true, address: true, phone: true } } } as const;

export async function entrySummaryPdf(doc: Prisma.AbiDocumentGetPayload<{ include: typeof WITH_FILER }>): Promise<Buffer> {
  const estimate = await estimateDutyForBody(doc.payload, new DbHtsRateSource(prisma.htsRateLine), { convertToUsd: convertInvoiceValuesToUsd, loadUnits: (numbers) => loadHtsUnits(prisma.htsRateLine, numbers) });
  // The value blocks show dollars: the same CBP-rate conversion the duty uses.
  // A currency that cannot be converted prints as entered (the estimate
  // then shows dashes and its issue).
  const body = await convertInvoiceValuesToUsd(doc.payload as unknown as AbiDocumentBody).then((c) => c.body).catch(() => doc.payload);
  // Rate column text: exact 10-digit rate line, falling back to the
  // 8-digit parent — same resolution DbHtsRateSource uses.
  const rateText = async (hts: string): Promise<string | null> => {
    const flat = hts.replace(/\D/g, '');
    const rate = (htsNumber: string) => prisma.htsRateLine.findUnique({ where: { htsNumber }, select: { generalRate: true } });
    return ((await rate(flat)) ?? (flat.length === 10 ? await rate(flat.slice(0, 8)) : null))?.generalRate || null;
  };
  const { name, address, phone } = doc.organization;
  return renderEntry7501Pdf({
    doc: { id: doc.id, status: doc.status, onFileUncertain: doc.onFileUncertain, entryNumber: doc.entryNumber, sentAt: doc.sentAt },
    body, estimate, rateText, orgName: name,
    filer: { name, address, phone, filerCode: (await loadOrgCbpConfig(doc.orgId))?.filerCode ?? null },
  });
}
