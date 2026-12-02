/**
 * Held-out shipments, third set: invented companies, places and goods. All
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
  p('Jiangmen Xinhui Hengyue Stainless Steel Products Co., Ltd.', 'No. 18 Jinguzhou Avenue East, Huicheng Subdistrict, Xinhui District', 'Jiangmen', 'CN', 'China', { state: 'Guangdong', zip: '529100' }),
  p('Brilliant Harvest International (HK) Co., Limited', 'Flat B, 9/F, Wing Hong Factory Building', 'Kowloon', 'HK', 'Hong Kong', { address2: '18 Hung To Road, Kwun Tong' }),
  p('Echigo Yukishiro Metal Works Co., Ltd.', '1412-3 Koike', 'Tsubame-shi', 'JP', 'Japan', { state: 'Niigata', zip: '959-1276' }),
  p('PT Anugerah Rimba Jepara Furnindo', 'Jl. Raya Jepara-Kudus Km. 11, Desa Ngabul, Kec. Tahunan', 'Jepara', 'ID', 'Indonesia', { state: 'Jawa Tengah', zip: '59428' }),
  p('Zarghoon Sports Industries (Pvt.) Ltd.', 'Plot No. 27-B, Small Industries Estate, Shahabpura Road', 'Sialkot', 'PK', 'Pakistan', { zip: '51310' }),
  p('Maha Oya Elastomers Lanka (Private) Limited', 'Lot 42, Biyagama Export Processing Zone', 'Malwana', 'LK', 'Sri Lanka', { address2: 'Walgama', zip: '11670' }),
  p('Najmat Al Sahel Plastic Industries L.L.C', 'Shed No. 7, Industrial Area 13', 'Sharjah', 'AE', 'U.A.E.', { address2: 'P.O. Box 31406' }),
  p('Umgeni Ridge Castings (Pty) Ltd', '14 Monza Road, Westmead', 'Pinetown', 'ZA', 'South Africa', { state: 'KwaZulu-Natal', zip: '3610' }),
  p('Athi Plains Cordage Mills Ltd.', 'Lunga Lunga Road, Industrial Area', 'Nairobi', 'KE', 'Kenya', { address2: 'P.O. Box 41873', zip: '00100' }),
  p('Motores Serra do Itaqui Industria e Comercio Ltda.', 'Rua Joao Scalabrini, 1420, Bairro Sao Ciro', 'Caxias do Sul', 'BR', 'Brasil', { state: 'RS', zip: '95057-290' }),
  p('Procesadora Andina Sumaq Pacha S.A.C.', 'Av. Los Frutales 419, Urb. Industrial Santa Rosa', 'Lima', 'PE', 'Peru', { address2: 'Ate' }),
  p('Gebr. Winterscheidt Werkzeugfabrik GmbH & Co. KG', 'Lenneper Strasse 62', 'Remscheid', 'DE', 'Germany', { zip: '42855' }),
  p('Corticeira Monte do Sobral, S.A.', 'Rua do Alto do Picao, 310', 'Santa Maria de Lamas', 'PT', 'Portugal', { zip: '4535-412' }),
  p('Sklarny Jizerske Podhuri s.r.o.', 'Prumyslova 1127/9', 'Jablonec nad Nisou', 'CZ', 'Czech Republic', { zip: '466 01' }),
  p('Tidan Mekaniska Verkstad AB', 'Industrigatan 7', 'Tibro', 'SE', 'Sweden', { zip: '543 50' }),
  p('Kotare Ridge Apiaries', '212 Maungatapu Road', 'Tauranga', 'NZ', 'New Zealand', { address2: 'RD 3', zip: '3173' }),
];

export const HELD_OUT_BUYERS: Party[] = [
  p('Kent Valley Cycle & Fitness Distributors, Inc.', '7820 South 212th Street', 'Kent', 'US', 'USA', { state: 'WA', zip: '98032' }),
  p('North Loop Provisions Co.', '2500 Broadway Street NE', 'Minneapolis', 'US', 'United States', { address2: 'Suite 140', state: 'MN', zip: '55413' }),
  p('Saguaro Flats Tile & Stone Supply, Inc.', '4747 West Buckeye Road', 'Phoenix', 'US', 'USA', { state: 'AZ', zip: '85043' }),
  p('Biscayne Trade Winds Import Corp.', '8300 NW 25th Street', 'Doral', 'US', 'U.S.A.', { address2: 'Bay 12', state: 'FL', zip: '33122' }),
  p('Wando Creek Medical Supply LLC', '4500 Leeds Avenue, Suite 210', 'North Charleston', 'US', 'United States', { state: 'SC', zip: '29405' }),
  p('Tolliver & Hahn Industrial Sales', '2240 Hanover Avenue', 'Allentown', 'US', 'USA', { state: 'PA', zip: '18109' }),
  p('Gowanus Flats Wholesale Inc.', '68 35th Street', 'Brooklyn', 'US', 'United States of America', { address2: '4th Floor, Unit B412', state: 'NY', zip: '11232' }),
  p('Menomonee Valley Ag & Baling Supply Co.', '1433 West Canal Street', 'Milwaukee', 'US', 'USA', { state: 'WI', zip: '53233' }),
];

export const HELD_OUT_WAREHOUSES: Party[] = [
  p('Nansemond Commerce Park Distribution LLC', '1570 Pruden Boulevard', 'Suffolk', 'US', 'USA', { state: 'VA', zip: '23434' }),
  p('Sunflower Intermodal Logistics Center', '30800 West 191st Street', 'Edgerton', 'US', 'United States', { state: 'KS', zip: '66021' }),
  p('Farmington Valley Fulfillment, Inc.', '875 Day Hill Road', 'Windsor', 'US', 'USA', { state: 'CT', zip: '06095' }),
  p('Borderplex Crossdock & Storage', '2700 Airport Road', 'Santa Teresa', 'US', 'USA', { state: 'NM', zip: '88008' }),
  p('Verdigris River Bonded Warehouse Co.', '5350 Cimarron Road', 'Catoosa', 'US', 'U.S.A.', { state: 'OK', zip: '74015' }),
];

/** NVOCCs that issue house bills. SCACs here are invented four-letter codes. */
export const HELD_OUT_FORWARDERS: Array<Party & { scac: string }> = [
  { ...p('Tsing Ma Global Consolidators Limited', 'Unit 1507, 15/F, Wang Kwong Commercial Tower', 'Kowloon', 'HK', 'Hong Kong', { address2: '41 Wang Chiu Road, Kowloon Bay' }), scac: 'TMGK' },
  { ...p('Tanjong Rhu Freight Systems Pte. Ltd.', '26 Pandan Loop #04-02', 'Singapore', 'SG', 'Singapore', { zip: '128244' }), scac: 'TRFS' },
  { ...p('Elbkontor Seefracht GmbH', 'Am Sandtorkai 48', 'Hamburg', 'DE', 'Germany', { zip: '20457' }), scac: 'EKSG' },
  { ...p('Khor Al Noor Shipping & Logistics L.L.C', 'Office 904, Al Rais Business Centre, Khalid Bin Al Waleed Road', 'Dubai', 'AE', 'United Arab Emirates', { address2: 'P.O. Box 122847' }), scac: 'KANL' },
  { ...p('Baixada Santista Cargas Internacionais Ltda.', 'Rua Quinze de Novembro, 137, 6 andar, Centro', 'Santos', 'BR', 'Brazil', { state: 'SP', zip: '11010-151' }), scac: 'BSCI' },
];

