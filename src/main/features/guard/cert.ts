// Certificate details for the site panel. Pure formatting of what Chromium already verified.

import type { CertInfo } from '../../../shared/features/guard';

/** "sha256/BASE64" (Electron's form) to "AB:CD:..." */
export function fingerprintHex(fp: string): string {
  const m = /^sha256\/(.+)$/.exec(fp);
  if (!m) return fp;
  return Buffer.from(m[1]!, 'base64').toString('hex').toUpperCase().match(/../g)?.join(':') ?? fp;
}

interface Principal {
  commonName?: string;
  organizations?: string[];
  country?: string;
}

const principal = (p: Principal | undefined): CertInfo['subject'] => ({
  commonName: p?.commonName ?? '',
  organization: p?.organizations?.[0] ?? '',
  country: p?.country ?? '',
});

export function toCertInfo(
  c: { subject?: Principal; issuer?: Principal; validStart: number; validExpiry: number; fingerprint: string },
  verification: string,
): CertInfo {
  return {
    subject: principal(c.subject),
    issuer: principal(c.issuer),
    validFrom: c.validStart * 1000,
    validTo: c.validExpiry * 1000,
    fingerprint: fingerprintHex(c.fingerprint),
    verification,
  };
}
