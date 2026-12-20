(() => {
  const fixture = {
    '/auth/me': { userId: 73, username: 'QA', isAdmin: false, timeZone: 'Asia/Shanghai' },
    '/auth/accounts': [], '/plans': [], '/marketplace/active-theme': { themeId: 'default' },
    '/duration-chart-prefs': { hiddenPlanIds: [], merges: [], version: 0 },
    '/reviews/index': [], '/reviews/weekly-summary': { status: 'unavailable', notice: 'no_data' },
  };
  let release;
  let writes = 0;
  let composing = false;
  const gate = new Promise(resolve => { release = resolve; });
  window.fetch = async (input, options) => {
    const url = new URL(input.url || input, location.href);
    const path = url.pathname.replace(/^\/api/, '');
    let result = fixture[path] || {};
    if (path === '/reviews') {
      await gate;
      result = { entries: { [url.searchParams.get('from')]: { content: '原日记', version: 2 } } };
    }
    if (path.startsWith('/reviews/') && options?.method === 'PUT') {
      writes++;
      return new Response('{}', { status: 409 });
    }
    return new Response(JSON.stringify(result), { headers: { 'Content-Type': 'application/json' } });
  };
  const get = selector => document.querySelector(selector);
  document.addEventListener('compositionstart', () => { composing = true; });
  document.addEventListener('compositionend', () => { composing = false; });
  window.qaDiary = stage => {
    const box = get('.review-textarea');
    if (!box) {
      document.querySelectorAll('.day-secondary-tab')[1]?.click();
      return false;
    }
    if (stage === 'ready') { box.focus(); return document.activeElement === box; }
    if (writes) return false;
    if (stage === 'candidate') return composing && box.value === 'ni';
    if (stage === 'committed') { release(); return !composing && box.value === '你'; }
    if (stage === 'conflict') {
      if (get('.review-remote-text')?.textContent !== '原日记' || get('.review-local-text')?.textContent !== '你') return false;
      get('.review-use-server').click();
      return true;
    }
    return stage === 'recovered' && box.value === '原日记' && get('.review-recovery pre')?.textContent === '你';
  };
})();
