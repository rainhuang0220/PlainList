<template>
  <div class="heatmap-row">
    <div class="heatmap-row-label" :title="habit.name">{{ habit.name }}</div>
    <div class="heatmap-cells">
      <template v-if="active">
        <div v-for="cell in cells" :key="cell.title" class="hm-cell"
             :title="cell.title" :class="cell.level.value" />
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { isPlanVisibleOnDate, type PlanRecord } from '@plainlist/shared';
import { useChecksStore } from '@/features/checks/model/useChecksStore';

const props = defineProps<{ habit: PlanRecord; weeks: string[][]; today: string; active: boolean }>();
const checks = useChecksStore();

// Each row subscribes to only one plan, and each level to one week of dates.
// The parent can unmount the cells without losing row height or the date card.
const cells = computed(() => props.weeks.map(week => ({
  title: week[0] + ' – ' + week[week.length - 1],
  level: computed(() => {
    let done = 0;
    let total = 0;
    for (const day of week) {
      if (day > props.today || !isPlanVisibleOnDate(props.habit, day)) continue;
      total++;
      if (checks.checks[props.habit.id]?.[day]?.done) done++;
    }
    if (!done) return '';
    const ratio = done / total;
    return ratio >= .8 ? 'lvl4' : ratio >= .6 ? 'lvl3' : ratio >= .4 ? 'lvl2' : 'lvl1';
  }),
})));
</script>

<style scoped>
.heatmap-row { display: flex; align-items: center; }
.heatmap-row-label {
  position: sticky;
  left: 0;
  flex: 0 0 min(8rem, 32vw);
  padding-right: .75rem;
  font-size: .75rem;
  color: var(--mid);
  background: var(--bg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* Keep the same width while the year is offscreen so the scroll position
   survives suspending and recreating its cells. */
.heatmap-cells {
  display: grid;
  grid-template-columns: repeat(var(--heatmap-weeks), 10px);
  gap: 2px;
  min-height: 10px;
}
.hm-cell { width: 10px; height: 10px; border-radius: 2px; background: var(--faint2); flex-shrink: 0; }
.hm-cell.lvl1 { background: var(--faint); }
.hm-cell.lvl2 { background: var(--muted); }
.hm-cell.lvl3 { background: var(--mid); }
.hm-cell.lvl4 { background: var(--dark); }
</style>
