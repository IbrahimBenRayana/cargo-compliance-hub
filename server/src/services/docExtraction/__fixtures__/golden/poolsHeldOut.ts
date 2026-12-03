/**
 * Held-out shipments, fourth set: invented companies, places and goods. All
 * names are made up; addresses are plausible, not real. This content was
 * written without reference to the reader (no knowledge of its labels, rules
 * or tests) and without modelling entries on the earlier pools. Forwarder
 * SCACs are invented four-letter codes; ports and six-digit HS subheadings
 * are real.
 */
import { p, type Product } from './pools.js';
import type { Party } from './truth.js';

/** Factories and trading companies: sellers and manufacturers. */
export const HELD_OUT_SUPPLIERS: Party[] = [
  p('Xiamen Jimei Luyuan Sanitary Ware Technology Co., Ltd.', 'Building 3, No. 269 Tianyang Road, Jimei North Industrial Zone, Jimei District', 'Xiamen', 'CN', 'P.R. China', { state: 'Fujian', zip: '361021' }),
  p('Yuan Shuo Precision Industrial Co., Ltd.', 'No. 152, Sec. 2, Zhongshan Rd., Tanzi Dist.', 'Taichung City', 'TW', 'Taiwan (R.O.C.)', { zip: '427' }),
  p('Tan Uyen Phat Wood Industry Company Limited', 'Lot C-4B-CN, My Phuoc 3 Industrial Park, Thoi Hoa Ward', 'Ben Cat Town', 'VN', 'Vietnam', { state: 'Binh Duong Province' }),
  p('Ramganga Metal Kraft Exports LLP', 'Khasra No. 412, Lakri Fazalpur Industrial Area, Delhi Road', 'Moradabad', 'IN', 'India', { state: 'Uttar Pradesh', zip: '244001' }),
  p('Tonle Bassac Apparel (Cambodia) Co., Ltd.', 'National Road No. 4, Phum Trapeang Kol, Sangkat Kantaok, Khan Kamboul', 'Phnom Penh', 'KH', 'Kingdom of Cambodia'),
  p('Sugbo Sunripe Fruit Processing Corporation', 'H. Abellana Street, Barangay Canduman', 'Mandaue City', 'PH', 'Philippines', { state: 'Cebu', zip: '6014' }),
  p('Mahachai Sakorn Seafood Canning Co., Ltd.', '39/12 Moo 2, Rama 2 Road, Tambon Bang Krachao, Amphoe Mueang', 'Samut Sakhon', 'TH', 'Thailand', { zip: '74000' }),
  p('Aceites Sierra de Cazorla del Sur, S.L.', 'Poligono Industrial Los Olivares, Calle Beas de Segura, Parcela 14', 'Jaen', 'ES', 'Spain', { zip: '23009' }),
  p('Meble Warmia Sp. z o.o.', 'ul. Olsztynska 19', 'Dobre Miasto', 'PL', 'Poland', { zip: '11-040' }),
  p('Savonnerie du Pays de Grasse SARL', '48 Route de la Paoute, Z.I. du Carre', 'Grasse', 'FR', 'France', { zip: '06130' }),
  p('Van der Heijden & Zn. Bloembollenexport B.V.', 'Heereweg 347', 'Lisse', 'NL', 'The Netherlands', { zip: '2161 BL' }),
  p('Trentham Lea Fine Bone China Limited', 'Unit 6, Sneyd Hill Trading Estate', 'Stoke-on-Trent', 'GB', 'United Kingdom', { address2: 'Nile Street, Burslem', state: 'Staffordshire', zip: 'ST6 2BD' }),
  p('Exportadora de Cafe Nevado del Quindio S.A.S.', 'Km 2 Via Armenia - La Tebaida, Bodega 6', 'Armenia', 'CO', 'Colombia', { state: 'Quindio', zip: '630001' }),
  p('Vina Quebrada de Alhue Limitada', 'Camino Padre Hurtado 4850, Parcela 12', 'Buin', 'CL', 'Chile', { state: 'Region Metropolitana' }),
  p('Borg El Arab Spinning & Home Textiles S.A.E.', 'Plot 114, Block 7, Third Industrial Zone', 'New Borg El Arab City', 'EG', 'Egypt', { state: 'Alexandria', zip: '21934' }),
  p('Alstonville Plateau Macadamia Processors Pty Ltd', '148 Lindendale Road', 'Alstonville', 'AU', 'Australia', { state: 'NSW', zip: '2477' }),
];

