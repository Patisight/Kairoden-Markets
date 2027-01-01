import { createRouter, createWebHashHistory } from 'vue-router'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/cockpit' },
    { path: '/cockpit', name: 'cockpit', component: () => import('./views/CockpitView.vue'), meta: { title: '驾驶舱', locked: true } },
    { path: '/dashboard', redirect: '/cockpit' },
    { path: '/chart/:code?', name: 'chart', component: () => import('./views/ChartView.vue'), meta: { title: 'K线研判', locked: true } },
    { path: '/positions', name: 'positions', component: () => import('./views/PositionsView.vue'), meta: { title: '持仓明细', locked: true } },
    { path: '/trades', name: 'trades', component: () => import('./views/TradesView.vue'), meta: { title: '交易流水', locked: true } },
    { path: '/performance', name: 'performance', component: () => import('./views/PerformanceView.vue'), meta: { title: '收益分析', locked: true } },
    { path: '/intel', name: 'intel', component: () => import('./views/IntelView.vue'), meta: { title: '信号与资讯', locked: true } },
    { path: '/research', name: 'research', component: () => import('./views/ResearchView.vue'), meta: { title: '深度研报', locked: true } },
    { path: '/evaluations', name: 'evaluations', component: () => import('./views/EvaluationsView.vue'), meta: { title: '五步评估', locked: true } },
    { path: '/watchlist', name: 'watchlist', component: () => import('./views/WatchlistView.vue'), meta: { title: '自选池', locked: true } },
    { path: '/diary', name: 'diary', component: () => import('./views/DiaryView.vue'), meta: { title: '成长日记', locked: true } },
    { path: '/agent', name: 'agent', component: () => import('./views/AgentView.vue'), meta: { title: 'Kairoden对话', locked: true } },
    { path: '/heartbeat', name: 'heartbeat', component: () => import('./views/HeartbeatView.vue'), meta: { title: '自主节律', locked: true } },
    { path: '/brain', name: 'brain', component: () => import('./views/BrainView.vue'), meta: { title: '认知与节律', locked: true } },
    { path: '/settings', name: 'settings', component: () => import('./views/SettingsView.vue'), meta: { title: '设置', locked: false } },
    { path: '/about', name: 'about', component: () => import('./views/AboutView.vue'), meta: { title: '关于', locked: false } },
    { path: '/admin', name: 'admin', component: () => import('./views/AdminView.vue'), meta: { title: '用户管理', locked: false } },
    { path: '/:pathMatch(.*)*', redirect: '/cockpit' }
  ]
})

router.afterEach((to) => {
  const title = (to.meta.title as string) || 'Kairoden Markets'
  document.title = `${title} · Kairoden Markets`
})

export default router
