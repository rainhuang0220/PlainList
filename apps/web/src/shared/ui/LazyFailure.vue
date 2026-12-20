<template>
  <div role="alert" class="load-failure">
    <p>暂时无法加载这个模块。请检查网络，保存好当前内容后再刷新。</p>
    <button type="button" @click="reload">刷新页面</button>
  </div>
</template>
<script setup lang="ts">
function reload() { window.location.reload(); }
</script>
<style scoped>
.load-failure { padding: 28px; }
.load-failure button { min-height: 44px; }
</style>
