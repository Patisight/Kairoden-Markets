<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: number
  }>(),
  { size: 28 }
)
</script>

<template>
  <svg
    class="kairoden-logo"
    :width="size"
    :height="size"
    viewBox="0 0 40 40"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    role="img"
    aria-label="Kairoden Markets"
  >
    <rect x="1" y="1" width="38" height="38" rx="10" fill="var(--panel)" stroke="var(--accent-line)" stroke-width="1.5" />
    <path d="M12.5 11.5V28.5" stroke="var(--accent)" stroke-width="2.6" stroke-linecap="round" />
    <path d="M25.5 11.5L15 20L25.5 28.5" stroke="var(--accent)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M22 25.5L26.5 20.5L29.5 22.8L32.5 16.5" stroke="var(--accent-2)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.85" />
  </svg>
</template>

<style scoped>
.kairoden-logo {
  display: block;
  flex: none;
}
</style>
