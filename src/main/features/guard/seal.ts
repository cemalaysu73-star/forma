// Authenticated encryption for records at rest. Nothing here is custom cryptography: it is
// node:crypto's AES-256-GCM, HKDF-SHA256 and HMAC-SHA256 used in the standard way.
//
//   sealed = "fv1:" + base64url( iv[12] | ciphertext | tag[16] )
//   key    = HKDF-SHA256(master, info "forma/vault/v1/aead")   (separate subkey for blind indexes)
//   aad    = "forma-vault-v1" NUL len(table) ":" table NUL key  (binds a record to where it lives;
//            the length prefix makes the table/key boundary unambiguous)
//
// A fresh random 96-bit IV is drawn for every record. With random IVs GCM stays safe for far
// more than 2^32 records per key; FORMA writes orders of magnitude fewer (see docs/ENCRYPTION.md).

import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';

export const SEAL_PREFIX = 'fv1:';
const IV_LEN = 12;
const TAG_LEN = 16;
const KEY_LEN = 32;

export class SealError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealError';
  }
}

export const isSealed = (s: string): boolean => s.startsWith(SEAL_PREFIX);

function aad(table: string, key: string): Buffer {
  return Buffer.from(`forma-vault-v1\0${table.length}:${table}\0${key}`, 'utf8');
}

/** What the store needs from encryption. Implemented by Vault (real) and Plain (disabled). */
export interface Sealing {
  readonly enabled: boolean;
  seal(table: string, key: string, plaintext: string): string;
  /** Plaintext, or null if the record is not sealed by this key or was tampered with. */
  open(table: string, key: string, sealed: string): string | null;
  /** Deterministic, non-reversible row id for a lookup value (keyed when enabled). */
  index(label: string, value: string): string;
}

/** AES-256-GCM sealer over one 32-byte master key. */
export class Sealer implements Sealing {
  readonly enabled = true;
  private readonly aeadKey: Buffer;
  private readonly indexKey: Buffer;

  constructor(master: Buffer) {
    if (master.length !== KEY_LEN) throw new SealError('master key must be 32 bytes');
    this.aeadKey = Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'forma/vault/v1/aead', KEY_LEN));
    this.indexKey = Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'forma/vault/v1/index', KEY_LEN));
  }

  seal(table: string, key: string, plaintext: string): string {
    const iv = randomBytes(IV_LEN);
    const cipher = createCipheriv('aes-256-gcm', this.aeadKey, iv, { authTagLength: TAG_LEN });
    cipher.setAAD(aad(table, key));
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return SEAL_PREFIX + Buffer.concat([iv, ct, cipher.getAuthTag()]).toString('base64url');
  }

  open(table: string, key: string, sealed: string): string | null {
    if (!isSealed(sealed)) return null;
    try {
      const raw = Buffer.from(sealed.slice(SEAL_PREFIX.length), 'base64url');
      if (raw.length < IV_LEN + TAG_LEN) return null;
      const iv = raw.subarray(0, IV_LEN);
      const tag = raw.subarray(raw.length - TAG_LEN);
      const ct = raw.subarray(IV_LEN, raw.length - TAG_LEN);
      const decipher = createDecipheriv('aes-256-gcm', this.aeadKey, iv, { authTagLength: TAG_LEN });
      decipher.setAAD(aad(table, key));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    } catch {
      return null; // wrong key, wrong table or key, or modified bytes: all look the same on purpose
    }
  }

  index(label: string, value: string): string {
    return createHmac('sha256', this.indexKey).update(label).update('\0').update(value).digest('hex').slice(0, 32);
  }
}

/** Used when no secret store is available: stores data as before, and says so everywhere. */
export class Plain implements Sealing {
  readonly enabled = false;
  seal(_table: string, _key: string, plaintext: string): string {
    return plaintext;
  }
  open(_table: string, _key: string, sealed: string): string | null {
    return isSealed(sealed) ? null : sealed;
  }
  index(label: string, value: string): string {
    return createHash('sha256').update(label).update('\0').update(value).digest('hex').slice(0, 32);
  }
}

export const newMasterKey = (): Buffer => randomBytes(KEY_LEN);

// ── Files at rest (Library images) ────────────────────────────────────────────────────────
// Each file gets its own random 256-bit key; the key is stored inside the file's sealed
// database record, so it is protected (wrapped) by the vault key like any other record field.
// Same standard AES-256-GCM as above, through node:crypto:
//
//   file = "FVF1" | iv[12] | ciphertext | tag[16]
//   aad  = "forma-file-v1" NUL name          (binds the bytes to the file name they were written as)

export const FILE_MAGIC = Buffer.from('FVF1', 'latin1');

export const isSealedFile = (b: Buffer): boolean => b.length >= FILE_MAGIC.length + IV_LEN + TAG_LEN && b.subarray(0, 4).equals(FILE_MAGIC);

const fileAad = (name: string): Buffer => Buffer.from(`forma-file-v1\0${name}`, 'utf8');

/** Encrypt `data` for the file `name` under a fresh key; returns the bytes to write and the key. */
export function sealFile(name: string, data: Buffer): { bytes: Buffer; key: Buffer } {
  const key = randomBytes(KEY_LEN);
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LEN });
  cipher.setAAD(fileAad(name));
  const ct = Buffer.concat([cipher.update(data), cipher.final()]);
  return { bytes: Buffer.concat([FILE_MAGIC, iv, ct, cipher.getAuthTag()]), key };
}

/** The plaintext, or null if the bytes are not a sealed file for `name` under `key`, or were changed. */
export function openFile(name: string, bytes: Buffer, key: Buffer): Buffer | null {
  if (!isSealedFile(bytes) || key.length !== KEY_LEN) return null;
  try {
    const iv = bytes.subarray(4, 4 + IV_LEN);
    const tag = bytes.subarray(bytes.length - TAG_LEN);
    const ct = bytes.subarray(4 + IV_LEN, bytes.length - TAG_LEN);
    const d = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LEN });
    d.setAAD(fileAad(name));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]);
  } catch {
    return null;
  }
}
