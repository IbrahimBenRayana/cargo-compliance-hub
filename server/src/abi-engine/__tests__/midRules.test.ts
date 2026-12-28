/** MID construction by the text and the examples of 19 CFR part 102, appendix. */
import { describe, expect, it } from 'vitest';
import { deriveMid } from '../payload/mid.js';
import { CERT_MANUFACTURERS } from '../scenarios/certManufacturers.js';

const mid = (name: string, address = '', city = 'Paris', countryCode = 'FR') => deriveMid({ name, address, city, countryCode, stateOrProvince: 'ON' }, { byRegulation: true });
/** The part made of the name. */
const word = (name: string) => mid(name, '', '').slice(2);
const number = (address: string) => mid('Bergstrom', address, '').slice(5);

it.each([
  ['LA VIE DE FRANCE', '243 Rue de la Payees', 'Bremond', 'FR', 'FRLAVIE243BRE'],
  ['20TH CENTURY TECHNOLOGIES', '5 Ricardo Munoz, Suite 5880', 'Caracas', 'VE', 'VE20TCEN5880CAR'],
  ['Fabrica de Artigos de Vestuario TOP JOB', 'Grand River Building, FI 2-4', 'Macau', 'MO', 'MOTOPJOB24MAC'],
  ['THE GREENHOUSE', '45 Royal Crescent', 'Birmingham', 'US', 'USGRE45BIR'],
  ['CARDUCCIO AND JONES', '88 Canberra Avenue', 'Sidney', 'AU', 'AUCARJON88SID'],
  ['N. MINAMI & CO., LTD.', '2-6, 8-Chome Isogami-Dori, Fukiai-Ku', 'Kobe', 'JP', 'JPMINCO26KOB'],
  ['BOCCHACCIO S.P.A.', 'Visa Mendotti, 61', '8320 Verona', 'IT', 'ITBOCSPA61VER'],
  ['MURLA-PRAXITELES INC.', '', 'Athens', 'GR', 'GRMURINCATH'],
  ['SIGMA COY E.X.T.', '1640 Delgado', '4000 Smyrna', 'IT', 'ITSIGCOY1640SMY'],
  ['COMPANHIA TEXTIL KARSTEN', 'Calle Grande, 25-27', '67890 Lisbon', 'PT', 'PTKAR2527LIS'],
  ['HURON LANDMARK', '1840 Huron Road', 'Windsor', 'CA', 'XOHURLAN1840WIN'],
  ['A.B.C. COMPANY', '55-5 Hung To Road, P.O. Box 1234', 'Kowloon', 'HK', 'HKABCCOM1234HON'],
])('the example %s', (name, address, city, country, code) => {
  expect(mid(name, address, city, country)).toBe(code);
});

it.each([
  ['Amalgamated Plastics Corp.', 'AMAPLA'], ['Bergstrom', 'BER'], ['A B C Company', 'ABCCOM'], ['O.A.S.I.S. Corp.', 'OASCOR'], ['Dr. S.A. Smith', 'DRSA'], ['Shavings B L Inc.', 'SHABL'],
  ['The Embassy of Spain', 'EMBSPA'], ['Rawles-Aden Corp.', 'RAWCOR'], ['Rawles—Aden Corp.', 'RAWCOR'], ['20th Century Fox', '20TCEN'], ['Concept 2000', 'CON200'], ['Thomas S. Delvaux Company', 'THODEL'],
  ['P.T. Exports Pvt Ltd', 'PTEXP'], ['J.S.C. Knitwear Ltd', 'JSCKNI'], ['JSC Garment 10', 'GAR10'], ['OOO Severstal Metiz', 'SEVMET'], ["Marco's Shoes", 'MARSHO'], ['Marco’s Shoes', 'MARSHO'],
  ['J and K Exports', 'JKEXP'], ['J & K Exports', 'JKEXP'], ['M and S Garments Pvt Ltd', 'MSGAR'], ['A and B Textiles', 'ABTEX'], ['A & B Textiles', 'ABTEX'], ['B and Q', 'BQ'], ['Vita a Bella', 'VITBEL'], ['3M Company', '3MCOM'],
  ['F.lli Bianchi S.r.l.', 'FLLBIA'], ['AT&T Textiles', 'ATTTEX'], ['KT&G Corporation', 'KTGCOR'], ['J&K Exports', 'JKEXP'], ['Smith&Wesson Co', 'SMIWES'], ['S.Kumar Textiles', 'KUMTEX'],
  ['Companhia Têxtil Ltda. EPP', 'COMTEX'], ['Companhia Textil S.A. Industria e Comercio', 'COMTEX'], ['Companhia Têxtil de Castanhal', 'CAS'],
  ['O`Neill Shoes', 'ONESHO'], ['O´Neill Shoes', 'ONESHO'], ['Ørsted Shoes', 'ORSSHO'], ['Müller Söhne', 'MULSOH'],
  ['Fabrica de Artigos de Vestuario-Jump High Ltd', 'JUMHIG'], ['Companhia Textil Ltda', 'COMTEX'], ['Companhia Têxtil S.A.', 'COMTEX'], ['Companhia Textil Santa Rita', 'SANRIT'], ['Companhia Textil Coimbra', 'COI'],
  // Nothing else is left to name it by.
  ['X', 'X'], ['JSC', 'JSC'],
])('the name %s', (name, part) => { expect(word(name)).toBe(part); });

