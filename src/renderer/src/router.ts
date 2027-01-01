import { createRouter, createWebHashHistory } from 'vue-router'
import { brandName, t, type MessageKey } from './i18n'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/cockpit' },
    { path: '/cockpit', name: 'cockpit', component: () => import('./views/CockpitView.vue'), meta: { titleKey: 'nav.cockpit' as MessageKey, locked: true } },
    { path: '/dashboard', redirect: '/cockpit' },
    { path: '/chart/:code?', name: 'chart', component: () => import('./views/ChartView.vue'), meta: { titleKey: 'tab.chart' as MessageKey, locked: true } },
    { path: '/positions', name: 'positions', component: () => import('./views/PositionsView.vue'), meta: { titleKey: 'tab.positions' as MessageKey, locked: true } },
    { path: '/trades', name: 'trades', component: () => import('./views/TradesView.vue'), meta: { titleKey: 'tab.trades' as MessageKey, locked: true } },
    { path: '/performance', name: 'performance', component: () => import('./views/PerformanceView.vue'), meta: { titleKey: 'tab.performance' as MessageKey, locked: true } },
    { path: '/intel', name: 'intel', component: () => import('./views/IntelView.vue'), meta: { titleKey: 'tab.intel' as MessageKey, locked: true } },
    { path: '/research', name: 'research', component: () => import('./views/ResearchView.vue'), meta: { titleKey: 'tab.research' as MessageKey, locked: true } },
    { path: '/evaluations', name: 'evaluations', component: () => import('./views/EvaluationsView.vue'), meta: { titleKey: 'tab.evaluations' as MessageKey, locked: true } },
    { path: '/watchlist', name: 'watchlist', component: () => import('./views/WatchlistView.vue'), meta: { titleKey: 'tab.watchlist' as MessageKey, locked: true } },
    { path: '/diary', name: 'diary', component: () => import('./views/DiaryView.vue'), meta: { titleKey: 'tab.diary' as MessageKey, locked: true } },
    { path: '/agent', name: 'agent', component: () => import('./views/AgentView.vue'), meta: { titleKey: 'nav.agent' as MessageKey, locked: true } },
    { path: '/heartbeat', name: 'heartbeat', component: () => import('./views/HeartbeatView.vue'), meta: { titleKey: 'tab.heartbeat' as MessageKey, locked: true } },
    { path: '/brain', name: 'brain', component: () => import('./views/BrainView.vue'), meta: { titleKey: 'nav.mind' as MessageKey, locked: true } },
    { path: '/settings', name: 'settings', component: () => import('./views/SettingsView.vue'), meta: { titleKey: 'nav.settings' as MessageKey, locked: false } },
    { path: '/about', name: 'about', component: () => import('./views/AboutView.vue'), meta: { titleKey: 'nav.about' as MessageKey, locked: false } },
    { path: '/admin', name: 'admin', component: () => import('./views/AdminView.vue'), meta: { titleKey: 'nav.admin' as MessageKey, locked: false } },
    { path: '/:pathMatch(.*)*', redirect: '/cockpit' }
  ]
})

export function syncRouteTitle(route = router.currentRoute.value): void {
  const key = route.meta?.titleKey as MessageKey | undefined
  const label = key ? t(key) : brandName.value
  document.title = key ? `${label} · ${brandName.value}` : brandName.value
}

router.afterEach((to) => {
  syncRouteTitle(to)
})

export default router
