/** What the document picker accepts. The server enforces the same limits; these only save a round trip. */

export const MAX_FILES = 6;
export const MAX_BYTES = 10 * 1024 * 1024;
const READABLE = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

/** Why a chosen set of files cannot be read, or null when it can. */
export function refusal(files: File[]): string | null {
  if (files.length > MAX_FILES) return `Up to ${MAX_FILES} documents can be read at once. You chose ${files.length}.`;
  const wrongType = files.find((f) => !READABLE.includes(f.type));
  if (wrongType) return `${wrongType.name} cannot be read. Use PDF, JPEG, PNG or WebP.`;
  const tooBig = files.find((f) => f.size > MAX_BYTES);
  if (tooBig) return `${tooBig.name} is over the 10 MB limit.`;
  return null;
}
