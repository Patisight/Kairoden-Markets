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
import { brandName, companyName, locale, t } from '../i18n'
import { modShortcut } from '../utils/desktop'
import { confirmDialog, logout, setAppLocale, state, toggleSidebar } from '../store'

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
  { to: '/cockpit', label: t('nav.cockpit'), icon: Activity, matches: ['/cockpit', '/dashboard'] },
  { to: '/agent', label: t('nav.agent'), icon: Sparkles, matches: ['/agent'], dot: state.agentRunningCount > 0 },
  { to: '/positions', label: t('nav.portfolio'), icon: Briefcase, matches: ['/positions', '/performance', '/trades'] },
  { to: '/chart', label: t('nav.market'), icon: CandlestickChart, matches: ['/chart', '/watchlist'] },
  { to: '/research', label: t('nav.research'), icon: Radar, matches: ['/research', '/intel', '/evaluations'] },
  { to: '/brain', label: t('nav.mind'), icon: Brain, matches: ['/brain', '/heartbeat', '/diary'], dot: heartbeatEnabled.value }
])

const utility = computed<{ to: string; label: string; icon: Component }[]>(() => [
  { to: '/settings', label: t('nav.settings'), icon: Settings },
  { to: '/about', label: t('nav.about'), icon: Info },
  ...(state.user?.role === 'admin' ? [{ to: '/admin', label: t('nav.admin'), icon: Users }] : [])
])

const initial = computed(() => (state.user?.displayName || 'K').slice(0, 1))
const roleLabel = computed(() => (state.user?.role === 'admin' ? (locale.value === 'en-US' ? 'Admin' : '管理员') : (locale.value === 'en-US' ? 'Member' : '成员')))

function isActive(item: { to: string; matches: string[] }): boolean {
  return route.path === item.to || item.matches.some((m) => route.path === m || route.path.startsWith(m + '/'))
}

function isUtilActive(to: string): boolean {
  return route.path === to
}

function onTitlebarDblClick(): void {
  void window.kairoden?.titlebarDoubleClick?.()
}

function switchLocale(next: 'zh-CN' | 'en-US'): void {
  if (locale.value === next) return
  void setAppLocale(next)
}

async function signOut(): Promise<void> {
  const yes = await confirmDialog({
    title: t('nav.signOutTitle'),
    message: t('nav.signOutMsg'),
    confirmText: t('nav.signOutBtn')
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
        :title="`${t('nav.collapseSidebar')} (${modShortcut('\\')})`"
        :aria-label="t('nav.collapseSidebar')"
        @click="toggleSidebar"
      >
        <PanelLeftClose :size="14" />
      </button>
    </div>

    <div class="brand" :title="`${brandName} · ${companyName}`" @dblclick.self="onTitlebarDblClick">
      <KairodenLogo :size="state.sidebarCollapsed ? 30 : 28" />
      <div class="brand-text">
        <div class="brand-name">{{ brandName }}</div>
      </div>
      <button
        v-if="!state.sidebarCollapsed"
        type="button"
        class="icon-btn brand-collapse-btn"
        :title="`${t('nav.collapseSidebar')} (${modShortcut('\\')})`"
        :aria-label="t('nav.collapseSidebar')"
        @click="toggleSidebar"
      >
        <PanelLeftClose :size="14" />
      </button>
    </div>

    <div class="side-scroll">
      <nav class="nav-group" :aria-label="t('nav.ariaPrimary')">
        <div class="nav-group-title">{{ t('nav.group.workspace') }}</div>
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
          <i v-if="item.dot" class="nav-dot" aria-hidden="true"></i>
        </router-link>
      </nav>
    </div>

    <div class="side-footer">
      <nav class="side-util">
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

      <div class="lang-switch" role="group" :aria-label="t('nav.switchLang')">
        <button
          v-if="!state.sidebarCollapsed"
          type="button"
          class="lang-btn"
          :class="{ on: locale === 'zh-CN' }"
          @click="switchLocale('zh-CN')"
        >
          {{ t('common.langZh') }}
        </button>
        <button
          v-if="!state.sidebarCollapsed"
          type="button"
          class="lang-btn"
          :class="{ on: locale === 'en-US' }"
          @click="switchLocale('en-US')"
        >
          {{ t('common.langEn') }}
        </button>
        <button
          v-else
          type="button"
          class="lang-btn single"
          :title="t('nav.switchLang')"
          @click="switchLocale(locale === 'zh-CN' ? 'en-US' : 'zh-CN')"
        >
          {{ locale === 'zh-CN' ? '中' : 'EN' }}
        </button>
      </div>

      <div class="user-box" :title="state.user?.displayName">
        <div class="avatar">{{ initial }}</div>
        <div class="user-meta">
          <div class="user-name ellipsis">{{ state.user?.displayName || state.user?.username }}</div>
          <div class="user-role">{{ roleLabel }}</div>
        </div>
        <button type="button" class="icon-btn" :title="t('nav.signOut')" :aria-label="t('nav.signOut')" @click="signOut">
          <LogOut :size="14" />
        </button>
      </div>
    </div>
  </aside>
</template>
