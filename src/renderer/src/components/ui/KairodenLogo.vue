<script setup lang="ts">
import { computed } from 'vue'
import { brandName } from '../../i18n'

withDefaults(
  defineProps<{
    size?: number
    plain?: boolean
  }>(),
  { size: 28, plain: false }
)

const uid = `km-${Math.random().toString(36).slice(2, 8)}`
const gradId = computed(() => `${uid}-gold`)
const gradLightId = computed(() => `${uid}-gold-light`)
const bgId = computed(() => `${uid}-bg`)
</script>

<template>
  <svg
    class="kairoden-logo"
    :width="size"
    :height="size"
    viewBox="0 0 64 64"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    role="img"
    :aria-label="brandName"
  >
    <defs>
      <linearGradient :id="bgId" x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#171b24" />
        <stop offset="1" stop-color="#0b0e14" />
      </linearGradient>
      <linearGradient :id="gradId" x1="16" y1="14" x2="42" y2="50" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#e5c577" />
        <stop offset="1" stop-color="#b98f3f" />
      </linearGradient>
      <linearGradient :id="gradLightId" x1="22" y1="15" x2="52" y2="45" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#f7e2a8" />
        <stop offset="1" stop-color="#d8b25e" />
      </linearGradient>
    </defs>

    <!-- Classic obsidian squircle matching build/icon.png -->
    <rect
      v-if="!plain"
      x="2.5"
      y="2.5"
      width="59"
      height="59"
      rx="16"
      :fill="`url(#${bgId})`"
      stroke="#dfc27a"
      stroke-opacity="0.72"
      stroke-width="2"
    />

    <!-- Bold geometric K stem -->
    <rect x="15.5" y="15.5" width="6.2" height="33" rx="2.2" :fill="`url(#${gradId})`" />

    <!-- Upper arm -->
    <path d="M21.7 31.2L36.5 15.5H43.4L27.2 32.8H21.7V31.2Z" :fill="`url(#${gradLightId})`" />

    <!-- Lower arm -->
    <path d="M26.2 29.8H32.2L43.6 48.5H36.6L26.2 29.8Z" :fill="`url(#${gradId})`" />

    <!-- Ascending trendline + node -->
    <path
      d="M36 37.5L41.6 32.2L45 35.1L50.8 27.6"
      :stroke="`url(#${gradLightId})`"
      stroke-width="2.6"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <circle cx="51.2" cy="27.2" r="2.9" :fill="`url(#${gradLightId})`" />
  </svg>
</template>

<style scoped>
.kairoden-logo {
  display: block;
  flex: none;
}
</style>
