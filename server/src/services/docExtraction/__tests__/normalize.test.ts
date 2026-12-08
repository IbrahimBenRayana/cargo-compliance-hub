import { describe, expect, it } from 'vitest';
import { splitAddressBlock } from '../address.js';
import { isColumnLabel, isScalarLabel, looksLikeLabel, partyRole, partyTargets, scalarFieldsForLabel } from '../labels.js';
import {
  ISO_COUNTRY_CODES,
  billNumber, containerNumber, countryCode, hts6, parseDate, positiveNumber, quantityUnit, resolvePort, scac,
  scacFromBillNumber, shortenDescription, splitVesselVoyage, weightUnitFromHeader,
} from '../normalize.js';
import { QUANTITY_UNITS, WEIGHT_UNIT_CODES } from '../unitTable.js';

describe('countryCode', () => {
  it('maps the names documents print', () => {
    expect(countryCode('China')).toBe('CN');
    expect(countryCode('P.R. China')).toBe('CN');
    expect(countryCode('Viet Nam')).toBe('VN');
    expect(countryCode('Republic of Korea')).toBe('KR');
    expect(countryCode('U.S.A.')).toBe('US');
    expect(countryCode('United States of America')).toBe('US');
    expect(countryCode('Turkey')).toBe('TR');
    expect(countryCode('Taiwan')).toBe('TW');
  });

  it('takes a printed two-letter code only when it is a country code', () => {
    expect(countryCode('MX')).toBe('MX');
    expect(countryCode('ZQ')).toBeNull();
  });

  it('refuses a name that could mean two countries, or half a name', () => {
    expect(countryCode('Korea')).toBeNull();
    expect(countryCode('Republic of')).toBeNull();
    expect(countryCode('')).toBeNull();
    expect(countryCode('Guangdong')).toBeNull();
  });
});

describe('parseDate', () => {
  it('reads the unambiguous forms one way', () => {
    expect(parseDate('2026-12-04')).toEqual(['2026-12-04']);
    expect(parseDate('04 DEC 2026')).toEqual(['2026-12-04']);
    expect(parseDate('Dec 4, 2026')).toEqual(['2026-12-04']);
    expect(parseDate('December 4th, 2026')).toEqual(['2026-12-04']);
    expect(parseDate('14/12/2026')).toEqual(['2026-12-14']);
    expect(parseDate('12/14/2026')).toEqual(['2026-12-14']);
  });

  it('returns both readings of a numeric date that reads two ways', () => {
    expect(parseDate('04/12/2026')).toEqual(['2026-12-04', '2026-04-12']);
    expect(parseDate('05/05/2026')).toEqual(['2026-05-05']);
  });

  it('returns nothing for what is not a date', () => {
    expect(parseDate('31 FEB 2026')).toEqual([]);
    expect(parseDate('as arranged')).toEqual([]);
    expect(parseDate('2026-13-01')).toEqual([]);
  });
});

describe('hts6', () => {
  it('keeps the six harmonised digits of an exporter code', () => {
    expect(hts6('8471.30.1000')).toBe('847130');
    expect(hts6('85044014')).toBe('850440');
    expect(hts6('6109 10')).toBe('610910');
  });

  it('refuses codes that are too short, too long, in chapters 98 and 99, or not a code', () => {
    expect(hts6('8471.3')).toBeNull();
    expect(hts6('12345678901')).toBeNull();
    expect(hts6('9999.99.0000')).toBeNull();
    expect(hts6('0012.34')).toBeNull();
    expect(hts6('8471 30 9000 ext. 2704')).toBeNull();
    expect(hts6('Tel. +86 755 8471 3010')).toBeNull();
  });
});

describe('cargo line values', () => {
  it('maps printed units to the wizard units and refuses the rest', () => {
    expect(quantityUnit('CTNS')).toBe('CTN');
    expect(quantityUnit('Pallets')).toBe('PLT');
    expect(quantityUnit('BOXES')).toBe('BX');
    expect(quantityUnit('SETS')).toBeNull();
    expect(quantityUnit('BOXE')).toBeNull();
  });

  it('reads the weight unit from the column header', () => {
    expect(weightUnitFromHeader('Gross Weight (KG)')).toBe('K');
    expect(weightUnitFromHeader('G.W. (KGS)')).toBe('K');
    expect(weightUnitFromHeader('GROSS WEIGHT LBS')).toBe('L');
    expect(weightUnitFromHeader('Gross Weight')).toBeNull();
  });

  it('reads positive numbers and nothing else', () => {
    expect(positiveNumber('1,534')).toBe('1534');
    expect(positiveNumber('640.50')).toBe('640.5');
    expect(positiveNumber('0')).toBeNull();
    expect(positiveNumber('446 CTNS')).toBeNull();
    expect(positiveNumber('-3')).toBeNull();
  });

  it('shortens a description at a word boundary within 45 characters', () => {
    const long = 'Electric convection oven 30L countertop model with rotisserie and accessories';
    expect(shortenDescription(long)).toBe('Electric convection oven 30L countertop model');
    expect(shortenDescription('Laptop computer 14 inch')).toBe('Laptop computer 14 inch');
  });

  it('accepts a container number only with a correct check digit', () => {
    expect(containerNumber('csqu 305438-3')).toBe('CSQU3054383');
    expect(containerNumber('CSQU3054393')).toBeNull();
    expect(containerNumber('ABC1234567')).toBeNull();
  });
});

