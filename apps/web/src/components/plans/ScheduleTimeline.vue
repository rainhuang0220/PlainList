<template>
  <div v-if="entries.length" class="schedule-timeline">
    <div class="schedule-scale" aria-hidden="true"><span>00:00</span><span>{{ label(span / 2) }}</span><span>{{ label(span) }}</span></div>
    <ol :aria-label="i18n.t('plan.day.axis', '今日时间轴')">
      <li v-for="{ id, name, done, slot } in entries" :key="id" class="schedule-row" :class="{ done }">
        <strong>{{ done ? '✓ ' : '' }}{{ name }}</strong>
        <time :datetime="slot.dateKey + 'T' + slot.start">{{ slot.start }}<template v-if="slot.durationMinutes"> – {{ label(slot.endMinute) }} · {{ slot.durationMinutes }} {{ i18n.t('plan.minutes', '分钟') }}</template></time>
        <div class="schedule-track" aria-hidden="true">
          <i :class="{ point: !slot.durationMinutes }" :style="{
            left: slot.startMinute / span * 100 + '%',
            width: (slot.durationMinutes ?? 0) / span * 100 + '%',
          }"></i>
        </div>
      </li>
    </ol>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { formatTime, type ScheduleSlot } from '@plainlist/shared';
import { useI18nStore } from '@/shared/i18n/useI18nStore';

const i18n = useI18nStore();
const props = defineProps<{
  rows: { id: number | string; name: string; slot: ScheduleSlot | null; done?: boolean; skipped?: boolean }[];
}>();

const entries = computed(() => props.rows.flatMap(({ slot, ...row }) =>
  slot && !row.skipped ? [{ ...row, slot }] : [],
).sort((a, b) => a.slot.startMinute - b.slot.startMinute));

// Extend the scale past midnight for late tasks. A point has no implied duration.
const span = computed(() => entries.value.reduce((max, { slot }) =>
  Math.max(max, Math.ceil(slot.endMinute / 60) * 60), 1440));

function label(minute: number) {
  return (minute >= 1440 ? i18n.t('plan.next_day', '次日') + ' ' : '') + formatTime(Math.floor(minute / 60), minute % 60);
}
</script>

<style scoped>
.schedule-timeline { margin: 8px 0; font-size: 13px; font-variant-numeric: tabular-nums; }
.schedule-scale { display: grid; grid-template-columns: 1fr auto 1fr; font-size: 11px; color: var(--muted); }
.schedule-scale :last-child { text-align: right; }
ol { list-style: none; margin: 0; padding: 0; }
.schedule-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; padding: 9px 0; }
.schedule-row strong { font-weight: 500; overflow-wrap: anywhere; }
.schedule-row.done strong { text-decoration: line-through; }
.schedule-row time { margin-left: auto; font-size: 12px; }
.schedule-track { flex-basis: 100%; height: 7px; position: relative; border-radius: 6px; background: var(--faint); overflow: hidden; }
.schedule-track i { position: absolute; height: 100%; min-width: 2px; border-radius: 6px; background: #2d6a4f; }
.schedule-track i.point { min-width: 7px; transform: translateX(-50%); background: var(--dark, #1d3557); }
.schedule-row.done i { opacity: .55; }
</style>
