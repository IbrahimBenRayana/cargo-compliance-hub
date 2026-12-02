/**
 * Held-out shipments, second set: invented companies, places and goods. All
 * names are made up; addresses are plausible, not real. This content was
 * written without reference to the reader (no knowledge of its labels, rules
 * or tests) and without modelling entries on the first two pools, so it cannot
 * lean towards what the reader handles well. Forwarder SCACs are invented
 * four-letter codes; ports and six-digit HS subheadings are real.
 */
import { p, type Product } from './pools.js';
import type { Party } from './truth.js';

/** Factories and trading companies: sellers and manufacturers. */
export const HELD_OUT_SUPPLIERS: Party[] = [
  p('Fujian Dehua Yaoxin Ceramics Co., Ltd.', 'Baomei Industrial Zone, Xunzhong Town, Dehua County', 'Quanzhou', 'CN', 'China', { state: 'Fujian', zip: '362500' }),
  p('Hebei Tuoyuan Wire Mesh Products Co., Ltd.', 'East Side of Zhengrao Road, Anping County Industrial Park', 'Hengshui', 'CN', 'P.R. China', { state: 'Hebei', zip: '053600' }),
  p('Hangzhou Meiyuan Arts & Crafts Trading Co., Ltd.', 'Room 1105, Building 2, No. 588 Wenyi West Road, Xihu District', 'Hangzhou', 'CN', 'China', { state: 'Zhejiang', zip: '310012' }),
  p('Minh Khoi Dong Nai Industrial Joint Stock Company', 'Road No. 5, Nhon Trach 3 Industrial Zone, Hiep Phuoc Town', 'Nhon Trach', 'VN', 'Vietnam', { state: 'Dong Nai' }),
  p('Halar Brass Turned Components', 'Plot No. 3412, G.I.D.C. Phase III, Dared', 'Jamnagar', 'IN', 'India', { state: 'Gujarat', zip: '361004' }),
  p('Suwannaphum Polymer Industry Co., Ltd.', '88/12 Moo 4, Bangna-Trad Road Km. 23', 'Bang Sao Thong', 'TH', 'Thailand', { state: 'Samut Prakan', zip: '10570' }),
  p('Chin Feng Yi Precision Industry Co., Ltd.', 'No. 38, Gongyequ 21st Rd., Xitun Dist.', 'Taichung City', 'TW', 'Taiwan, R.O.C.', { zip: '40768' }),
  p('Ansan Saebyeol Precision Co., Ltd.', '27, Byeolmang-ro 459beon-gil, Danwon-gu', 'Ansan-si', 'KR', 'Korea', { state: 'Gyeonggi-do', zip: '15609' }),
  p('Mactan Shellcraft & Furnishings Export Corporation', 'Lot 5, Block 2, Mactan Economic Zone II', 'Lapu-Lapu City', 'PH', 'Philippines', { address2: 'Basak', state: 'Cebu', zip: '6015' }),
  p('Nour El Sharq Home Textiles S.A.E.', 'Plot 114, Third Industrial Zone A3', '10th of Ramadan City', 'EG', 'Egypt', { state: 'Sharqia' }),
  p('Jantar-Lux Sp. z o.o.', 'ul. Przemyslowa 14', 'Kartuzy', 'PL', 'Poland', { zip: '83-300' }),
  p('Textiles Alto de Aburra S.A.S.', 'Carrera 48 No. 26 Sur-181', 'Envigado', 'CO', 'Colombia', { state: 'Antioquia', zip: '055422' }),
  p('Maroquinerie Oum Rabia SARL', 'Lot 62, Zone Industrielle Sidi Bernoussi', 'Casablanca', 'MA', 'Morocco', { zip: '20600' }),
  p('Fonderies et Emailleries du Val de Sambre SAS', '12 rue de la Fonderie', 'Maubeuge', 'FR', 'France', { address2: 'ZI de la Petite Savate', zip: '59600' }),
  p('Ege Yildizi Makina Sanayi ve Ticaret Ltd. Sti.', 'Kemalpasa Asfalti No: 42, Pinarbasi', 'Bornova', 'TR', 'Turkiye', { state: 'Izmir', zip: '35060' }),
  p('Thornhill & Mosscrop Ltd', 'Unit 4, Brookfoot Mills', 'Brighouse', 'GB', 'United Kingdom', { address2: 'Elland Road', state: 'West Yorkshire', zip: 'HD6 2RW' }),
];

