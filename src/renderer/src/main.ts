import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import { applyUi } from './store'
import { syncDocumentLocale } from './i18n'
import './styles/main.css'

const params = new URLSearchParams(window.location.search)
const macDemo = params.get('mac') === '1' || params.get('macTitlebar') === '1'
const bridgePlatform = window.kairoden?.platform
const isMac = bridgePlatform === 'darwin' || macDemo
document.documentElement.dataset.platform = isMac ? 'darwin' : bridgePlatform || 'web'
document.documentElement.dataset.fullscreen = 'false'
document.documentElement.dataset.windowFocused = 'true'

syncDocumentLocale()
applyUi()

window.addEventListener('error', (e) => {
  try {
    localStorage.setItem('kairoden.lastError', `${e.message} @ ${e.filename}:${e.lineno}:${e.colno}`)
  } catch {
    /* ignore */
  }
})
window.addEventListener('unhandledrejection', (e) => {
  try {
    localStorage.setItem('kairoden.lastRejection', String(e.reason))
  } catch {
    /* ignore */
  }
})

const app = createApp(App)
app.config.errorHandler = (err, _instance, info) => {
  try {
    localStorage.setItem('kairoden.vueError', `${(err as Error).stack || String(err)} | ${info}`)
  } catch {
    /* ignore */
  }
}
app.use(router).mount('#app')
