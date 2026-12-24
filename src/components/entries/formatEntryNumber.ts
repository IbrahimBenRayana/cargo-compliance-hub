/** An entry number as filers write it, XXX-NNNNNNN-N. It is stored without the hyphens. */
export function formatEntryNumber(raw: string | null | undefined): string {
  const flat = (raw ?? '').replace(/[\s-]/g, '').toUpperCase();
  const m = /^([A-Z0-9]{3})(\d{7})(\d)$/.exec(flat);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : raw ?? '';
}
