/**
 * U.S. importer of record attestation (CBP foreign IOR rule, 19 CFR 110.2;
 * docs/specs/foreign-ior-rule.md §5). When a user declares the IOR a U.S.
 * importer of record in the entry wizard they tick an attestation box
 * (`ior.usIorAttested`); the server, never the browser, records who ticked
 * it and when. The stamp belongs to one declaration for one party: another
 * IOR number, another principal, or the broker becoming (or ceasing to be)
 * the IOR needs a new one. Every U.S. entry is attested by a person; a saved
 * importer only suggests the answer.
 *
 * The draft schema strips unknown keys, so a client cannot send the stamp
 * fields itself.
 */
export interface IorAttestationStamp {
  usIorAttestedById: string;
  usIorAttestedByEmail: string;
  usIorAttestedAt: string;
}

type IorSlice = Record<string, unknown> & {
  number?: unknown;
  usImporterOfRecord?: unknown;
  usIorAttested?: unknown;
  brokerActingAsIor?: unknown;
  principalOnPoa?: unknown;
};

const STAMP_KEYS: (keyof IorAttestationStamp)[] = ['usIorAttestedById', 'usIorAttestedByEmail', 'usIorAttestedAt'];

function attested(ior: IorSlice | undefined): boolean {
  return ior?.usImporterOfRecord === true && ior?.usIorAttested === true;
}

/** With the broker as IOR the U.S. answer is about the principal (V114, ESF-42). */
function sameParty(a: IorSlice, b: IorSlice): boolean {
  return (
    a.number === b.number &&
    (a.brokerActingAsIor === true) === (b.brokerActingAsIor === true) &&
    (a.principalOnPoa || '') === (b.principalOnPoa || '')
  );
}

/** A U.S. answer no named user has confirmed: the app must not send it. */
export function usIorUnattested(
  ior: { usImporterOfRecord?: unknown; usIorAttested?: unknown; usIorAttestedAt?: unknown } | undefined
): boolean {
  return ior?.usImporterOfRecord === true && !(ior.usIorAttested === true && typeof ior.usIorAttestedAt === 'string');
}

/**
 * The merged payload with the attestation stamp carried forward, freshly
 * set, or removed. `previous` is the payload before this update.
 */
export function stampIorAttestation<P extends { ior?: unknown }>(
  previous: { ior?: unknown } | null | undefined,
  merged: P,
  user: { id: string; email: string },
  now: Date = new Date()
): P {
  const ior = merged.ior as IorSlice | undefined;
  if (!ior || typeof ior !== 'object') return merged;

  const next: IorSlice = { ...ior };
  for (const key of STAMP_KEYS) delete next[key];

  if (attested(ior)) {
    const before = previous?.ior as IorSlice | undefined;
    if (before && attested(before) && sameParty(before, ior) && typeof before.usIorAttestedAt === 'string') {
      for (const key of STAMP_KEYS) next[key] = before[key];
    } else {
      next.usIorAttestedById = user.id;
      next.usIorAttestedByEmail = user.email;
      next.usIorAttestedAt = now.toISOString();
    }
  } else if (ior.usIorAttested !== undefined && ior.usImporterOfRecord !== true) {
    // The box only means something next to a U.S. declaration.
    delete next.usIorAttested;
  }
  return { ...merged, ior: next };
}
