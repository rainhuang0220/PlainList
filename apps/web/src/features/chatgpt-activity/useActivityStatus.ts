import { computed } from 'vue';
import type { ArchiveIssue, SyncState } from '@plainlist/shared';
import { desktopSyncBridge, syncProgress, syncState, syncTicket } from './desktopSync';
import { useChatgptActivityStore } from './useChatgptActivityStore';

const reasons: Record<ArchiveIssue, string> = {
  invalid_archive: '归档格式无效', missing_conversation_id: '缺少会话 ID', missing_update_time: '缺少更新时间',
  directory_unavailable: '目录不可读', file_unavailable: '文件不可读', file_changed_during_read: '文件正在更新',
  partial_json: 'JSON 文件不完整', oversize_json: '文件超过 8 MB', symlink_skipped: '已跳过符号链接',
  facts_truncated: '部分日期的活动超过每日保留上限',
};

export function useActivityStatus() {
  const activity = useChatgptActivityStore();
  const desktop = Boolean(desktopSyncBridge());

  return computed(() => {
    const phase: SyncState | undefined = desktop ? syncState.value : activity.connection.syncState;
    const progress = desktop ? syncProgress.value : activity.connection;
    const retry = desktop ? '请检查目录权限，或重新选择资料库。' : '请在桌面端检查资料库权限后重试。';
    const check = desktop ? '可再次检查，已确认的对话会跳过。' : '请在桌面端重试，已确认的对话会跳过。';
    const done = progress?.processed ?? 0;
    const total = desktop ? syncProgress.value?.changed : activity.connection.checked;
    const count = total ? `已处理 ${done} / ${total} 个${desktop ? '变更' : '对话'}。` : '';
    function notice(headline: string, body: string) {
      return { phase, headline, body };
    }
    if (!desktop && !phase && activity.connectionError) {
      return notice('暂时无法确认同步状态', '网络恢复后可刷新。');
    }
    switch (phase) {
      case 'disabled': return notice('尚未连接本地资料库', desktop ? '连接后可自动整理活动。' : '请在桌面端连接资料库。');
      case 'paused': return notice('同步已暂停', desktop ? '选择继续同步以恢复记录。' : '请在桌面端继续同步。');
      case 'unavailable': return notice('资料库暂不可读', retry);
      case 'failed': return notice('同步未完成', desktop && !syncTicket.value ? '无法验证桌面会话，请重新登录。' : check);
      case 'processing': return notice('正在同步活动', count || '正在检查资料库和整理活动。');
      case 'partial': {
        const issues = progress?.issues?.map(code => reasons[code]).filter(Boolean).join('、');
        return notice('部分同步成功', issues
          ? `检查 ${progress?.checked ?? 0} 项，跳过 ${progress?.skipped ?? 0} 项。${issues}。${check}` : check);
      }
      case 'complete': return notice('本次同步已完成', '桌面端会在资料库变化时自动检查。');
      default: return undefined;
    }
  });
}
