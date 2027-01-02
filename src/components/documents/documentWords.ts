import { formatDay } from '@/lib/calendarDay';
import type { FilingDocuments } from '@/types/documents';
import type { CbpRequest } from '@/types/documentsToCbp';

export const DOCUMENT_TYPES: Record<string, string> = {
  commercial_invoice: 'Commercial invoice', packing_list: 'Packing list', bol: 'Bill of lading', certificate_of_origin: 'Certificate of origin',
  agency: 'Agency document', delivery_order: 'Delivery order', cbp_notice: 'Notice from CBP', other: 'Other',
};
export const typeWords = (type: string) => DOCUMENT_TYPES[type] ?? 'Document';
export const sizeOf = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
export const KEPT_FROM: Record<NonNullable<FilingDocuments['keepUntil']>['from'], string> = { entry: 'the entry', arrival: 'the arrival date', sent: 'the day it was sent' };

export const addedOn = (at: string) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
/** What CBP takes from us (docs/specs/dis.md, "Limits at first"). */
export const goesToCbp = (d: { fileType: string }) => ['application/pdf', 'image/jpeg', 'image/png'].includes(d.fileType);

const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_AT_ONCE = 5;
/** Why these files cannot be added. */
export function refusalOf(files: File[]): string {
  if (files.length > MAX_AT_ONCE) return `Add up to ${MAX_AT_ONCE} files at once.`;
  const big = files.find((f) => f.size > MAX_BYTES);
  if (big) return `${big.name} is over the 10 MB limit.`;
  const empty = files.find((f) => f.size === 0);
  return empty ? `${empty.name} is empty.` : '';
}

/** "the invoices, Dec 28, 2026, request S7P00006102" */
export const requestWords = (r: CbpRequest) =>
  [r.what, r.otherType && `document type ${r.otherType}`, r.askedOn && formatDay(r.askedOn), r.number && `request ${r.number}`].filter(Boolean).join(', ');
