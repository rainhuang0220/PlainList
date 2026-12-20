<template>
  <Teleport to="body">
    <div v-if="open" class="day-task-menu-root">
      <div
        class="day-task-menu-backdrop"
        @click="close"
        @contextmenu.prevent="close"
      />
      <div
        class="day-task-menu"
        :style="menuStyle"
        :role="panel === 'actions' ? 'menu' : 'dialog'"
        :aria-busy="saving"
        :aria-label="t('calendar.more', '更多操作')"
        @click.stop
        @contextmenu.prevent
      >
        <p v-if="error" role="alert" class="day-task-menu-hint">{{ error }}</p>
        <template v-if="panel === 'actions'">
          <button
            type="button"
            class="day-task-menu-item"
            role="menuitem" data-initial-focus
            :disabled="saving"
            @click="emitToggle"
          >
            {{ toggleLabel }}
          </button>
          <button
            type="button"
            class="day-task-menu-item"
            role="menuitem"
            :disabled="saving"
            @click="openMinutesPanel"
          >
            {{ t('calendar.makeup.set_minutes', '设置/修改时长') }}
          </button>
        </template>

        <template v-else>
          <div class="day-task-menu-kicker">
            {{ t('calendar.makeup.minutes_label', '实际时长（分钟）') }}
          </div>
          <div class="day-task-menu-presets">
            <button
              v-for="preset in PRESETS"
              :key="preset"
              type="button"
              class="day-task-menu-preset"
              :disabled="saving"
              :class="{ active: Number(minutesInput) === preset }"
              @click="minutesInput = String(preset); minutesInvalid = false"
            >
              {{ preset }}
            </button>
          </div>
          <p id="calendar-minutes-hint" class="day-task-menu-hint">
            {{ t('calendar.minutes_marks_done', '保存实际时长会同时标记任务完成。') }}
          </p>
          <p v-if="minutesInvalid" role="alert" class="day-task-menu-hint">
            {{ t('calendar.minutes_invalid', '请输入 1 到 1440 之间的整数。') }}
          </p>
          <input
            ref="minutesInputEl"
            :readonly="saving"
            :aria-label="t('calendar.makeup.minutes_label', '实际时长（分钟）')"
            aria-describedby="calendar-minutes-hint"
            :aria-invalid="minutesInvalid"
            @input="minutesInvalid = false"
            v-model="minutesInput"
            class="day-task-menu-input"
            type="number"
            min="1"
            :max="MAX_MINUTES"
            inputmode="numeric"
            :placeholder="minutesPlaceholder"
            @keydown.enter.prevent="confirmMinutes"
          />
          <div class="day-task-menu-row">
            <button type="button" class="day-task-menu-btn ghost" :disabled="saving" @click="panel = 'actions'">
              {{ t('common.back', '返回') }}
            </button>
            <button type="button" class="day-task-menu-btn" :disabled="saving" @click="confirmMinutes">
              {{ t('common.confirm', '确认') }}
            </button>
          </div>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useDialogLayer } from '@/shared/ui/useDialogLayer'
import { useI18nStore } from '@/shared/i18n/useI18nStore'

const PRESETS = [15, 30, 60, 120]
const MAX_MINUTES = 24 * 60
const MENU_WIDTH = 220

const props = defineProps({
  open: { type: Boolean, default: false },
  saving: { type: Boolean, default: false },
  error: { type: String, default: '' },
  x: { type: Number, default: 0 },
  y: { type: Number, default: 0 },
  done: { type: Boolean, default: false },
  /** Prefill: actual minutes, else plan duration, else null */
  defaultMinutes: { type: Number, default: null },
})

const emit = defineEmits(['close', 'toggle-done', 'edit-minutes'])

const i18n = useI18nStore()
const panel = ref('actions')
const minutesInput = ref('')
const minutesInputEl = ref(null)
const minutesInvalid = ref(false)
useDialogLayer(() => props.open, '.day-task-menu', close)
/** Bump when visualViewport changes so keyboard open still keeps the panel visible. */
const viewportTick = ref(0)
let viewportBound = false

function t(key, fallback) {
  return i18n.t(key, fallback)
}

function isCompactPointer() {
  if (typeof window === 'undefined') return false
  return window.matchMedia('(max-width: 720px), (pointer: coarse)').matches
}

function viewportBox() {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null
  return {
    width: vv?.width ?? window?.innerWidth ?? 360,
    height: vv?.height ?? window?.innerHeight ?? 640,
    offsetTop: vv?.offsetTop ?? 0,
    offsetLeft: vv?.offsetLeft ?? 0,
  }
}

function bumpViewport() {
  viewportTick.value += 1
}

function bindViewport() {
  if (viewportBound || typeof window === 'undefined') return
  const vv = window.visualViewport
  if (!vv) return
  vv.addEventListener('resize', bumpViewport)
  vv.addEventListener('scroll', bumpViewport)
  viewportBound = true
}

function unbindViewport() {
  if (!viewportBound || typeof window === 'undefined') return
  const vv = window.visualViewport
  if (vv) {
    vv.removeEventListener('resize', bumpViewport)
    vv.removeEventListener('scroll', bumpViewport)
  }
  viewportBound = false
}

const toggleLabel = computed(() =>
  props.done
    ? t('calendar.makeup.mark_undone', '切换完成状态')
    : t('calendar.makeup.mark_done', '切换完成状态'),
)

