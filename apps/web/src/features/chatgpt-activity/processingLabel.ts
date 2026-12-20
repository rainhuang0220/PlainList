import type { WeeklyReviewRuntime } from '@plainlist/shared';

export function processingLabel(method?: WeeklyReviewRuntime['activityMethod']) {
  switch (method) {
    case 'deterministic_local': return '规则整理';
    case 'model': return '调用模型整理';
    case 'model_fallback': return '模型失败，已用规则整理';
    default: return '暂无可核实的处理记录';
  }
}