export const HELD_OUT_BUYERS: Party[] = [
  p('Blue River Plumbing & Bath Supply Co.', '1601 Guinotte Avenue', 'Kansas City', 'US', 'USA', { state: 'MO', zip: '64120' }),
  p('Wasatch Bench Tool & Fastener, LLC', '1875 South 4130 West', 'Salt Lake City', 'US', 'United States', { address2: 'Suite C', state: 'UT', zip: '84104' }),
  p('Bayou Lafourche Specialty Foods, Inc.', '900 Tchoupitoulas Street', 'New Orleans', 'US', 'U.S.A.', { state: 'LA', zip: '70130' }),
  p('Three Rivers Hardware Wholesale Co.', 'P.O. Box 2284', 'Pittsburgh', 'US', 'USA', { state: 'PA', zip: '15230' }),
  p('Cumberland Bend Denim Co. LLC', '700 Cowan Street, Unit 4', 'Nashville', 'US', 'United States of America', { state: 'TN', zip: '37207' }),
  p('Peachtree Cellars Wine Importers, Inc.', '1950 Marietta Boulevard NW', 'Atlanta', 'US', 'USA', { state: 'GA', zip: '30318' }),
  p('Jack London Green Coffee Traders', '385 Embarcadero West', 'Oakland', 'US', 'United States', { state: 'CA', zip: '94607' }),
  p('Casco Bay Home & Table, Inc.', '82 Hanover Street', 'Portland', 'US', 'USA', { address2: '2nd Floor', state: 'ME', zip: '04101' }),
];

export const HELD_OUT_WAREHOUSES: Party[] = [
  p('Grapevine Pass Distribution Center', '4501 Industrial Parkway Drive', 'Lebec', 'US', 'USA', { state: 'CA', zip: '93243' }),
  p('Anson Crossdock Services, LLC', '4750 Albert S White Drive', 'Whitestown', 'US', 'United States', { address2: 'Building B, Doors 14-22', state: 'IN', zip: '46075' }),
  p('Morgans Point Bonded Storage, Inc.', '1302 South 16th Street', 'La Porte', 'US', 'USA', { state: 'TX', zip: '77571' }),
  p('Conodoguinet Valley Fulfillment Co.', '1485 Dennison Circle', 'Carlisle', 'US', 'U.S.A.', { state: 'PA', zip: '17015' }),
  p('Puyallup Valley Distribution Services LLC', '1800 140th Avenue East', 'Sumner', 'US', 'USA', { state: 'WA', zip: '98390' }),
];

/** NVOCCs that issue house bills. SCACs here are invented four-letter codes. */
export const HELD_OUT_FORWARDERS: Array<Party & { scac: string }> = [
  { ...p('Minjiang Ocean Consolidation (Xiamen) Co., Ltd.', 'Room 1203, Haifu Centre Tower B, No. 599 Sishui Road, Huli District', 'Xiamen', 'CN', 'China', { state: 'Fujian', zip: '361006' }), scac: 'MJOX' },
  { ...p('Song Han Logistics Joint Stock Company', '5th Floor, 39B Truong Son Street, Ward 4, Tan Binh District', 'Ho Chi Minh City', 'VN', 'Viet Nam'), scac: 'SHLJ' },
  { ...p('Waalhaven Overzee Expeditie B.V.', 'Waalhaven Z.z. 19', 'Rotterdam', 'NL', 'Netherlands', { zip: '3089 JH' }), scac: 'WOEX' },
  { ...p('Baltyk Spedycja Morska Sp. z o.o.', 'ul. Indyjska 13', 'Gdynia', 'PL', 'Poland', { zip: '81-336' }), scac: 'BSMG' },
  { ...p('Agencia de Carga Cordillera Sur SpA', 'Av. Apoquindo 4501, Oficina 1204, Las Condes', 'Santiago', 'CL', 'Chile'), scac: 'ACSU' },
];

/** First is the origin agent abroad; the other two are destination agents in the United States. */
export const HELD_OUT_AGENTS: Party[] = [
  p('Andaman Pearl Shipping Agency Co., Ltd.', '88/14 Moo 10, Sukhumvit Road, Tambon Thung Sukhla, Amphoe Si Racha', 'Chon Buri', 'TH', 'Thailand', { zip: '20230' }),
  p('Chesapeake Narrows Cargo Agents, Inc.', '2700 Broening Highway, Suite 110', 'Baltimore', 'US', 'USA', { state: 'MD', zip: '21222' }),
  p('Stranahan River Marine Agents, Inc.', '1850 Eller Drive', 'Fort Lauderdale', 'US', 'United States', { address2: 'Suite 302', state: 'FL', zip: '33316' }),
];

export const HELD_OUT_VESSELS = ['MERETE SOLVANG', 'CABO SAN VICENTE', 'HUA HANG 62', 'TASMAN KESTREL', 'AL WAKRAH BAY', 'BRENDAN EXPRESS', 'ORINOCO TRADER', 'CHAO PHRAYA BRIDGE'] as const;
export const HELD_OUT_VOYAGES = ['061W', 'FY502R', '0PG9KE1NC', '1294-038W', 'S417', '2503N'] as const;

