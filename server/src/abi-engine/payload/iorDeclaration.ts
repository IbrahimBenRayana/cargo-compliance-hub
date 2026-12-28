/** The 15-Record declaration an entry's `ior` slice makes; undefined when nobody has answered. */
import type { AeIorDeclaration } from '../ae/builder.js';
import type { AbiIOR } from '../../services/abi/types.js';
import { canonicalImporterNumber } from '../records/importerNumber.js';

export function iorDeclarationFrom(ior: Partial<AbiIOR> | undefined): AeIorDeclaration | undefined {
  if (ior?.usImporterOfRecord === undefined) return undefined;
  return {
    usImporterOfRecord: ior.usImporterOfRecord,
    brokerActingAsIor: ior.brokerActingAsIor ?? false,
    principalOnPoa: ior.principalOnPoa
      ? canonicalImporterNumber(ior.principalOnPoa)?.number ?? ior.principalOnPoa
      : undefined,
  };
}
