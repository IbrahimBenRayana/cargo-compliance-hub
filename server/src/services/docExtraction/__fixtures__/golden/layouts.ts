/**
 * Golden set: page layouts. Each one fixes the labels a document prints and
 * how the page is arranged. `kind` on a party label says whether the label
 * states the ISF role ('stated') or we would be assuming it ('assumed'),
 * written by hand from the spec's field map so the fixtures do not borrow
 * the pipeline's own table.
 */

export type Font = 'Helvetica' | 'Times-Roman' | 'Courier';
export type DateFormat = 'iso' | 'dmy_text' | 'mdy_text' | 'dmy_num';
export type AddressStyle = 'lines' | 'compact';
export type LabelKind = 'stated' | 'assumed';

interface PageStyle {
  id: string;
  font: Font;
  size: 'LETTER' | 'A4';
  /** Draw a border around each labelled block. */
  boxed: boolean;
  upperCaseLabels: boolean;
  /** "Label: value" on one line instead of the label above the value. */
  inlineLabels: boolean;
  dates: DateFormat;
  address: AddressStyle;
}

export interface BolLayout extends PageStyle {
  house: boolean;
  title: string;
  shipper: string;
  consignee: string;
  notify: string;
  billNo: string;
  /** House bills only: the label for the master bill reference; absent = not printed. */
  masterRef?: string;
  /** Printed SCAC label: the issuer's own code. */
  scac?: string;
  /** Either separate vessel and voyage labels, or one combined cell. */
  vessel?: string;
  voyage?: string;
  vesselVoyage?: { label: string; separator: ' / ' | ' V.' | ' ' };
  portOfLoading: string;
  portOfDischarge: string;
  placeOfDelivery: string;
  etd?: string;
  eta?: string;
  onBoard?: string;
  /** Print the issuer's name and address as a letterhead. */
  issuerLetterhead: boolean;
}

export interface InvoiceLayout extends PageStyle {
  title: string;
  /** null = the seller appears only as an unlabelled letterhead. */
  seller: { label: string | null; kind: LabelKind };
  buyer: { label: string; kind: LabelKind };
  shipTo?: string;
  manufacturer?: string;
  invoiceNo: string;
  invoiceDate: string;
  columns: Array<'line' | 'description' | 'hs' | 'origin' | 'manufacturer' | 'quantity' | 'unit' | 'unitPrice' | 'amount'>;
  columnLabels: { description: string; hs: string; origin: string; manufacturer: string; quantity: string; unit: string };
  /** Header statement used when there is no origin column and every line shares one origin. */
  originStatement?: string;
  repeatHeader: boolean;
}

export interface PackingListLayout extends PageStyle {
  title: string;
  seller: { label: string; kind: LabelKind };
  buyer?: { label: string; kind: LabelKind };
  shipTo?: string;
  manufacturer?: string;
  listNo: string;
  invoiceRef: string;
  columns: Array<'line' | 'description' | 'origin' | 'quantity' | 'unit' | 'net' | 'gross'>;
  columnLabels: { description: string; origin: string; quantity: string; unit: string; net: string; gross: string };
  printsContainers: boolean;
}

const style = (
  id: string, font: Font, size: 'LETTER' | 'A4', boxed: boolean, upperCaseLabels: boolean,
  inlineLabels: boolean, dates: DateFormat, address: AddressStyle,
): PageStyle => ({ id, font, size, boxed, upperCaseLabels, inlineLabels, dates, address });

