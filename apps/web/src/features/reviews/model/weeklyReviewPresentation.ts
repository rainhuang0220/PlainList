import type { WeeklySummaryContent, WeeklySummaryResponse } from '@plainlist/shared';

type Translate = (key: string, fallback: string) => string;

export interface WeeklyReviewPresentation {
  status: 'ready' | 'unavailable';
  summary: WeeklySummaryContent | null;
  message: string;
}

export function presentWeeklyReview(
  result: WeeklySummaryResponse,
  t: Translate,
): WeeklyReviewPresentation {
  const messageForNotice = () => {
    if (result.notice === 'updating') {
      return t('week.summary.updating', '本期回顾正在更新');
    }
    if (result.notice === 'not_updated') {
      return t('week.summary.not_updated', '本期回顾暂未更新');
    }
    if (result.notice === 'no_data') {
      return t('week.summary.no_data', '还没有可回顾的记录');
    }
    if (result.notice === 'no_provider') {
      return t('week.summary.no_provider', '尚未配置回顾模型');
    }
    if (result.notice === 'preparing') {
      return t('week.summary.preparing', '本期回顾正在准备');
    }
    if (result.status === 'no_provider') return t('week.summary.no_provider', '尚未配置回顾模型');
    if (result.status === 'no_data') return t('week.summary.no_data', '还没有可回顾的记录');
    if (result.status === 'pending' || result.status === 'generating') {
      return t('week.summary.updating', '本期回顾正在更新');
    }
    return t('week.summary.unavailable', '本期回顾暂不可用');
  };

  if (result.status === 'ready' && (result.content || result.page)) {
    return {
      status: 'ready',
      summary: result.content ?? null,
      message: result.fallback || result.notice ? messageForNotice() : '',
    };
  }

  return {
    status: 'unavailable',
    summary: null,
    message: messageForNotice(),
  };
}