describe('bill and vessel values', () => {
  it('splits vessel and voyage, and says when the split is a guess', () => {
    expect(splitVesselVoyage('NORTHSEA PIONEER / 142E')).toEqual({ vessel: 'NORTHSEA PIONEER', voyage: '142E', certain: true });
    expect(splitVesselVoyage('PACIFIC LANTERN V.048W')).toEqual({ vessel: 'PACIFIC LANTERN', voyage: '048W', certain: true });
    expect(splitVesselVoyage('EVERGROVE SUMMIT 0FT5XW1MA')).toEqual({ vessel: 'EVERGROVE SUMMIT', voyage: '0FT5XW1MA', certain: false });
    expect(splitVesselVoyage('EVERGROVE SUMMIT')).toBeNull();
  });

  it('reads a carrier SCAC off a master bill number only when the prefix is a known ocean carrier', () => {
    expect(scacFromBillNumber('MAEU240817365')).toBe('MAEU');
    expect(scacFromBillNumber('TOC17336569')).toBeNull();
    expect(scac('eglv')).toBe('EGLV');
    expect(scac('EGL')).toBeNull();
  });

  it('accepts bill numbers in the validator shape', () => {
    expect(billNumber(' maeu 240817365 ')).toBe('MAEU240817365');
    expect(billNumber('AB')).toBeNull();
    expect(billNumber('BL#123*456')).toBeNull();
  });
});

describe('resolvePort', () => {
  it('resolves a US port by name and state', () => {
    expect(resolvePort('Tacoma, WA', 'D')).toBe('3002');
    expect(resolvePort('Los Angeles, CA', 'D')).toBe('2704');
    expect(resolvePort('Charleston, SC', 'D')).toBe('1601');
    expect(resolvePort('Savannah, Georgia', 'D')).toBe('1703');
  });

  it('does not resolve a name that matches two ports, or none', () => {
    expect(resolvePort('Charleston', 'D')).toBeNull();
    expect(resolvePort('Atlantis, CA', 'D')).toBeNull();
    expect(resolvePort('', 'D')).toBeNull();
  });

  it('resolves foreign ports with their qualifiers', () => {
    expect(resolvePort('Vancouver, BC, Canada', 'K')).toBe('12493');
    expect(resolvePort('Manzanillo, Mexico', 'K')).toBe('20120');
    expect(resolvePort('Manzanillo', 'K')).toBeNull();
  });
});

