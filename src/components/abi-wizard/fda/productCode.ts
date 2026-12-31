/** FDA product code helpers for the wizard's FDA panel. */
import { useQuery } from '@tanstack/react-query';
import { fdaApi, type FdaProductCodeDetail } from '@/api/client';

export const FDA_PRODUCT_CODE_BUILDER_URL = 'https://www.accessdata.fda.gov/scripts/ora/pcb/';

export type ProductCodeOrigin = 'used-before' | 'known' | 'listed' | 'typed';

const SHAPE = /^[0-9]{2}[A-Z0-9][A-Z-][A-Z-][A-Z0-9]{2}$/;

/** The SG Table 9-7 parts of a 7-character code, in words. */
export function decodeProductCode(code: string): string | null {
  if (!SHAPE.test(code)) return null;
  const part = (c: string) => (c === '-' ? 'none' : c);
  return `Industry ${code.slice(0, 2)} · class ${code[2]} · subclass ${part(code[3])} · process ${part(code[4])} · product ${code.slice(5)}`;
}

/** A product still to be given its packaging and process letters: "16A··45". */
export function openProductCode(code: string): string {
  return `${code.slice(0, 3)}··${code.slice(5)}`;
}

/** A code in FDA's words, from the server's copy of FDA's list. */
export function useProductCode(code: string | undefined) {
  return useQuery({
    queryKey: ['fda-product-code', code],
    queryFn: () => fdaApi.productCode(code!),
    enabled: !!code && SHAPE.test(code),
    staleTime: 60 * 60_000,
  });
}

/** "Tuna · Metal · Commercially Sterile" */
export function nameOfCode(detail: FdaProductCodeDetail): string {
  return [detail.names[0], detail.subclassName, detail.processName].filter(Boolean).join(' · ');
}

/** A suggestion the user picked, and what it was shown among. */
export interface AiPick {
  code: string;
  /** False while the packaging and process letters are still to be chosen. */
  complete: boolean;
  source: 'ai';
  model: string;
  version: string;
  shown: string[];
}

/** Logs what became of the suggestions, once a code is on the line: the one it came from, or none of them. */
export function logSuggestionChoice({ shown, model, version }: AiPick, code: string) {
  const product = (c: string) => c.slice(0, 3) + c.slice(5);
  const chosen = shown.find((c) => product(c) === product(code)) ?? null;
  void fdaApi.recordSuggestionChoice({ chosen, shown, model, version }).catch(() => undefined);
}
