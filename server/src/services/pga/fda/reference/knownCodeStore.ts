/**
 * The known FDA product code table: loading it (merge, never shrink) and
 * searching it for the wizard's product code picker (FDA PGA spec, "Where
 * FDA data enters the wizard", step 3). The org's own past codes come
 * first; results are limited to the industries SG Table 4-1 allows for the
 * line's program and processing. Products come from FDA's own list
 * (productSearch.ts). A typed code is still offered when its structure and
 * industry fit, saying whether FDA lists it.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { allowedIndustryCodes } from '../../../../data/fda/commodities.js';
import { parseFdaProductCode } from '../../../../data/fda/productCode.js';
import { isListedProductCode, productCodeName } from '../../../../data/fda/productCodeList.js';
import { normalizeProductCode, type KnownCode, type KnownCodeSource } from './knownCodes.js';
import { readCodePrefix, searchFdaProducts } from './productSearch.js';

type Db = Pick<PrismaClient, 'fdaReferenceProductCode' | '$queryRaw' | '$transaction'>;

/** FDA product codes on entry payloads: items[].pga[] declarations for agency FDA (task 4 payload). */
const PAYLOAD_CODES = Prisma.sql`jsonb_path_query(d.payload, '$.manifest[*].invoices[*].items[*].pga[*] ? (@.agency == "FDA").data.productCode')`;

/** Codes on accepted entries across all orgs: the code alone, no customer text. */
export async function codesFromFilings(db: Pick<PrismaClient, '$queryRaw'>): Promise<KnownCode[]> {
  const rows = await db.$queryRaw<Array<{ code: string; first: Date; last: Date }>>`
    SELECT j.code #>> '{}' AS code, min(d.updated_at) AS first, max(d.updated_at) AS last
    FROM abi_documents d, LATERAL ${PAYLOAD_CODES} AS j(code)
    WHERE d.status = 'ACCEPTED' AND jsonb_typeof(j.code) = 'string'
    GROUP BY 1`;
  return rows.flatMap((r) => {
    const code = normalizeProductCode(r.code);
    return code ? [{ code, industry: code.slice(0, 2), rows: 0, firstSeen: r.first, lastSeen: r.last }] : [];
  });
}

export interface LoadResult {
  added: number;
  updated: number;
}

/**
 * Merge one source's codes into the table. Nothing is ever removed: FDA's
 * files only cover what was refused or alerted. Descriptions from refusal
 * data replace others; refusal row counts are replaced by the latest file.
 */
export async function loadKnownCodes(db: Db, source: KnownCodeSource, codes: KnownCode[]): Promise<LoadResult> {
  let added = 0;
  let updated = 0;
  for (let i = 0; i < codes.length; i += 500) {
    const chunk = codes.slice(i, i + 500);
    const held = new Map(
      (await db.fdaReferenceProductCode.findMany({ where: { code: { in: chunk.map((c) => c.code) } } })).map((r) => [r.code, r]),
    );
    const writes: Prisma.PrismaPromise<unknown>[] = [];
    const fresh: Prisma.FdaReferenceProductCodeCreateManyInput[] = [];
    for (const c of chunk) {
      const h = held.get(c.code);
      if (!h) {
        fresh.push({
          code: c.code, industry: c.industry, description: c.description ?? null, sources: [source],
          refusalRows: source === 'fda-refusals' ? c.rows : 0, firstSeenAt: c.firstSeen, lastSeenAt: c.lastSeen,
        });
        continue;
      }
      const description = source === 'fda-refusals' ? c.description ?? h.description : h.description ?? c.description ?? null;
      writes.push(db.fdaReferenceProductCode.update({
        where: { code: c.code },
        data: {
          description,
          sources: h.sources.includes(source) ? h.sources : [...h.sources, source],
          ...(source === 'fda-refusals' && { refusalRows: c.rows }),
          firstSeenAt: c.firstSeen < h.firstSeenAt ? c.firstSeen : h.firstSeenAt,
          lastSeenAt: c.lastSeen > h.lastSeenAt ? c.lastSeen : h.lastSeenAt,
        },
      }));
    }
    if (fresh.length) writes.push(db.fdaReferenceProductCode.createMany({ data: fresh, skipDuplicates: true }));
    await db.$transaction(writes);
    added += fresh.length;
    updated += chunk.length - fresh.length;
  }
  return { added, updated };
}

// ── Search ─────────────────────────────────────────────────

export interface ProductCodeHit {
  code: string;
  description: string | null;
  industry: string;
  /** Where we know it from; empty for an org code we have no FDA wording for. */
  sources: string[];
}

/** `complete` when the product takes no middle letters, so its code is whole as it is. */
export interface ProductHit {
  code: string;
  complete: boolean;
  names: string[];
  className: string;
  industryName: string;
}