describe('splitAddressBlock', () => {
  it('splits an address printed a part per line', () => {
    expect(splitAddressBlock(['Shenzhen Brightway Electronics Co., Ltd.', 'No. 88 Fuhai Avenue, Baoan District', 'Shenzhen, Guangdong 518103', 'China'])).toEqual({
      name: 'Shenzhen Brightway Electronics Co., Ltd.', address1: 'No. 88 Fuhai Avenue, Baoan District', city: 'Shenzhen',
      state: 'Guangdong', zip: '518103', country: 'China', confident: true, doubt: [], settled: [],
    });
  });

  it('splits a comma-separated address, wrapped or not', () => {
    const one = splitAddressBlock(['Kaohsiung Formosa Fasteners Corp.', 'No. 6 Bengong 2nd Road, Gangshan, Kaohsiung, 820, Taiwan']);
    const wrapped = splitAddressBlock(['Kaohsiung Formosa Fasteners Corp.', 'No. 6 Bengong 2nd Road, Gangshan, Kaohsiung,', '820, Taiwan']);
    const expected = { name: 'Kaohsiung Formosa Fasteners Corp.', address1: 'No. 6 Bengong 2nd Road, Gangshan', city: 'Kaohsiung', zip: '820', country: 'Taiwan', confident: true, doubt: [], settled: [] };
    expect(one).toEqual(expected);
    expect(wrapped).toEqual(expected);
    expect(splitAddressBlock(['Red Mesa Apparel Group, Inc.', '1201 South Santa Fe Avenue, Los Angeles, CA', '90021, United States of America'])).toMatchObject({
      address1: '1201 South Santa Fe Avenue', city: 'Los Angeles', state: 'CA', zip: '90021', confident: true,
    });
  });

  it('joins a company name that wraps onto a second line', () => {
    expect(splitAddressBlock(['Bluewater Electronics Distribution', 'Corp.', '455 Commerce Drive, Suite 300', 'Edison, NJ 08837', 'USA'])).toMatchObject({
      name: 'Bluewater Electronics Distribution Corp.', address1: '455 Commerce Drive, Suite 300', city: 'Edison', state: 'NJ', zip: '08837', confident: true,
    });
  });

  it('handles a city line with no state or postal code', () => {
    expect(splitAddressBlock(['Hai Phong Redriver Footwear Co., Ltd.', 'Km 9, Road 5, An Duong', 'Hai Phong', 'Viet Nam'])).toMatchObject({
      address1: 'Km 9, Road 5, An Duong', city: 'Hai Phong', country: 'Viet Nam', confident: true,
    });
  });

  it('says it is not confident when the block does not fit the grammar', () => {
    // Two columns glued together by a bad line cut.
    expect(splitAddressBlock(['Alliance Regional Distribution', '15201 Heritage Parkway, Fort Worth, TX 76177, USA No. 6 Bengong 2nd Road, Gangshan, Kaohsiung,'])?.confident).toBe(false);
    // The same, with the rest of the first address still printed beneath: a street does not hold a state and ZIP.
    expect(splitAddressBlock(['Buyer Imports Inc.', '455 Commerce Drive, Edison, NJ 08837, USA No. 6 Bengong Road, Kaohsiung,', 'Edison, NJ 08837', 'USA'])?.confident).toBe(false);
    expect(splitAddressBlock(['Acme Co'])?.confident).toBe(false);
    expect(splitAddressBlock(['Acme Co', 'China'])?.confident).toBe(false);
    expect(splitAddressBlock(['Acme Co', '12 High Street', 'Somewhere Unknown Land'])?.confident).toBe(false);
    expect(splitAddressBlock([])).toBeNull();
  });
});

describe('label tables', () => {
  it('names the role a party label states, with numbered labels', () => {
    expect(partyRole('Consignee (not negotiable unless consigned to order)')).toEqual({ role: 'consignee', index: null });
    expect(partyRole('SHIPPER / EXPORTER')).toEqual({ role: 'shipper', index: null });
    expect(partyRole('Manufacturer 2')).toEqual({ role: 'manufacturer', index: 2 });
    expect(partyRole('Sold To:')).toEqual({ role: 'buyer', index: null });
    expect(partyRole('Bank')).toBeNull();
    expect(partyRole('Remarks')).toBeNull();
  });

  it('knows which scalar field a label is printed for', () => {
    expect(isScalarLabel('bill_number', 'B/L No.')).toBe(true);
    expect(isScalarLabel('master_bill_reference', 'Master B/L No.')).toBe(true);
    expect(isScalarLabel('bill_number', 'Master B/L No.')).toBe(false);
    expect(scalarFieldsForLabel('Sailing Date')).toEqual(['etd']);
    expect(scalarFieldsForLabel('Shipped on Board Date')).toEqual(['on_board_date']);
    expect(scalarFieldsForLabel('Vessel/Voy')).toEqual(['vessel_and_voyage']);
    expect(scalarFieldsForLabel('Our ref')).toEqual([]);
  });

  it('recognises column headers with units attached', () => {
    expect(isColumnLabel('gross_weight', 'Gross Weight (KG)')).toBe(true);
    expect(isColumnLabel('gross_weight', 'G.W. KG')).toBe(true);
    expect(isColumnLabel('hs_code', 'H.S. Code')).toBe(true);
    expect(isColumnLabel('hs_code', 'Unit Price (USD)')).toBe(false);
    expect(isColumnLabel('container_number', 'Our ref')).toBe(false);
  });

  it('spots a label at the start of a line', () => {
    expect(looksLikeLabel('SHIPPER: Acme Co')).toBe(true);
    expect(looksLikeLabel('Port of Discharge')).toBe(true);
    expect(looksLikeLabel('Acme Co')).toBe(false);
  });

  it('lets a label fill only the fields the map allows', () => {
    expect(partyTargets('bill_of_lading_house', 'consignee')[0]).toEqual({ to: 'consignee', basis: 'stated' });
    expect(partyTargets('bill_of_lading_master', 'consignee')[0]).toEqual({ to: 'consignee', basis: 'assumed' });
    expect(partyTargets('bill_of_lading_house', 'shipper').every((t) => t.basis === 'assumed')).toBe(true);
    expect(partyTargets('commercial_invoice', 'seller')).toEqual([{ to: 'seller', basis: 'stated' }]);
    expect(partyTargets('commercial_invoice', 'bill_to')).toEqual([{ to: 'buyer', basis: 'assumed' }, { to: 'importerName', basis: 'assumed' }]);
    expect(partyTargets('packing_list', 'shipper')).toEqual([{ to: 'seller', basis: 'assumed' }]);
    expect(partyTargets('commercial_invoice', 'notify')).toEqual([]);
  });
});

