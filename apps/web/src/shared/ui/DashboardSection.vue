<template>
  <component v-if="view" :is="view" ref="child" v-bind="$attrs" :id="id" />
  <section v-else-if="failed" :id="id" class="section history-placeholder load-failure" role="alert">
    <h2 tabindex="-1">暂时无法加载这个模块</h2>
    <p>请检查网络后重试。若应用刚刚更新，请先保存未同步内容再刷新页面。</p>
    <button type="button" @click="load(true)">重试此模块</button>
  </section>
  <div v-else :id="id" data-placeholder="true" class="history-placeholder" role="status">正在加载…</div>
</template>

<script setup lang="ts">
import { retrySection } from './retrySection';
import { nextTick, onMounted, onUnmounted, ref, shallowRef, type Component } from 'vue';

defineOptions({ inheritAttrs: false });
const props = defineProps<{ id: string; loader: () => Promise<{ default: Component }> }>();
const emit = defineEmits<{ ready: [id: string, retried: boolean] }>();
const view = shallowRef<Component>();
const failed = ref(false);
const child = ref<{ finishEditing?: () => Promise<string> }>();
let disposed = false;
let attempt = 0;
async function load(retried = false) {
  failed.value = false;
  try {
    const module = retried ? await retrySection(props.id, ++attempt, props.loader) : await props.loader();
    if (!disposed) view.value = module.default;
  } catch {
    failed.value = true;
  }
  await nextTick();
  if (!disposed) emit('ready', props.id, retried);
}

onMounted(() => { void load(); });
onUnmounted(() => { disposed = true; });
defineExpose({ finishEditing: () => child.value?.finishEditing?.() });
</script>

<style scoped>
.load-failure { display: grid; align-content: center; justify-items: start; gap: 12px; }
.load-failure button { min-height: 44px; padding: 8px 14px; border: 1px solid var(--mid); border-radius: 8px; }
</style>
