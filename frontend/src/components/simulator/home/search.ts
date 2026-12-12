import { ITEMS, type ItemDef } from "./sim";

const STOP = new Set(
  "where is are my the a an did i we you leave left put find have has seen see last was were it its our your of in on to for".split(" "),
);

function norm(s: string): string {
  return s.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

function singular(w: string): string {
  if (w.length > 4 && w.endsWith("es") && !w.endsWith("ses")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

function lev(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

function wordSim(a: string, b: string): number {
  a = singular(a);
  b = singular(b);
  if (a === b) return 1;
  if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) return 0.9;
  return 1 - lev(a, b) / Math.max(a.length, b.length);
}

/** Best matching items for a question like "where are my car keys?". */
export function matchItems(query: string): { item: ItemDef; score: number }[] {
  const q = norm(query);
  const words = q.split(" ").filter((w) => w && !STOP.has(w));
  if (!words.length) return [];
  const padded = ` ${words.map(singular).join(" ")} `;
  const out: { item: ItemDef; score: number }[] = [];
  for (const item of ITEMS) {
    let best = 0;
    for (const term of [item.name, ...item.synonyms]) {
      const tw = norm(term).split(" ").filter((w) => !STOP.has(w));
      if (!tw.length) continue;
      // Whole phrase present: strongest signal, longer phrases win ties.
      if (padded.includes(` ${tw.map(singular).join(" ")} `)) {
        best = Math.max(best, 1 + tw.length * 0.1);
        continue;
      }
      // Otherwise fuzzy: every word of the term should look like some query word.
      const s = tw.reduce((sum, w) => sum + Math.max(...words.map((qw) => wordSim(qw, w))), 0) / tw.length;
      best = Math.max(best, s);
    }
    if (best >= 0.72) out.push({ item, score: best });
  }
  return out.sort((a, b) => b.score - a.score);
}