describe('splitAddressBlock: what it cannot be sure of', () => {
  // Shapes that produced wrong Filled values on the first held-out run (2026-12-01), with other names.
  it('doubts a name when the next line may be more of the name', () => {
    const split = splitAddressBlock(['Cedar Hollow Home Furnishings', 'Fulfilment Centre', '4100 Granite Parkway, Reno, NV 89506,', 'United States'])!;
    expect(split.doubt).toContain('name');
    // The street it worked out starts with what may be the rest of the name: not to be trusted either.
    expect(split.doubt).toContain('address1');
  });

  it('is sure of a name whose next line starts the address with a number', () => {
    const split = splitAddressBlock(['Cedar Hollow Home Furnishings', '4100 Granite Parkway, Reno, NV 89506,', 'United States'])!;
    expect(split).toMatchObject({ name: 'Cedar Hollow Home Furnishings', address1: '4100 Granite Parkway', city: 'Reno', state: 'NV', zip: '89506', confident: true });
    expect(split.doubt).toEqual([]);
  });

  it('is sure of a name that ends in a legal form, whatever follows', () => {
    const split = splitAddressBlock(['Vale do Sol Calcados Ltda.', 'Zona Industrial Norte', 'Franca, SP 14406-000', 'Brazil'])!;
    expect(split.name).toBe('Vale do Sol Calcados Ltda.');
    expect(split.doubt).not.toContain('name');
  });

  it('still joins a wrapped name that ends in a legal form', () => {
    const split = splitAddressBlock(['Long Thanh Evergreen Timber', 'Industries Co., Ltd.', 'Lot A-2, Long Duc Industrial Park, Long Thanh,', 'Dong Nai, Vietnam'])!;
    expect(split.name).toBe('Long Thanh Evergreen Timber Industries Co., Ltd.');
    expect(split.doubt).not.toContain('name');
  });

  it('doubts the city when two place names sit before the country and no postcode says which is which', () => {
    const split = splitAddressBlock(['Long Thanh Evergreen Timber Industries Co., Ltd.', 'Lot A-2, Long Duc Industrial Park, Long Thanh,', 'Dong Nai, Vietnam'])!;
    expect(split.doubt).toEqual(expect.arrayContaining(['city', 'address1']));
    expect(split.doubt).not.toContain('country');
  });

  it('is sure of the city when what comes before it is plainly part of the street', () => {
    expect(splitAddressBlock(['Trans-Orient Consolidators Ltd.', 'Room 1208, Shun Hing Square, Shenzhen, China'])!.doubt).toEqual([]);
    expect(splitAddressBlock(['Mekong Bridge Freight Services', '12 Nguyen Hue Boulevard, District 1, Ho Chi Minh City, Vietnam'])!.doubt).toEqual([]);
    expect(splitAddressBlock(['Saigon Lotus Garment Joint Stock Company', 'Lot B2, Tan Thuan Export Processing Zone', 'Ho Chi Minh City', 'Vietnam'])!.doubt).toEqual([]);
  });

  it('is sure of the city when a postcode or a state code anchors it', () => {
    expect(splitAddressBlock(['Kaohsiung Formosa Fasteners Corp.', 'No. 6 Bengong 2nd Road, Gangshan, Kaohsiung, 820, Taiwan'])!.doubt).toEqual([]);
    expect(splitAddressBlock(['Buyer Imports Inc.', '455 Commerce Drive', 'Edison, NJ 08837', 'USA'])!.doubt).toEqual([]);
  });
});

