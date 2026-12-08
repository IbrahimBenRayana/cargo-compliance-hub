/**
 * The port tables, over every entry and not a sample. A printed port name
 * must resolve to its own code or to nothing: never to another port's code.
 * (The country table was once wrong for France and the United Kingdom and no
 * test noticed, because the tests only tried the countries someone thought of.)
 */
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import ports from '../ports.generated.json' with { type: 'json' };
import { fold, resolvePort } from '../normalize.js';

type PortRow = [code: string, names: string, keywords?: string[]];
const D = ports.scheduleD as PortRow[];
const K = ports.scheduleK as PortRow[];

/** Every state and territory a US port sits in, with its postal abbreviation. */
const STATES: Record<string, string> = {
  Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE',
  Florida: 'FL', Georgia: 'GA', Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY',
  Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Mississippi: 'MS', Missouri: 'MO',
  Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ', 'New Mexico': 'NM', 'New York': 'NY',
  'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI',
  'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Vermont: 'VT', Virginia: 'VA', Washington: 'WA',
  'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY', DC: 'DC', 'Puerto Rico': 'PR', 'Virgin Islands': 'VI', 'US Virgin Islands': 'VI', Guam: 'GU',
};
const parts = (names: string) => names.split(',').map((p) => p.trim());
const first = (row: PortRow) => parts(row[1])[0];
/** The state an entry ends with. A few are printed with extra words ("Minnesota User Fee Airport") or as an abbreviation ("NV"). */
const stateOf = (row: PortRow): string | null => {
  const last = parts(row[1]).at(-1)!;
  if (STATES[last]) return last;
  const abbreviated = Object.keys(STATES).find((name) => STATES[name] === last);
  if (abbreviated) return abbreviated;
  return Object.keys(STATES).sort((x, y) => y.length - x.length).find((name) => ` ${last} `.includes(` ${name} `)) ?? null;
};

/** `printed` must give `code` or nothing. Returns whether it resolved. */
function ownOrNothing(printed: string, schedule: 'D' | 'K', allowed: string[], wrong: string[]): boolean {
  const got = resolvePort(printed, schedule);
  if (got !== null && !allowed.includes(got)) wrong.push(`"${printed}" gave ${got}, not ${allowed.join(' or ')}`);
  return got !== null;
}

describe('the server\'s copy of the port tables', () => {
  it('is what the wizard\'s tables say today', () => {
    // The generator rereads src/data/schedule-*-ports.ts and fails if the copy differs.
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
    const said = execFileSync('node', ['server/scripts/gen-doc-extraction-ports.mjs', '--check'], { cwd: root, encoding: 'utf8' });
    expect(said).toMatch(/^Up to date\./);
  });
});

describe('US ports (Schedule D), every one', () => {
  it('has the whole table', () => {
    expect(D.length).toBeGreaterThan(500);
    expect(new Set(D.map((r) => r[0])).size).toBe(D.length);
  });

  it('resolves a port as the table prints it to its own code, or not at all', () => {
    const wrong: string[] = [];
    const resolved = D.filter((row) => ownOrNothing(row[1], 'D', [row[0]], wrong)).length;
    expect(wrong).toEqual([]);
    expect(resolved / D.length).toBeGreaterThan(0.9);
  });

  it('resolves "City, ST" to its own code, or not at all, for every state and territory', () => {
    const wrong: string[] = [];
    let tried = 0;
    let resolved = 0;
    for (const row of D) {
      const state = stateOf(row);
      if (!state) continue;
      tried += 1;
      if (ownOrNothing(`${first(row)}, ${STATES[state]}`, 'D', [row[0]], wrong)) resolved += 1;
    }
    expect(wrong).toEqual([]);
    expect(tried).toBeGreaterThan(480);
    expect(resolved / tried).toBeGreaterThan(0.9);
  });

  const sameName = new Map<string, PortRow[]>();
  for (const row of D) sameName.set(fold(first(row)), [...(sameName.get(fold(first(row))) ?? []), row]);

  it('never resolves a name with the wrong state to anything', () => {
    // Every port name against every abbreviation: the answer must be a port of that name in that state, or nothing.
    const wrong: string[] = [];
    const abbreviations = [...new Set(Object.values(STATES))];
    for (const [name, rows] of sameName) {
      for (const st of abbreviations) {
        const allowed = rows.filter((row) => stateOf(row) !== null && STATES[stateOf(row)!] === st).map((row) => row[0]);
        ownOrNothing(`${first(rows[0])}, ${st}`, 'D', allowed, wrong);
      }
      void name;
    }
    expect(wrong).toEqual([]);
  });

  it('resolves a bare name only when one port has it', () => {
    const wrong: string[] = [];
    for (const row of D) {
      const rows = sameName.get(fold(first(row)))!;
      const got = resolvePort(first(row), 'D');
      if (got !== null && (rows.length !== 1 || got !== row[0])) wrong.push(`"${first(row)}" gave ${got}; ports of that name: ${rows.map((r) => r[0]).join(', ')}`);
    }
    expect(wrong).toEqual([]);
  });

  it('knows the ports most ocean cargo arrives at, by the names bills print', () => {
    const expected: Record<string, string> = {
      'Los Angeles, CA': '2704', 'Long Beach, CA': '2709', 'Oakland, CA': '2811', 'Seattle, WA': '3001', 'Tacoma, WA': '3002',
      'Savannah, GA': '1703', 'Charleston, SC': '1601', 'Houston, TX': '5301', 'Norfolk, VA': '1401', 'Miami, FL': '5201',
      'Baltimore, MD': '1303', 'New Orleans, LA': '2002', 'Jacksonville, FL': '1803', 'Mobile, AL': '1901', 'Boston, MA': '0401',
    };
    for (const [printed, code] of Object.entries(expected)) expect(resolvePort(printed, 'D'), printed).toBe(code);
  });
});

