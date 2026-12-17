// 跑在 HTML 面板的 iframe 里（沙箱：只有 allow-scripts，没有 same-origin）。服务器把它整份内联进 iframe 的文档，
// 所以它不是 ES 模块（没有 import / export），也不能加载别的文件。它和聊天页之间只有 postMessage：
//   → 聊天页  { k: 'save' | 'submit', state } 存 / 提交；{ k: 'file', rid, path } 要一张图；{ k: 'held', v } 用户正在操作；{ k: 'err', t } 脚本报错；{ k: 'ready' }
//   ← 聊天页  { k: 'theme', vars } 换配色；{ k: 'set', values, data } AI 改了值；{ k: 'file', rid, url | error } 图；{ k: 'stop' }
// 给 AI 写的 HTML 用的就是 window.panel：data（读）、state（存，写完调 save）、submit、onupdate、file。带 name 的控件自动存、自动恢复。
(() => {
  const P = window.PANEL || {};
  const post = (m) => parent.postMessage(m, '*');
  const same = (a, b) => String(a) === String(b);
  const CONTROLS = 'input[name],select[name],textarea[name]';

  const read = (e) => (e.type === 'checkbox' ? e.checked : e.type === 'range' || e.type === 'number' ? +e.value : e.value);
  const write = (e, v) => {
    if (e.type === 'checkbox') e.checked = !!v;
    else if (e.type === 'radio') e.checked = same(e.value, v);
    else e.value = v ?? '';
    if (e.sync) e.sync();
  };

  const subs = [], waiting = new Map();
  let rid = 0;
  const panel = window.panel = {
    data: P.data || {},
    state: P.state || {},
    save() { post({ k: 'save', state: panel.state }); },
    submit() { post({ k: 'submit', state: panel.state }); },
    onupdate(f) { subs.push(f); },
    /** 本会话工作目录下的图片 → 能直接放进 <img src> 的地址（找不到就 reject） */
    file(path) {
      return new Promise((ok, no) => { const id = ++rid; waiting.set(id, { ok, no }); post({ k: 'file', rid: id, path: String(path) }); });
    },
    /** 把 state 里的值写回控件 */
    bind() {
      for (const e of document.querySelectorAll(CONTROLS)) {
        const n = e.getAttribute('name');
        if (n in panel.state) write(e, panel.state[n]); else take(e);
      }
      enhance(document);
    },
  };

  function take(e) {
    const n = e.getAttribute('name');
    if (e.type === 'radio') { if (e.checked) panel.state[n] = e.value; } else panel.state[n] = read(e);
  }
  // 滑块旁边自动写数值
  function enhance(root) {
    for (const r of root.querySelectorAll('label input[type=range]')) {
      const l = r.closest('label');
      if (l.querySelector('output')) continue;
      const o = document.createElement('output');
      const sync = () => { o.textContent = r.value + (r.dataset.unit ? ' ' + r.dataset.unit : ''); };
      l.insertBefore(o, l.firstChild);
      r.addEventListener('input', sync);
      r.sync = sync; sync();
    }
  }

  // 控件一解析出来就填好：先看上次存的，再看 data 里同名的键。解析器执行内联脚本前会先跑微任务，所以脚本读到的已经是对的值
  const seen = new WeakSet();
  const fill = () => {
    for (const e of document.querySelectorAll(CONTROLS)) {
      if (seen.has(e)) continue;
      seen.add(e);
      const n = e.getAttribute('name'), v = panel.state[n] ?? panel.data[n];
      if (v !== undefined && (v === null || typeof v !== 'object' || n in panel.state)) write(e, v);
    }
  };
  // <img data-file="图片.png">：向聊天页要图
  const filled = new WeakSet();
  const files = () => {
    for (const e of document.querySelectorAll('[data-file]')) {
      if (filled.has(e)) continue;
      filled.add(e);
      panel.file(e.dataset.file).then((u) => { e.src = u; }, (err) => { post({ k: 'err', t: String((err && err.message) || err) }); });
    }
  };
  const mo = new MutationObserver(() => { fill(); files(); });
  mo.observe(document, { childList: true, subtree: true });

  document.addEventListener('DOMContentLoaded', () => {
    fill(); files();
    for (const e of document.querySelectorAll(CONTROLS)) take(e);
    enhance(document);
    panel.save();
    post({ k: 'ready' });
  });
  const on = (e) => {
    const t = e.target.closest && e.target.closest(CONTROLS);
    if (t) { take(t); panel.save(); }
  };
  document.addEventListener('input', on);
  document.addEventListener('change', on);
  document.addEventListener('submit', (e) => { e.preventDefault(); panel.submit(); });

  // 用户正在按着 / 打字：聊天页这时不重载这个 iframe，等放开
  for (const n of ['focusin', 'focusout', 'pointerdown', 'pointerup', 'pointercancel']) {
    document.addEventListener(n, () => {
      setTimeout(() => post({ k: 'held', v: n === 'pointerdown' || !!document.activeElement?.matches('input:not([type=range],[type=checkbox]),textarea') }));
    }, true);
  }

  addEventListener('error', (e) => { if (e.message) post({ k: 'err', t: `${e.message}${e.lineno ? `（第 ${e.lineno} 行）` : ''}` }); });
  addEventListener('unhandledrejection', (e) => post({ k: 'err', t: String((e.reason && e.reason.message) || e.reason) }));
  addEventListener('securitypolicyviolation', (e) => post({ k: 'err', t: `被拦住了：${e.violatedDirective}${e.blockedURI ? '（' + String(e.blockedURI).slice(0, 40) + '）' : ''}` }));

  addEventListener('message', (e) => {
    if (e.source !== parent) return;
    const m = e.data || {};
    if (m.k === 'theme' && m.vars) { for (const [k, v] of Object.entries(m.vars)) document.documentElement.style.setProperty(k, String(v)); }
    else if (m.k === 'stop') { for (const x of document.querySelectorAll('audio,video')) x.pause(); }
    else if (m.k === 'set') {
      Object.assign(panel.state, m.values || {});
      if (m.data) panel.data = m.data;
      panel.bind();
      for (const f of subs) f(panel);
    } else if (m.k === 'file') {
      const w = waiting.get(m.rid);
      if (!w) return;
      waiting.delete(m.rid);
      if (m.url) w.ok(m.url); else w.no(new Error(m.error || '读不到这张图'));
    }
  });
})();