describe('splitAddressBlock: formats it used to give up on', () => {
  // Shapes from the two spent held-out sets (2026-12-01/02), with other names. Each was offered whole, never filled.
  it('reads a country printed with a comma or a full stop in it', () => {
    expect(splitAddressBlock(['Feng Chia Precision Co., Ltd.', 'No. 12, Gongye 3rd Rd., Xitun Dist.', 'Taichung City, 40768', 'Taiwan, R.O.C.'])).toMatchObject({
      address1: 'No. 12, Gongye 3rd Rd., Xitun Dist.', city: 'Taichung City', zip: '40768', country: 'Taiwan, R.O.C.', confident: true,
    });
    // "P.R." at the end of one line and "China" on the next is one country, not a town called "P.R.".
    expect(splitAddressBlock(['Hebei Wire Products Co., Ltd.', '8 Zhengrao Road, Hengshui, Hebei 053600, P.R.', 'China'])).toMatchObject({
      address1: '8 Zhengrao Road', city: 'Hengshui', state: 'Hebei', zip: '053600', country: 'P.R. China', confident: true,
    });
  });

  it('reads postcodes that start with a letter', () => {
    expect(splitAddressBlock(['Calder Mills Ltd', 'Unit 4, Brookfoot Mills', 'Elland Road', 'Brighouse, West Yorkshire HD6 2RW', 'United Kingdom'])).toMatchObject({
      address1: 'Unit 4, Brookfoot Mills, Elland Road', city: 'Brighouse', state: 'West Yorkshire', zip: 'HD6 2RW', country: 'United Kingdom', confident: true,
    });
    expect(splitAddressBlock(['Maple Leaf Imports Inc.', '100 King Street West', 'Toronto, ON M5X 1A9', 'Canada'])).toMatchObject({
      city: 'Toronto', state: 'ON', zip: 'M5X 1A9', confident: true,
    });
    // A word that merely ends a line is not a postcode.
    expect(splitAddressBlock(['Acme Ltd', '1 High Street', 'Leeds, West Yorkshire', 'United Kingdom'])!.zip).toBeUndefined();
  });

  it('splits the block when the country is a name it cannot pin to one country', () => {
    // "Korea" could be either: the country is left for the user, the rest of the block is still read.
    expect(splitAddressBlock(['Ansan Precision Co., Ltd.', '27, Byeolmang-ro, Danwon-gu', 'Ansan-si, Gyeonggi-do 15609', 'Korea'])).toMatchObject({
      address1: '27, Byeolmang-ro, Danwon-gu', city: 'Ansan-si', state: 'Gyeonggi-do', zip: '15609', country: 'Korea', confident: true,
    });
  });

  it('reads an address printed a part per line whose first line wraps at a comma', () => {
    expect(splitAddressBlock(['Haihe Logistics (Tianjin) Co., Ltd.', 'Room 1809, Tower C, Jinwan Plaza, 9 Jiefang North Road,', 'Heping District', 'Tianjin, 300042', 'China'])).toMatchObject({
      address1: 'Room 1809, Tower C, Jinwan Plaza, 9 Jiefang North Road, Heping District', city: 'Tianjin', zip: '300042', country: 'China', confident: true,
    });
  });

  it('does not take a US state code for a country', () => {
    // "CA" is Canada's code and California's. After a town, with nothing else, it is not a country.
    const split = splitAddressBlock(['Red Mesa Apparel Group, Inc.', '1201 South Santa Fe Avenue, Los Angeles, CA'])!;
    expect(split.country).toBeUndefined();
    for (const code of ['IN', 'DE', 'CO', 'GA', 'IL', 'MA', 'PA']) {
      expect(splitAddressBlock(['Acme Inc.', `12 Main Street, Springfield, ${code}`])!.country, code).toBeUndefined();
    }
  });
});

