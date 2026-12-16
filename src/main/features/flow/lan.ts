// This computer's network addresses, for the QR sheet: a phone cannot open "localhost", but it
// can open this machine's address on the same network. Read from the OS interface list; nothing
// is probed or contacted.

import type { NetworkInterfaceInfo } from 'node:os';

export interface LanAddress {
  label: string;
  ip: string;
}

const VIRTUAL = /vEthernet|VMware|VirtualBox|vbox|docker|WSL|Hyper-V|Npcap|Bluetooth|Loopback|veth|br-/i;

const isPrivate = (ip: string): boolean => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

export function lanAddresses(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>): LanAddress[] {
  const out: LanAddress[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (VIRTUAL.test(name)) continue;
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || i.internal || i.address.startsWith('169.254.')) continue;
      out.push({ label: name, ip: i.address });
    }
  }
  return out.sort((a, b) => Number(isPrivate(b.ip)) - Number(isPrivate(a.ip))).slice(0, 4);
}

/** Loopback hosts: where "localhost" only means this computer. */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || h === '0.0.0.0' || /^127(\.\d{1,3}){3}$/.test(h);
}

/** `url` with its host replaced by `ip`, keeping scheme, port, path, query and fragment. */
export function withHost(url: string, ip: string): string {
  const u = new URL(url);
  u.hostname = ip;
  return u.href;
}
