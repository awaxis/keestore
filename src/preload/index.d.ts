import type { KeeStoreApi, PanelApi, QuestionApi } from '../shared/api'

declare global {
  interface Window {
    keestore: KeeStoreApi
    /** Only in the search panel's page. */
    keestorePanel: PanelApi
    /** Only in the browser question window's page (CR-069). */
    keestoreQuestion: QuestionApi
  }
}