describe('splitAddressBlock: formats from the third held-out set', () => {
  // Opened on 2026-12-03 after its one blind run, with other names here.
  it('reads a postcode printed with a space in it', () => {
    expect(splitAddressBlock(['Sklarna Podhuri s.r.o.', 'Prumyslova 1127/9', 'Jablonec nad Nisou, 466 01', 'Czech Republic'])).toMatchObject({
      address1: 'Prumyslova 1127/9', city: 'Jablonec nad Nisou', zip: '466 01', country: 'Czech Republic', confident: true,
    });
    expect(splitAddressBlock(['Tidan Verkstad AB', 'Industrigatan 7, Tibro, 543 50, Sweden'])).toMatchObject({ city: 'Tibro', zip: '543 50', confident: true });
  });

  it('reads a country printed in its own language', () => {
    expect(splitAddressBlock(['Motores do Sul Ltda.', 'Rua Joao Scalabrini, 1420, Bairro Sao Ciro, Caxias do Sul, RS', '95057-290, Brasil'])).toMatchObject({
      address1: 'Rua Joao Scalabrini, 1420, Bairro Sao Ciro', city: 'Caxias do Sul', state: 'RS', zip: '95057-290', country: 'Brasil', confident: true, settled: [],
    });
    const native: Record<string, string> = {
      Brasil: 'BR', Deutschland: 'DE', 'España': 'ES', Italia: 'IT', Polska: 'PL', Nederland: 'NL', Belgique: 'BE', 'België': 'BE', Schweiz: 'CH',
      Suisse: 'CH', 'Österreich': 'AT', Sverige: 'SE', Danmark: 'DK', Norge: 'NO', Suomi: 'FI', 'Česko': 'CZ', 'Magyarország': 'HU', 'Türkiye': 'TR',
    };
    for (const [printed, code] of Object.entries(native)) expect(countryCode(printed), printed).toBe(code);
  });

  it('reads a town with a district number when the postcode stands apart from it', () => {
    expect(splitAddressBlock(['Serendib Agencies (Pvt) Ltd', 'Level 5, No. 46 Vauxhall Lane', 'Colombo 02, 00200', 'Sri Lanka'])).toMatchObject({
      address1: 'Level 5, No. 46 Vauxhall Lane', city: 'Colombo 02', zip: '00200', confident: true,
    });
    // A numbered part of the premises is not a town.
    for (const part of ['Lot 5', 'Gate 12', 'Bay 12', 'Km 23', 'Suite 12', 'Unit 4', 'Block 2', 'No. 7']) {
      expect(splitAddressBlock(['Acme Ltd', `12 Harbour Road, ${part}, 00200`, 'Sri Lanka'])!.confident, part).toBe(false);
    }
    // With no postcode apart from it, a number after the town is the postcode, as before.
    expect(splitAddressBlock(['Acme Ltd', '12 Harbour Road', 'Colombo 02', 'Sri Lanka'])!.confident).toBe(false);
  });
});

describe('splitAddressBlock: legal forms beyond the English ones', () => {
  it('joins a name that wraps before a Turkish, French or Slavic legal form', () => {
    const split = splitAddressBlock(['Ege Makina Sanayi ve', 'Ticaret Ltd. Sti.', 'Kemalpasa Asfalti No: 42, Pinarbasi, Bornova,', 'Izmir 35060, Turkiye'])!;
    expect(split.name).toBe('Ege Makina Sanayi ve Ticaret Ltd. Sti.');
    expect(split.doubt).not.toContain('name');
    for (const form of ['SARL', 'S.A.R.L.', 'S.A.S.', 'JSC', 'PJSC', 's.r.o.', 'd.o.o.', 'Sp. z o.o.', 'Kft.', 'Tbk']) {
      const named = splitAddressBlock([`Atlas Leather ${form}`, 'Zone Industrielle Nord', 'Casablanca, 20600', 'Morocco'])!;
      expect(named.doubt, form).not.toContain('name');
    }
  });
});

