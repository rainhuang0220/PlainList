<template>
  <div v-if="plans.length" class="dsa" :class="{ open: expanded }">
    <button
      type="button"
      class="dsa-toggle"
      :aria-expanded="expanded ? 'true' : 'false'"
      @click="expanded = !expanded"
    >
      <span class="dsa-toggle-main">
        <span class="dsa-chevron" aria-hidden="true">{{ expanded ? '▾' : '▸' }}</span>
        <span class="dsa-label">{{ i18n.t('plan.day.axis', '今日时间轴') }}</span>
      </span>
      <span class="dsa-summary">
        {{ i18n.t('plan.day.axis_summary', '{count} 项', { count: plans.length }) }}
      </span>
    </button>
    <ScheduleTimeline v-if="expanded" :rows="rows" />
  </div>
</template>

<script setup lang="ts">
import { scheduleSlot, type PlanRecord } from '@plainlist/shared';
import { computed, ref } from 'vue';
import { useI18nStore } from '@/shared/i18n/useI18nStore';
import ScheduleTimeline from './ScheduleTimeline.vue';

const props = defineProps<{ plans: PlanRecord[]; dateKey: string; doneMap: Record<number, boolean> }>();
const i18n = useI18nStore();
const expanded = ref(false);
const rows = computed(() => props.plans.map(plan => ({
  id: plan.id,
  name: plan.name,
  done: props.doneMap[plan.id],
  slot: scheduleSlot(props.dateKey, plan.time, plan.durationMinutes ?? null),
})));
</script>

<style scoped>
.dsa {
  margin: 0 0 14px;
  padding: 0;
  border-bottom: 1px solid var(--faint);
}

.dsa-toggle {
  min-height: 44px;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .75rem;
  border: 0;
  background: transparent;
  color: inherit;
  padding: .1rem 0;
  cursor: pointer;
  text-align: left;
}

.dsa-toggle-main {
  display: inline-flex;
  align-items: center;
  gap: .45rem;
  min-width: 0;
}

.dsa-chevron {
  font-size: .7rem;
  color: var(--muted);
  width: .7rem;
}

.dsa-label {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--muted);
}

.dsa-summary {
  font-family: var(--mono);
  font-size: .75rem;
  color: var(--muted);
  white-space: nowrap;
}

</style>