it.each([
  ['11455 Main Street, Suite 9999', '1145'], ['232 Main Street, Suite 1234', '1234'], ['One Thousand Century Plaza', ''], ['One Thousand Century Plaza, Suite 345', '345'],
  ['12,34,56 Alaska Road', '1234'], ['12-34-56 Alaska Road', '1234'], ['Apt. 509 2727 Cleveland St.', '2727'], ['3F, No. 1288', '1288'], ['25–27 Calle Grande', '2527'], ['Rua 1.234', '1234'], ['No.288,5th Floor', '288'], ['No.288,5/F', '288'], ['No.18,2nd Industrial Zone', '18'],
])('the address %s', (address, part) => { expect(number(address)).toBe(part); });

it.each([
  ['Tokyo', 'JP', 'TOK'], ['St. Michel', 'FR', 'STM'], ['18-Mile High', 'US', 'MIL'], ['The Hague', 'NL', 'HAG'], ['2511 The Hague', 'NL', 'HAG'], ['(The) Hague', 'NL', 'HAG'], ['Jurong', 'SG', 'SIN'], ['Taipa', 'MO', 'MAC'], ['Theux', 'BE', 'THE'],
])('the city %s', (city, country, part) => { expect(mid('Bergstrom', '', city, country)).toBe(`${country}BER${part}`); });

it.each([['Québec', 'XQ'], ['QC, Canada', 'XQ'], ['Newfoundland and Labrador', 'XW'], ['Newfoundland & Labrador', 'XW'], ['nf', 'XW'], ['Newfoundland (Labrador)', 'XW'], ['PQ', 'XQ'], ['P.E.I.', 'XP'], ['Bavaria', undefined], ['Ontario', 'XO']])('the province %s', (stateOrProvince, code) => {
  const of = () => deriveMid({ name: 'Acme', countryCode: 'CA', stateOrProvince }).slice(0, 2);
  if (code) expect(of()).toBe(code); else expect(of).toThrow();
});
it.each(['PT Morich Indo Fashion', 'P.T. Morich Indo Fashion'])('%s in Indonesia', (name) => { expect(mid(name, '', '', 'ID')).toBe('IDMORIND'); });
it('the initials of a Russian company form', () => { expect(mid('O.O.O. Severstal', '', '', 'RU')).toBe('RUSEV'); });
it('no name is made of ignored words', () => { expect(() => word('The')).toThrow(); expect(() => word('of the')).toThrow(); });

describe('what entries send', () => {
  // ACE holds these. Whatever changes here, they have to come out the same.
  it.each(CERT_MANUFACTURERS)('$mid stays', (m) => {
    expect(deriveMid({ name: m.name, address: m.street, city: m.city, countryCode: m.countryCode, stateOrProvince: m.stateOrProvince })).toBe(m.mid);
  });

  it('differs from the regulation only for one word and for city-states, until CBP shows which it wants', () => {
    const sent = (name: string, city: string, countryCode: string) => deriveMid({ name, city, countryCode });
    expect([sent('Bergstrom', 'Paris', 'FR'), sent('Lee Garments', 'Kowloon', 'HK')]).toEqual(['FRBERGSTPAR', 'HKLEEGARKOW']);
    expect(sent('N. Minami & Co., Ltd.', 'Kobe', 'JP')).toBe('JPMINCOKOB');
  });
});