describe('splitAddressBlock: what a US ending settles by itself', () => {
  const all = ['state', 'zip', 'country', 'city', 'address1'];

  it('settles every part of "…, City, ST 12345" when the town stands on one line after a comma', () => {
    expect(splitAddressBlock(['Buyer Imports Inc.', '455 Commerce Drive, Suite 300, Edison, NJ 08837-1204'])!.settled).toEqual(all);
    expect(splitAddressBlock(['Buyer Imports Inc.', '4801 Jennings Lane, Louisville, KY 40218, USA'])!.settled).toEqual(all);
    expect(splitAddressBlock(['Buyer Imports Inc.', '1201 South Santa Fe Avenue, Los Angeles, CA', '90021, United States of America'])!.settled).toEqual(all);
  });

  it('settles the town at the start of a line when the line above ends in the street', () => {
    // Nothing of the town can have been left on a line that ends "Drive", "Road", "Suite 804" or "Bay 12".
    for (const above of ['455 Commerce Drive', '5350 Cimarron Road', '150 Boush Street, Suite 804', '8300 NW 25th Street, Bay 12', '1570 Pruden Blvd.']) {
      expect(splitAddressBlock(['Buyer Imports Inc.', above, 'Edison, NJ 08837', 'USA'])!.settled, above).toEqual(all);
    }
    // A street and unit on two lines, the second ending the street part.
    expect(splitAddressBlock(['Buyer Imports Inc.', '149-09 183rd Street', 'Suite 201', 'Jamaica, NY 11413', 'United States'])!.settled).toEqual(all);
    // A line that ends at a comma: the comma is printed, whatever the word before it.
    expect(splitAddressBlock(['Buyer Imports Inc.', '455 Commerce Drive, North Campus,', 'Edison, NJ 08837, USA'])!.settled).toEqual(all);
  });

  it('settles the state, ZIP and country but not the town when the town may have begun on the line above, or runs over a line', () => {
    // Read part per line this is a town called "City"; the reader has to say it is Salt Lake City.
    const perLine = splitAddressBlock(['Wasatch Goods Inc.', '1475 South 5070 West, Salt Lake', 'City, UT 84104', 'USA'])!;
    expect(perLine.city).toBe('City');
    expect(perLine.settled).toEqual(['state', 'zip', 'country']);
    // The same with no comma before the town at all.
    expect(splitAddressBlock(['Wasatch Goods Inc.', '455 Commerce Drive Salt Lake', 'City, UT 84104', 'USA'])!.settled).toEqual(['state', 'zip', 'country']);
    // "St." may be the end of a street or the start of St. Louis; "Center" the start of Center Line.
    expect(splitAddressBlock(['Gateway Goods Inc.', '100 Market, St.', 'Louis, MO 63101', 'USA'])!.settled).toEqual(['state', 'zip', 'country']);
    expect(splitAddressBlock(['Macomb Goods Inc.', '100 Van Dyke, Center', 'Line, MI 48015', 'USA'])!.settled).toEqual(['state', 'zip', 'country']);
    // A line above that names no street word and no number: not known to be the end of the street.
    expect(splitAddressBlock(['Buyer Imports Inc.', 'One Harbour Way', 'Edison, NJ 08837', 'USA'])!.settled).toEqual(['state', 'zip', 'country']);
    // Read as one wrapped address the town is right, and still not settled: a line break ran through it.
    const wrapped = splitAddressBlock(['Wasatch Goods Inc.', '1475 South 5070 West, Salt Lake', 'City, UT 84104, USA'])!;
    expect(wrapped.city).toBe('Salt Lake City');
    expect(wrapped.settled).toEqual(['state', 'zip', 'country']);
    // A line of the street that ends at a comma, then a line with no number: that line is not known to be part of the town.
    expect(splitAddressBlock(['Acme Inc.', '455 Commerce Drive, Suite 300,', 'North Campus', 'Edison, NJ 08837, USA'])!.settled).not.toContain('city');
    expect(splitAddressBlock(['Acme Inc.', '455 Commerce Drive, Suite 300,', 'North Campus', 'Edison, NJ 08837', 'USA'])!.settled).not.toContain('city');
  });

  it('settles nothing without a real state code, a five-digit ZIP, or when the country is another one', () => {
    expect(splitAddressBlock(['Acme Co., Ltd.', '12 Harbour Road, Shenzhen, Guangdong 518103, China'])!.settled).toEqual([]);
    expect(splitAddressBlock(['Acme Inc.', '12 Main Street, Springfield, ZZ 12345, USA'])!.settled).toEqual([]);
    expect(splitAddressBlock(['Acme Inc.', '12 Main Street, Springfield, IL 6270, USA'])!.settled).toEqual([]);
    expect(splitAddressBlock(['Acme GmbH', 'Hauptstrasse 5, Springfield, IL 62701, Germany'])!.settled).toEqual([]);
    expect(splitAddressBlock(['Acme Co'])!.settled).toEqual([]);
  });

  it('does not settle the town when what stands there reads like part of the street', () => {
    expect(splitAddressBlock(['Acme Inc.', '12 Main Street, Building C, NJ 08837, USA'])!.settled).toEqual(['state', 'zip', 'country']);
  });
});

