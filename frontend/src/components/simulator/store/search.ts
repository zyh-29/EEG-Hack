/** Forgiving product search: word prefixes, typos, plurals and synonyms. */
import type { Product } from "./layout";

export interface SearchEntry {
  product: Product;
  aisleName: string;
}

function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .trim();
}

function stem(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 4 && w.endsWith("es") && /(sh|ch|x|s)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

function words(s: string): string[] {
  return norm(s).split(/\s+/).filter(Boolean).map(stem);
}

/** Levenshtein distance, giving up early past `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

function wordScore(q: string, w: string): number {
  if (q === w) return 1;
  if (q.length >= 2 && w.startsWith(q)) return 0.88;
  if (q.length >= 3 && w.includes(q)) return 0.7;
  if (q.length >= 4) {
    const max = q.length >= 7 ? 2 : 1;
    const d = distance(q, w.slice(0, Math.max(w.length, q.length)), max);
    if (d <= max) return d === 1 ? 0.65 : 0.5;
    // A typo in the part typed so far.
    if (w.length > q.length && distance(q, w.slice(0, q.length), 1) <= 1) return 0.55;
  }
  return 0;
}

/** Products matching the query, best first. */
export function searchProducts(query: string, entries: SearchEntry[], limit = 8): SearchEntry[] {
  const q = words(query);
  if (q.length === 0) return [];
  const whole = norm(query);
  const scored = entries.map((e) => {
    const name = words(e.product.name);
    const extra = (e.product.keywords ?? []).flatMap(words);
    const aisle = words(e.aisleName);
    let total = 0;
    let missed = 0;
    for (const t of q) {
      let best = 0;
      for (const w of name) best = Math.max(best, wordScore(t, w));
      for (const w of extra) best = Math.max(best, wordScore(t, w) * 0.9);
      for (const w of aisle) best = Math.max(best, wordScore(t, w) * 0.6);
      if (best === 0) missed++;
      total += best;
    }
    let score = total / q.length;
    if (norm(e.product.name).includes(whole)) score += 0.3;
    if (missed > 0 && q.length > 1) score *= 0.6;
    return { e, score };
  });
  return scored
    .filter((s) => s.score >= 0.45)
    .sort((a, b) => b.score - a.score || a.e.product.name.localeCompare(b.e.product.name))
    .slice(0, limit)
    .map((s) => s.e);
}
