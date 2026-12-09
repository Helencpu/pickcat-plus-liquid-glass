/* 内核装载器：Kitten4 播放器内核不再随扩展打包，改成安装时下载、缓存在浏览器里。
   沙盒页拿不到 chrome.storage / IndexedDB，所以内核文本由父页面（content script）
   经 background 取回后用 postMessage 送进来，这里再逐段执行。
   顺序很重要：先垫 CSS，再 player_v2 → runtime → vendors（和官方播放页一致）。 */
(function () {
  'use strict';
  if (window.__k4pKernelLoader) return;
  window.__k4pKernelLoader = true;

  var files = null;
  var ready = false;
  var MAIN_RE = /^(player_v2\.|runtime\.|vendors\.)/i;

  function baseOf(href) {
    try {
      return String(href).split('#')[0].split('?')[0].split('/').pop();
    } catch (e) { return ''; }
  }

  function lookup(href) {
    if (!files) return null;
    var b = baseOf(href);
    return Object.prototype.hasOwnProperty.call(files, b) ? files[b] : null;
  }

  function injectStyle(href, text) {
    try {
      var st = document.createElement('style');
      st.setAttribute('data-href', href);
      st.textContent = text;
      (document.head || document.documentElement).appendChild(st);
    } catch (e) { /* ignore */ }
  }

  // webpack 运行时会拿 /kn/build/ 的绝对路径去建 script/link，这里改成从内存里取
  var oc = document.createElement.bind(document);
  document.createElement = function (tag, opts) {
    var el = oc(tag, opts);
    var t = String(tag || '').toLowerCase();
    if (t !== 'script' && t !== 'link') return el;
    var attr = (t === 'script') ? 'src' : 'href';
    var cur = '';
    try {
      Object.defineProperty(el, attr, {
        configurable: true,
        get: function () { return cur || el.getAttribute(attr) || ''; },
        set: function (v) {
          cur = String(v);
          try {
            var p = window.__K4P__ || (window.__K4P__ = { errors: [] });
            p.net = p.net || [];
            p.net.push('SCRIPT ' + cur);
            if (p.net.length > 80) p.net.shift();
          } catch (e0) { /* ignore */ }
          var code = lookup(cur);
          if (code == null) { el.setAttribute(attr, cur); return; }
          if (t === 'script') {
            try {
              window.eval(code);
              setTimeout(function () { try { el.dispatchEvent(new Event('load')); } catch (e) {} }, 0);
            } catch (e) {
              try { el.dispatchEvent(new Event('error')); } catch (e2) {}
            }
          } else {
            injectStyle(cur, code);
            setTimeout(function () { try { el.dispatchEvent(new Event('load')); } catch (e) {} }, 0);
          }
        }
      });
    } catch (e) { /* ignore */ }
    return el;
  };

  function boot(text) {
    var el = document.getElementById('k4p-boot');
    if (!el) return;
    var s = el.querySelector('span');
    if (s && text) s.textContent = text;
  }

  /* 沙盒页是 opaque origin，读 document.cookie 直接抛 SecurityError。
     由 shim.js 在页面最前面把 document.cookie 换成恒空串的普通属性解决。
     注意：这里千万不要再对源码做 document.cookie → window.__k4pCookie() 的文本替换，
     因为源码里有 `document.cookie = ...` 这种赋值，替换后会变成 `函数() = ...`，
     整个 player_v2 直接 SyntaxError 不执行（错误信息正是 Invalid left-hand side in assignment）。 */

  /* 播放器是从地址栏的最后一节取作品号的：
       var e = location.pathname.substr(location.pathname.lastIndexOf("/") + 1);
       Number(e) ? load_bcmc_by_id(e) : load_bcmc_by_url(location.pathname)
     我们的页面路径是 /player.html，取不到数字，于是它去把 HTML 当作品下载 → 打开失败 →
     跳到官方默认作品。沙盒页又不允许 history.replaceState 改路径，所以直接把这句换掉。 */
  var ID_EXPR = 'location.pathname.substr(location.pathname.lastIndexOf("/")+1)';
  var ID_PATCH = '(window.__K4P_WORK_ID||"")';

  function patchWorkId(name, code) {
    if (!/^player_v2\./i.test(name) || typeof code !== 'string') return code;
    if (code.indexOf(ID_EXPR) < 0) return code;   // 内核版本变了就原样执行，不硬改
    return code.split(ID_EXPR).join(ID_PATCH);
  }

  function run() {
    if (!files || ready) return;
    ready = true;
    // 1) 先把所有 CSS 垫进去（顺带满足 runtime 的「CSS 是否已加载」判断）
    Object.keys(files).forEach(function (n) {
      if (/\.css$/i.test(n)) injectStyle('/kn/build/' + n, files[n]);
    });
    // 2) 再按依赖顺序执行主脚本
    var main = Object.keys(files).filter(function (n) { return MAIN_RE.test(n) && /\.js$/i.test(n); });
    main.sort(function (a, b) {
      var rank = function (n) { return /^player_v2\./i.test(n) ? 0 : (/^runtime\./i.test(n) ? 1 : 2); };
      return rank(a) - rank(b);
    });
    var done = [];
    for (var i = 0; i < main.length; i++) {
      try {
        window.eval(patchWorkId(main[i], files[main[i]]));
        done.push(main[i].split('.')[0] + ':ok');
      } catch (e) {
        done.push(main[i].split('.')[0] + ':FAIL');
        try {
          window.__K4P__.errors.push('eval ' + main[i] + ' → ' + ((e && (e.message || e)) + ''));
          window.__K4P__.errors.push(String((e && e.stack) || '').split('\n').slice(0, 3).join(' | '));
        } catch (e2) { /* ignore */ }
      }
    }
    try { window.__K4P__.kernel = Object.assign(window.__K4P__.kernel || {}, { mains: done }); } catch (e) { /* ignore */ }

    // 把剩下所有分块也一次性注册掉：这样播放器再 require 任何模块都不会触发异步 chunk 加载，
    // 少一层「动态 <script> → 内存取码」的不确定性。
    var chunks = Object.keys(files).filter(function (n) { return /^\d+\.[0-9a-f]+\.js$/i.test(n); });
    chunks.sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); });
    var chunkOk = 0;
    for (var j = 0; j < chunks.length; j++) {
      try { window.eval(files[chunks[j]]); chunkOk++; } catch (e) {
        try { window.__K4P__.errors.push('chunk ' + chunks[j] + ' → ' + ((e && e.message) || e)); } catch (e2) {}
      }
    }
    try { window.__K4P__.kernel = Object.assign(window.__K4P__.kernel || {}, { chunks: chunkOk + '/' + chunks.length }); } catch (e) { /* ignore */ }
    // 有些打包产物会在 DOMContentLoaded / load 后才挂载；内核是异步来的，可能已经错过了
    try {
      if (document.readyState !== 'loading') {
        document.dispatchEvent(new Event('DOMContentLoaded'));
        window.dispatchEvent(new Event('load'));
      }
    } catch (e) { /* ignore */ }
    window.__k4pKernelReady = true;
  }

  function ask() {
    return new Promise(function (resolve, reject) {
      var done = false;
      var t0 = Date.now();
      var timer = setInterval(function () {
        if (done) return;
        if (Date.now() - t0 > 90000) {
          done = true;
          clearInterval(timer);
          window.removeEventListener('message', onMsg);
          reject(new Error('播放器内核下载超时'));
        }
      }, 500);

      function onMsg(e) {
        var d = e.data;
        if (!d || d.__k4p !== 'kernel') return;
        done = true;
        clearInterval(timer);
        window.removeEventListener('message', onMsg);
        if (!d.ok) return reject(new Error(d.error || '内核获取失败'));
        resolve(d.files || {});
      }
      window.addEventListener('message', onMsg);

      var pokes = 0;
      (function poke() {
        try { parent.postMessage({ __k4p: 'need-kernel' }, '*'); } catch (e) { /* ignore */ }
      })();
      var pokeTimer = setInterval(function () {
        if (done || pokes++ > 100) { clearInterval(pokeTimer); return; }
        try { parent.postMessage({ __k4p: 'need-kernel' }, '*'); } catch (e) { /* ignore */ }
      }, 700);
    });
  }

  boot('正在准备播放器内核…');
  // 等后面几个同页脚本（boot / resilience / cloud）都就位再执行内核，避免抢跑
  (function waitReady(ms) {
    var t0 = Date.now();
    (function tick() {
      var ok = typeof window.__k4pWorkText === 'function'
        && window.__k4pSetBoot
        && (window.__K4P_RESILIENCE__ || Date.now() - t0 > 3000);
      if (ok || Date.now() - t0 > (ms || 6000)) { start(); return; }
      setTimeout(tick, 40);
    })();
  })(6000);

  function start() {
    ask().then(function (map) {
      files = map || {};
      if (!Object.keys(files).length) throw new Error('内核为空');
      try { window.__K4P__.kernel = { files: Object.keys(files).length }; } catch (e) {}
      run();
    }).catch(function (e) {
      window.__k4pSetBoot && window.__k4pSetBoot('播放器内核加载失败：' + ((e && e.message) || e), true);
    });
  }
})();