import { useAuthStore } from '@/features/auth/model/useAuthStore';

type FishState = 'off' | 'running' | 'paused';
export type FishAction = 'start' | 'status' | 'stop' | 'pause' | 'resume' | 'clear';
interface Desktop {
  platform: string;
  setFocusOrigin?: (origin: string | null) => Promise<void>;
  fishTime?: (id: number, token: string, action: FishAction) => Promise<FishState>;
}

export function desktopWidgets() {
  return (window as Window & { plainlistDesktop?: Desktop }).plainlistDesktop;
}

export async function controlFish(action: FishAction): Promise<FishState> {
  const { userId, token } = useAuthStore();
  const desktop = desktopWidgets();
  if (!desktop?.fishTime || !userId || !token) {
    if (action === 'stop') return 'off';
    throw new Error('请更新桌面应用并重新登录。');
  }
  return desktop.fishTime(userId, token, action);
}
