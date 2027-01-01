import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { SubnavTab } from './WorkspaceSubnav.vue'
import { t } from '../i18n'

export function portfolioTabs(
  route: RouteLocationNormalizedLoaded,
  badges?: { positions?: number; trades?: number }
): SubnavTab[] {
  return [
    { key: 'positions', label: t('tab.positions'), to: '/positions', active: route.path === '/positions', badge: badges?.positions },
    { key: 'performance', label: t('tab.performance'), to: '/performance', active: route.path === '/performance' },
    { key: 'trades', label: t('tab.trades'), to: '/trades', active: route.path === '/trades', badge: badges?.trades }
  ]
}

export function marketTabs(route: RouteLocationNormalizedLoaded, watchlistCount?: number): SubnavTab[] {
  return [
    { key: 'chart', label: t('tab.chart'), to: '/chart', active: route.path.startsWith('/chart') },
    { key: 'watchlist', label: t('tab.watchlist'), to: '/watchlist', active: route.path === '/watchlist', badge: watchlistCount }
  ]
}

export function researchTabs(
  route: RouteLocationNormalizedLoaded,
  badges?: { intel?: number; research?: number; evaluations?: number }
): SubnavTab[] {
  return [
    { key: 'research', label: t('tab.research'), to: '/research', active: route.path === '/research', badge: badges?.research },
    { key: 'evaluations', label: t('tab.evaluations'), to: '/evaluations', active: route.path === '/evaluations', badge: badges?.evaluations },
    { key: 'intel', label: t('tab.intel'), to: '/intel', active: route.path === '/intel', badge: badges?.intel }
  ]
}

export function mindTabs(
  route: RouteLocationNormalizedLoaded,
  activeBrainTab?: string
): SubnavTab[] {
  const onBrain = route.path === '/brain'
  const brainTab = onBrain ? String(activeBrainTab || route.query.tab || 'browse') : ''
  return [
    { key: 'diary', label: t('tab.diary'), to: '/diary', active: route.path === '/diary' },
    { key: 'heartbeat', label: t('tab.heartbeat'), to: '/heartbeat', active: route.path === '/heartbeat' },
    { key: 'browse', label: t('tab.brainBrowse'), to: '/brain?tab=browse', active: onBrain && brainTab === 'browse' },
    { key: 'graph', label: t('tab.brainGraph'), to: '/brain?tab=graph', active: onBrain && brainTab === 'graph' },
    { key: 'evolution', label: t('tab.brainEvolution'), to: '/brain?tab=evolution', active: onBrain && brainTab === 'evolution' },
    { key: 'health', label: t('tab.brainHealth'), to: '/brain?tab=health', active: onBrain && brainTab === 'health' },
    { key: 'audit', label: t('tab.brainAudit'), to: '/brain?tab=audit', active: onBrain && brainTab === 'audit' },
    { key: 'transfer', label: t('tab.brainTransfer'), to: '/brain?tab=transfer', active: onBrain && brainTab === 'transfer' }
  ]
}
