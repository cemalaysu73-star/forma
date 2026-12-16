// Fuzzy matching and ranking for the command center.
// Scores reward: prefix matches, word-start matches, contiguous runs; and fold
// Turkish and other accented letters so "istanbul" finds "İstanbul".

const FOLD: Record<string, string> = {
  ı: 'i', İ: 'i', ş: 's', Ş: 's', ğ: 'g', Ğ: 'g', ç: 'c', Ç: 'c', ö: 'o', Ö: 'o', ü: 'u', Ü: 'u',
};

export function fold(s: string): string {
  return s
    .replace(/[ıİşŞğĞçÇöÖüÜ]/g, (c) => FOLD[c] ?? c)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

export interface Match {
  score: number;
  /** Indices into the original text that matched, for highlighting. */
  hits: number[];
}

const isBoundary = (text: string, i: number) => i === 0 || /[\s\-_./:]/.test(text[i - 1] ?? '');

/** Returns null when not every query character appears in order. */
export function fuzzyMatch(query: string, text: string): Match | null {
  const q = fold(query).trim();
  if (!q) return { score: 0, hits: [] };
  const t = fold(text);
  if (t.length !== text.length) return fuzzyFolded(q, t); // folding changed length: no hit offsets

  // Fast path: substring.
  const at = t.indexOf(q);
  if (at >= 0) {
    const hits = Array.from({ length: q.length }, (_, k) => at + k);
    let score = 100 + q.length * 4;
    if (at === 0) score += 60;
    else if (isBoundary(text, at)) score += 35;
    score -= Math.min(at, 30) * 0.5;
    score -= Math.max(0, t.length - q.length) * 0.08;
    return { score, hits };
  }
  return subsequence(q, t, text);
}

function fuzzyFolded(q: string, t: string): Match | null {
  const at = t.indexOf(q);
  if (at >= 0) return { score: 100 + q.length * 4 + (at === 0 ? 60 : 0), hits: [] };
  const m = subsequence(q, t, t);
  return m ? { score: m.score, hits: [] } : null;
}

function subsequence(q: string, t: string, original: string): Match | null {
  const hits: number[] = [];
  let score = 0;
  let ti = 0;
  let run = 0;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    // Prefer a word-boundary occurrence if one exists ahead.
    let found = -1;
    for (let k = ti; k < t.length; k++) {
      if (t[k] === ch) {
        if (isBoundary(original, k)) {
          found = k;
          break;
        }
        if (found < 0) found = k;
      }
    }
    if (found < 0) return null;
    const contiguous = hits.length > 0 && found === hits[hits.length - 1]! + 1;
    run = contiguous ? run + 1 : 0;
    score += 4 + run * 5 + (isBoundary(original, found) ? 10 : 0) - Math.min(found - ti, 10) * 0.6;
    hits.push(found);
    ti = found + 1;
  }
  return { score, hits };
}

/** Frecency in [0, 40]: visit count with a recency half-life of a week. */
export function frecency(visitCount: number, lastVisit: number, now = Date.now()): number {
  const ageDays = Math.max(0, (now - lastVisit) / 86_400_000);
  const recency = Math.pow(0.5, ageDays / 7);
  return Math.min(40, Math.log2(1 + visitCount) * 6 * (0.35 + 0.65 * recency));
}
