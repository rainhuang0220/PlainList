// Only probe known local / same-origin runtimes when the user opens a widget.
// An iframe's load event can also fire for a network error page.
export async function checkWidget(id: string, src: string, signal: AbortSignal) {
  if (id !== 'focus-bay' && id !== 'fishtime') return;
  const url = new URL(src);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (id === 'focus-bay') {
    if (!local || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Focus Bay 只支持本机推理服务，请检查插件地址。');
    }
    if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前环境无法请求摄像头。请使用安全页面或桌面应用，并检查系统相机权限。');
    }
  }
  if (!local && (id !== 'fishtime' || url.origin !== window.location.origin)) return;
  const endpoint = id === 'focus-bay' ? 'plainlist-ready' : 'api/status';
  const base = src.endsWith('/') ? src : src + '/';
  try {
    const response = await fetch(new URL(endpoint, base).href, {
      credentials: 'omit', cache: 'no-store', redirect: 'error', signal,
    });
    if (response.ok) {
      const data = await response.json();
      if (id === 'focus-bay' && data.widget === id) {
        if (data.accountScopes === 1) return;
        throw new RangeError('请升级本机 Focus Bay 后重试，旧版无法区分不同账号的历史。');
      }
      if (id === 'fishtime' && Array.isArray(data.current_app)) return;
    }
  } catch (error) {
    if (error instanceof RangeError) throw error;
    // Browsers deliberately report a blocked connection as a generic failure.
  }
  if (id === 'focus-bay') {
    throw new Error(`无法连接本机 Focus Bay (${url.host})。请在当前设备启动推理服务，检查本地网络权限后重试。`);
  }
  throw new Error(local
    ? `无法确认 ${url.host} 上的插件服务。请检查服务是否启动、端口占用及本地网络权限。`
    : '无法连接 FishTime，请检查插件服务及代理路径。');
}
