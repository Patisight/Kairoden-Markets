<script setup lang="ts">
import { computed } from 'vue'
import { Marked } from 'marked'
import DOMPurify from 'dompurify'

const props = defineProps<{ content: string; allowLinks?: boolean }>()
const emit = defineEmits<{ open: [target: string]; external: [url: string] }>()

const md = new Marked({ gfm: true, breaks: true })

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function transformWikilinksOutsideCode(source: string): string {
  const placeholders: string[] = []
  const stash = (match: string): string => {
    const idx = placeholders.push(match) - 1
    return `\uE000SMCODE${idx}\uE001`
  }
  // Protect fenced code blocks (``` or ~~~) and inline backtick spans before replacing [[wikilinks]]
  const shielded = source
    .replace(/(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g, stash)
    .replace(/(`+)([^`]|(?!\1)`)*\1/g, stash)
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_m, target: string, label?: string) => {
      const t = String(target).trim()
      const l = String(label || t).trim()
      return `<span class="wikilink" data-target="${encodeURIComponent(t)}">${escapeHtml(l)}</span>`
    })
  return shielded.replace(/\uE000SMCODE(\d+)\uE001/g, (_m, i: string) => placeholders[Number(i)] ?? '')
}

const html = computed(() => {
  const text = transformWikilinksOutsideCode(String(props.content || ''))
  const raw = md.parse(text, { async: false }) as string
  return DOMPurify.sanitize(raw, {
    ADD_ATTR: ['data-target', 'target', 'rel'],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i
  })
})

function onClick(e: MouseEvent): void {
  const target = e.target as HTMLElement
  const wiki = target.closest('.wikilink') as HTMLElement | null
  if (wiki?.dataset.target) {
    e.preventDefault()
    emit('open', decodeURIComponent(wiki.dataset.target))
    return
  }
  const anchor = target.closest('a') as HTMLAnchorElement | null
  if (anchor) {
    e.preventDefault()
    const href = anchor.getAttribute('href') || ''
    if (href.startsWith('#')) return
    if (props.allowLinks === false) return
    emit('external', href)
  }
}
</script>

<template>
  <div class="md" @click="onClick" v-html="html" />
</template>
