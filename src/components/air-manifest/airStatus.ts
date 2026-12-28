import type { AirHouseStatus } from '@/api/client';

/** What each house AWB status means to a filer. Status follows CBP's answers only. */
export const AIR_STATUS: Record<AirHouseStatus, { label: string; className: string; dot: string }> = {
  DRAFT: { label: 'Draft', className: 'bg-muted text-muted-foreground', dot: 'bg-muted-foreground' },
  SENDING: { label: 'Sending', className: 'bg-blue-50 text-blue-800 dark:bg-blue-950/40 dark:text-blue-200', dot: 'bg-blue-500' },
  SENT: { label: 'Awaiting CBP', className: 'bg-blue-50 text-blue-800 dark:bg-blue-950/40 dark:text-blue-200', dot: 'bg-blue-500' },
  WARNINGS: { label: 'On file, warnings', className: 'bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200', dot: 'bg-amber-500' },
  ON_FILE: { label: 'On file', className: 'bg-green-50 text-green-800 dark:bg-green-950/40 dark:text-green-200', dot: 'bg-green-600' },
  REJECTED: { label: 'Rejected', className: 'bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-200', dot: 'bg-red-600' },
  CANCEL_SENT: { label: 'Cancel sent', className: 'bg-blue-50 text-blue-800 dark:bg-blue-950/40 dark:text-blue-200', dot: 'bg-blue-500' },
  CANCELLED: { label: 'Cancelled', className: 'bg-muted text-muted-foreground', dot: 'bg-muted-foreground' },
};

/** Reasons for amendment (RFA) a house filer is likely to use; CAMIR-Air Line Identifiers, RFA line. */
export const AMENDMENT_OPTIONS: Array<{ code: string; label: string }> = [
  { code: '03', label: '03 · Clerical error per air waybill in files' },
  { code: '16', label: '16 · Error in quantity manifested at origin' },
  { code: '19', label: '19 · Non-critical fields or added data' },
  { code: '01', label: '01 · Not laden aboard per shipper evidence' },
  { code: '02', label: '02 · Laden on a later flight to the U.S.' },
  { code: '05', label: '05 · Duplicated by another air waybill' },
];

export const FSQ_OPTIONS: Array<{ code: string; label: string }> = [
  { code: '05', label: 'Routing, status, agent and current bill' },
  { code: '02', label: 'Current record status' },
  { code: '01', label: 'Routing information' },
  { code: '04', label: 'Retransmit status notifications' },
];

export const awbLabel = (b: { mawbPrefix: string; mawbSerial: string; hawbNumber: string }) =>
  `${b.mawbPrefix}-${b.mawbSerial}`;