describe('countryCode: every country, not a sample', () => {
  const names = new Intl.DisplayNames(['en'], { type: 'region' });

  it('knows the 249 assigned codes and no withdrawn or alias code', () => {
    expect(ISO_COUNTRY_CODES).toHaveLength(249);
    expect(new Set(ISO_COUNTRY_CODES).size).toBe(249);
    for (const gone of ['FX', 'UK', 'SU', 'YU', 'TP', 'BU', 'ZR', 'DD', 'AN', 'CS', 'EU', 'XK', 'ZZ']) expect(ISO_COUNTRY_CODES, gone).not.toContain(gone);
  });

  it('never answers with a code that is not an assigned one, whatever is printed', () => {
    for (let a = 65; a <= 90; a += 1) {
      for (let b = 65; b <= 90; b += 1) {
        const code = String.fromCharCode(a, b);
        let name: string | undefined;
        try { name = names.of(code); } catch { name = undefined; }
        for (const printed of [code, name ?? '']) {
          const got = countryCode(printed);
          if (got !== null) expect(ISO_COUNTRY_CODES, `${printed} gave ${got}`).toContain(got);
        }
      }
    }
  });

  it('maps every country\'s own English name back to its own code, or declines: never to another country', () => {
    const declined: string[] = [];
    for (const code of ISO_COUNTRY_CODES) {
      const got = countryCode(names.of(code)!);
      if (got === null) declined.push(code);
      else expect(got, names.of(code)).toBe(code);
    }
    // Declining is allowed only where the plain name is shared or needs its qualifier.
    expect(declined.length, declined.join(' ')).toBeLessThanOrEqual(4);
  });

  it('gets right the countries it once got wrong, and the ones most cargo comes from', () => {
    const expected: Record<string, string> = {
      France: 'FR', 'United Kingdom': 'GB', Russia: 'RU', Serbia: 'RS', 'Timor-Leste': 'TL', Myanmar: 'MM', Burma: 'MM',
      China: 'CN', Vietnam: 'VN', India: 'IN', Germany: 'DE', Italy: 'IT', Japan: 'JP', Mexico: 'MX', Canada: 'CA', Thailand: 'TH',
      Malaysia: 'MY', Indonesia: 'ID', Bangladesh: 'BD', Pakistan: 'PK', Turkiye: 'TR', Turkey: 'TR', Taiwan: 'TW', 'South Korea': 'KR',
      Spain: 'ES', Portugal: 'PT', Brazil: 'BR', Poland: 'PL', Egypt: 'EG', Morocco: 'MA', Colombia: 'CO', Philippines: 'PH',
      Netherlands: 'NL', Belgium: 'BE', Switzerland: 'CH', Ireland: 'IE', Israel: 'IL', 'Sri Lanka': 'LK', Cambodia: 'KH', 'Hong Kong': 'HK',
      Singapore: 'SG', Australia: 'AU', 'New Zealand': 'NZ', 'South Africa': 'ZA', 'United Arab Emirates': 'AE', 'Saudi Arabia': 'SA', 'Czechia': 'CZ',
    };
    for (const [printed, code] of Object.entries(expected)) expect(countryCode(printed), printed).toBe(code);
  });

  it('still declines a name that could be two countries', () => {
    expect(countryCode('Korea')).toBeNull();
    expect(countryCode('Congo')).toBeNull();
  });

  it('takes a printed two-letter code only when it is an assigned one', () => {
    expect(countryCode('FR')).toBe('FR');
    expect(countryCode('gb')).toBe('GB');
    expect(countryCode('UK')).toBe('GB');
    expect(countryCode('FX')).toBeNull();
    expect(countryCode('XX')).toBeNull();
  });
});

describe('quantityUnit: every unit, and nothing that is not one', () => {
  const FORM_UNITS = ['PKG', 'PCS', 'CTN', 'PLT', 'BX', 'EA'];

  it('answers only with a unit the ISF form has', () => {
    expect([...new Set(Object.values(QUANTITY_UNITS))].sort()).toEqual([...FORM_UNITS].sort());
  });

  it('reads every form unit from its own code, in any case', () => {
    for (const unit of FORM_UNITS) {
      expect(quantityUnit(unit), unit).toBe(unit);
      expect(quantityUnit(unit.toLowerCase()), unit).toBe(unit);
    }
  });

  it('reads every printed form in the table, with the punctuation documents add', () => {
    for (const [printed, unit] of Object.entries(QUANTITY_UNITS)) {
      for (const form of [printed, printed.toUpperCase(), `${printed}.`, ` ${printed} `, `${printed.toUpperCase()}S`.replace(/SS$/, 'S')]) {
        const got = quantityUnit(form);
        // A plural the table does not list may be unknown; it may never be another unit.
        if (got !== null) expect(got, form).toBe(unit);
      }
      expect(quantityUnit(printed), printed).toBe(unit);
    }
  });

  it('has no equivalent for units the form does not have, and says so', () => {
    for (const printed of ['SETS', 'ROLLS', 'BAGS', 'DRUMS', 'BALES', 'KGS', 'M3', 'DOZ', '', '12']) expect(quantityUnit(printed), printed).toBeNull();
  });

  it('is not fooled by words every object answers to', () => {
    for (const printed of ['constructor', 'CONSTRUCTOR', 'toString', 'valueOf', '__proto__', 'hasOwnProperty']) expect(quantityUnit(printed), printed).toBeNull();
  });

  it('takes a weight unit only from a header that names kilograms or pounds', () => {
    expect(WEIGHT_UNIT_CODES).toEqual(['K', 'L']);
    for (const header of ['Gross Weight (KG)', 'G.W. KGS', 'Weight in kilograms', 'KG']) expect(weightUnitFromHeader(header), header).toBe('K');
    for (const header of ['Gross Weight (LBS)', 'Weight lb', 'Pounds']) expect(weightUnitFromHeader(header), header).toBe('L');
    for (const header of ['Gross Weight', 'Weight', 'G.W.', 'Tons', 'MT', 'Packages', 'KGM3']) expect(weightUnitFromHeader(header), header).toBeNull();
  });
});