export interface ProductCodeSearch {
  /** Industries Table 4-1 allows for the program and processing; null when no program was given or the pair is unknown. */
  industries: string[] | null;
  /** Codes this org used before, latest first. */
  usedBefore: Array<ProductCodeHit & { lastUsedAt: string }>;
  known: ProductCodeHit[];
  /** Products in FDA's list, with "-" for the two middle letters the user then chooses. */
  products: ProductHit[];
  /** The query itself, when it is a whole 7-character code; `listed` when FDA's list has it. */
  typed?: { code: string; valid: boolean; industryFits: boolean; known: boolean; listed: boolean; description: string | null };
}

/** What the user typed, read as a code prefix (starts with two digits) or as words. */
function readQuery(q: string): { codePrefix?: string; words: string[] } {
  const codePrefix = readCodePrefix(q);
  if (codePrefix) return { codePrefix, words: [] };
  const t = q.trim().toUpperCase();
  return { words: t.split(/\s+/).filter((w) => w.length > 1).slice(0, 6) };
}

export async function searchProductCodes(
  db: Db,
  opts: { orgId: string; q?: string; program?: string; processing?: string; limit?: number },
): Promise<ProductCodeSearch> {
  const limit = Math.min(opts.limit ?? 20, 50);
  const industries = opts.program ? allowedIndustryCodes(opts.program, opts.processing) ?? null : null;
  const { codePrefix, words } = readQuery(opts.q ?? '');

  const where: Prisma.FdaReferenceProductCodeWhereInput = {
    ...(industries && { industry: { in: industries } }),
    ...(codePrefix && { code: { startsWith: codePrefix } }),
    ...(words.length > 0 && { AND: words.map((w) => ({ description: { contains: w, mode: 'insensitive' as const } })) }),
  };
  // Import Alerts write "--" for any packaging or process: FDA takes no such code on an entry, so those
  // are left to the product list. Read a few more rows than asked for, to fill the page without them.
  const known = (await db.fdaReferenceProductCode.findMany({
    where,
    orderBy: [{ refusalRows: 'desc' }, { code: 'asc' }],
    take: limit * 5,
    select: { code: true, description: true, industry: true, sources: true },
  })).filter((k) => isListedProductCode(k.code)).slice(0, limit);

  const used = await db.$queryRaw<Array<{ code: string; last: Date }>>`
    SELECT j.code #>> '{}' AS code, max(d.updated_at) AS last
    FROM abi_documents d, LATERAL ${PAYLOAD_CODES} AS j(code)
    WHERE d.org_id = ${opts.orgId}::uuid AND jsonb_typeof(j.code) = 'string'
    GROUP BY 1 ORDER BY 2 DESC LIMIT 50`;
  const usedCodes = used.flatMap((u) => {
    const code = normalizeProductCode(u.code);
    return code ? [{ code, last: u.last }] : [];
  }).filter((u) => (!industries || industries.includes(u.code.slice(0, 2))) && (!codePrefix || u.code.startsWith(codePrefix)));
  const described = new Map(
    (usedCodes.length
      ? await db.fdaReferenceProductCode.findMany({ where: { code: { in: usedCodes.map((u) => u.code) } }, select: { code: true, description: true, sources: true } })
      : []
    ).map((r) => [r.code, r]),
  );
  const usedBefore = usedCodes
    .map((u) => ({
      code: u.code,
      industry: u.code.slice(0, 2),
      description: described.get(u.code)?.description ?? productCodeName(u.code),
      sources: described.get(u.code)?.sources ?? [],
      lastUsedAt: u.last.toISOString(),
    }))
    .filter((u) => words.every((w) => u.description?.toUpperCase().includes(w)))
    .slice(0, 10);

  const usedSet = new Set(usedBefore.map((u) => u.code));
  let typed: ProductCodeSearch['typed'];
  if (codePrefix && codePrefix.length === 7) {
    const parts = parseFdaProductCode(codePrefix);
    typed = {
      code: codePrefix,
      valid: !!parts,
      industryFits: !!parts && (!industries || industries.includes(parts.industry)),
      known: known.some((k) => k.code === codePrefix) || described.has(codePrefix) ||
        !!(await db.fdaReferenceProductCode.findUnique({ where: { code: codePrefix }, select: { code: true } })),
      listed: isListedProductCode(codePrefix),
      description: productCodeName(codePrefix),
    };
  }
  const products = searchFdaProducts(opts.q ?? '', industries, limit).map(({ industry, classCode, product, names, className, industryName }) => {
    const code = `${industry}${classCode}--${product}`;
    return { code, complete: isListedProductCode(code), names, className, industryName };
  });
  return { industries, usedBefore, known: known.filter((k) => !usedSet.has(k.code)), products, ...(typed && { typed }) };
}
