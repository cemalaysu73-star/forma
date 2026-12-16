import { describe, expect, it } from 'vitest';
import { fold, frecency, fuzzyMatch } from '../src/shared/fuzzy';

const score = (q: string, t: string) => fuzzyMatch(q, t)?.score ?? Number.NEGATIVE_INFINITY;

describe('fuzzyMatch', () => {
  it('returns null when the query is not a subsequence', () => {
    expect(fuzzyMatch('xyz', 'github')).toBeNull();
    expect(fuzzyMatch('hg', 'github')).toBeNull(); // letters present but out of order
    expect(fuzzyMatch('gitt', 'git')).toBeNull();
  });

  it('matches everything with score 0 for an empty query', () => {
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, hits: [] });
    expect(fuzzyMatch('   ', 'anything')).toEqual({ score: 0, hits: [] });
  });

  it('ranks a prefix above a match in the middle', () => {
    expect(score('git', 'GitHub')).toBeGreaterThan(score('git', 'Digital'));
    expect(score('git', 'GitHub')).toBeGreaterThan(score('git', 'Legit'));
  });

  it('ranks a word-start match above a match inside a word', () => {
    expect(score('doc', 'my docs')).toBeGreaterThan(score('doc', 'mydocs'));
    expect(score('doc', 'Open Docs')).toBeGreaterThan(score('doc', 'Undocumented'));
  });

  it('treats - _ . / : and space as word boundaries', () => {
    expect(score('map', 'site/maps')).toBeGreaterThan(score('map', 'sitemaps'));
    expect(score('map', 'site-maps')).toBeGreaterThan(score('map', 'sitemaps'));
  });

  it('reports hit indices for a substring match', () => {
    expect(fuzzyMatch('hub', 'GitHub')?.hits).toEqual([3, 4, 5]);
  });

  it('reports hit indices for a subsequence match', () => {
    const m = fuzzyMatch('gh', 'GitHub');
    expect(m).not.toBeNull();
    expect(m!.hits).toHaveLength(2);
    expect(m!.hits[0]).toBe(0);
  });

  it('is case-insensitive', () => {
    expect(fuzzyMatch('GITHUB', 'github')).not.toBeNull();
    expect(score('GITHUB', 'github')).toBe(score('github', 'GITHUB'));
  });

  it('prefers a shorter text for the same match', () => {
    expect(score('git', 'git')).toBeGreaterThan(score('git', 'git with a very long trailing title'));
  });

  it('scores a subsequence below a contiguous substring', () => {
    expect(score('abc', 'xabcx')).toBeGreaterThan(score('abc', 'xaxbxcx'));
  });
});

describe('Turkish and accent folding', () => {
  it('folds Turkish letters', () => {
    expect(fold('İstanbul')).toBe('istanbul');
    expect(fold('ISPARTA ışık')).toBe('isparta isik');
    expect(fold('Şişli Çay Öğün Üzüm')).toBe('sisli cay ogun uzum');
  });

  it('finds İstanbul with an ASCII query, and the reverse', () => {
    expect(fuzzyMatch('istanbul', 'İstanbul rehberi')).not.toBeNull();
    expect(fuzzyMatch('İSTANBUL', 'istanbul')).not.toBeNull();
    expect(fuzzyMatch('sisli', 'Şişli haritası')).not.toBeNull();
    expect(fuzzyMatch('cay', 'Çay demleme')).not.toBeNull();
  });

  it('treats a folded prefix as a prefix', () => {
    expect(score('istanbul', 'İstanbul')).toBeGreaterThan(score('istanbul', 'Visit İstanbul'));
  });

  it('strips combining accents', () => {
    expect(fold('Café Münch')).toBe('cafe munch');
    expect(fuzzyMatch('cafe', 'Café Central')).not.toBeNull();
  });
});

describe('frecency', () => {
  const now = Date.UTC(2026, 0, 1);
  const day = 86_400_000;

  it('is higher for a recent visit than an old one', () => {
    expect(frecency(10, now, now)).toBeGreaterThan(frecency(10, now - 30 * day, now));
  });

  it('decays monotonically with age', () => {
    const ages = [0, 1, 3, 7, 14, 30, 90];
    const values = ages.map((a) => frecency(10, now - a * day, now));
    for (let i = 1; i < values.length; i++) expect(values[i]!).toBeLessThan(values[i - 1]!);
  });

  it('never decays below the 35% floor of its undecayed value', () => {
    const fresh = frecency(10, now, now);
    const ancient = frecency(10, now - 3650 * day, now);
    expect(ancient).toBeGreaterThanOrEqual(fresh * 0.35 - 1e-9);
    expect(ancient).toBeGreaterThan(0);
  });

  it('grows with visit count and is capped at 40', () => {
    expect(frecency(100, now, now)).toBeGreaterThan(frecency(2, now, now));
    expect(frecency(1e12, now, now)).toBe(40);
  });

  it('is 0 for zero visits', () => {
    expect(frecency(0, now, now)).toBe(0);
  });

  it('treats a future timestamp as age 0', () => {
    expect(frecency(5, now + 5 * day, now)).toBe(frecency(5, now, now));
  });
});
