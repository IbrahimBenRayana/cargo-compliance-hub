/**
 * Golden set: invented companies, places and goods. All names are made up;
 * addresses are plausible, not real. SCACs and port codes are real codes,
 * because the pipeline checks them against reference lists.
 */
import { containerCheckDigit } from '../../iso6346.js';
import type { Container, Line, Party } from './truth.js';

/** Small seeded generator (mulberry32) so every run builds the same set. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
    digits: (n: number) => Array.from({ length: n }, () => Math.floor(next() * 10)).join(''),
  };
}
export type Rng = ReturnType<typeof rng>;

export const p = (
  name: string, address1: string, city: string, country: string, countryName: string,
  extra: Partial<Party> = {},
): Party => ({ name, address1, city, country, countryName, ...extra });

/** Factories and trading companies: sellers and manufacturers. */
export const SUPPLIERS: Party[] = [
  p('Shenzhen Brightway Electronics Co., Ltd.', 'No. 88 Fuhai Avenue, Baoan District', 'Shenzhen', 'CN', 'China', { state: 'Guangdong', zip: '518103' }),
  p('Ningbo Harborline Housewares Co., Ltd.', '216 Jiangnan Road, Beilun', 'Ningbo', 'CN', 'P.R. China', { state: 'Zhejiang', zip: '315800' }),
  p('Qingdao Eastwind Rubber Products Co., Ltd.', '15 Changjiang Middle Road', 'Qingdao', 'CN', 'China', { state: 'Shandong', zip: '266555' }),
  p('Dongguan Silverpine Furniture Manufacturing Ltd.', 'Building 4, Houjie Industrial Park', 'Dongguan', 'CN', 'China', { state: 'Guangdong', zip: '523960' }),
  p('Saigon Lotus Garment Joint Stock Company', 'Lot B2, Tan Thuan Export Processing Zone', 'Ho Chi Minh City', 'VN', 'Vietnam', { zip: '700000' }),
  p('Hai Phong Redriver Footwear Co., Ltd.', 'Km 9, Road 5, An Duong', 'Hai Phong', 'VN', 'Viet Nam'),
  p('Tirupur Cottonfield Exports Private Limited', '42 Avinashi Road, SIDCO Estate', 'Tirupur', 'IN', 'India', { state: 'Tamil Nadu', zip: '641603' }),
  p('Pune Ironbridge Auto Components Pvt. Ltd.', 'Plot 17, Chakan MIDC Phase II', 'Pune', 'IN', 'India', { state: 'Maharashtra', zip: '410501' }),
  p('Kaohsiung Formosa Fasteners Corp.', 'No. 6 Bengong 2nd Road, Gangshan', 'Kaohsiung', 'TW', 'Taiwan', { zip: '820' }),
  p('Busan Hanbit Cable Co., Ltd.', '31 Noksansandan 232-ro, Gangseo-gu', 'Busan', 'KR', 'Republic of Korea', { zip: '46752' }),
  p('Rayong Siamtech Appliances Co., Ltd.', '7/201 Amata City Industrial Estate', 'Rayong', 'TH', 'Thailand', { zip: '21140' }),
  p('Penang Straits Plastics Sdn. Bhd.', 'Plot 55, Bayan Lepas Free Industrial Zone', 'Penang', 'MY', 'Malaysia', { zip: '11900' }),
  p('Dhaka Deltaknit Apparels Ltd.', 'Plot 9, Ashulia Export Zone', 'Dhaka', 'BD', 'Bangladesh', { zip: '1341' }),
  p('Bursa Anadolu Tekstil Sanayi A.S.', 'Organize Sanayi Bolgesi, Mavi Cadde No. 12', 'Bursa', 'TR', 'Turkey', { zip: '16140' }),
  p('Brescia Valtrompia Rubinetterie S.r.l.', 'Via Industriale 24', 'Lumezzane', 'IT', 'Italy', { state: 'BS', zip: '25065' }),
  p('Monterrey Sierra Lighting S.A. de C.V.', 'Av. Industrias 1450, Parque Stiva', 'Apodaca', 'MX', 'Mexico', { state: 'Nuevo Leon', zip: '66600' }),
];

