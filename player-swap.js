/* pickcat PRO · Kitten4 播放器扩展包
   作品页检测到 KITTEN4 作品时，把站点自带的播放器换成扩展内置的 Kitten4 播放器；
   其它类型作品不做任何改动。播放器本体在 player.html（沙盒页）里跑。 */
(function () {
  'use strict';
  if (window.__pickcatKitten4Swapper) return;
  window.__pickcatKitten4Swapper = true;

  var PACK_ID = 'kitten-player';
  var enabled = false;
  var curPath = '';
  var curWork = null;
  var busy = false;
  var resetCount = 0;
  var fallbackBtn = null;
  var overlay = null;
  var observer = null;
  var pollTimer = 0;
  var kernelPromise = null;
  var kernelCache = null;
  var ourFrame = null;
  var tipTimer = 0;
  var pageRetries = 0;
  var coverEl = null;        // 铺在官方播放器上面的自绘容器
  var coverHost = null;      // 被盖住的那个官方 iframe
  var coverLastBlank = 0;

  // 提示挂在「我们那层」的后面：被覆盖时挂在容器后面，没覆盖时挂在 iframe 后面
  function tipAnchor(frame) {
    if (coverEl && frame === ourFrame && coverEl.contains(frame)) return coverEl;
    return frame;
  }

  // 播放器确认渲染成功后，在它下面挂一行小提示
  function showInsertTip(frame) {
    if (!frame || !frame.parentNode) return;
    var old = document.querySelector('[data-k4p-tip]');
    if (old) { try { old.remove(); } catch (e) {} }
    var tip = document.createElement('div');
    tip.setAttribute('data-k4p-tip', '1');
    tip.textContent = '播放器已成功插入';
    tip.style.cssText = [
      'margin:8px 0 0', 'padding:6px 12px', 'border-radius:8px',
      'background:rgba(255,138,76,.12)', 'border:1px solid rgba(255,138,76,.32)',
      'color:#ffb48a', 'font:12px/1.5 system-ui,"Microsoft YaHei",sans-serif',
      'text-align:center', 'opacity:0', 'transition:opacity .3s ease', 'pointer-events:none'
    ].join(';');
    try {
      var anchor = tipAnchor(frame);
      anchor.parentNode.insertBefore(tip, anchor.nextSibling);
    } catch (e) { return; }
    requestAnimationFrame(function () { tip.style.opacity = '1'; });
    if (tipTimer) clearTimeout(tipTimer);
    tipTimer = setTimeout(function () {
      tip.style.opacity = '0';
      setTimeout(function () { try { tip.remove(); } catch (e) {} }, 350);
    }, 5200);
  }

  /* 扩展刚重载、后台还没起来时发消息会拿到 "No SW"（或 Receiving end does not exist），
     这类错误是瞬时的，隔一会儿重发就能成功，不要直接判成「内核下载失败」。 */
  function transientMsgError(err, resp) {
    var s = String((err && err.message) || (resp && resp.error) || '');
    return /No SW|Receiving end|message port|Could not establish/i.test(s);
  }

  function askKernel(attempt) {
    return new Promise(function (resolve, reject) {
      chrome.runtime.sendMessage({ type: 'k4p-kernel' }, function (resp) {
        var err = chrome.runtime.lastError;
        if (!err && resp && resp.ok) { resolve(resp); return; }
        if (attempt < 3 && transientMsgError(err, resp)) {
          setTimeout(function () { askKernel(attempt + 1).then(resolve, reject); }, 700);
          return;
        }
        reject(new Error((err && err.message) || (resp && resp.error) || '内核下载失败'));
      });
    });
  }

  // 内核文本由 background 下载并缓存，同一页面内只取一次
  function getKernel() {
    if (kernelCache) return Promise.resolve(kernelCache);
    if (kernelPromise) return kernelPromise;
    kernelPromise = askKernel(0).then(function (resp) {
      kernelCache = resp;
      return resp;
    }, function (e) {
      kernelPromise = null;
      throw e;
    });
    return kernelPromise;
  }

  function extURL(p) {
    try { return chrome.runtime.getURL(p); } catch (e) { return ''; }
  }

  /* 站点的播放器 iframe 有可能挂在 shadow root 里，querySelectorAll 抓不到，
     这里把影子树一起展开。 */
  function deepIframes() {
    var out = [];
    function walk(root) {
      if (!root || !root.querySelectorAll) return;
      var list;
      try { list = root.querySelectorAll('iframe'); } catch (e) { return; }
      for (var i = 0; i < list.length; i++) out.push(list[i]);
      var all;
      try { all = root.querySelectorAll('*'); } catch (e) { return; }
      for (var j = 0; j < all.length && j < 4000; j++) {
        var el = all[j];
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    }
    walk(document);
    return out;
  }

  function workPageUuid() {
    // 站点不同入口的路径不完全一样，先从路径找，再从查询参数兜一次
    var m = /\/works\/([0-9a-fA-F-]{8,})/.exec(location.pathname);
    if (m) return m[1];
    m = /[?&](?:id|workId|work|work_id)=([0-9a-fA-F-]{8,})/.exec(location.search);
    return m ? m[1] : '';
  }

  function frameURL(w) {
    var id = w.sourceWorkId || w.source_work_id || '';
    return extURL('player.html') + '?id=' + encodeURIComponent(String(id)) + '&w=' + encodeURIComponent(String(w.id || ''));
  }

  function isOurFrame(f) {
    return !!(f && f.getAttribute && f.getAttribute('data-k4p-frame') === '1');
  }

  function looksLikePlayer(f) {
    var s = '';
    try { s = String(f.getAttribute('src') || f.src || ''); } catch (e) { s = ''; }
    if (!s) return false;
    if (/codemao|kitten|\/new\/|\/player/i.test(s)) return true;
    return false;
  }

  function biggestIframe() {
    var best = null;
    var area = 0;
    var list = deepIframes();
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      if (isOurFrame(f)) continue;
      var r;
      try { r = f.getBoundingClientRect(); } catch (e) { continue; }
      if (!r || r.width < 280 || r.height < 200) continue;
      var a = r.width * r.height;
      if (a > area) { area = a; best = f; }
    }
    return best;
  }

  function pickFrame() {
    var list = deepIframes();
    for (var i = 0; i < list.length; i++) {
      if (isOurFrame(list[i])) return list[i];
    }
    for (var j = 0; j < list.length; j++) {
      if (looksLikePlayer(list[j])) return list[j];
    }
    return null;
  }

  /* 覆盖方案：不再和站点抢同一个 iframe 的 src。
     在官方播放器 iframe 的位置铺一层自己的 iframe（绝对定位、跟着它尺寸走），
     把官方那个改成 about:blank 并隐藏。这样站点怎么重建、怎么改 src，
     我们这层都不受影响 —— 这是「点 5 次有 2~3 次是官方播放器」的主因。 */
  function ensureCover(hostFrame) {
    if (!curWork) return null;
    if (coverEl && coverEl.parentNode) {
      syncCoverRect();
      return coverEl;
    }
    if (!hostFrame || !hostFrame.parentNode) return null;
    var box = document.createElement('div');
    box.setAttribute('data-k4p-cover', '1');
    box.style.cssText = 'position:fixed;margin:0;padding:0;background:#000;overflow:hidden;'
      + 'z-index:2147482000;border-radius:inherit';
    var frame = document.createElement('iframe');
    frame.setAttribute('data-k4p-frame', '1');
    frame.setAttribute('allow', 'autoplay; fullscreen; gamepad; clipboard-read; clipboard-write; encrypted-media');
    frame.setAttribute('allowfullscreen', 'true');
    frame.style.cssText = 'width:100%;height:100%;border:0;display:block;background:#000';
    frame.src = frameURL(curWork);
    box.appendChild(frame);
    document.body.appendChild(box);

    coverEl = box;
    coverHost = hostFrame;
    ourFrame = frame;
    try { hostFrame.style.visibility = 'hidden'; } catch (e) { /* ignore */ }
    blankHost(true);
    syncCoverRect();
    return box;
  }

  function blankHost(force) {
    if (!coverHost) return;
    var now = Date.now();
    if (!force && now - coverLastBlank < 1200) return;
    coverLastBlank = now;
    try {
      var cur = String(coverHost.getAttribute('src') || '');
      if (cur !== 'about:blank') coverHost.setAttribute('src', 'about:blank');
    } catch (e) { /* ignore */ }
  }

  function syncCoverRect() {
    if (!coverEl || !coverHost) return;
    var r;
    try { r = coverHost.getBoundingClientRect(); } catch (e) { return; }
    if (!r || !r.width || !r.height) return;
    coverEl.style.left = r.left + 'px';
    coverEl.style.top = r.top + 'px';
    coverEl.style.width = r.width + 'px';
    coverEl.style.height = r.height + 'px';
  }

  function dropCover() {
    if (coverHost) {
      try { coverHost.style.visibility = ''; } catch (e) { /* ignore */ }
    }
    if (coverEl) { try { coverEl.remove(); } catch (e) { /* ignore */ } }
    coverEl = null;
    coverHost = null;
    coverLastBlank = 0;
  }

  var lastEnforce = 0;
  function enforce(frame, want) {
    var now = Date.now();
    if (now - lastEnforce < 400) return;
    lastEnforce = now;
    if (!frame.__k4pPending) frame.__k4pPending = true;
    try {
      frame.setAttribute('data-k4p-frame', '1');
      frame.setAttribute('allow', 'autoplay; fullscreen; gamepad; clipboard-read; clipboard-write; encrypted-media');
      frame.setAttribute('allowfullscreen', 'true');
      frame.src = want;
      ourFrame = frame;
      frame.__k4pSetCount = (frame.__k4pSetCount || 0) + 1;
      // 被抢回 2 次说明站点在主动改它，别再耗下去，直接铺自己的层
      if (frame.__k4pSetCount >= 2) ensureCover(frame);
    } catch (e) { /* ignore */ }
  }

  function swapFrame(f) {
    if (!f || !curWork) return false;
    var url = frameURL(curWork);
    if (!url) return false;
    if (coverEl && coverEl.parentNode) { syncCoverRect(); return true; }
    if (isOurFrame(f)) {
      var cur = '';
      try { cur = String(f.getAttribute('src') || ''); } catch (e) { cur = ''; }
      if (cur !== url) enforce(f, url);
      return true;
    }
    enforce(f, url);
    return true;
  }

  function showFallback() {
    if (fallbackBtn || overlay) return;
    fallbackBtn = document.createElement('button');
    fallbackBtn.textContent = '🐱 用 Kitten4 播放器打开';
    fallbackBtn.style.cssText = [
      'position:fixed', 'right:18px', 'bottom:22px', 'z-index:2147483000',
      'padding:10px 16px', 'border:1px solid rgba(255,255,255,.16)', 'border-radius:999px',
      'background:rgba(24,26,32,.92)', 'color:#ffd9c2', 'font:13px/1.2 system-ui,"Microsoft YaHei",sans-serif',
      'cursor:pointer', 'box-shadow:0 8px 24px rgba(0,0,0,.35)', 'backdrop-filter:blur(8px)'
    ].join(';');
    fallbackBtn.addEventListener('click', openOverlay);
    document.body.appendChild(fallbackBtn);
  }

  function openOverlay() {
    if (overlay || !curWork) return;
    overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483001;background:rgba(0,0,0,.86);display:flex;flex-direction:column';
    var bar = document.createElement('div');
    bar.style.cssText = 'height:38px;flex:0 0 38px;display:flex;align-items:center;justify-content:space-between;padding:0 14px;color:#cfd6e2;font:12px/1 system-ui,"Microsoft YaHei",sans-serif;background:rgba(16,18,22,.95)';
    bar.innerHTML = '<span>Kitten4 播放器 · 扩展包</span>';
    var close = document.createElement('button');
    close.textContent = '关闭 ✕';
    close.style.cssText = 'background:transparent;border:1px solid rgba(255,255,255,.2);color:#cfd6e2;border-radius:8px;padding:5px 10px;cursor:pointer;font-size:12px';
    close.addEventListener('click', function () {
      try { overlay.remove(); } catch (e) { /* ignore */ }
      overlay = null;
    });
    bar.appendChild(close);
    var frame = document.createElement('iframe');
    frame.style.cssText = 'flex:1 1 auto;width:100%;border:0;background:#000';
    frame.setAttribute('allow', 'autoplay; fullscreen; gamepad; clipboard-read; clipboard-write');
    frame.setAttribute('allowfullscreen', 'true');
    frame.src = frameURL(curWork);
    ourFrame = frame;
    overlay.appendChild(bar);
    overlay.appendChild(frame);
    document.body.appendChild(overlay);
  }

  function apply() {
    if (!enabled || !curWork) return;
    if (coverEl && coverEl.parentNode) {
      // 站点可能把旧 iframe 整个换掉，覆盖层要重新对准新的那个
      if (!coverHost || !coverHost.isConnected) {
        var nb = biggestIframe();
        if (nb && nb !== ourFrame) {
          coverHost = nb;
          try { nb.style.visibility = 'hidden'; } catch (e) { /* ignore */ }
          blankHost(true);
        }
      }
      syncCoverRect();
      blankHost(false);
      return;
    }
    var f = pickFrame();
    if (f) {
      if (fallbackBtn) { try { fallbackBtn.remove(); } catch (e) {} fallbackBtn = null; }
      swapFrame(f);
    }
  }

  function observe() {
    if (observer) return;
    observer = new MutationObserver(function (muts) {
      if (!enabled || !curWork) return;
      var need = false;
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === 'attributes') {
          var t = m.target;
          if (t && t.tagName === 'IFRAME' && isOurFrame(t)) {
            var want = frameURL(curWork);
            if (String(t.getAttribute('src') || '') !== want) enforce(t, want);
          }
          need = true;
        } else if (m.addedNodes && m.addedNodes.length) {
          need = true;
        }
      }
      // 只在「本次变更里没有我们自己的 iframe」时才整体重扫，避免自己改 src 触发自己
      if (need) setTimeout(apply, 60);
    });
    observer.observe(document.documentElement, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['src']
    });
  }

  function watch() {
    if (pollTimer) return;
    var tries = 0;
    pollTimer = setInterval(function () {
      tries++;
      if (!enabled || !curWork) { clearInterval(pollTimer); pollTimer = 0; return; }
      // 一直在页面上就一直在盯：站点的 React 随时可能重建播放器
      if (workPageUuid() !== (curWork && curWork.id)) { clearInterval(pollTimer); pollTimer = 0; return; }
      apply();
      if (!pickFrame() && tries > 20) {
        var big = biggestIframe();
        if (big) { swapFrame(big); return; }
      }
      if (!pickFrame() && !fallbackBtn && !overlay && tries > 30) showFallback();
    }, 400);
  }

  function stopAll() {
    if (observer) { try { observer.disconnect(); } catch (e) {} observer = null; }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = 0; }
    if (fallbackBtn) { try { fallbackBtn.remove(); } catch (e) {} fallbackBtn = null; }
    if (overlay) { try { overlay.remove(); } catch (e) {} overlay = null; }
    dropCover();
    curWork = null;
    resetCount = 0;
    pageRetries = 0;
  }

  /* 取作品信息。之前只要一次失败就彻底放弃替换（并因为路由没变再也不重试），
     实际表现为「很多次替换失败」。现在最多重试 4 次，间隔递增。 */
  function fetchWork(uuid) {
    var attempt = 0;
    return new Promise(function (resolve, reject) {
      function once() {
        attempt++;
        fetch('https://pickcat.dao3.fun/api/v1/works/' + uuid, {
          headers: { accept: 'application/json' }, credentials: 'include', cache: 'no-store'
        }).then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json();
        }).then(function (j) {
          var w = (j && (j.data || j)) || null;
          if (!w || !(w.type || w.sourceWorkId || w.source_work_id)) throw new Error('作品信息不完整');
          resolve(w);
        }).catch(function (e) {
          if (attempt >= 4) { reject(e); return; }
          setTimeout(once, 600 * attempt);
        });
      }
      once();
    });
  }

  async function run() {
    var uuid = workPageUuid();
    if (!uuid) { stopAll(); return; }
    if (uuid === (curWork && curWork.id) || busy) return;
    busy = true;
    curWork = null;
    try {
      // 提前探路脚本（document_start）通常已经把作品信息拿回来了，直接用，省掉这段等待
      var early = null;
      if (window.__k4pWorkPromise && window.__k4pWorkUuid === uuid) {
        early = await window.__k4pWorkPromise;
      }
      if (!early && window.__k4pWorkCache && window.__k4pWorkCache.id === uuid) early = window.__k4pWorkCache;
      var w = early || await fetchWork(uuid);
      var type = String(w.type || '').toUpperCase();
      if (type !== 'KITTEN4') return;
      var sid = w.sourceWorkId || w.source_work_id;
      if (!sid) return;
      if (!w.id) w.id = uuid;
      curWork = w;
      getKernel().catch(function () { /* 失败时播放页会显示提示 */ });
      observe();
      apply();
      watch();
    } catch (e) {
      /* 作品信息实在拿不到，再隔几秒试一次；站点原版播放器继续用 */
      if (pageRetries < 3 && workPageUuid() === uuid) {
        pageRetries++;
        setTimeout(function () { if (enabled && workPageUuid() === uuid) run(); }, 4000);
      }
    } finally {
      busy = false;
    }
  }

  function route() {
    var p = location.pathname;
    if (p === curPath) return;
    curPath = p;
    stopAll();
    if (!enabled) return;
    if (!workPageUuid()) return;
    setTimeout(run, 120);   // 之前 300ms 太保守，站点播放器往往在这段里先跑起来了
  }

  // 播放器没能渲染时的提示（详细诊断在播放器框内）
  function showFailTip(frame, errors) {
    if (!frame || !frame.parentNode) return;
    var old = document.querySelector('[data-k4p-tip]');
    if (old) { try { old.remove(); } catch (e) {} }
    var tip = document.createElement('div');
    tip.setAttribute('data-k4p-tip', '1');
    var first = (errors && errors.length) ? String(errors[0]).slice(0, 80) : '';
    tip.textContent = '播放器未能渲染' + (first ? '：' + first : '') + '（点开播放器可复制诊断信息）';
    tip.style.cssText = [
      'margin:8px 0 0', 'padding:6px 12px', 'border-radius:8px',
      'background:rgba(255,90,90,.1)', 'border:1px solid rgba(255,90,90,.3)',
      'color:#ff9b9b', 'font:12px/1.5 system-ui,"Microsoft YaHei",sans-serif',
      'text-align:center'
    ].join(';');
    try {
      var anchor2 = tipAnchor(frame);
      anchor2.parentNode.insertBefore(tip, anchor2.nextSibling);
    } catch (e) { return; }
  }

  // 播放器确认渲染成功 → 在它下面提示「已成功插入」
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.__k4p !== 'ready') return;
    var f = ourFrame;
    if (!f || !f.contentWindow || e.source !== f.contentWindow) return;
    if (d.ok) showInsertTip(f);
    else showFailTip(f, d.errors);
  });

  // 播放器沙盒页索要作品数据
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.__k4p !== 'need-kernel') return;
    var src = e.source;
    getKernel().then(function (k) {
      try { src.postMessage({ __k4p: 'kernel', ok: true, files: k.files, version: k.version }, '*'); }
      catch (e2) { /* ignore */ }
    }, function (err) {
      try { src.postMessage({ __k4p: 'kernel', ok: false, error: (err && err.message) || '内核加载失败' }, '*'); }
      catch (e2) { /* ignore */ }
    });
  });

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.__k4p !== 'need') return;
    var id = String(d.id || (curWork && (curWork.sourceWorkId || curWork.source_work_id)) || '');
    if (!id) return;
    var src = e.source;
    (function send(attempt) {
      chrome.runtime.sendMessage({ type: 'k4p-work', id: id }, function (resp) {
        var err = chrome.runtime.lastError;
        var msg = String((err && err.message) || (resp && resp.error) || '获取作品失败');
        if ((err || !resp || !resp.ok) && attempt < 3 && /No SW|Receiving end|message port/i.test(msg)) {
          setTimeout(function () { send(attempt + 1); }, 700);
          return;
        }
        var ok = !err && resp && resp.ok;
        try {
          src.postMessage({
            __k4p: 'work',
            id: id,
            ok: !!ok,
            json: ok ? resp.text : '',
            error: ok ? '' : msg
          }, '*');
        } catch (e2) { /* ignore */ }
      });
    })(0);
  });

  chrome.storage.local.get('pickcatPacksInstalled', function (r) {
    var packs = (r && r.pickcatPacksInstalled) || {};
    enabled = !!packs[PACK_ID];
    if (!enabled) return;
    route();
    setInterval(route, 900);
    window.addEventListener('popstate', function () { curPath = ''; route(); });
  });
})();