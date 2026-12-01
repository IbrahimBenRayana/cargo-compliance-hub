/**
 * Held-out shipments: invented companies, places and goods. All names are made
 * up; addresses are plausible, not real. This content was written without
 * reference to the reader (no knowledge of its labels, rules or tests), so it
 * cannot lean towards what the reader handles well. Forwarder SCACs are
 * invented four-letter codes; ports and six-digit HS subheadings are real.
 */
import { p, type Product } from './pools.js';
import type { Party } from './truth.js';

/** Factories and trading companies: sellers and manufacturers. */
export const HELD_OUT_SUPPLIERS: Party[] = [
  p('Xiamen Goldenreef Sanitary Ware Co., Ltd.', 'No. 259 Wengjiao Road, Haicang District', 'Xiamen', 'CN', 'China', { state: 'Fujian', zip: '361026' }),
  p('Foshan Shunde Ruobai Electrical Appliance Co., Ltd.', 'No. 12 Keyuan 3rd Road, Ronggui', 'Foshan', 'CN', "People's Republic of China", { address2: 'Shunde District', state: 'Guangdong', zip: '528305' }),
  p('Jiangsu Wanliu Machinery Import & Export Co., Ltd.', '18F, Block B, Jinling Trade Mansion', 'Nanjing', 'CN', 'China', { address2: '96 Zhongshan East Road', state: 'Jiangsu', zip: '210002' }),
  p('Tan Uyen Greenleaf Wood Industries Co., Ltd.', 'Lot C-5, Nam Tan Uyen Industrial Park', 'Tan Uyen', 'VN', 'Vietnam', { state: 'Binh Duong' }),
  p('Bac Giang Thien Phu Plastic Company Limited', 'Lot CN-07, Quang Chau Industrial Park, Viet Yen District', 'Bac Giang', 'VN', 'Viet Nam'),
  p('Rohilkhand Metal Arts LLP', 'A-41 Lakri Fazalpur Industrial Area, Delhi Road', 'Moradabad', 'IN', 'India', { state: 'Uttar Pradesh', zip: '244001' }),
  p('Tung Hoi Merchandising (HK) Limited', 'Unit 1507, 15/F, Wing Shun Industrial Centre', 'Kowloon', 'HK', 'Hong Kong', { address2: '28 Hung To Road, Kwun Tong' }),
  p('PT Anugerah Rotan Samudra', 'Jl. Raya Plumbon No. 88, Kec. Plumbon', 'Cirebon', 'ID', 'Indonesia', { state: 'Jawa Barat', zip: '45155' }),
  p('Chenab Athletic Industries (Pvt.) Ltd.', 'Plot 41-B, Small Industries Estate', 'Sialkot', 'PK', 'Pakistan', { state: 'Punjab', zip: '51310' }),
  p('Lanka Pearlcoast Rubber Products (Pvt) Ltd', 'No. 114 Negombo Road, Ekala', 'Ja-Ela', 'LK', 'Sri Lanka', { zip: '11350' }),
  p('Tonle Thmey Apparel (Cambodia) Co., Ltd.', 'Lot P2-041, Phnom Penh Special Economic Zone', 'Phnom Penh', 'KH', 'Cambodia', { address2: 'National Road No. 4, Khan Kamboul' }),
  p('Senshu Hamono Kogyo Co., Ltd.', '2-4-18 Shukuin-cho Higashi, Sakai-ku', 'Sakai', 'JP', 'Japan', { state: 'Osaka', zip: '590-0955' }),
  p('Brandt & Uhlig Werkzeugfabrik GmbH & Co. KG', 'Lenneper Strasse 87', 'Remscheid', 'DE', 'Germany', { zip: '42855' }),
  p('Ceramica Rocalba, S.L.U.', 'Ctra. Vila-real - Onda, Km 3.5', 'Onda', 'ES', 'Spain', { state: 'Castellon', zip: '12200' }),
  p('Corticeira Monte Sobral, Lda.', 'Rua da Corticeira 310, Zona Industrial', 'Santa Maria de Lamas', 'PT', 'Portugal', { zip: '4535-382' }),
  p('Calcados Serra Bonita Ltda.', 'Rua Bento Goncalves 2450, Bairro Industrial', 'Novo Hamburgo', 'BR', 'Brazil', { state: 'RS', zip: '93310-220' }),
];

