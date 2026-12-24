/**
 * An option matches when every word typed appears in its code, name or
 * aliases. Best first: its exact code, its exact name, an exact alias, a name
 * or code that starts with what was typed, a name with the words anywhere.
 * (The default fuzzy match put "Cobb County" above "New York" for "new", and
 * unranked words put Mexico above the United States.)
 *
 * Labels read "2704 — Los Angeles, CA", or a flag and a name with the code as
 * the first keyword.
 */
export function matchesEveryWord(value: string, search: string, keywords: string[] = []): number {
  const label = value.toLowerCase();
  const aliases = keywords.map((k) => k.toLowerCase());
  const hay = [label, ...aliases].join(' ');
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.every((w) => hay.includes(w))) return 0;

  const typed = words.join(' ');
  const cut = label.indexOf(' — ');
  const code = cut >= 0 ? label.slice(0, cut) : aliases[0];
  const name = (cut >= 0 ? label.slice(cut + 3) : label.replace(/^[^\p{L}\p{N}]+/u, '')).trim();
  if (typed === code) return 1;
  if (typed === name) return 0.9;
  if (typed && aliases.includes(typed)) return 0.8;
  if (name.startsWith(typed) || label.startsWith(typed)) return 0.7;
  return 0.4;
}