/** Ports a seller in each country would load at. */
export const HELD_OUT_LOADING_PORTS: Record<string, readonly string[]> = {
  CN: ['Xiamen', 'Fuzhou', 'Shanghai'], TW: ['Taichung', 'Kaohsiung', 'Keelung'], VN: ['Cai Mep', 'Ho Chi Minh City'],
  IN: ['Mundra', 'Nhava Sheva', 'Pipavav'], KH: ['Sihanoukville'], PH: ['Cebu', 'Manila'],
  TH: ['Laem Chabang', 'Bangkok'], ES: ['Algeciras', 'Valencia'], PL: ['Gdansk', 'Gdynia'],
  FR: ['Fos-sur-Mer', 'Le Havre'], NL: ['Rotterdam'], GB: ['Felixstowe', 'Liverpool', 'Southampton'],
  CO: ['Buenaventura', 'Cartagena'], CL: ['San Antonio', 'Valparaiso'], EG: ['Alexandria', 'Port Said', 'Damietta'],
  AU: ['Brisbane', 'Sydney'],
};

/** Goods with real six-digit subheadings; digits seven on are the exporter's own. */
export const HELD_OUT_PRODUCTS: Product[] = [
  { description: 'Vitreous china one-piece toilets, elongated bowl, dual flush, soft close seat included', hs: '6910.10.0000', unit: 'PCS', uom: 'PCS', kgEach: 43.5, price: 96 },
  { description: 'Pneumatic impact wrenches 1/2 inch square drive, twin hammer', hs: '8467.11.00', unit: 'PCS', uom: 'PCS', kgEach: 2.6, price: 58 },
  { description: 'Deep groove ball bearings 6204-2RS', hs: '84821020', unit: 'BOXES', uom: 'BX', kgEach: 21.5, price: 185 },
  { description: 'Acacia wood extendable dining tables 180/240 cm, knocked down', hs: '9403.60.8081', unit: 'PKGS', uom: 'PKG', kgEach: 46, price: 128 },
  { description: 'Hand engraved brass flower vases 30 cm, antique finish', hs: '8306.29.00', unit: 'CTNS', uom: 'CTN', kgEach: 9.8, price: 142 },
  { description: "Men's denim jeans, 5 pocket, 98% cotton 2% elastane", hs: '6203.42.4011', unit: 'CTNS', uom: 'CTN', kgEach: 14.6, price: 228 },
  { description: 'Dried mango slices, 100 g pouches x 50', hs: '0804.50.8010', unit: 'CTNS', uom: 'CTN', kgEach: 5.9, price: 61 },
  { description: 'Desiccated coconut, fine grade, 25 kg multiwall bags', hs: '0801.11.0000', unit: 'PLTS', uom: 'PLT', kgEach: 1040, price: 2900 },
  { description: 'Canned tuna chunks in spring water, 185 g x 48 tins', hs: '16041411', unit: 'CTNS', uom: 'CTN', kgEach: 11.2, price: 47.5 },
  { description: 'Extra virgin olive oil, 500 ml glass bottles x 12', hs: '1509.20.0000', unit: 'CTNS', uom: 'CTN', kgEach: 11.4, price: 66 },
  { description: 'Oak veneer kitchen base cabinets, ready to assemble', hs: '9403.40.9060', unit: 'PKGS', uom: 'PKG', kgEach: 31.5, price: 88 },
  { description: 'Toilet soap bars 100 g, lavender, vegetable oil base', hs: '3401.11.50', unit: 'CTNS', uom: 'CTN', kgEach: 10.6, price: 39 },
  { description: 'Tulip bulbs, dormant, size 12/+', hs: '0601.10.1500', unit: 'PLTS', uom: 'PLT', kgEach: 430, price: 3150 },
  { description: 'Fine bone china dinner sets, 20 piece, gold rim', hs: '69111010', unit: 'SETS', uom: null, kgEach: 9.2, price: 74 },
  { description: 'Green coffee beans, Arabica Excelso EP, 70 kg jute bags', hs: '0901.11.9000', unit: 'PKGS', uom: 'PKG', kgEach: 70.6, price: 415 },
  { description: 'Red wine Cabernet Sauvignon 2024, 750 ml x 12', hs: '2204.21.5040', unit: 'CTNS', uom: 'CTN', kgEach: 15.8, price: 52 },
  { description: 'Cotton percale sheet sets, queen, white, 300 thread count, 4 piece', hs: '6302.31.9020', unit: 'SETS', uom: null, kgEach: 2.3, price: 21.5 },
  { description: 'Raw macadamia kernels style 1, 11.34 kg vacuum packed cartons', hs: '0802.62.0000', unit: 'CTNS', uom: 'CTN', kgEach: 12.1, price: 238 },
];