export const HELD_OUT_BUYERS: Party[] = [
  p('Three Rivers Tool & Supply Co.', '2700 Smallman Street', 'Pittsburgh', 'US', 'USA', { state: 'PA', zip: '15222' }),
  p('Mesa Verde Home Furnishings, Inc.', '5125 West Buckeye Road', 'Phoenix', 'US', 'United States', { state: 'AZ', zip: '85043' }),
  p('Kettle Moraine Kitchenware LLC', '3200 West Pierce Street', 'Milwaukee', 'US', 'U.S.A.', { state: 'WI', zip: '53215' }),
  p('Chesapeake Bayline Leisure Products Corp.', '880 North Military Highway', 'Norfolk', 'US', 'USA', { state: 'VA', zip: '23502' }),
  p('North Prairie Industrial & Safety Supply Corporation', '5150 Lakeland Avenue North', 'Minneapolis', 'US', 'United States of America', { state: 'MN', zip: '55429' }),
  p('Biscayne Tile & Stone Imports, Inc.', '7250 NW 35th Terrace', 'Miami', 'US', 'USA', { state: 'FL', zip: '33122' }),
  p('Queen City Footwear Group LLC', '4600 Westinghouse Boulevard', 'Charlotte', 'US', 'United States', { state: 'NC', zip: '28273' }),
  p('Hartwell & Finch Trading Co., Inc.', '39 West 37th Street', 'New York', 'US', 'USA', { address2: '9th Floor', state: 'NY', zip: '10018' }),
];

export const HELD_OUT_WAREHOUSES: Party[] = [
  p('Keystone Crossdock Services, Inc.', '181 Fulling Mill Road', 'Middletown', 'US', 'USA', { state: 'PA', zip: '17057' }),
  p('Mesa Verde Home Furnishings Distribution Center', '9494 West Buckeye Road', 'Tolleson', 'US', 'United States', { state: 'AZ', zip: '85353' }),
  p('Heartland Intermodal Warehouse LLC', '30801 West 191st Street', 'Edgerton', 'US', 'USA', { state: 'KS', zip: '66021' }),
  p('Palmetto Import Deconsolidation Center', '210 Trade Zone Drive', 'Summerville', 'US', 'USA', { state: 'SC', zip: '29483' }),
  p('Puget Sound Transload & Storage', '3401 Lincoln Avenue', 'Tacoma', 'US', 'U.S.A.', { state: 'WA', zip: '98421' }),
];

/** NVOCCs that issue house bills. SCACs here are invented four-letter codes. */
export const HELD_OUT_FORWARDERS: Array<Party & { scac: string }> = [
  { ...p('Jade Estuary International Freight Forwarding Co., Ltd.', 'Room 2306, Zhujiang Trade Tower, 371 Huanshi East Road', 'Guangzhou', 'CN', 'China', { state: 'Guangdong', zip: '510095' }), scac: 'JEIF' },
  { ...p('Red Kapok Logistics Co., Ltd.', '5th Floor, 22 Ly Tu Trong Street, Hong Bang District', 'Hai Phong', 'VN', 'Vietnam'), scac: 'RKPL' },
  { ...p('PT Samudra Zamrud Logistik', 'Jl. Yos Sudarso Kav. 33, Sunter Jaya', 'Jakarta Utara', 'ID', 'Indonesia', { zip: '14350' }), scac: 'SZLK' },
  { ...p('Karakoram Ocean Freight (Pvt.) Ltd.', 'Suite 604, Clifton Trade Centre, Block 8, Clifton', 'Karachi', 'PK', 'Pakistan', { zip: '75600' }), scac: 'KOFP' },
  { ...p('Hanse-Kontor Seefracht GmbH', 'Am Sandtorkai 52', 'Hamburg', 'DE', 'Germany', { zip: '20457' }), scac: 'HKSG' },
];

/** First is the origin agent abroad; the other two are destination agents in the United States. */
export const HELD_OUT_AGENTS: Party[] = [
  p('Merlion Quay Shipping Agency Pte. Ltd.', '138 Cecil Street #09-03', 'Singapore', 'SG', 'Singapore', { zip: '069538' }),
  p('Bayport Customs & Cargo Services, Inc.', '16800 Imperial Valley Drive, Suite 250', 'Houston', 'US', 'USA', { state: 'TX', zip: '77060' }),
  p('Cascadia Inbound Cargo Agents LLC', '18000 International Boulevard, Suite 800', 'SeaTac', 'US', 'United States', { state: 'WA', zip: '98188' }),
];

