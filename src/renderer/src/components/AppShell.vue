<script setup lang="ts">
import { useRoute } from 'vue-router'
import Sidebar from './Sidebar.vue'
import Topbar from './Topbar.vue'
import { state } from '../store'

defineProps<{ title: string }>()
const route = useRoute()
</script>

<template>
  <div class="app-shell" :class="{ collapsed: state.sidebarCollapsed }">
    <Sidebar />
    <div class="main">
      <Topbar :title="title" />
      <div class="content" :class="{ locked: !!route.meta?.locked }">
        <div class="content-inner" :class="{ locked: !!route.meta?.locked }">
          <slot />
        </div>
      </div>
    </div>
  </div>
</template>
