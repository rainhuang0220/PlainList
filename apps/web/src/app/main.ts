import { createPinia, disposePinia } from 'pinia';
import { createApp } from 'vue';
import { Capacitor } from '@capacitor/core';
import App from './App.vue';
import '../shared/styles/main.css';
import { useAuthStore } from '@/features/auth/model/useAuthStore';
import { dismissTopLayer } from '@/shared/ui/useDialogLayer';
import { trackNativeViewport } from '@/shared/ui/nativeViewport';
import { isAndroid } from '@/shared/platform';
import { getAppDayClock } from '@/shared/clock/localDayClock';

function emitBackground() {
  window.dispatchEvent(new Event('plainlist:background'));
}

function wireDayClock() {
  const clock = getAppDayClock();
  clock.start();

  window.addEventListener('focus', () => clock.handleForeground());
  window.addEventListener('pageshow', () => clock.handleForeground());
  window.addEventListener('pagehide', emitBackground);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      clock.handleForeground();
    } else {
      emitBackground();
    }
  });
}

function markDesktopShell() {
  const desktop = (window as Window & { plainlistDesktop?: unknown }).plainlistDesktop;
  if (!desktop) return;
  document.documentElement.classList.add('pl-desktop');
  if (/Mac/i.test(navigator.platform)) {
    document.documentElement.classList.add('pl-desktop-darwin');
  }
}

async function initNativePlugins() {
  const viewport = trackNativeViewport();
  const [{ App: nativeApp }, { Keyboard }] = await Promise.all([
    import('@capacitor/app'), import('@capacitor/keyboard'),
  ]);
  const foreground = () => {
    getAppDayClock().handleForeground();
    window.dispatchEvent(new Event('plainlist:resume'));
  };
  await Promise.allSettled([
    nativeApp.addListener('resume', foreground),
    nativeApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) foreground();
      else { viewport.set(0); emitBackground(); }
    }),
    Keyboard.addListener('keyboardWillShow', info => viewport.set(info.keyboardHeight)),
    Keyboard.addListener('keyboardDidShow', info => viewport.set(info.keyboardHeight)),
    Keyboard.addListener('keyboardWillHide', () => viewport.set(0)),
    Keyboard.addListener('keyboardDidHide', () => viewport.set(0)),
    isAndroid() && nativeApp.addListener('backButton', async () => {
      if (document.querySelector('dialog[open]')) return;
      if (viewport.visible()) {
        await Keyboard.hide().catch(() => {});
        viewport.set(0);
        return;
      }
      if (dismissTopLayer()) return;
      const menu = document.querySelector<HTMLElement>('.user-menu-trigger[aria-expanded=true]');
      if (menu) { menu.click(); menu.focus(); return; }
      if (history.state?.plainlist?.depth > 0) history.back();
      else await nativeApp.minimizeApp().catch(() => {});
    }),
    import('@capacitor/status-bar').then(({ StatusBar, Style }) => StatusBar.setStyle({ style: Style.Light })),
  ]);
}

async function mountSession(restore: boolean, notice = ''): Promise<void> {
  const pinia = createPinia();
  const app = createApp(App, {
    notice,
    onSignedOut(message: string) {
      // Dispose every store and view, including any added by future features.
      app.unmount();
      disposePinia(pinia);
      void mountSession(false, message);
    },
  });
  app.use(pinia);
  if (restore) {
    try { await useAuthStore(pinia).hydrateFromStorage(); }
    catch { disposePinia(pinia); return mountSession(false, '本机登录信息读取失败，请重新登录。'); }
  }
  app.mount('#app');
}

async function bootstrap() {
  const native = Capacitor.isNativePlatform();
  if (native) document.documentElement.classList.add('pl-native');
  markDesktopShell();
  wireDayClock();
  await mountSession(true);
  if (native) {
    // A missing optional plugin must never keep the native splash on screen.
    void initNativePlugins().catch(() => console.warn('部分系统功能暂不可用。'));
    await import('@capacitor/splash-screen').then(({ SplashScreen }) => SplashScreen.hide()).catch(() => {});
  }
}

bootstrap();