describe('foreign ports (Schedule K), every one', () => {
  /**
   * Each name a row lists for itself, with the row's country. An entry reads
   * "Name[, region]; Other[, region], Country": the name is what comes before a comma.
   */
  const named = K.map((row) => {
    const at = row[1].lastIndexOf(',');
    const country = row[1].slice(at + 1).trim();
    const listed = [...row[1].slice(0, at).split(';'), ...(row[2] ?? []).flatMap((k) => k.split(';'))];
    return { code: row[0], country, names: [...new Set(listed.map((n) => n.replace(/\s*\(\+\d+ more\)\s*$/, '').split(',')[0].trim()).filter(Boolean))] };
  });
  const byName = new Map<string, Set<string>>();
  const byNameAndCountry = new Map<string, Set<string>>();
  for (const port of named) {
    for (const name of port.names) {
      for (const [map, key] of [[byName, fold(name)], [byNameAndCountry, `${fold(name)}|${port.country}`]] as const) {
        map.set(key, (map.get(key) ?? new Set()).add(port.code));
      }
    }
  }
  const codes = (set: Set<string> | undefined) => [...(set ?? [])];

  it('has the whole table', () => {
    expect(K.length).toBeGreaterThan(2000);
    expect(new Set(K.map((r) => r[0])).size).toBe(K.length);
  });

  it('resolves "Port, Country" to its own code, or not at all, for every name of every port', () => {
    const wrong: string[] = [];
    let tried = 0;
    let resolved = 0;
    for (const port of named) {
      for (const name of port.names) {
        // Two rows may list the same name in the same country ("All Other … Ports" beside the port itself): either is that port's row.
        tried += 1;
        if (ownOrNothing(`${name}, ${port.country}`, 'K', codes(byNameAndCountry.get(`${fold(name)}|${port.country}`)), wrong)) resolved += 1;
      }
    }
    expect(wrong).toEqual([]);
    expect(tried).toBeGreaterThan(3000);
    expect(resolved / tried).toBeGreaterThan(0.9);
  });

  it('resolves a bare name only when one port has that name', () => {
    const wrong: string[] = [];
    for (const port of named) {
      for (const name of port.names) {
        const allowed = codes(byName.get(fold(name)));
        const got = resolvePort(name, 'K');
        if (got !== null && (allowed.length !== 1 || got !== allowed[0])) wrong.push(`"${name}" gave ${got}; rows with that name: ${allowed.join(', ')}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('never resolves a port under another country\'s name', () => {
    const wrong: string[] = [];
    const countries = [...new Set(named.map((port) => port.country))];
    for (const port of named) {
      for (const name of port.names) {
        for (const other of countries) {
          if (other !== port.country) ownOrNothing(`${name}, ${other}`, 'K', codes(byNameAndCountry.get(`${fold(name)}|${other}`)), wrong);
        }
      }
    }
    expect(wrong.slice(0, 40)).toEqual([]);
  });
});
