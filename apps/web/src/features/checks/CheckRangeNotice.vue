<template>
  <div v-if="status.state !== 'ready' && !status.writable" class="checks-notice"
       :role="loading ? 'status' : 'alert'">
    <span v-if="loading">{{ t('checks.loading', '正在读取打卡记录…') }}</span>
    <span v-else-if="status.updatedAt != null">
      {{ t('checks.stale', '打卡记录刷新失败。显示的是 {time} 的记录，重新读取后可打卡。', {
        time: new Date(status.updatedAt).toLocaleString(i18n.locale),
      }) }}
    </span>
    <span v-else>{{ t('checks.unavailable', '打卡记录尚未读全，重新读取后可查看统计和打卡。') }}</span>
    <button v-if="!loading" type="button" @click="$emit('retry')">{{ t('common.retry', '重试') }}</button>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18nStore } from '@/shared/i18n/useI18nStore';
import type { CheckRangeStatus } from './model/useChecksStore';

const props = defineProps<{ status: CheckRangeStatus }>();
defineEmits<{ retry: [] }>();
const i18n = useI18nStore();
const t = i18n.t;
const loading = computed(() => props.status.state === 'loading');
</script>

<style scoped>
.checks-notice {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: .5rem 0;
  font-size: .875rem;
  color: var(--dark);
}
.checks-notice button {
  min-height: 44px;
  min-width: 48px;
  cursor: pointer;
  background: var(--surface);
  border: 1px solid var(--muted);
  border-radius: 6px;
  color: inherit;
  font: inherit;
}
</style>
