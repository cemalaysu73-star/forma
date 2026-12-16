# Encryption at rest

Status: implemented and tested (unit tests, and `scripts/qa-guard.mjs` against the real app). Not independently reviewed.

## What it protects against, and what it does not

Protects: someone reading FORMA's own databases (`forma.db`, `library.db`) and Library image files from a **copied profile, a backup, a stolen disk image, or another user account** on the same machine. Without the OS account that created the key, `forma.db` is ciphertext.

Does **not** protect:

- **Malware or any process running as you.** It can ask the OS to unwrap the same key (DPAPI, Keychain and libsecret release the key to the logged-in user's processes). Neither does FORMA hide data from its own process memory.
- **A live, unlocked, logged-in session.**
- **Chromium's own profile** (cookies, cache, local storage, IndexedDB, service workers). Chromium manages these. The cache holds page URLs and bodies in the clear; `qa-guard` prints which files outside `forma.db` contain a visited URL (today: `Partitions/web/Cache`). Clear them with Settings > Privacy or "clear on exit".
- **Cookies in development runs.** Chromium encrypts its cookie store (with a key from DPAPI / Keychain / libsecret) only when Electron's `EnableCookieEncryption` fuse is on. FORMA reads the fuse wire of the running binary at startup and shows the result in Settings > Encryption > "Cookies and site storage". The stock development binary (`node_modules/electron/dist/electron.exe`) has it **off** (verified: wire `101100011`, `node scripts/fuses.mjs`, `tests/engine-fuses.test.ts`), so dev runs keep cookies unencrypted. FORMA does not modify that binary. The packaging step flips it with `@electron/fuses` (see `src/main/engine/fuses.ts`); the fuse is one-way, so it must be on from the first release. Not done: packaging needs the owner's yes.
- **Metadata**: file sizes, row counts and write times of `forma.db` are visible. Settings, space names and tab-independent preferences are not sensitive and are stored as plain JSON.
- **Downloaded files**, which are ordinary files in your Downloads folder.

## What is encrypted

| Data | Table or key | How it is stored |
| --- | --- | --- |
| Saved session (open tabs, back/forward lists, window layout) | `kv` key `session` | sealed value |
| Space notes | `kv` key `notes` | sealed value |
| Favorites | `kv` key `favorites` | sealed value |
| Guard preferences, including per-site exceptions | `kv` key `guard` | sealed value |
| History: URL, title, host, visit count, last visit | `history2` | one sealed record per row; row id is a keyed hash of the URL |
| Remembered permission decisions | `permissions2` | one sealed record per row; id is a keyed hash of origin and permission |
| Site icons | `favicons2` | sealed record containing host and image; id is a keyed hash of the host |
| Studio colour palettes, per space | `kv` keys `studio.palette.<spaceId>` | sealed value |
| Library items (title, address, site, icon, text, image address, note, tags, palette, file keys) | `library.db`, `items.data` | one sealed record per row (table `flow.items`, bound to the row id); `url_key` is a keyed hash of the address so a saved page is found without storing it. Plain columns: id, kind, collection id, image size, file names (random ids), times |
| Library collections | `library.db`, `collections.data` | sealed name |
| Saved sessions (Flow) | `library.db`, `sessions.data` | sealed name, space and tabs |
| Library settings (rules, endpoints, layout) | `library.db`, `kv` | sealed value |
| Library thumbnails and original images | `library/<id>.t.jpg`, `library/<id>.<ext>` | each file encrypted with its own key, see below |

Not encrypted: `settings`, `spaces` (names and tints), and the `updated` time on icon rows.

## Construction (all standard `node:crypto`; nothing custom)

- **Data key**: 256 random bits (`randomBytes(32)`), created on first run.
- **Key at rest**: wrapped with Electron `safeStorage` (Windows DPAPI, macOS Keychain, Linux libsecret/kwallet) and stored as `vault.key` (JSON, mode 0600, written to a temp file and renamed). The raw key exists only in memory. FORMA uses the asynchronous API (`encryptStringAsync` / `decryptStringAsync`); the vault opens before the store, as an awaited step of startup. Key file `v: 2` means the key was wrapped with the async API; `v: 1` files (the deprecated sync API, earlier builds) are read and re-wrapped, see Migration.
- **Subkeys**: HKDF-SHA256 from the data key, one for AES (`forma/vault/v1/aead`) and one for blind indexes (`forma/vault/v1/index`).
- **Records**: AES-256-GCM, a fresh random 96-bit IV per record, 128-bit tag. Stored as `fv1:` + base64url(IV | ciphertext | tag). `fv1` is the format version.
- **Associated data**: `"forma-vault-v1" NUL len(table) ":" table NUL key`. A record only opens in the table and row (or kv key) it was written to, so swapping rows, or moving a value to another key, fails authentication. (A unit test caught an earlier version whose separator was ambiguous; the length prefix fixes it.)
- **Row ids**: HMAC-SHA256 (index subkey) of the lookup value, truncated to 128 bits. The database holds no URL, host or origin, and an attacker without the key cannot test guesses against the ids.
- **Nonce budget**: random 96-bit IVs are safe up to about 2^32 records under one key. FORMA writes at most a few thousand per day, so the budget lasts far beyond the life of a profile. There is no key rotation yet.
- **Tampering**: any change to IV, ciphertext, tag, table or key makes `open` return null. Unreadable rows are skipped and counted, never trusted.

## Library image files

Each image file gets its own random 256-bit key (`randomBytes(32)`) and is encrypted with AES-256-GCM: file = `FVF1` + IV(12) + ciphertext + tag(16), associated data `"forma-file-v1" NUL <file name>` so a file renamed to another item's name fails to open. The file key is stored inside that item's sealed record, so it is wrapped by the vault key like every other field (`src/main/features/guard/seal.ts`, `sealFile` / `openFile`). Thumbnails are decrypted in memory when the Library asks for them; Export writes decrypted copies to the folder you chose.

Existing plaintext files are encrypted at the next start: the new key is committed to the row first, then the file is written to a temporary name and renamed over the old one, so a crash in between leaves a readable plaintext file that the next start finishes. The old plaintext bytes are not overwritten in place (a rename on most file systems leaves them in free space until reused; SSDs make in-place overwrites unreliable anyway).

## Searching history

History is decrypted into memory (about 50,000 rows at most) and searched there, with the same ranking as before. The database never sees a query. I chose this over keyed-hash prefix tokens because tokens leak the number and shape of words per entry, make fuzzy ranking impossible, and add index tables that need their own protection. The cost is memory (roughly 10 MB at the cap) and a decrypt pass. That pass no longer blocks startup: it runs in slices of 1,000 rows after the first window is up (measured on 50,000 rows: store open 905 ms before, 32 ms now). A search, removal or clear that comes before it finishes reads the rest at once, and visits recorded meanwhile wait and are applied in order. Rows sealed under the current key skip recomputing their keyed id (the associated data already binds them to it).

History, title and icon writes are batched: they reach the database in one transaction at most a second later, and on quit, sleep or crash-safe save points (`flush`). A removal cancels a pending write of the same entry.

## If no secret store exists

On Linux without a keyring `safeStorage` falls back to a hard-coded password (`basic_text`); FORMA treats that as **unavailable**, because it is obfuscation, not protection. In that state:

- Nothing is encrypted, no key file is written, and data is stored as before (same schema, readable JSON).
- Settings > Encryption says "Not available on this system" and what that means. This is never silent.
- If a secret store appears later, FORMA seals the existing plaintext rows at the next start.

## Profile moved or key lost

If `vault.key` exists but this account cannot unwrap it (copied profile, reset sign-in credentials), FORMA sets the old file aside as `vault.key.unreadable-<time>` (never overwrites it), makes a new key, and shows "Key was replaced". Records sealed under the old key stay in the file, unreadable, and are counted in Settings. "Delete unreadable data" removes them. If the cause was temporary (for example a locked keyring), restoring the renamed file brings the data back.

## Migration

**Key file v1 to v2.** If the key file is `v: 1`, FORMA unwraps it with the async API (Electron documents that it reads data written by the sync one); if that fails it tries the sync API once. It then wraps the same key with the async API, checks that the new blob unwraps to the same key, and atomically replaces the file with `v: 2`. If the check fails the v1 file is kept and used. The same re-wrap happens when the OS reports that the blob should be re-encrypted (`shouldReEncrypt`). If the async API is unavailable but the sync one works, the sync one is used (Settings shows the vault on as before). `qa-guard` writes a real v1 file with the sync API, restarts, and checks the key is the same and the file is v2; `tests/engine-vault.test.ts` covers every branch.

**Library.** On first start after upgrade, `library.db` rows written in plaintext are sealed (the readable columns are emptied), collection names, sessions and settings are sealed, image files are encrypted, and the database is checkpointed and vacuumed with `secure_delete` on. `tests/guard-library-seal.test.ts` builds a database with the previous schema and scans the files afterwards; `qa-guard` saves a page in the real app and scans `library.db`, its WAL and the image files.

**Plaintext tables.**
On first start after upgrade, readable `history`, `permissions` and `favicons` tables are copied into the sealed tables and dropped, and plaintext `kv` values are sealed. SQLite runs with `secure_delete = ON`, and after migration FORMA truncates the WAL (`wal_checkpoint(TRUNCATE)`) and runs `VACUUM`, so the old bytes are not left in free pages or the log. `qa-guard` plants a plaintext database and scans the file and WAL for the old values afterwards.

## For other features

`import { vault } from '.../guard/vault-electron'` gives the process-wide vault (call after `app` is ready):

```ts
const v = vault();
const blob = v.seal('mytable', rowKey, JSON.stringify(value)); // 'fv1:...' (or the text itself if v.enabled is false)
const text = v.open('mytable', rowKey, blob);                  // string, or null if unreadable
const id = v.index('mytable', naturalKey);                      // keyed row id for lookups
```

Use a distinct table name per feature; the table and key are bound into every record. When `v.enabled` is false the data is plaintext, and your UI should say so.

## Known limits

- Isolated spaces (`persist:space-<id>` partitions) are Chromium storage like `persist:web`: not sealed by the vault, protected by the cookie-encryption fuse once packaged.
- Library metadata that stays visible: how many items, their kind, image sizes, collection membership (as random ids) and times.
- The key lives in process memory for the whole run.
- No password or passphrase option: the OS account is the only credential.