export const BUYERS: Party[] = [
  p('Lakeshore Home Goods Inc.', '2150 West Fulton Street', 'Chicago', 'US', 'USA', { state: 'IL', zip: '60612' }),
  p('Pinecrest Outdoor Supply LLC', '8800 NE Columbia Boulevard', 'Portland', 'US', 'United States', { state: 'OR', zip: '97220' }),
  p('Bluewater Electronics Distribution Corp.', '455 Commerce Drive, Suite 300', 'Edison', 'US', 'USA', { state: 'NJ', zip: '08837' }),
  p('Red Mesa Apparel Group, Inc.', '1201 South Santa Fe Avenue', 'Los Angeles', 'US', 'United States of America', { state: 'CA', zip: '90021' }),
  p('Greatplains Auto Parts Wholesale LLC', '6400 Stockyards Road', 'Fort Worth', 'US', 'USA', { state: 'TX', zip: '76106' }),
  p('Harborview Furniture Imports Inc.', '300 Airport Road', 'High Point', 'US', 'U.S.A.', { state: 'NC', zip: '27260' }),
  p('Summit Ridge Hardware Co.', '77 Industrial Parkway', 'Denver', 'US', 'United States', { state: 'CO', zip: '80216' }),
  p('Coastal Kitchen Brands LLC', '915 Bay Street', 'Savannah', 'US', 'USA', { state: 'GA', zip: '31401' }),
];

export const WAREHOUSES: Party[] = [
  p('Lakeshore Home Goods DC 4', '1001 Remington Boulevard', 'Bolingbrook', 'US', 'USA', { state: 'IL', zip: '60440' }),
  p('Inland Empire Fulfillment Center', '24300 Nandina Avenue', 'Moreno Valley', 'US', 'USA', { state: 'CA', zip: '92551' }),
  p('Garden State Cross-Dock LLC', '50 Mill Road', 'Edison', 'US', 'United States', { state: 'NJ', zip: '08817' }),
  p('Alliance Regional Distribution', '15201 Heritage Parkway', 'Fort Worth', 'US', 'USA', { state: 'TX', zip: '76177' }),
  p('Port City Logistics Warehouse 2', '1 Logistics Way', 'Pooler', 'US', 'USA', { state: 'GA', zip: '31322' }),
];

/** NVOCCs that issue house bills. SCACs here are invented four-letter codes. */
export const FORWARDERS: Array<Party & { scac: string }> = [
  { ...p('Trans-Orient Consolidators Ltd.', 'Room 1208, Shun Hing Square', 'Shenzhen', 'CN', 'China'), scac: 'TOCL' },
  { ...p('Blue Meridian Logistics Co., Ltd.', '18F Harbour Ring Plaza', 'Shanghai', 'CN', 'China'), scac: 'BMLG' },
  { ...p('Mekong Bridge Freight Services', '12 Nguyen Hue Boulevard, District 1', 'Ho Chi Minh City', 'VN', 'Vietnam'), scac: 'MKBF' },
  { ...p('Indus Gateway Shipping Pvt. Ltd.', '501 Marathon Chambers, Andheri East', 'Mumbai', 'IN', 'India'), scac: 'IGSH' },
  { ...p('Pacific Arc Forwarding Inc.', '3F No. 120 Nanjing East Road', 'Taipei', 'TW', 'Taiwan'), scac: 'PAFI' },
];