export const BOL_LAYOUTS: BolLayout[] = [
  {
    ...style('bol-h1', 'Helvetica', 'LETTER', true, true, false, 'dmy_text', 'lines'),
    house: true, title: 'House Bill of Lading', shipper: 'Shipper', consignee: 'Consignee', notify: 'Notify Party',
    billNo: 'B/L No.', masterRef: 'Master B/L No.', vessel: 'Ocean Vessel', voyage: 'Voyage No.',
    portOfLoading: 'Port of Loading', portOfDischarge: 'Port of Discharge', placeOfDelivery: 'Place of Delivery',
    etd: 'ETD', eta: 'ETA', issuerLetterhead: true,
  },
  {
    ...style('bol-h2', 'Times-Roman', 'A4', true, false, false, 'iso', 'lines'),
    house: true, title: 'Bill of Lading for Combined Transport', shipper: 'Shipper / Exporter',
    consignee: 'Consignee (not negotiable unless consigned to order)', notify: 'Notify Party',
    billNo: 'Bill of Lading Number', masterRef: 'MBL No.', scac: 'SCAC Code',
    vesselVoyage: { label: 'Vessel / Voyage', separator: ' / ' },
    portOfLoading: 'Port of Loading', portOfDischarge: 'Port of Discharge', placeOfDelivery: 'Final Destination',
    onBoard: 'Shipped on Board Date', issuerLetterhead: true,
  },
  {
    ...style('bol-h3', 'Courier', 'LETTER', false, true, true, 'mdy_text', 'compact'),
    house: true, title: 'HOUSE BILL OF LADING', shipper: 'Shipper', consignee: 'Consignee', notify: 'Notify',
    billNo: 'HBL No.', vesselVoyage: { label: 'Vessel/Voy', separator: ' V.' },
    portOfLoading: 'POL', portOfDischarge: 'POD', placeOfDelivery: 'Place of Delivery',
    etd: 'Sailing Date', issuerLetterhead: false,
  },
  {
    ...style('bol-h4', 'Helvetica', 'A4', true, false, false, 'dmy_num', 'lines'),
    house: true, title: 'Multimodal Transport Bill of Lading', shipper: 'Consignor', consignee: 'Consigned to',
    notify: 'Notify Address', billNo: 'B/L Number', masterRef: 'Ocean B/L No.',
    vessel: 'Vessel', voyage: 'Voyage', portOfLoading: 'Port of Loading', portOfDischarge: 'Port of Discharge',
    placeOfDelivery: 'Place of Delivery', etd: 'ETD', eta: 'ETA', issuerLetterhead: true,
  },
  {
    ...style('bol-h5', 'Times-Roman', 'LETTER', false, false, true, 'dmy_text', 'lines'),
    house: true, title: 'House Bill of Lading (Draft)', shipper: 'Shipper', consignee: 'Consignee', notify: 'Notify Party',
    billNo: 'House B/L No.', masterRef: 'Master B/L No.', scac: 'SCAC',
    vesselVoyage: { label: 'Vessel and Voyage', separator: ' ' },
    portOfLoading: 'Port of Loading', portOfDischarge: 'Port of Discharge', placeOfDelivery: 'Place of Delivery',
    etd: 'Est. Departure', eta: 'Est. Arrival', issuerLetterhead: true,
  },
  {
    ...style('bol-m1', 'Helvetica', 'LETTER', true, true, false, 'iso', 'lines'),
    house: false, title: 'Bill of Lading', shipper: 'Shipper', consignee: 'Consignee', notify: 'Notify Party',
    billNo: 'B/L No.', scac: 'SCAC', vessel: 'Vessel', voyage: 'Voyage No.',
    portOfLoading: 'Port of Loading', portOfDischarge: 'Port of Discharge', placeOfDelivery: 'Place of Delivery',
    onBoard: 'Laden on Board', issuerLetterhead: true,
  },
  {
    ...style('bol-m2', 'Times-Roman', 'A4', true, false, false, 'dmy_text', 'lines'),
    house: false, title: 'Sea Waybill', shipper: 'Shipper', consignee: 'Consignee', notify: 'Notify Party',
    billNo: 'Waybill No.', vesselVoyage: { label: 'Vessel / Voyage', separator: ' / ' },
    portOfLoading: 'Port of Loading', portOfDischarge: 'Port of Discharge', placeOfDelivery: 'Place of Delivery',
    etd: 'ETD', eta: 'ETA', issuerLetterhead: true,
  },
  {
    ...style('bol-m3', 'Courier', 'LETTER', false, true, true, 'mdy_text', 'compact'),
    house: false, title: 'OCEAN BILL OF LADING', shipper: 'Shipper', consignee: 'Consignee', notify: 'Notify Party',
    billNo: 'Bill of Lading No.', vessel: 'Vessel', voyage: 'Voyage',
    portOfLoading: 'Port of Loading', portOfDischarge: 'Port of Discharge', placeOfDelivery: 'Place of Delivery',
    etd: 'Sailing Date', issuerLetterhead: true,
  },
];

