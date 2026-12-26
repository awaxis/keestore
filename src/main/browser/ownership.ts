/** Whose browser registration a manifest is. Kept apart from Electron so that it can be tested. */

/** Marks the manifests of every copy of KeeStore, so we never mistake KeePassXC's for ours. */
export const DESCRIPTION = 'KeeStore browser integration (KeePassXC-Browser compatible)'
/** The same, for the KeePassHelper extension (CR-087). */
export const HELPER_DESCRIPTION = 'KeeStore browser integration (KeePassHelper)'

/**
 * self: this copy's own, or a copy's whose program is gone (for example after the app moved),
 * which this copy may take over and repair. keestore: another copy of KeeStore, with another
 * data folder, still installed. other: another app, such as KeePassXC. null: no manifest.
 */
export type Owner = 'self' | 'keestore' | 'other'

export function ownerOf(
  manifest: { description?: string; path?: string } | null,
  ownProgram: string,
  exists: (path: string) => boolean
): Owner | null {
  if (!manifest) return null
  if (manifest.description !== DESCRIPTION && manifest.description !== HELPER_DESCRIPTION) return 'other'
  if (manifest.path === ownProgram) return 'self'
  return typeof manifest.path === 'string' && manifest.path !== '' && exists(manifest.path) ? 'keestore' : 'self'
}
