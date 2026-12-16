// Session partition names for web content. Pure, so it is unit-tested.

/** Shared persistent partition for tabs of normal (non-isolated) spaces. */
export const WEB_PARTITION = 'persist:web';

/**
 * The persistent partition of an isolated space: its own cookies, storage and cache on disk.
 * Space ids are UUIDs or fixed ASCII names; anything else is mapped to '_' so a name can never
 * reach another partition or a path outside the profile's Partitions folder.
 */
export function spacePartition(spaceId: string): string {
  return `persist:space-${spaceId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)}`;
}
