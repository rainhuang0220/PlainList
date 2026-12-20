<template><span v-if="false" aria-hidden="true"></span></template>
<script setup lang="ts">
import { watch } from 'vue';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { useApi } from '@/shared/api/useApi';
import { desktopSyncBridge, startDesktopSync } from '@/features/chatgpt-activity/desktopSync';

const auth = useAuthStore();
const { post, get } = useApi();

watch(
  () => [auth.sessionVersion, auth.isLoggedIn, auth.userId, auth.token] as const,
  ([, loggedIn, userId, token], _, onCleanup) => {
    const bridge = desktopSyncBridge();
    if (!bridge || !loggedIn || !userId || !token) return;
    onCleanup(startDesktopSync({ bridge, userId, token, post, get, target: window }));
  },
  { immediate: true, flush: 'sync' },
);
</script>