export const HELD_OUT_BUYERS: Party[] = [
  p('Scioto Mile Housewares, Inc.', '4300 Fisher Road', 'Columbus', 'US', 'USA', { state: 'OH', zip: '43228' }),
  p('Thornapple River Office Interiors LLC', '4460 44th Street SE', 'Grand Rapids', 'US', 'United States', { state: 'MI', zip: '49512' }),
  p('Falls City Pet & Garden Supply Co.', '4801 Jennings Lane', 'Louisville', 'US', 'USA', { state: 'KY', zip: '40218' }),
  p('Cumberland Bend Music & Sound Distributors, Inc.', '1600 Elm Hill Pike', 'Nashville', 'US', 'United States of America', { address2: 'Suite 110', state: 'TN', zip: '37210' }),
  p('Blue River Restaurant Equipment Company', '6800 Front Street', 'Kansas City', 'US', 'U.S.A.', { state: 'MO', zip: '64120' }),
  p('Wasatch Crest Sporting Goods, Inc.', '1475 South 5070 West', 'Salt Lake City', 'US', 'USA', { state: 'UT', zip: '84104' }),
  p('Mystic Valley Lab & Scientific Supply, Inc.', '18 Commerce Way', 'Woburn', 'US', 'United States', { state: 'MA', zip: '01801' }),
  p('Patapsco Mercantile Co.', '2201 South Clinton Street', 'Baltimore', 'US', 'USA', { state: 'MD', zip: '21224' }),
];

export const HELD_OUT_WAREHOUSES: Party[] = [
  p('Rickenbacker Parkway Fulfillment LLC', '6200 Commerce Center Drive', 'Groveport', 'US', 'USA', { state: 'OH', zip: '43125' }),
  p('Crossroads 70 Logistics Center', '2250 Reeves Road', 'Plainfield', 'US', 'United States', { state: 'IN', zip: '46168' }),
  p('DeSoto Gateway Warehousing, Inc.', '8650 Hacks Cross Road', 'Olive Branch', 'US', 'USA', { state: 'MS', zip: '38654' }),
  p('Truckee Meadows Bonded Storage', '1380 Greg Street', 'Sparks', 'US', 'USA', { state: 'NV', zip: '89431' }),
  p('Gulf Azalea Transload & Warehouse LLC', '5850 Rangeline Road', 'Theodore', 'US', 'U.S.A.', { state: 'AL', zip: '36582' }),
];

/** NVOCCs that issue house bills. SCACs here are invented four-letter codes. */
export const HELD_OUT_FORWARDERS: Array<Party & { scac: string }> = [
  { ...p('Haihe Crane International Logistics (Tianjin) Co., Ltd.', 'Room 1809, Tower C, Jinwan Plaza, 9 Jiefang North Road, Heping District', 'Tianjin', 'CN', 'China', { zip: '300042' }), scac: 'HCTJ' },
  { ...p('Chao Phraya Orchid Freight Co., Ltd.', '128/45 Phayathai Plaza Building, 4th Floor, Phayathai Road, Ratchathewi', 'Bangkok', 'TH', 'Thailand', { zip: '10400' }), scac: 'CPOF' },
  { ...p('Vaigai Seaways Logistics Private Limited', 'No. 47, 2nd Floor, Rajaji Salai', 'Chennai', 'IN', 'India', { state: 'Tamil Nadu', zip: '600001' }), scac: 'VGSL' },
  { ...p('Dongbaek Shipping & Air Cargo Co., Ltd.', '8F, 21 Saemunan-ro 5-gil, Jongno-gu', 'Seoul', 'KR', 'Korea', { zip: '03173' }), scac: 'DBKA' },
  { ...p('Maasmond Cargo Consolidators B.V.', 'Waalhaven Zuidzijde 21', 'Rotterdam', 'NL', 'The Netherlands', { zip: '3089 JH' }), scac: 'MMCB' },
];

/** First is the origin agent abroad; the other two are destination agents in the United States. */
export const HELD_OUT_AGENTS: Party[] = [
  p('Selat Bayu Shipping Agencies Sdn. Bhd.', 'Suite 12-03, Wisma Pelabuhan, Persiaran Raja Muda Musa', 'Port Klang', 'MY', 'Malaysia', { state: 'Selangor', zip: '42000' }),
  p('Pontchartrain Marine Agencies, Inc.', '2400 Veterans Memorial Boulevard, Suite 310', 'Kenner', 'US', 'USA', { state: 'LA', zip: '70062' }),
  p('Christina River Import Services LLC', '700 Christiana Avenue', 'Wilmington', 'US', 'United States', { state: 'DE', zip: '19801' }),
];

export const HELD_OUT_VESSELS = ['SILVERFJORD TRADER', 'CAPE HALCYON', 'TAMARIND BRIDGE', 'HYDRA ATLANTICO', 'OSPREY TASMAN', 'JIN HE YUAN 7', 'ISOLDE M', 'AMBER CONCORDIA'] as const;
export const HELD_OUT_VOYAGES = ['0038E', 'UH512A', '1092-031W', '0VC6RS1NC', '74N', '2532W'] as const;