export const AGENTS: Party[] = [
  p('Golden Tide Shipping Agency', '9 Wharf Road', 'Shanghai', 'CN', 'China'),
  p('Westgate Cargo Agents Inc.', '500 Terminal Avenue', 'Long Beach', 'US', 'USA', { state: 'CA', zip: '90802' }),
  p('Atlantic Reach Logistics LLC', '1200 Port Street', 'Elizabeth', 'US', 'USA', { state: 'NJ', zip: '07201' }),
];

/** Invented line names with real ocean-carrier SCACs (the pipeline checks the code, not the name). */
export const CARRIERS = [
  { name: 'Northsea Container Line', scac: 'MAEU' },
  { name: 'Alpine Mediterranean Shipping', scac: 'MSCU' },
  { name: 'Provence Maritime Lines', scac: 'CMDU' },
  { name: 'Eastern Ocean Shipping', scac: 'COSU' },
  { name: 'Hansa Liner Services', scac: 'HLCU' },
  { name: 'Unity Ocean Express', scac: 'ONEY' },
  { name: 'Evergrove Marine Corp.', scac: 'EGLV' },
] as const;

export const VESSELS = ['NORTHSEA PIONEER', 'ALPINE AURORA', 'PROVENCE STAR', 'EASTERN HARMONY', 'HANSA MERIDIAN', 'UNITY COURAGE', 'EVERGROVE SUMMIT', 'PACIFIC LANTERN'] as const;
export const VOYAGES = ['142E', '0FT5XW1MA', '048W', '2611E', 'NX447R', '017S'] as const;
/** Ports a seller in each country would load at, so a page does not ship Mexican goods from Thailand. */
export const LOADING_PORTS: Record<string, readonly string[]> = {
  CN: ['Shanghai', 'Ningbo', 'Yantian', 'Qingdao'], VN: ['Ho Chi Minh City', 'Haiphong'], IN: ['Nhava Sheva', 'Chennai'],
  TW: ['Kaohsiung'], KR: ['Busan'], TH: ['Laem Chabang'], MY: ['Port Klang'], BD: ['Chittagong'], TR: ['Istanbul'],
  IT: ['Genoa'], MX: ['Manzanillo'],
};

/** US ports with their Schedule D codes (src/data/schedule-d-ports.ts). */
export const DISCHARGE_PORTS = [
  { name: 'Los Angeles, CA', scheduleD: '2704' },
  { name: 'Long Beach, CA', scheduleD: '2709' },
  { name: 'Oakland, CA', scheduleD: '2811' },
  { name: 'Seattle, WA', scheduleD: '3001' },
  { name: 'Tacoma, WA', scheduleD: '3002' },
  { name: 'Savannah, GA', scheduleD: '1703' },
  { name: 'Charleston, SC', scheduleD: '1601' },
  { name: 'Houston, TX', scheduleD: '5301' },
  { name: 'Norfolk, VA', scheduleD: '1401' },
  { name: 'Miami, FL', scheduleD: '5201' },
] as const;

export interface Product {
  description: string;
  /** Exporter-style code: six harmonised digits plus national digits. */
  hs: string;
  unit: string;
  uom: string | null;
  kgEach: number;
  price: number;
}