const COLS = { description: 'Description of Goods', hs: 'HS Code', origin: 'Country of Origin', manufacturer: 'Manufacturer', quantity: 'Quantity', unit: 'Unit' };

export const INVOICE_LAYOUTS: InvoiceLayout[] = [
  {
    ...style('inv-1', 'Helvetica', 'LETTER', true, false, false, 'iso', 'lines'),
    title: 'Commercial Invoice', seller: { label: 'Seller', kind: 'stated' }, buyer: { label: 'Buyer', kind: 'stated' },
    shipTo: 'Ship To', manufacturer: 'Manufacturer', invoiceNo: 'Invoice No.', invoiceDate: 'Invoice Date',
    columns: ['line', 'description', 'hs', 'origin', 'quantity', 'unit', 'unitPrice', 'amount'],
    columnLabels: COLS, repeatHeader: true,
  },
  {
    ...style('inv-2', 'Times-Roman', 'A4', false, true, false, 'dmy_text', 'lines'),
    title: 'COMMERCIAL INVOICE', seller: { label: null, kind: 'assumed' }, buyer: { label: 'Sold To', kind: 'stated' },
    shipTo: 'Deliver To', invoiceNo: 'Invoice Number', invoiceDate: 'Date',
    columns: ['description', 'hs', 'quantity', 'unit', 'unitPrice', 'amount'],
    columnLabels: { ...COLS, description: 'Description', hs: 'H.S. Code', quantity: 'Qty' },
    originStatement: 'Country of Origin', repeatHeader: false,
  },
  {
    ...style('inv-3', 'Courier', 'LETTER', false, true, true, 'mdy_text', 'compact'),
    title: 'INVOICE', seller: { label: 'Exporter', kind: 'assumed' }, buyer: { label: 'Bill To', kind: 'assumed' },
    shipTo: 'Ship To', manufacturer: 'Manufacturer', invoiceNo: 'Inv. No.', invoiceDate: 'Inv. Date',
    columns: ['line', 'description', 'hs', 'origin', 'manufacturer', 'quantity', 'unit', 'amount'],
    columnLabels: { ...COLS, hs: 'HTS', origin: 'Origin', quantity: 'Qty', unit: 'UOM' }, repeatHeader: true,
  },
  {
    ...style('inv-4', 'Helvetica', 'A4', true, true, false, 'dmy_num', 'lines'),
    title: 'Commercial Invoice', seller: { label: 'Vendor', kind: 'stated' }, buyer: { label: 'Purchaser', kind: 'stated' },
    shipTo: 'Delivery Address', manufacturer: 'Producer', invoiceNo: 'Invoice No.', invoiceDate: 'Invoice Date',
    columns: ['line', 'description', 'hs', 'origin', 'manufacturer', 'quantity', 'unit', 'unitPrice', 'amount'],
    columnLabels: { ...COLS, hs: 'Tariff No.', origin: 'Made in' }, repeatHeader: true,
  },
  {
    ...style('inv-5', 'Times-Roman', 'LETTER', true, false, false, 'iso', 'lines'),
    title: 'Proforma / Commercial Invoice', seller: { label: 'Sold By', kind: 'stated' }, buyer: { label: 'Customer', kind: 'assumed' },
    manufacturer: 'Factory', invoiceNo: 'Invoice #', invoiceDate: 'Date of Issue',
    columns: ['description', 'hs', 'origin', 'quantity', 'unit', 'unitPrice', 'amount'],
    columnLabels: { ...COLS, description: 'Goods', origin: 'Origin' }, repeatHeader: false,
  },
  {
    ...style('inv-6', 'Helvetica', 'LETTER', false, false, true, 'dmy_text', 'compact'),
    title: 'Commercial Invoice', seller: { label: 'Seller', kind: 'stated' }, buyer: { label: 'Buyer', kind: 'stated' },
    shipTo: 'Ship To', manufacturer: 'Supplier', invoiceNo: 'Invoice No.', invoiceDate: 'Date',
    columns: ['line', 'description', 'quantity', 'unit', 'unitPrice', 'amount'],
    columnLabels: COLS, repeatHeader: true,
  },
];