/** First is the origin agent abroad; the other two are destination agents in the United States. */
export const HELD_OUT_AGENTS: Party[] = [
  p('Serendib Coastline Agencies (Pvt) Ltd', 'Level 5, No. 46 Vauxhall Lane', 'Colombo 02', 'LK', 'Sri Lanka', { zip: '00200' }),
  p('Lynnhaven Marine Agency, Inc.', '150 Boush Street, Suite 804', 'Norfolk', 'US', 'USA', { state: 'VA', zip: '23510' }),
  p('Idlewild Gateway Cargo Services Inc.', '149-09 183rd Street', 'Jamaica', 'US', 'United States', { address2: 'Suite 201', state: 'NY', zip: '11413' }),
];

export const HELD_OUT_VESSELS = ['CALLISTO VENTURE', 'RIO JACUIPE', 'KATTEGAT HERON', 'ZHONG LIAN 18', 'THEKLA BORCHERT', 'DANAH GULF', 'MOUNT KINANGOP', 'NUSA CENDANA'] as const;
export const HELD_OUT_VOYAGES = ['519W', 'MZ446A', '0GT7HN1PL', '0321-077E', '236S', '24019E'] as const;

/** Ports a seller in each country would load at (the Czech Republic is landlocked and ships through the German North Sea ports). */
export const HELD_OUT_LOADING_PORTS: Record<string, readonly string[]> = {
  CN: ['Nansha', 'Shekou', 'Yantian'], HK: ['Hong Kong'], JP: ['Yokohama', 'Tokyo', 'Kobe'],
  ID: ['Semarang', 'Jakarta', 'Surabaya'], PK: ['Karachi', 'Port Qasim'], LK: ['Colombo'],
  AE: ['Jebel Ali', 'Khor Fakkan'], ZA: ['Durban', 'Cape Town', 'Port Elizabeth'], KE: ['Mombasa'],
  BR: ['Santos', 'Rio Grande', 'Itajai'], PE: ['Callao', 'Paita'], DE: ['Hamburg', 'Bremerhaven'],
  PT: ['Leixoes', 'Lisbon', 'Sines'], CZ: ['Hamburg', 'Bremerhaven'], SE: ['Gothenburg', 'Helsingborg'],
  NZ: ['Tauranga', 'Auckland', 'Napier'],
};