export const HELD_OUT_VESSELS = ['KESTREL BAY', 'GRAND ALTAMIRA', 'ORIENT CEDAR', 'BOREAL EXPRESS', 'CORAL ZENITH', 'MARIT VIKTORIA', 'SOUTHERN ALBATROSS', 'LUCKY DELTA 3'] as const;
export const HELD_OUT_VOYAGES = ['236W', '0MHK3N1PL', 'FJ509A', '1314-082E', '2443N', '061E'] as const;

/** Ports a seller in each country would load at. */
export const HELD_OUT_LOADING_PORTS: Record<string, readonly string[]> = {
  CN: ['Xiamen', 'Shekou', 'Shanghai'], VN: ['Cai Mep', 'Haiphong'], IN: ['Mundra', 'Pipavav'], HK: ['Hong Kong'],
  ID: ['Jakarta', 'Semarang', 'Surabaya'], PK: ['Karachi', 'Port Qasim'], LK: ['Colombo'], KH: ['Sihanoukville'],
  JP: ['Osaka', 'Kobe', 'Yokohama'], DE: ['Hamburg', 'Bremerhaven'], ES: ['Valencia', 'Barcelona'], PT: ['Leixoes', 'Sines'],
  BR: ['Santos', 'Rio Grande'],
};

/** Goods with real six-digit subheadings; digits seven on are the exporter's own. */
export const HELD_OUT_PRODUCTS: Product[] = [
  { description: 'Glazed porcelain floor tiles 600 x 600 mm, rectified, matt finish', hs: '69072100', unit: 'PLTS', uom: 'PLT', kgEach: 1180, price: 612 },
  { description: 'Vitreous china wash basins, wall hung', hs: '6910.10.0000', unit: 'CTNS', uom: 'CTN', kgEach: 15.4, price: 24.5 },
  { description: 'Electric pedestal fans 16 inch', hs: '8414.51.9900', unit: 'CTNS', uom: 'CTN', kgEach: 6.8, price: 19.6 },
  { description: 'Cordless drill driver 18V with two batteries and charger', hs: '84672100', unit: 'CTNS', uom: 'CTN', kgEach: 11.6, price: 148 },
  { description: 'Combination pliers 180 mm', hs: '8203.20.00', unit: 'BOXES', uom: 'BX', kgEach: 16.2, price: 228 },
  { description: 'Stainless steel chef knives 20 cm', hs: '8211.92.0000', unit: 'BOXES', uom: 'BX', kgEach: 9.4, price: 312 },
  { description: 'Rattan armchairs with seat cushions', hs: '94015300', unit: 'PCS', uom: 'PCS', kgEach: 8.2, price: 46 },
  { description: 'Hand stitched footballs size 5', hs: '9506.62.0000', unit: 'CTNS', uom: 'CTN', kgEach: 13.5, price: 165 },
  { description: 'Household latex rubber gloves', hs: '4015.19.90', unit: 'CTNS', uom: 'CTN', kgEach: 12.3, price: 72 },
  { description: "Ladies' cotton denim trousers", hs: '6204.62.4011', unit: 'CTNS', uom: 'CTN', kgEach: 14.1, price: 196.8 },
  { description: 'Wireless optical mouse 2.4 GHz', hs: '8471.60.7100', unit: 'CTNS', uom: 'CTN', kgEach: 9.5, price: 285 },
  { description: "Men's sports shoes, textile uppers and rubber outer soles, assorted sizes", hs: '6404.11.00', unit: 'CTNS', uom: 'CTN', kgEach: 9.1, price: 151.2 },
  { description: 'Natural cork stoppers 44 x 24 mm', hs: '45031010', unit: 'PKGS', uom: 'PKG', kgEach: 4.3, price: 165 },
  { description: 'Porcelain dinner sets 16 piece', hs: '6911.10.1900', unit: 'SETS', uom: null, kgEach: 8.6, price: 17.9 },
  { description: 'Polyethylene refuse sacks 120 L', hs: '39232100', unit: 'CTNS', uom: 'CTN', kgEach: 13.5, price: 19.8 },
  { description: 'Mountain bicycles 26 inch, 21 speed', hs: '8712.00.3000', unit: 'PCS', uom: 'PCS', kgEach: 17.5, price: 96 },
  { description: 'Deep groove ball bearings 6204-2RS', hs: '8482.10.2000', unit: 'PLTS', uom: 'PLT', kgEach: 560, price: 3360 },
  { description: 'Stainless steel kitchen sinks, single bowl with drainer and waste fittings', hs: '73241000', unit: 'CTNS', uom: 'CTN', kgEach: 7.4, price: 31 },
];
