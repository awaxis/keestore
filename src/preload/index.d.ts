import type { KeeStoreApi } from '../shared/api'

declare global {
  interface Window {
    keestore: KeeStoreApi
  }
}
