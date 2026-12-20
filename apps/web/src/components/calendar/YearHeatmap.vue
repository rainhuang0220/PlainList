<template>
  <div v-if="habits.length" class="heatmap-section">
    <div v-if="overflow" class="heatmap-toolbar">
      <span>{{ t('calendar.heatmap.scroll', '左右滑动查看全年') }}</span>
      <button type="button" @click="jump(!atEnd)">
        {{ atEnd ? t('calendar.heatmap.start', '← 回到年初') : t('calendar.heatmap.end', '查看年末 →') }}
      </button>
    </div>
    <div ref="viewport" class="heatmap-scroll" role="region"
         :aria-label="t('calendar.heatmap.label', '全年习惯打卡热图')"
         :tabindex="overflow ? 0 : undefined" @scroll.passive="measure"
         @keydown.home.prevent="jump(false)" @keydown.end.prevent="jump(true)">
      <div ref="content" class="heatmap-content" :style="{ '--heatmap-weeks': weeks.length }">
        <HabitHeatmapRow v-for="habit in habits" :key="habit.id" :habit="habit"
                         :weeks="weeks" :today="today" :active="active" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import type { PlanRecord } from '@plainlist/shared';
import { useI18nStore } from '@/shared/i18n/useI18nStore';
import HabitHeatmapRow from './HabitHeatmapRow.vue';

defineProps<{ habits: PlanRecord[]; weeks: string[][]; today: string; active: boolean }>();
const t = useI18nStore().t;
const viewport = ref<HTMLDivElement>();
const content = ref<HTMLDivElement>();
const overflow = ref(false);
const atEnd = ref(false);

function measure() {
  const el = viewport.value;
  if (!el) return;
  const limit = el.scrollWidth - el.clientWidth;
  overflow.value = limit > 1;
  atEnd.value = el.scrollLeft >= limit - 1;
}

function jump(end: boolean) {
  const el = viewport.value;
  if (!el) return;
  el.scrollLeft = end ? el.scrollWidth - el.clientWidth : 0;
  measure();
}

// Respond to both the available space and font-dependent content width.
watch([viewport, content], ([el, inner], _, cleanup) => {
  if (!el || !inner) return;
  measure();
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(inner);
    cleanup(() => observer.disconnect());
  } else {
    window.addEventListener('resize', measure);
    cleanup(() => window.removeEventListener('resize', measure));
  }
}, { flush: 'post' });
</script>

<style scoped>
.heatmap-section { margin-top: 2rem; min-width: 0; max-width: 100%; }
.heatmap-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: .5rem;
  margin-bottom: .5rem;
  font-size: .8rem;
  color: var(--mid);
}
.heatmap-toolbar button {
  min-height: 44px;
  padding: 0 .75rem;
  background: var(--surface);
  border: 1px solid var(--faint);
  border-radius: 8px;
  color: var(--dark);
  font: inherit;
  cursor: pointer;
}
.heatmap-scroll { width: 100%; overflow-x: auto; overscroll-behavior-x: contain; }
.heatmap-content { display: flex; flex-direction: column; gap: .6rem; width: max-content; min-width: 100%; padding-bottom: .5rem; }
</style>