const minutesPlaceholder = computed(() => {
  if (props.defaultMinutes != null) return String(props.defaultMinutes)
  return t('calendar.makeup.minutes_ph', '分钟')
})

const menuStyle = computed(() => {
  void viewportTick.value
  const box = viewportBox()
  const width = Math.min(MENU_WIDTH, box.width - 24)

  // Minutes editor on phone: pin top-right of the visible viewport so the
  // soft keyboard does not cover the input that opened from a low long-press.
  if (panel.value === 'minutes' && isCompactPointer()) {
    const left = box.offsetLeft + Math.max(12, box.width - width - 12)
    const top = box.offsetTop + Math.max(12, Math.min(24, box.height * 0.04))
    return {
      left: `${left}px`,
      top: `${top}px`,
      maxHeight: `${Math.max(100, box.height - 42)}px`,
      width: `${width}px`,
    }
  }

  const left = Math.min(Math.max(box.offsetLeft + 12, props.x), box.offsetLeft + box.width - width - 12)
  const top = Math.min(Math.max(box.offsetTop + 12, props.y), box.offsetTop + box.height - 200)
  return {
    left: `${left}px`,
    top: `${Math.max(box.offsetTop + 12, top)}px`,
    maxHeight: `${Math.max(100, box.offsetTop + box.height - top - 12)}px`,
    width: `${width}px`,
  }
})

function resetPanel() {
  panel.value = 'actions'
  minutesInput.value = props.defaultMinutes != null ? String(props.defaultMinutes) : ''
  unbindViewport()
}

function close() {
  unbindViewport()
  emit('close')
}

function emitToggle() {
  emit('toggle-done')
}

function openMinutesPanel() {
  panel.value = 'minutes'
  minutesInvalid.value = false
  minutesInput.value = props.defaultMinutes != null ? String(props.defaultMinutes) : ''
  if (isCompactPointer()) {
    bindViewport()
    bumpViewport()
  }
  nextTick(() => minutesInputEl.value?.focus?.())
}

function confirmMinutes() {
  const parsed = Number(minutesInput.value)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_MINUTES) {
    minutesInvalid.value = true
    return
  }
  emit('edit-minutes', parsed)
}

watch(
  () => props.open,
  (open) => {
    if (open) resetPanel()
    else unbindViewport()
  },
)

watch(panel, (value) => {
  if (value !== 'minutes') unbindViewport()
})

onBeforeUnmount(() => {
  unbindViewport()
})
</script>

<style scoped>
.day-task-menu-root {
  position: fixed;
  inset: 0;
  z-index: 10050;
}

.day-task-menu-backdrop {
  position: absolute;
  inset: 0;
}

.day-task-menu {
  position: fixed;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  border: 1px solid var(--faint);
  border-radius: 12px;
  background: color-mix(in srgb, var(--surface) 94%, transparent);
  box-shadow: 0 16px 40px rgba(17, 17, 17, 0.14);
  backdrop-filter: blur(12px);
}

.day-task-menu-item {
  display: block;
  width: 100%;
  padding: 10px 12px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--dark);
  font-family: var(--mono);
  font-size: 12px;
  letter-spacing: 0.02em;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s;
}

.day-task-menu-item:hover {
  background: var(--faint2);
}

.day-task-menu-kicker {
  padding: 6px 8px 8px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--muted);
}

.day-task-menu-presets {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  padding: 0 6px 8px;
}

.day-task-menu-preset {
  padding: 6px 0;
  border: 1px solid var(--faint);
  border-radius: 8px;
  background: var(--surface);
  color: var(--mid);
  font-family: var(--mono);
  font-size: 11px;
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s, color 0.12s;
}

.day-task-menu-preset:hover {
  border-color: color-mix(in srgb, var(--mid) 40%, var(--surface));
  color: var(--dark);
}

.day-task-menu-preset.active {
  background: var(--dark);
  border-color: var(--dark);
  color: var(--bg);
}

.day-task-menu-input {
  display: block;
  width: calc(100% - 12px);
  margin: 0 6px 8px;
  padding: 8px 10px;
  border: 1px solid var(--faint);
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface) 96%, var(--bg));
  color: var(--dark);
  font-family: var(--mono);
  font-size: 13px;
  outline: none;
}

.day-task-menu-input:focus {
  border-color: color-mix(in srgb, var(--mid) 40%, var(--surface));
}

.day-task-menu-row {
  display: flex;
  gap: 6px;
  padding: 0 6px 6px;
}

.day-task-menu-btn {
  flex: 1;
  padding: 8px 10px;
  border: 1px solid var(--dark);
  border-radius: 8px;
  background: var(--dark);
  color: var(--bg);
  font-family: var(--mono);
  font-size: 11px;
  letter-spacing: 0.04em;
  cursor: pointer;
}

.day-task-menu-btn.ghost {
  border-color: var(--faint);
  background: transparent;
  color: var(--mid);
}

.day-task-menu-btn.ghost:hover {
  border-color: color-mix(in srgb, var(--mid) 40%, var(--surface));
  color: var(--dark);
}
.day-task-menu-hint { margin: 2px 6px 8px; font-size: 12px; color: var(--dark); }
@media (max-width: 760px), (pointer: coarse) {
  .day-task-menu button, .day-task-menu-input { min-height: 44px; }
  .day-task-menu-input { font-size: 16px; }
  .day-task-menu-item { font-size: 14px; }
}
</style>
