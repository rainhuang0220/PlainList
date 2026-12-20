import { computed, onMounted, onUnmounted, ref } from 'vue'
import axios from 'axios'

// The pinned Python server predates capability negotiation. Only the service
// build can opt into its legacy API. Embedded dashboards always fail closed.
const serviceBuild = import.meta.env.BASE_URL === '/widget/fishtime/'
const localDefaults = { mode: 'local', limits: 'display-minutes', icons: false, aiReports: false }
const serviceDefaults = { mode: 'service', limits: 'seconds', icons: 'single', aiReports: true }
const interval = 5000

export function useDashboard(t, updateChart) {
  const currentApp = ref([null, null, null])
  const configured = ref(false)
  const usageData = ref([])
  const capabilities = ref(serviceBuild ? { mode: 'service' } : localDefaults)
  const canReport = computed(() => serviceBuild && capabilities.value.aiReports === true)
  const local = computed(() => capabilities.value.mode === 'local')
  const icons = new Map()
  let timer
  let controller

  async function loadIcons(signal) {
    const mode = capabilities.value.icons
    if (!mode) return
    const names = new Set(usageData.value.map(item => item.name))
    for (const key of icons.keys()) if (!names.has(key)) icons.delete(key)
    const missing = [...names].filter(name => !icons.has(name))
    // Cache negative lookups too. Retain only the current day's apps.
    function cache(name, image) {
      if (!signal.aborted) icons.set(name, typeof image === 'string' && image.startsWith('data:image/png;base64,') ? image : null)
    }
    const size = mode === 'batch' ? 32 : 4
    for (let start = 0; start < missing.length && !signal.aborted; start += size) {
      const batch = missing.slice(start, start + size)
      if (mode === 'batch') {
        const { data } = await axios.post('/api/icons', { names: batch }, { signal })
        for (const name of batch) cache(name, data[name])
      } else {
        await Promise.allSettled(batch.map(async name => {
          const { data } = await axios.get('/api/icon/' + encodeURIComponent(name), { signal })
          cache(name, data.image)
        }))
      }
    }
    if (missing.length && !signal.aborted) updateChart()
  }

  async function refresh() {
    if (controller || document.hidden) return
    clearTimeout(timer)
    controller = new AbortController()
    const { signal } = controller
    try {
      const [status, today] = await Promise.allSettled([
        axios.get('/api/status', { signal }), axios.get('/api/today', { signal }),
      ])
      if (signal.aborted) return
      if (status.status === 'fulfilled' && Array.isArray(status.value.data.current_app)) {
        const data = status.value.data
        configured.value = data.configured === true
        currentApp.value = data.current_app
        capabilities.value = serviceBuild && data.capabilities?.mode !== 'local'
          ? { ...serviceDefaults, ...data.capabilities } : localDefaults
      } else {
        configured.value = false
        currentApp.value = [t('offline'), null, null]
      }
      if (today.status === 'fulfilled' && Array.isArray(today.value.data)) {
        usageData.value = today.value.data
        updateChart()
        await loadIcons(signal)
      }
    } catch (error) {
      if (!signal.aborted) console.error(error)
    } finally {
      if (!signal.aborted) {
        controller = undefined
        timer = setTimeout(refresh, interval)
      }
    }
  }

  function pause() {
    clearTimeout(timer)
    controller?.abort()
    controller = undefined
  }
  function syncVisibility() {
    if (document.hidden) pause()
    else refresh()
  }
  onMounted(() => {
    document.addEventListener('visibilitychange', syncVisibility)
    syncVisibility()
  })
  onUnmounted(() => {
    document.removeEventListener('visibilitychange', syncVisibility)
    pause()
  })

  return { configured, currentApp, usageData, icons, canReport, local, refresh }
}