/** Goods with real six-digit subheadings; digits seven on are the exporter's own. */
export const PRODUCTS: Product[] = [
  { description: 'Laptop computer 14 inch', hs: '8471.30.1000', unit: 'CTNS', uom: 'CTN', kgEach: 9.2, price: 412 },
  { description: "Men's cotton knitted T-shirts", hs: '6109.10.0010', unit: 'CTNS', uom: 'CTN', kgEach: 11.5, price: 86.4 },
  { description: 'Wooden bedroom furniture, flat packed', hs: '9403.50.9080', unit: 'PKGS', uom: 'PKG', kgEach: 38, price: 145 },
  { description: 'USB-C power adapter 65W', hs: '85044014', unit: 'CTNS', uom: 'CTN', kgEach: 7.8, price: 228 },
  { description: 'Plastic storage boxes with lids', hs: '3924.90.0000', unit: 'CTNS', uom: 'CTN', kgEach: 6.4, price: 31.5 },
  { description: 'Steel hexagon bolts M10 x 50 zinc plated', hs: '7318.15.9000', unit: 'PLTS', uom: 'PLT', kgEach: 640, price: 980 },
  { description: 'Plush toys, assorted animals', hs: '9503.00.2100', unit: 'CTNS', uom: 'CTN', kgEach: 4.9, price: 57 },
  { description: "Women's leather ankle boots", hs: '6403.91.1900', unit: 'CTNS', uom: 'CTN', kgEach: 10.3, price: 264 },
  { description: 'Polyester backpacks 25L', hs: '4202.92.0000', unit: 'CTNS', uom: 'CTN', kgEach: 8.1, price: 118 },
  { description: 'LED ceiling light fixtures 24W', hs: '9405.11.0000', unit: 'CTNS', uom: 'CTN', kgEach: 12.6, price: 142 },
  { description: 'Stainless steel cookware sets 10 piece', hs: '7323.93.0000', unit: 'SETS', uom: null, kgEach: 7.4, price: 39.9 },
  { description: 'Brake discs for passenger vehicles', hs: '8708.30.5090', unit: 'PLTS', uom: 'PLT', kgEach: 720, price: 2150 },
  { description: 'Passenger car radial tyres 205/55R16', hs: '4011.10.0000', unit: 'PCS', uom: 'PCS', kgEach: 8.9, price: 34 },
  { description: 'Brass ball valves 1/2 inch', hs: '8481.80.8190', unit: 'BOXES', uom: 'BX', kgEach: 14.2, price: 96 },
  { description: 'HDMI cable assemblies 2 m with connectors', hs: '8544.42.9000', unit: 'CTNS', uom: 'CTN', kgEach: 9.6, price: 74 },
  { description: 'Cotton terry bath towels 70 x 140 cm', hs: '6302.60.0000', unit: 'CTNS', uom: 'CTN', kgEach: 13.8, price: 92 },
  { description: 'Electric convection oven 30L countertop model with rotisserie and accessories', hs: '8516.60.5000', unit: 'CTNS', uom: 'CTN', kgEach: 11.9, price: 48.5 },
  { description: 'Injection moulded polypropylene garden chairs, stackable, UV stabilised', hs: '9401.80.0000', unit: 'PCS', uom: 'PCS', kgEach: 3.1, price: 7.2 },
];

export function makeLine(r: Rng, product: Product, origin: Party, manufacturer: number): Line {
  const quantity = product.uom === 'PLT' ? r.int(4, 18) : r.int(40, 900);
  const gross = Math.round(quantity * product.kgEach * 10) / 10;
  return {
    description: product.description,
    hsPrinted: product.hs,
    hts6: product.hs.replace(/\D/g, '').slice(0, 6),
    origin: origin.country,
    originName: origin.countryName,
    quantity,
    unitPrinted: product.unit,
    uom: product.uom,
    grossKg: gross,
    netKg: Math.round(gross * 0.92 * 10) / 10,
    manufacturer,
    unitPrice: product.price,
    currency: 'USD',
  };
}

const OWNER_PREFIXES = ['MSKU', 'MSCU', 'CMAU', 'CSNU', 'HLXU', 'ONEU', 'EGHU', 'TCLU', 'TGHU', 'FCIU'] as const;

/** A container number with a correct ISO 6346 check digit. */
export function makeContainer(r: Rng): Container {
  const firstTen = `${r.pick(OWNER_PREFIXES)}${r.digits(6)}`;
  return {
    number: `${firstTen}${containerCheckDigit(firstTen)}`,
    seal: `${r.pick(['CN', 'VN', 'HK', 'SL'])}${r.digits(7)}`,
    type: r.pick(['40HC', '40GP', '20GP']),
  };
}

/** Day arithmetic on ISO dates, in UTC. */
export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