const PCOLS = { description: 'Description of Goods', origin: 'Country of Origin', quantity: 'Quantity', unit: 'Unit', net: 'Net Weight (KG)', gross: 'Gross Weight (KG)' };

export const PACKING_LIST_LAYOUTS: PackingListLayout[] = [
  {
    ...style('pl-1', 'Helvetica', 'LETTER', true, false, false, 'iso', 'lines'),
    title: 'Packing List', seller: { label: 'Seller', kind: 'stated' }, buyer: { label: 'Buyer', kind: 'stated' },
    shipTo: 'Ship To', listNo: 'Packing List No.', invoiceRef: 'Invoice No.',
    columns: ['line', 'description', 'quantity', 'unit', 'net', 'gross'], columnLabels: PCOLS, printsContainers: true,
  },
  {
    ...style('pl-2', 'Times-Roman', 'A4', false, true, false, 'dmy_text', 'lines'),
    title: 'PACKING LIST', seller: { label: 'Shipper', kind: 'assumed' }, shipTo: 'Deliver To',
    listNo: 'P/L No.', invoiceRef: 'Ref. Invoice',
    columns: ['description', 'origin', 'quantity', 'unit', 'gross'],
    columnLabels: { ...PCOLS, description: 'Description', origin: 'Origin', gross: 'G.W. (KGS)' }, printsContainers: false,
  },
  {
    ...style('pl-3', 'Courier', 'LETTER', false, true, true, 'mdy_text', 'compact'),
    title: 'PACKING LIST / WEIGHT NOTE', seller: { label: 'Exporter', kind: 'assumed' }, buyer: { label: 'Sold To', kind: 'stated' },
    manufacturer: 'Manufacturer', listNo: 'List No.', invoiceRef: 'Invoice No.',
    columns: ['line', 'description', 'quantity', 'unit', 'net', 'gross'],
    columnLabels: { ...PCOLS, quantity: 'Qty', unit: 'UOM', net: 'N.W. KG', gross: 'G.W. KG' }, printsContainers: true,
  },
  {
    ...style('pl-4', 'Helvetica', 'A4', true, true, false, 'dmy_num', 'lines'),
    title: 'Packing List', seller: { label: 'Vendor', kind: 'stated' }, buyer: { label: 'Buyer', kind: 'stated' },
    shipTo: 'Delivery Address', listNo: 'Packing List No.', invoiceRef: 'Invoice No.',
    columns: ['line', 'description', 'origin', 'quantity', 'unit', 'net', 'gross'],
    columnLabels: { ...PCOLS, origin: 'Made in' }, printsContainers: true,
  },
];

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** An ISO date as the layout prints it. */
export function printDate(iso: string, format: DateFormat): string {
  const [y, m, d] = iso.split('-').map(Number);
  switch (format) {
    case 'iso': return iso;
    case 'dmy_text': return `${String(d).padStart(2, '0')} ${MONTHS[m - 1]} ${y}`;
    case 'mdy_text': return `${MONTHS[m - 1][0]}${MONTHS[m - 1].slice(1).toLowerCase()} ${d}, ${y}`;
    case 'dmy_num': return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
  }
}

/** A numeric day/month date reads two ways unless the day is above 12: never Filled when it does. */
export function dateIsAmbiguous(iso: string, format: DateFormat): boolean {
  if (format !== 'dmy_num') return false;
  const [, m, d] = iso.split('-').map(Number);
  return d <= 12 && d !== m;
}