/** Ports a seller in each country would load at. */
export const HELD_OUT_LOADING_PORTS: Record<string, readonly string[]> = {
  CN: ['Xiamen', 'Tianjin', 'Ningbo'], VN: ['Cat Lai', 'Cai Mep', 'Da Nang'], IN: ['Mundra', 'Nhava Sheva', 'Hazira'],
  TH: ['Laem Chabang', 'Bangkok'], TW: ['Taichung', 'Keelung', 'Kaohsiung'], KR: ['Incheon', 'Busan', 'Gwangyang'],
  PH: ['Cebu', 'Manila'], EG: ['Alexandria', 'Port Said', 'Damietta'], PL: ['Gdansk', 'Gdynia'],
  CO: ['Cartagena', 'Buenaventura'], MA: ['Casablanca', 'Tanger Med'], FR: ['Le Havre', 'Fos-sur-Mer', 'Dunkerque'],
  TR: ['Izmir', 'Aliaga', 'Mersin'], GB: ['Felixstowe', 'Southampton', 'Liverpool'],
};

/** Goods with real six-digit subheadings; digits seven on are the exporter's own. */
export const HELD_OUT_PRODUCTS: Product[] = [
  { description: 'Scented soy wax candles in glass jars with wooden lids, 220 g, assorted fragrances', hs: '3406.00.0000', unit: 'CTNS', uom: 'CTN', kgEach: 7.1, price: 31.2 },
  { description: 'Galvanised welded wire mesh rolls 1.2 x 30 m', hs: '73143100', unit: 'PLTS', uom: 'PLT', kgEach: 780, price: 940 },
  { description: 'Pressed glass tumblers 300 ml', hs: '7013.37.9900', unit: 'CTNS', uom: 'CTN', kgEach: 12.4, price: 20.2 },
  { description: 'Brass compression tube fittings 15 mm', hs: '7412.20.00', unit: 'BOXES', uom: 'BX', kgEach: 17.5, price: 178 },
  { description: 'Canned tuna chunks in brine, 48 x 185 g', hs: '1604.14.1190', unit: 'CTNS', uom: 'CTN', kgEach: 11.9, price: 43.2 },
  { description: 'Mild steel welding electrodes E6013, 3.2 mm', hs: '83111000', unit: 'PLTS', uom: 'PLT', kgEach: 1040, price: 1050 },
  { description: 'Hydrating facial sheet masks, box of 10', hs: '3304.99.9000', unit: 'CTNS', uom: 'CTN', kgEach: 12.6, price: 192 },
  { description: 'Machine woven polypropylene pile rugs 160 x 230 cm', hs: '5702.42.0000', unit: 'PCS', uom: 'PCS', kgEach: 8.4, price: 27.5 },
  { description: 'Polyamide moulded cup brassieres', hs: '6212.10.9020', unit: 'CTNS', uom: 'CTN', kgEach: 9.3, price: 348 },
  { description: 'Centrifugal water pumps 1.5 kW, cast iron', hs: '8413.70.2100', unit: 'PCS', uom: 'PCS', kgEach: 23.5, price: 118 },
  { description: 'Lambswool throw blankets 140 x 185 cm', hs: '63012090', unit: 'CTNS', uom: 'CTN', kgEach: 12.2, price: 380 },
  { description: 'Artificial plastic flower bouquets, assorted', hs: '6702.10.0000', unit: 'CTNS', uom: 'CTN', kgEach: 6.3, price: 46.8 },
  { description: 'Folding umbrellas, telescopic shaft, 21 inch, automatic open and close, polyester canopy', hs: '6601.91.0000', unit: 'CTNS', uom: 'CTN', kgEach: 20.4, price: 111 },
  { description: 'Spiral bound notebooks A5, 80 sheets', hs: '48201000', unit: 'CTNS', uom: 'CTN', kgEach: 17.1, price: 40.3 },
  { description: 'Industrial safety helmets, ABS shell', hs: '6506.10.6030', unit: 'CTNS', uom: 'CTN', kgEach: 9.2, price: 62 },
  { description: 'Bare printed circuit boards, double sided FR-4, 1.6 mm, lead free HASL finish', hs: '8534.00.0020', unit: 'PKGS', uom: 'PKG', kgEach: 11.4, price: 870 },
  { description: 'Bamboo cutting boards, set of 3', hs: '44191100', unit: 'SETS', uom: null, kgEach: 2.6, price: 6.9 },
  { description: 'Acoustic guitars 41 inch with gig bag', hs: '9202.90.3000', unit: 'PCS', uom: 'PCS', kgEach: 3.9, price: 58 },
];
