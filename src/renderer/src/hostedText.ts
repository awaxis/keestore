import { t } from '@shared/i18n'
import type { HostedProblem, HostedState } from '@shared/hosted'

/** Why something with the account's databases couldn't be done (CR-100). */
export function hostedProblemText(problem: HostedProblem, cause?: string): string {
  switch (problem) {
    case 'signed-out':
      return t('hosted.problem.signedOut')
    case 'offline':
      return t('hosted.problem.offline')
    case 'clock':
      return t('account.clock')
    case 'plan':
      return t('hosted.problem.plan')
    case 'too-many-databases':
      return t('hosted.problem.tooMany')
    case 'too-many-deleted':
      return t('hosted.problem.tooManyDeleted')
    case 'weak-encryption':
      return t('hosted.error.weak')
    case 'gone':
      return t('hosted.problem.gone')
    case 'unsent':
      return t('hosted.problem.unsent')
    case 'too-big':
      return t('hosted.problem.tooBig')
    default:
      return t('hosted.problem.failed', { error: cause ?? '' })
  }
}

/** Where a hosted database stands: a word or two, and a sentence. */
export function hostedStatusText(s: HostedState): { label: string; tip: string } {
  const account = s.account
  switch (s.status) {
    case 'gone':
      return { label: t('hosted.status.gone'), tip: t('hosted.tip.gone', { account }) }
    case 'read-only':
      return { label: t('tab.readOnly'), tip: t('hosted.tip.readOnly') }
    case 'refused':
      return { label: t('hosted.status.refused'), tip: t('hosted.tip.refused') }
    case 'signed-out':
      return { label: s.unsent ? t('hosted.status.unsent') : t('hosted.status.signedOut'), tip: s.unsent ? t('hosted.tip.signedOutUnsent', { account }) : t('hosted.tip.signedOut', { account }) }
    case 'offline':
      return { label: s.unsent ? t('hosted.status.unsent') : t('hosted.status.offline'), tip: s.unsent ? t('hosted.tip.unsent') : t('hosted.tip.offline') }
    default:
      return s.unsent ? { label: t('hosted.status.unsent'), tip: t('hosted.tip.unsent') } : { label: t('hosted.status.saved'), tip: t('hosted.tip.saved', { account }) }
  }
}
