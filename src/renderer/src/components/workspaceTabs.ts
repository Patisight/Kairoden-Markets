import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { SubnavTab } from './WorkspaceSubnav.vue'

export function portfolioTabs(
  route: RouteLocationNormalizedLoaded,
  badges?: { positions?: number; trades?: number }
): SubnavTab[] {
  return [
    { key: 'positions', label: '持仓明细', to: '/positions', active: route.path === '/positions', badge: badges?.positions },
    { key: 'performance', label: '收益分析', to: '/performance', active: route.path === '/performance' },
    { key: 'trades', label: '交易流水', to: '/trades', active: route.path === '/trades', badge: badges?.trades }
  ]
}

export function marketTabs(route: RouteLocationNormalizedLoaded, watchlistCount?: number): SubnavTab[] {
  return [
    { key: 'chart', label: 'K线研判', to: '/chart', active: route.path.startsWith('/chart') },
    { key: 'watchlist', label: '自选池', to: '/watchlist', active: route.path === '/watchlist', badge: watchlistCount }
  ]
}

export function researchTabs(
  route: RouteLocationNormalizedLoaded,
  badges?: { intel?: number; research?: number; evaluations?: number }
): SubnavTab[] {
  return [
    { key: 'research', label: '深度研报', to: '/research', active: route.path === '/research', badge: badges?.research },
    { key: 'evaluations', label: '五步评估', to: '/evaluations', active: route.path === '/evaluations', badge: badges?.evaluations },
    { key: 'intel', label: '信号与资讯', to: '/intel', active: route.path === '/intel', badge: badges?.intel }
  ]
}

export function mindTabs(
  route: RouteLocationNormalizedLoaded,
  activeBrainTab?: string
): SubnavTab[] {
  const onBrain = route.path === '/brain'
  const brainTab = onBrain ? String(activeBrainTab || route.query.tab || 'browse') : ''
  return [
    { key: 'diary', label: '成长日记', to: '/diary', active: route.path === '/diary' },
    { key: 'heartbeat', label: '自主节律', to: '/heartbeat', active: route.path === '/heartbeat' },
    { key: 'browse', label: '认知档案', to: '/brain?tab=browse', active: onBrain && brainTab === 'browse' },
    { key: 'graph', label: '关系图谱', to: '/brain?tab=graph', active: onBrain && brainTab === 'graph' },
    { key: 'evolution', label: '演进复盘', to: '/brain?tab=evolution', active: onBrain && brainTab === 'evolution' },
    { key: 'health', label: '健康检查', to: '/brain?tab=health', active: onBrain && brainTab === 'health' },
    { key: 'audit', label: '变更记录', to: '/brain?tab=audit', active: onBrain && brainTab === 'audit' },
    { key: 'transfer', label: '迁移备份', to: '/brain?tab=transfer', active: onBrain && brainTab === 'transfer' }
  ]
}