/** Goods with real six-digit subheadings; digits seven on are the exporter's own. */
export const HELD_OUT_PRODUCTS: Product[] = [
  { description: 'Stainless steel kitchen sinks, single bowl undermount, 760 x 450 mm, with strainer and clips', hs: '7324.10.0000', unit: 'CTNS', uom: 'CTN', kgEach: 11.6, price: 58 },
  { description: 'Glazed porcelain floor tiles 600 x 600 mm', hs: '69072100', unit: 'PLTS', uom: 'PLT', kgEach: 1265, price: 420 },
  { description: 'Mountain bicycles 26 inch, 21 speed', hs: '8712.00.30', unit: 'CTNS', uom: 'CTN', kgEach: 17.8, price: 86 },
  { description: 'Quartz analog wristwatches, steel case', hs: '9102.11.0000', unit: 'PCS', uom: 'PCS', kgEach: 0.14, price: 8.6 },
  { description: 'Chef knives 210 mm, molybdenum vanadium steel blade, pakkawood handle, gift boxed', hs: '8211.92.00', unit: 'PCS', uom: 'PCS', kgEach: 0.42, price: 31 },
  { description: 'Pressed glass beads 6 mm, assorted colours', hs: '70181000', unit: 'BOXES', uom: 'BX', kgEach: 14.8, price: 265 },
  { description: 'Hand woven rattan storage baskets, set of 3', hs: '4602.12.0000', unit: 'SETS', uom: null, kgEach: 3.4, price: 17.5 },
  { description: 'Hand stitched soccer balls size 5', hs: '95066210', unit: 'CTNS', uom: 'CTN', kgEach: 11.5, price: 162 },
  { description: 'Mayo surgical scissors 14.5 cm straight', hs: '9018.90.90', unit: 'BOXES', uom: 'BX', kgEach: 8.6, price: 540 },
  { description: 'Ceylon black tea bags 100 x 2 g', hs: '0902.30.0010', unit: 'CTNS', uom: 'CTN', kgEach: 6.8, price: 52 },
  { description: 'Household latex gloves, flock lined, size M', hs: '4015.19.0000', unit: 'CTNS', uom: 'CTN', kgEach: 13.2, price: 74 },
  { description: 'LLDPE stretch film 500 mm x 23 mic', hs: '39201010', unit: 'PLTS', uom: 'PLT', kgEach: 610, price: 1180 },
  { description: 'Manuka honey UMF 10+, 250 g jars', hs: '0409.00.0035', unit: 'CTNS', uom: 'CTN', kgEach: 5.6, price: 216 },
  { description: 'Sisal baler twine 2-ply, 9 kg spools', hs: '5607.21.0000', unit: 'PKGS', uom: 'PKG', kgEach: 18.6, price: 33 },
  { description: 'Three phase induction motors 7.5 kW, 4 pole, IE3, TEFC, foot mounted B3', hs: '8501.52.10', unit: 'PCS', uom: 'PCS', kgEach: 64, price: 495 },
  { description: 'Organic white quinoa, 25 kg paper sacks', hs: '1008.50.9000', unit: 'PLTS', uom: 'PLT', kgEach: 1025, price: 2650 },
  { description: 'Combination spanner sets, 12 piece, 8-32 mm, chrome vanadium, in canvas roll', hs: '82041100', unit: 'SETS', uom: null, kgEach: 3.2, price: 38.5 },
  { description: 'Natural cork stoppers 44 x 24 mm', hs: '4503.10.10', unit: 'PKGS', uom: 'PKG', kgEach: 3.8, price: 240 },
];
