// Environment labels: which of local / development / staging / production an address
// belongs to. A pure matcher over URL patterns; nothing here touches the network.
//
// Pattern syntax:  [scheme://]host[:port][/path]
//   host     letters, digits, dots, hyphens; `*` matches any run of those. `*.example.com`
//            matches every subdomain but not `example.com` itself (add it as its own rule).
//            `[::1]` is an IPv6 literal. A lone `*` matches any host.
//   port     digits or `*`; no port means any port.
//   path     matches as a prefix at a segment boundary: `/admin` matches `/admin/users`
//            but not `/administrator`. `*` inside it matches anything.
// The first matching rule wins; the user's rules are tried before the defaults.

import type { EnvKind, EnvRule } from './flow';

export const ENV_LABEL: Record<EnvKind, string> = {
  local: 'Local',
  development: 'Development',
  staging: 'Staging',
  production: 'Production',
};

/** Short form for the badge next to the address. */
export const ENV_SHORT: Record<EnvKind, string> = {
  local: 'Local',
  development: 'Dev',
  staging: 'Staging',
  production: 'Prod',
};

/** Index into the space tint scale (--tint-N). Production does not use one: it gets the caution treatment. */
export const ENV_TINT: Record<EnvKind, number> = { local: 5, development: 2, staging: 4, production: -1 };

export const DEFAULT_RULES: readonly EnvRule[] = [
  'localhost',
  '127.0.0.1',
  '[::1]',
  '*.localhost',
  '*.test',
  '*.local',
].map((pattern) => ({ id: `default:${pattern}`, pattern, env: 'local' as const }));

export interface ParsedPattern {
  scheme: 'http' | 'https' | null;
  host: string;
  port: string | null;
  path: string | null;
}

const HOST = /^(?:\[[0-9a-f:.*]+\]|[a-z0-9*](?:[a-z0-9.*-]*[a-z0-9*])?)$/;

/** Parse a pattern; null when it is not one. Case-insensitive. */
export function parsePattern(input: string): ParsedPattern | null {
  let rest = input.trim().toLowerCase();
  if (!rest || rest.length > 120 || /\s/.test(rest)) return null;
  let scheme: ParsedPattern['scheme'] = null;
  const s = /^(https?):\/\//.exec(rest);
  if (s) {
    scheme = s[1] as 'http' | 'https';
    rest = rest.slice(s[0].length);
  } else if (rest.includes('://')) return null;

  const slash = rest.indexOf('/');
  const authority = slash < 0 ? rest : rest.slice(0, slash);
  let path: string | null = slash < 0 ? null : rest.slice(slash);
  if (path === '/') path = null;
  if (path && /[?#]/.test(path)) return null;

  let host = authority;
  let port: string | null = null;
  const pm = /^(.*?):(\d{1,5}|\*)$/.exec(authority);
  if (pm && !/^\[[^\]]*$/.test(pm[1]!)) {
    host = pm[1]!;
    port = pm[2]!;
    if (port !== '*' && Number(port) > 65535) return null;
  }
  if (!host || !HOST.test(host) || host.includes('..')) return null;
  return { scheme, host, port: port === '*' ? null : port, path };
}

/** The pattern written the way it is stored: lower-case, a bare `/` path dropped. */
export function normalizePattern(input: string): string | null {
  const p = parsePattern(input);
  if (!p) return null;
  return `${p.scheme ? `${p.scheme}://` : ''}${p.host}${p.port ? `:${p.port}` : ''}${p.path ?? ''}`;
}

const escapeRe = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const hostRe = (host: string) => new RegExp(`^${escapeRe(host).replace(/\*/g, '[a-z0-9.-]*')}$`);
const pathRe = (path: string) => {
  const body = escapeRe(path).replace(/\*/g, '.*');
  return new RegExp(path.endsWith('*') ? `^${body}$` : `^${body}(?:/.*)?$`);
};

const compiled = new Map<string, { p: ParsedPattern; host: RegExp; path: RegExp | null } | null>();

function compile(pattern: string) {
  if (compiled.has(pattern)) return compiled.get(pattern)!;
  const p = parsePattern(pattern);
  const c = p ? { p, host: hostRe(p.host), path: p.path ? pathRe(p.path) : null } : null;
  if (compiled.size > 256) compiled.clear();
  compiled.set(pattern, c);
  return c;
}

export function matchesPattern(pattern: string, url: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const c = compile(pattern);
  if (!c) return false;
  const { p } = c;
  if (p.scheme && `${p.scheme}:` !== url.protocol) return false;
  if (p.port) {
    const effective = url.port || (url.protocol === 'https:' ? '443' : '80');
    if (effective !== p.port) return false;
  }
  if (!c.host.test(url.hostname.toLowerCase())) return false;
  if (c.path && !c.path.test(url.pathname.toLowerCase())) return false;
  return true;
}

export interface EnvMatch {
  env: EnvKind;
  rule: EnvRule;
  builtin: boolean;
}

/** The environment of `url`, or null when no rule matches (an ordinary site). */
export function envFor(url: string, userRules: readonly EnvRule[] = []): EnvMatch | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  for (const rule of userRules) if (matchesPattern(rule.pattern, u)) return { env: rule.env, rule, builtin: false };
  for (const rule of DEFAULT_RULES) if (matchesPattern(rule.pattern, u)) return { env: rule.env, rule, builtin: true };
  return null;
}

/** Why a pattern is not accepted, in words for the field it was typed into; null when fine. */
export function patternProblem(input: string): string | null {
  const t = input.trim();
  if (!t) return 'Enter a host such as staging.example.com';
  if (t.length > 120) return 'Too long';
  if (/\s/.test(t)) return 'Spaces are not allowed';
  if (/[?#]/.test(t)) return 'Leave out the query and fragment';
  if (!parsePattern(t)) return 'Use a host like staging.example.com or *.example.com';
  return null;
}

/** Keep only rules that parse, with patterns normalised and ids unique. */
export function cleanRules(rules: readonly EnvRule[], max = 48): EnvRule[] {
  const seen = new Set<string>();
  const out: EnvRule[] = [];
  for (const r of rules) {
    const pattern = normalizePattern(r.pattern);
    if (!pattern || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({ id: r.id, pattern, env: r.env });
    if (out.length >= max) break;
  }
  return out;
}
