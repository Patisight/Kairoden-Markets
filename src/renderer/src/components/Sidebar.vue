<script setup lang="ts">
import { computed, type Component } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  Activity,
  Brain,
  Briefcase,
  CandlestickChart,
  Info,
  LogOut,
  PanelLeftClose,
  Radar,
  Settings,
  Sparkles,
  Users
} from 'lucide-vue-next'
import KairodenLogo from './ui/KairodenLogo.vue'
import { modShortcut } from '../utils/desktop'
import { confirmDialog, logout, state, toggleSidebar } from '../store'

const route = useRoute()
const router = useRouter()

interface WorkspaceItem {
  to: string
  label: string
  icon: Component
  matches: string[]
  dot?: boolean
}

const heartbeatEnabled = computed(() => !!(state.overview?.heartbeat?.enabled ?? state.settings?.heartbeat?.enabled))

const primary = computed<WorkspaceItem[]>(() => [
  { to: '/cockpit', label: '驾驶舱', icon: Activity, matches: ['/cockpit', '/dashboard'] },
  { to: '/agent', label: 'Kairoden对话', icon: Sparkles, matches: ['/agent'], dot: state.agentRunningCount > 0 },
  { to: '/positions', label: '资产组合', icon: Briefcase, matches: ['/positions', '/performance', '/trades'] },
  { to: '/chart', label: '行情研判', icon: CandlestickChart, matches: ['/chart', '/watchlist'] },
  { to: '/research', label: '投研情报', icon: Radar, matches: ['/research', '/intel', '/evaluations'] },
  { to: '/brain', label: '认知与节律', icon: Brain, matches: ['/brain', '/heartbeat', '/diary'], dot: heartbeatEnabled.value }
])

const utility = computed<{ to: string; label: string; icon: Component }[]>(() => [
  { to: '/settings', label: '设置', icon: Settings },
  { to: '/about', label: '关于', icon: Info },
  ...(state.user?.role === 'admin' ? [{ to: '/admin', label: '用户管理', icon: Users }] : [])
])

const initial = computed(() => (state.user?.displayName || '星').slice(0, 1))

function isActive(item: { to: string; matches: string[] }): boolean {
  return route.path === item.to || item.matches.some((m) => route.path === m || route.path.startsWith(m + '/'))
}

function isUtilActive(to: string): boolean {
  return route.path === to
}

function onTitlebarDblClick(): void {
  void window.kairoden?.titlebarDoubleClick?.()
}

async function signOut(): Promise<void> {
  const yes = await confirmDialog({
    title: '退出登录？',
    message: '本地数据与认知档案会保留；下次登录需重新输入密码。',
    confirmText: '退出'
  })
  if (!yes) return
  logout()
  router.replace('/cockpit')
}
</script>

<template>
  <aside class="sidebar">
    <div class="mac-drag-strip" @dblclick.self="onTitlebarDblClick">
      <button
        v-if="!state.sidebarCollapsed"
        type="button"
        class="icon-btn mac-collapse-btn"
        :title="`收起侧栏 (${modShortcut('\\')})`"
        aria-label="收起侧栏"
        @click="toggleSidebar"
      >
        <PanelLeftClose :size="14" />
      </button>
    </div>

    <div class="brand" @dblclick.self="onTitlebarDblClick">
      <KairodenLogo :size="28" />
      <div class="brand-text">
        <div class="brand-name">Kairoden Markets</div>
        <div class="brand-sub">泊见科技 · Patisight</div>
      </div>
      <button
        v-if="!state.sidebarCollapsed"
        type="button"
        class="icon-btn brand-collapse-btn"
        :title="`收起侧栏 (${modShortcut('\\')})`"
        aria-label="收起侧栏"
        @click="toggleSidebar"
      >
        <PanelLeftClose :size="14" />
      </button>
    </div>

    <div class="side-scroll">
      <nav class="nav-group" aria-label="主要工作区">
        <div class="nav-group-title">工作区</div>
        <router-link
          v-for="item in primary"
          :key="item.to"
          :to="item.to"
          class="nav-item"
          :class="{ active: isActive(item) }"
          :title="state.sidebarCollapsed ? item.label : undefined"
        >
          <component :is="item.icon" class="nav-icon" :size="16" :stroke-width="1.65" />
          <span class="nav-label">{{ item.label }}</span>
          <span v-if="item.dot" class="nav-dot" aria-hidden="true"></span>
        </router-link>
      </nav>
    </div>

    <div class="side-footer">
      <nav class="side-util" aria-label="系统">
        <router-link
          v-for="item in utility"
          :key="item.to"
          :to="item.to"
          class="nav-item nav-item-util"
          :class="{ active: isUtilActive(item.to) }"
          :title="state.sidebarCollapsed ? item.label : undefined"
        >
          <component :is="item.icon" class="nav-icon" :size="15" :stroke-width="1.65" />
          <span class="nav-label">{{ item.label }}</span>
        </router-link>
      </nav>

      <div class="user-box" :title="state.user?.displayName || '当前用户'">
        <div class="avatar">{{ initial }}</div>
        <div class="user-meta grow">
          <div class="semibold ellipsis" style="font-size: 12px">{{ state.user?.displayName }}</div>
          <div class="tiny faint">{{ state.user?.role === 'admin' ? '管理员' : '投资者' }}</div>
        </div>
        <button type="button" class="icon-btn" aria-label="退出登录" title="退出登录" @click="signOut">
          <LogOut :size="14" />
        </button>
      </div>
    </div>
  </aside>
</template>
