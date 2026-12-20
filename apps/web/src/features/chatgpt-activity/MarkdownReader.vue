<template>
  <!-- Only the escaped, allowlisted renderer output goes through v-html. -->
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div v-if="html !== null" v-html="html" />
  <div v-else class="plain-text">{{ text }}</div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { renderSafeMarkdown } from './safeMarkdown';

const props = defineProps<{ text: string }>();
const html = computed(() => {
  try {
    return renderSafeMarkdown(props.text);
  } catch {
    return null;
  }
});
</script>

<style scoped>
.plain-text { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
