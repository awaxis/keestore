/**
 * Under a sign-in form, in Settings → Account and on share.keestore.app: the terms accepted by signing in, and the
 * privacy page (CR-100). Both are pages of the website, in the interface's language.
 */
import { currentLanguage, t } from '@shared/i18n'
import type { ReactNode } from 'react'
import { PROJECT_URL } from '@shared/api'
import { T } from '../i18n'

const PAGES = {
  en: { terms: '/terms/', privacy: '/privacy/' },
  fr: { terms: '/fr/conditions/', privacy: '/fr/confidentialite/' }
}

export function LegalNote(): ReactNode {
  const pages = PAGES[currentLanguage()]
  const link = (path: string, label: string): ReactNode => (
    <a href={PROJECT_URL + path} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  )
  return (
    <p className="hint legal-note">
      <T k="account.legal" v={{ terms: link(pages.terms, t('account.legalTerms')), privacy: link(pages.privacy, t('account.legalPrivacy')) }} />
    </p>
  )
}
