import type { KeeStoreApi, PanelApi } from '../shared/api'

declare global {
  interface Window {
    keestore: KeeStoreApi
    /** Only in the search panel's page. */
    keestorePanel: PanelApi
  }
}
