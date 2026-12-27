/* ==========================================================================
   PICKCAT PRO · MOSS 站支持  (https://moss.pickcat.dao3.fun)
   两件事：
     1) 左侧栏新增一条「作品转换」入口
     2) 点开后拖入 Kitten4 工程（.bcm4），直接生成一个可发布的独立网页

   转换是纯本地完成的：读 JSON → 归一化 → 把播放器内核 + 作品数据 + 造型
   （bcm4 里的造型/声音本来就是 data URI）全部内联进一个 .html。
   生成的网页不依赖插件、不依赖服务器，拖到「发布作品」就能上线。

   内核从 background 的缓存里取（首次会从官方 CDN 下载约 5MB，只下一次）。
   ========================================================================== */
(function () {
  'use strict';
  if (window.__pcMossBridge) return;
  window.__pcMossBridge = true;

  var NAV_ID = 'pc-moss-nav-convert';
  var HOST_ID = 'pc-moss-convert-ui';
  var VERSION = (function () { try { return chrome.runtime.getManifest().version; } catch (e) { return ''; } })();
  if (VERSION) document.documentElement.setAttribute('data-pc-ver', VERSION);

  /* ---------------- 小工具 ---------------- */
  function qa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function fmtSize(n) {
    if (!n && n !== 0) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function safeFileName(s) {
    var t = String(s || 'kitten4-work').replace(/[\\/:*?"<>|\r\n\t]+/g, '_').trim();
    if (!t) t = 'kitten4-work';
    return t.slice(0, 60);
  }
  function rand8() {
    var s = String(Date.now());
    var r = String(Math.floor(Math.random() * 9000) + 1000);
    var t = (s + r).replace(/\D/g, '');
    return ('00000000' + t).slice(-8);
  }
  function b64utf8(str) {
    var bytes = new TextEncoder().encode(String(str));
    var bin = '';
    var CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + CH, bytes.length)));
    }
    return btoa(bin);
  }
  function fetchExt(path) {
    return fetch(chrome.runtime.getURL(path), { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('读取扩展资源失败：' + path);
      return res.text();
    });
  }
  function askKernel(force) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('内核获取超时（网络较慢，请重试）')); }, 180000);
      chrome.runtime.sendMessage({ type: 'k4p-kernel', force: !!force }, function (resp) {
        clearTimeout(timer);
        var err = chrome.runtime.lastError;
        if (err) return reject(new Error(err.message || '内核获取失败'));
        if (!resp || !resp.ok) return reject(new Error((resp && resp.error) || '内核获取失败'));
        if (!resp.files || !Object.keys(resp.files).length) return reject(new Error('内核内容为空'));
        resolve(resp);
      });
    });
  }

  /* ---------------- 离线化：外部域名 -> 本地相对路径 ----------------
     moss 的沙箱不允许作品联网，校验器会报「作品引用了外部地址」。
     所以产物统一改成 zip 包：index.html + assets/**，全部相对路径。 */
  var RES_HOST = {
    'kn-cdn.codemao.cn': 'assets/',
    'static.codemao.cn': 'assets/static/',
    'static-codemao.codemao.cn': 'assets/static/',
    'creation.bcmcdn.com': 'assets/bcm/',
    'bcmcdn.com': 'assets/bcm/'
  };
  var API_HOST = [
    'api.codemao.cn', 'api-creation.codemao.cn', 'open-service.codemao.cn',
    'collection.codemao.cn', 'mobile.codemao.cn', 'shequ.codemao.cn',
    'contest.codemao.cn', 'api-contest.codemao.cn', 'socketcv.codemao.cn',
    'www.codemao.cn', 'mp.weixin.qq.com', 'open.weixin.qq.com', 'tsn.baidu.com',
    'obxuuymk6.qnssl.com', 'turing.captcha.qcloud.com', 'g.alicdn.com',
    'pv.sohu.com', 'fonts.googleapis.com', 'fast.fonts.net',
    'use.typekit.net', 'f.fontdeck.com', 'fb.me'
  ];
  var URL_RE = /(https?|wss?):\/\/([A-Za-z0-9.\-_]+)(:\d+)?(\/[^\s"'`<>()\\]*)?/g;
  // 自家园区的域名一律本地化（含测试/预发/内网域名，不用逐个列）
  var CAMPUS_RE = /(^|\.)(codemao\.cn|code\.game|codingcat\.com)$/;
  var DOC_HOST = [
    'github.com', 'gitlab.com', 'reactjs.org', 'redux.js.org', 'formatjs.io',
    'npms.io', 'greensock.com', 'pixijs.com', 'www.pixijs.com',
    'www.codeandweb.com', 'codeandweb.com'
  ];

  function localizeText(text) {
    if (text == null) return '';
    return String(text).replace(URL_RE, function (m, proto, host, port, path) {
      var pr = String(proto).toLowerCase();
      var h = String(host).toLowerCase();
      var p = path || '';
      if (pr === 'ws' || pr === 'wss') return 'wss://127.0.0.1:1';
      if (RES_HOST[h]) return RES_HOST[h] + p.replace(/^\/+/, '');
      if (API_HOST.indexOf(h) >= 0 || DOC_HOST.indexOf(h) >= 0) return '.' + p;
      if (CAMPUS_RE.test(h)) return '.' + p;
      return m;
    });
  }

  /* ---------------- 手写 zip 打包（store / deflate-raw） ---------------- */
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function deflateRaw(u8) {
    if (typeof CompressionStream === 'undefined') return Promise.resolve(null);
    try {
      var stream = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      return new Response(stream).arrayBuffer()
        .then(function (b) { return new Uint8Array(b); })
        .catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }
  function makeZip(entries) {
    return Promise.all(entries.map(function (e) {
      var raw = e.data;
      return deflateRaw(raw).then(function (z) {
        return { name: e.name, raw: raw, packed: (z && z.length < raw.length) ? z : null };
      });
    })).then(function (list) {
      var chunks = [], central = [], offset = 0;
      function u16(v) { return [v & 255, (v >> 8) & 255]; }
      function u32(v) { return [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255]; }
      var now = new Date();
      var dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2)) & 0xFFFF;
      var dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;
      list.forEach(function (f) {
        var nb = new TextEncoder().encode(f.name);
        var body = f.packed || f.raw;
        var method = f.packed ? 8 : 0;
        var crc = crc32(f.raw);
        var la = new Uint8Array([].concat(
          [0x50, 0x4b, 0x03, 0x04], u16(20), u16(0x0800), u16(method),
          u16(dosTime), u16(dosDate), u32(crc), u32(body.length), u32(f.raw.length),
          u16(nb.length), u16(0), Array.prototype.slice.call(nb)
        ));
        var ca = new Uint8Array([].concat(
          [0x50, 0x4b, 0x01, 0x02], u16(20), u16(20), u16(0x0800), u16(method),
          u16(dosTime), u16(dosDate), u32(crc), u32(body.length), u32(f.raw.length),
          u16(nb.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset),
          Array.prototype.slice.call(nb)
        ));
        chunks.push(la, body);
        central.push(ca);
        offset += la.length + body.length;
      });
      var cdSize = central.reduce(function (a, b) { return a + b.length; }, 0);
      var eocd = new Uint8Array([].concat(
        [0x50, 0x4b, 0x05, 0x06], u16(0), u16(0),
        u16(list.length), u16(list.length), u32(cdSize), u32(offset), u16(0)
      ));
      return new Blob(chunks.concat(central, [eocd]), { type: 'application/zip' });
    });
  }

  /* ---------------- 播放页需要的散装资源（离线） ---------------- */
  var RES_EXTRA = [
    'kn/build/asset/ide-icons-latest_ed867.svg',
    'kn/build/asset/icon_confirm_48939.png',
    'kn/build/asset/face_outline_66480.png',
    'kn/build/asset/chicken_bounce_8ce1a.png',
    'kn/build/asset/cry_399fe.png',
    'kitten/variable-1582192414.png',
    'kitten/variable-1582192414.json',
    'kitten/audio_img-1579413740328.png',
    'kitten/audio_img-1579413740328.json',
    'kitten/stage_dialog-1576674019214.json',
    'kitten/stage_dialog-1576674019214.png'
  ];
  function collectResPaths(texts) {
    var set = {};
    RES_EXTRA.forEach(function (p) { set[p] = 1; });
    var re = /https?:\/\/kn-cdn\.codemao\.cn\/([A-Za-z0-9._\-\/%]+)/g;
    texts.forEach(function (t) {
      var s = String(t || ''), m;
      while ((m = re.exec(s))) {
        var p = m[1];
        if (/\.(png|jpe?g|gif|svg|webp|json|woff2?|ttf|otf|mp3|wav|bcm|txt)$/i.test(p)) set[p] = 1;
      }
    });
    return Object.keys(set);
  }
  function downloadRes(paths, onTick) {
    var out = {};
    if (!paths.length) return Promise.resolve(out);
    return new Promise(function (resolve) {
      var idx = 0, done = 0, LIMIT = 6;
      function step() {
        if (idx >= paths.length) return;
        var p = paths[idx++];
        fetch('https://kn-cdn.codemao.cn/' + p, { mode: 'cors', cache: 'force-cache' })
          .then(function (r) {
            if (!r.ok) throw new Error(r.status);
            // svg/json 这类文本资源也过一遍域名本地化（里面有注释/外链时一并清掉）
            if (/\.(svg|json|txt)$/i.test(p)) {
              return r.text().then(function (t) {
                var s = localizeText(t);
                if (/\.svg$/i.test(p)) {
                  // 图标 svg 的注释里常带生成器网址，删掉注释后也不会影响渲染
                  s = s.replace(/<!--[\s\S]*?-->/g, '')
                    .replace(/(https?:\/\/)(?!www\.w3\.org)[A-Za-z0-9.\-_]+/gi, '');
                }
                out['assets/' + p] = new TextEncoder().encode(s);
              });
            }
            return r.arrayBuffer().then(function (b) { out['assets/' + p] = new Uint8Array(b); });
          })
          .catch(function () { /* 缺了就缺了，不影响作品本身 */ })
          .then(function () {
            done++;
            if (onTick) onTick(done, paths.length);
            if (done >= paths.length) resolve(out); else step();
          });
      }
      for (var i = 0; i < Math.min(LIMIT, paths.length); i++) step();
    });
  }

  /* ======================================================================
     一、左侧栏入口
     ====================================================================== */
  function findNavList() {
    var lists = qa('nav ul, aside ul, [data-sidebar] ul, ul');
    for (var i = 0; i < lists.length; i++) {
      var ul = lists[i];
      if (!ul.querySelector('a')) continue;
      var hasDocs = !!ul.querySelector('a[href^="/docs"], a[href*="/docs"]');
      var hasSkill = /MOSS\s*Skill|MOSS\s*CLI/i.test(ul.textContent || '');
      if (hasDocs && hasSkill) return ul;
    }
    // 退化：含“发布作品”和“我的作品”的那个 ul 的兄弟 ul
    var pub = document.querySelector('a[href="/publish"]');
    if (pub) {
      var p = pub.closest('ul');
      if (p && p.parentNode) {
        var sibs = qa('ul', p.parentNode);
        for (var j = 0; j < sibs.length; j++) {
          if (sibs[j] !== p && sibs[j].querySelector('a[href^="/docs"]')) return sibs[j];
        }
      }
    }
    return null;
  }

  function iconSvg(cls) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', cls || 'size-4');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = '<path d="M14 2H6a2 2 0 0 0-2 2v4"/>' +
      '<path d="M14 2l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4"/>' +
      '<path d="M14 2v5h5"/><path d="M2 15h9"/><path d="M8 12l3 3-3 3"/>';
    return svg;
  }

  function mountNav() {
    if (document.getElementById(NAV_ID)) return true;
    var ul = findNavList();
    if (!ul) return false;
    var tplLink = ul.querySelector('a[href^="/docs"]') || ul.querySelector('a');
    if (!tplLink) return false;

    // 侧栏是 li > a 结构，必须连 li 一起克隆，否则排版会散
    var tplLi = tplLink.closest && tplLink.closest('li');
    var node = (tplLi || tplLink).cloneNode(true);
    node.id = NAV_ID;
    node.setAttribute('title', '作品转换 · 把 Kitten4 .bcm4 工程变成可发布的网页');
    node.removeAttribute('data-active');
    node.classList && node.classList.remove('bg-sidebar-accent', 'text-sidebar-accent-foreground');

    var link = (node.tagName === 'A') ? node : node.querySelector('a');
    var host = link || node;
    if (link) {
      link.removeAttribute('href');
      link.removeAttribute('target');
      link.removeAttribute('aria-current');
      link.setAttribute('role', 'button');
      link.setAttribute('tabindex', '0');
      link.setAttribute('aria-label', '作品转换');
    }

    var oldSvg = host.querySelector('svg');
    var ic = iconSvg(oldSvg ? oldSvg.getAttribute('class') : 'size-4');
    if (oldSvg) oldSvg.parentNode.replaceChild(ic, oldSvg);
    else host.insertBefore(ic, host.firstChild);

    var replaced = false;
    // 文字可能在 <span>/<div> 里，也可能直接是文本节点，两种都要处理
    var textEl = null;
    Array.prototype.slice.call(host.querySelectorAll('span, div, p')).some(function (e) {
      if (e.querySelector('svg')) return false;
      if ((e.textContent || '').trim()) { textEl = e; return true; }
      return false;
    });
    if (textEl) {
      // 同一行里可能还有别的文本容器，清掉避免出现「文档 作品转换」这种叠加
      Array.prototype.slice.call(host.querySelectorAll('span, div, p')).forEach(function (e) {
        if (e === textEl || e.querySelector('svg')) return;
        if ((e.textContent || '').trim()) { try { e.remove(); } catch (err) {} }
      });
      Array.prototype.slice.call(host.childNodes).forEach(function (c) {
        if (c.nodeType === 3 && c.nodeValue.trim()) c.nodeValue = '';
      });
      textEl.textContent = '作品转换';
      replaced = true;
    }
    if (!replaced) {
      Array.prototype.slice.call(host.childNodes).forEach(function (c) {
        if (c.nodeType === 3 && c.nodeValue.trim()) { c.nodeValue = '作品转换'; replaced = true; }
      });
    }
    if (!replaced) {
      var sp = document.createElement('span');
      sp.textContent = '作品转换';
      host.appendChild(sp);
    }

    function onActivate(e) { e.preventDefault(); e.stopPropagation(); openPanel(); }
    node.addEventListener('click', onActivate);
    node.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') onActivate(e);
    });

    ul.appendChild(node);
    return true;
  }

  (function watchNav() {
    var pending = null;
    function schedule() {
      if (pending) return;
      pending = setTimeout(function () { pending = null; mountNav(); }, 260);
    }
    mountNav();
    schedule();
    try {
      var mo = new MutationObserver(function () { schedule(); });
      mo.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) { /* ignore */ }
    // 站点是 SPA，路由切换后侧栏会重建，再补几次
    ['pushState', 'replaceState'].forEach(function (k) {
      try {
        var orig = history[k];
        history[k] = function () { var r = orig.apply(this, arguments); schedule(); return r; };
      } catch (e) { /* ignore */ }
    });
    window.addEventListener('popstate', schedule);
  })();

  /* ======================================================================
     二、转换面板（Shadow DOM，避免站点样式互相污染）
     ====================================================================== */
  var ui = null;
  var state = {
    file: null, obj: null, stats: null,
    blobUrl: '', previewUrl: '', fileName: '', bytes: 0, busy: false, missing: 0
  };

  var PANEL_CSS = [
    ':host{all:initial}',
    '*{box-sizing:border-box}',
    '.bk{position:fixed;inset:0;background:rgba(8,10,14,.62);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}',
    '.sheet{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(720px,94vw);max-height:88vh;overflow:auto;',
    '  background:#101318;color:#e8edf5;border:1px solid rgba(255,255,255,.10);border-radius:18px;',
    '  box-shadow:0 28px 80px rgba(0,0,0,.62),0 2px 0 rgba(255,255,255,.04) inset;',
    '  font:14px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",system-ui,sans-serif;padding:22px 22px 18px}',
    '.hd{display:flex;align-items:flex-start;gap:14px;margin-bottom:16px}',
    '.ttl{font-size:17px;font-weight:700;letter-spacing:.01em}',
    '.sub{margin-top:4px;font-size:12.5px;color:#93a1b5;line-height:1.55}',
    '.x{margin-left:auto;flex:0 0 auto;width:30px;height:30px;border-radius:9px;border:1px solid rgba(255,255,255,.12);',
    '  background:rgba(255,255,255,.04);color:#a9b7c9;font-size:16px;line-height:1;cursor:pointer}',
    '.x:hover{color:#fff;border-color:rgba(255,255,255,.28);background:rgba(255,255,255,.08)}',
    '.drop{display:block;border:1.5px dashed rgba(255,255,255,.20);border-radius:14px;padding:26px 18px;text-align:center;',
    '  cursor:pointer;background:rgba(255,255,255,.015);transition:border-color .18s,background .18s}',
    '.drop:hover,.drop.on{border-color:#ff8a4c;background:rgba(255,138,76,.07)}',
    '.drop input{display:none}',
    '.di{font-size:22px;color:#ff8a4c;line-height:1}',
    '.dt{margin-top:8px;font-size:14px;font-weight:600}',
    '.ds{margin-top:3px;font-size:12px;color:#8b9bb0}',
    '.meta{margin-top:12px;display:none;border:1px solid rgba(255,255,255,.08);border-radius:12px;padding:12px 14px;background:rgba(255,255,255,.02)}',
    '.meta.show{display:block}',
    '.mname{font-weight:600;font-size:13.5px;word-break:break-all}',
    '.mgrid{margin-top:8px;display:grid;grid-template-columns:repeat(4,1fr);gap:8px}',
    '.mcell{background:rgba(255,255,255,.035);border-radius:9px;padding:7px 9px}',
    '.mk{font-size:11px;color:#8b9bb0}',
    '.mv{font-size:14px;font-weight:650;margin-top:1px}',
    '.row{margin-top:12px}',
    '.ck{display:flex;align-items:flex-start;gap:8px;font-size:12.5px;color:#a9b7c9;cursor:pointer}',
    '.ck input{margin:3px 0 0;accent-color:#ff8a4c}',
    '.prog{margin-top:14px;display:none}',
    '.prog.show{display:block}',
    '.bar{height:6px;border-radius:99px;background:rgba(255,255,255,.09);overflow:hidden}',
    '.bar i{display:block;height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,#ff8a4c,#ffc46b);transition:width .35s ease}',
    '.pt{margin-top:7px;font-size:12px;color:#93a1b5}',
    '.actions{margin-top:16px;display:flex;gap:10px;align-items:center}',
    '.btn{appearance:none;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.05);color:#e8edf5;',
    '  border-radius:10px;padding:9px 16px;font-size:13px;font-weight:600;cursor:pointer;transition:.16s}',
    '.btn:hover:not(:disabled){background:rgba(255,255,255,.10);border-color:rgba(255,255,255,.24)}',
    '.btn:disabled{opacity:.45;cursor:not-allowed}',
    '.btn.primary{background:linear-gradient(135deg,#ff8a4c,#ff6a3d);border-color:transparent;color:#1a1207}',
    '.btn.primary:hover:not(:disabled){filter:brightness(1.06)}',
    '.btn.ghost{background:transparent}',
    '.result{margin-top:14px;display:none;border:1px solid rgba(110,231,168,.28);border-radius:12px;padding:12px 14px;background:rgba(110,231,168,.06)}',
    '.result.show{display:block}',
    '.rt{font-size:13px;font-weight:700;color:#6ee7a8}',
    '.rf{margin-top:4px;font-size:12.5px;color:#c2cfdf;word-break:break-all}',
    '.rb{margin-top:10px;display:flex;gap:8px;flex-wrap:wrap}',
    '.rh{margin-top:9px;font-size:11.5px;color:#8b9bb0;line-height:1.6}',
    '.tip{margin-top:14px;font-size:11.5px;color:#77869a;line-height:1.65;border-top:1px solid rgba(255,255,255,.07);padding-top:11px}',
    '.err{margin-top:12px;display:none;font-size:12.5px;color:#ffb4a2;background:rgba(255,106,61,.10);border:1px solid rgba(255,106,61,.28);border-radius:10px;padding:10px 12px;line-height:1.6}',
    '.err.show{display:block}'
  ].join('\n');

  var PANEL_HTML = [
    '<div class="bk" data-close="1"></div>',
    '<div class="sheet" role="dialog" aria-modal="true" aria-label="作品转换">',
    '  <div class="hd">',
    '    <div>',
    '      <div class="ttl">作品转换</div>',
    '      <div class="sub">拖入 Kitten4 工程（.bcm4），直接生成一个能发布的网页 —— 角色、造型、积木全部原样保留。</div>',
    '    </div>',
    '    <button class="x" data-close="1" aria-label="关闭">×</button>',
    '  </div>',
    '  <label class="drop" id="drop">',
    '    <input type="file" id="file" accept=".bcm4,.bcm,.json,application/json">',
    '    <div class="di">↓</div>',
    '    <div class="dt">把 .bcm4 拖到这里</div>',
    '    <div class="ds">或者点击选择文件</div>',
    '  </label>',
    '  <div class="meta" id="meta">',
    '    <div class="mname" id="mname"></div>',
    '    <div class="mgrid">',
    '      <div class="mcell"><div class="mk">角色</div><div class="mv" id="mActors">—</div></div>',
    '      <div class="mcell"><div class="mk">场景</div><div class="mv" id="mScenes">—</div></div>',
    '      <div class="mcell"><div class="mk">造型/声音</div><div class="mv" id="mStyles">—</div></div>',
    '      <div class="mcell"><div class="mk">积木</div><div class="mv" id="mBlocks">—</div></div>',
    '    </div>',
    '  </div>',
    '  <div class="row">',
    '    <label class="ck"><input type="checkbox" id="optAuto" checked><span>打开网页后尝试自动播放（浏览器一般仍要求手动点一下播放键，这是官方播放器的限制）</span></label>',
    '  </div>',
    '  <div class="actions">',
    '    <button class="btn primary" id="go" disabled>开始转换</button>',
    '    <span class="pt" id="hint" style="margin:0"></span>',
    '  </div>',
    '  <div class="prog" id="prog"><div class="bar"><i id="bar"></i></div><div class="pt" id="ptext"></div></div>',
    '  <div class="err" id="err"></div>',
    '  <div class="result" id="result">',
    '    <div class="rt">已生成离线作品包</div>',
    '    <div class="rf" id="resName"></div>',
    '    <div class="rb">',
    '      <button class="btn" id="dl">下载 .zip</button>',
    '      <button class="btn" id="pv">打开预览</button>',
    '      <button class="btn ghost" id="pub">去发布</button>',
    '    </div>',
    '    <div class="rh">发布方法：打开左侧「发布作品」，把这个 .zip 直接拖进去。包内是 index.html + assets/，全部相对路径、不联网，能通过沙箱校验。</div>',
    '  </div>',
    '  <div class="tip">转换全部在本地完成，作品不会上传到任何服务器。播放器内核、脚本、样式、字体和图片已经全部下载进包里，改用相对路径引用；工程里的造型、声音本来就是内嵌数据（data URI），所以「角色一个不少、造型和代码全都正确」。</div>',
    '</div>'
  ].join('\n');

  function ensureUI() {
    if (ui) return ui;
    var host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483000;display:none;';
    (document.body || document.documentElement).appendChild(host);
    var root = host.attachShadow({ mode: 'open' });
    var st = document.createElement('style');
    st.textContent = PANEL_CSS;
    root.appendChild(st);
    var wrap = document.createElement('div');
    wrap.innerHTML = PANEL_HTML;
    while (wrap.firstChild) root.appendChild(wrap.firstChild);

    ui = {
      host: host,
      root: root,
      drop: root.getElementById('drop'),
      file: root.getElementById('file'),
      meta: root.getElementById('meta'),
      mname: root.getElementById('mname'),
      mActors: root.getElementById('mActors'),
      mScenes: root.getElementById('mScenes'),
      mStyles: root.getElementById('mStyles'),
      mBlocks: root.getElementById('mBlocks'),
      optAuto: root.getElementById('optAuto'),
      go: root.getElementById('go'),
      hint: root.getElementById('hint'),
      prog: root.getElementById('prog'),
      bar: root.getElementById('bar'),
      ptext: root.getElementById('ptext'),
      err: root.getElementById('err'),
      result: root.getElementById('result'),
      resName: root.getElementById('resName'),
      dl: root.getElementById('dl'),
      pv: root.getElementById('pv'),
      pub: root.getElementById('pub')
    };

    root.addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== root) {
        if (t.getAttribute && t.getAttribute('data-close')) { closePanel(); return; }
        t = t.parentNode;
      }
    });
    ui.file.addEventListener('change', function () {
      if (ui.file.files && ui.file.files[0]) takeFile(ui.file.files[0]);
    });
    ['dragenter', 'dragover'].forEach(function (k) {
      ui.drop.addEventListener(k, function (e) { e.preventDefault(); e.stopPropagation(); ui.drop.classList.add('on'); });
    });
    ['dragleave', 'dragend'].forEach(function (k) {
      ui.drop.addEventListener(k, function () { ui.drop.classList.remove('on'); });
    });
    ui.drop.addEventListener('drop', function (e) {
      e.preventDefault(); e.stopPropagation();
      ui.drop.classList.remove('on');
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) takeFile(f);
    });
    // 面板外拖拽不要触发浏览器打开文件
    ['dragover', 'drop'].forEach(function (k) {
      host.addEventListener(k, function (e) { e.preventDefault(); });
    });
    ui.go.addEventListener('click', function () { convert(); });
    ui.dl.addEventListener('click', downloadResult);
    ui.pv.addEventListener('click', function () {
      if (!state.previewUrl) return;
      var a = document.createElement('a');
      a.href = state.previewUrl;
      a.target = '_blank';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { try { a.remove(); } catch (e) {} }, 800);
    });
    ui.pub.addEventListener('click', function () { location.href = '/publish'; });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && ui && ui.host.style.display === 'block') closePanel();
    }, true);
    return ui;
  }

  function openPanel() {
    var u = ensureUI();
    u.host.style.display = 'block';
    setTimeout(function () { try { u.drop.focus(); } catch (e) {} }, 30);
  }
  function closePanel() {
    if (!ui) return;
    if (state.busy) return;   // 转换中不许关，避免生成到一半丢掉
    ui.host.style.display = 'none';
  }

  function setProgress(pct, text) {
    var u = ui; if (!u) return;
    u.prog.classList.add('show');
    u.bar.style.width = Math.max(2, Math.min(100, pct)) + '%';
    if (text) u.ptext.textContent = text;
  }
  function showErr(msg) {
    var u = ui; if (!u) return;
    u.err.textContent = String(msg || '出错了');
    u.err.classList.add('show');
  }
  function clearErr() {
    if (!ui) return;
    ui.err.classList.remove('show');
    ui.err.textContent = '';
  }

  /* ======================================================================
     三、读工程 / 归一化 / 统计
     ====================================================================== */
  function takeFile(file) {
    clearErr();
    ui.result.classList.remove('show');
    ui.prog.classList.remove('show');
    state.file = null; state.obj = null; state.stats = null;
    ui.go.disabled = true;
    ui.hint.textContent = '';

    var name = String(file.name || '');
    if (!/\.(bcm4|json|bcm)$/i.test(name)) {
      showErr('请选择 Kitten4 的工程文件（.bcm4）。');
      return;
    }
    var reader = new FileReader();
    reader.onerror = function () { showErr('读取文件失败，请重试。'); };
    reader.onload = function () {
      try {
        var u8 = new Uint8Array(reader.result);
        if (u8[0] === 0x50 && u8[1] === 0x4b) {
          throw new Error('这是 zip 压缩包格式。请在 Kitten4 编辑器里用「保存到本地」导出 .bcm4 后再拖进来。');
        }
        var text = new TextDecoder('utf-8').decode(u8).replace(/^\uFEFF/, '');
        var obj = JSON.parse(text);
        if (!obj || !obj.theatre || !obj.theatre.actors) {
          throw new Error('这不是 Kitten4 工程：缺少 theatre.actors。');
        }
        obj = normalizeK4(obj);
        var stats = statsOf(obj);
        state.file = file;
        state.obj = obj;
        state.stats = stats;

        var wname = obj.project_name || obj.projectName || name.replace(/\.[^.]+$/, '');
        ui.mname.textContent = wname + ' · ' + fmtSize(file.size) + ' · 编辑器 ' + (obj.application_version || '?');
        ui.mActors.textContent = stats.actors;
        ui.mScenes.textContent = stats.scenes;
        ui.mStyles.textContent = stats.styles;
        ui.mBlocks.textContent = stats.blocks;
        ui.meta.classList.add('show');
        ui.go.disabled = false;
        ui.go.textContent = '开始转换';
        if (!stats.blocks) ui.hint.textContent = '这个工程没有积木，转换出来会是静态画面。';
        // 先把内核预热起来（命中缓存时瞬间返回），用户点转换就不用等下载
        askKernel(false).catch(function () { /* 失败留给转换时报错 */ });
      } catch (e) {
        showErr((e && e.message) || '文件解析失败');
      }
    };
    reader.readAsArrayBuffer(file);
  }

  function normalizeK4(obj) {
    var th = obj && obj.theatre;
    if (!th || !th.scenes || !th.actors) return obj;
    var groups = th.groups || {};
    Object.keys(th.scenes).forEach(function (sid) {
      var sc = th.scenes[sid];
      if (!sc) return;
      if (Array.isArray(sc.actors) && sc.actors.length) return;
      var order = [];
      var seen = {};
      function walk(gid) {
        var g = groups[gid];
        if (!g) return;
        if (g.is_group) { (g.group_order || g.groups || []).forEach(walk); return; }
        (g.actors || []).forEach(function (a) { if (!seen[a]) { seen[a] = 1; order.push(a); } });
      }
      (sc.group_order || []).forEach(walk);
      order.reverse();
      Object.keys(th.actors).forEach(function (aid) {
        var a = th.actors[aid];
        if (a && a.scene === sid && !seen[aid]) order.push(aid);
      });
      sc.actors = order;
    });
    if (!th.current_scene) th.current_scene = (th.scenes_order && th.scenes_order[0]) || Object.keys(th.scenes)[0] || '';
    if (!th.current_entity) th.current_entity = Object.keys(th.actors)[0] || '';
    if (!th.style_collections) th.style_collections = {};
    return obj;
  }

  function statsOf(obj) {
    var th = obj.theatre || {};
    var actors = th.actors || {}, scenes = th.scenes || {}, styles = th.styles || {};
    var blocks = 0, st = 0;
    Object.keys(actors).forEach(function (k) {
      var a = actors[k] || {};
      st += Array.isArray(a.styles) ? a.styles.length : 0;
      var bdj = a.block_data_json;
      if (bdj && bdj.blocks) blocks += Object.keys(bdj.blocks).length;
    });
    Object.keys(scenes).forEach(function (k) {
      var s = scenes[k] || {};
      st += Array.isArray(s.styles) ? s.styles.length : 0;
      var bdj = s.block_data_json;
      if (bdj && bdj.blocks) blocks += Object.keys(bdj.blocks).length;
    });
    return {
      actors: Object.keys(actors).length,
      scenes: Object.keys(scenes).length,
      styles: st,
      styleLib: Object.keys(styles).length,
      blocks: blocks
    };
  }

  /* ======================================================================
     四、生成独立网页
     ====================================================================== */

  var PAGE_CSS = [
    'html,body{height:100%;margin:0;background:#000;overflow:hidden}',
    '#root{height:100%}',
    '#k4p-boot{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;',
    'background:#0a0c10;color:#7f8ea3;font:13px/1.6 system-ui,"Microsoft YaHei",sans-serif;',
    'transition:opacity .35s ease;z-index:9999;letter-spacing:.03em;padding:24px;text-align:center}',
    '#k4p-boot.hide{opacity:0;pointer-events:none}',
    '#k4p-boot.err{color:#ff9f6b}',
    '.k4p-spin{width:22px;height:22px;margin-right:12px;border-radius:50%;',
    'border:2px solid rgba(255,255,255,.12);border-top-color:#ff8a4c;animation:k4p-rot .9s linear infinite;flex:0 0 auto}',
    '#k4p-boot.err .k4p-spin{display:none}',
    '@keyframes k4p-rot{to{transform:rotate(360deg)}}',
    '.CUI-player-cover-user-info-bar{display:none!important}',
    '.CUI-player-menu-menu{display:none!important}'
  ].join('');

  /* 生成页里的“壳”：作品装载 + 编译 + 内核装载 */
  function pageShellScript() {
    return [
      '(function(){',
      '  "use strict";',
      '  var K = window.__K4P__ = window.__K4P__ || { errors: [], logs: [], net: [] };',
      '  K.errors = K.errors || []; K.logs = K.logs || []; K.net = K.net || [];',
      '  var bootEl = document.getElementById("k4p-boot");',
      '  window.__k4pSetBoot = function (t, isErr) {',
      '    if (!bootEl) return;',
      '    if (isErr) bootEl.classList.add("err");',
      '    var sp = bootEl.querySelector("span") || bootEl;',
      '    if (t) sp.textContent = t;',
      '  };',
      '  window.__k4pHideBoot = function () {',
      '    if (!bootEl) return;',
      '    bootEl.classList.add("hide");',
      '    setTimeout(function () { try { bootEl.remove(); } catch (e) {} }, 420);',
      '  };',
      '  window.__k4pB64 = function (t) {',
      '    var bin = atob(String(t).replace(/\\s+/g, ""));',
      '    var u = new Uint8Array(bin.length);',
      '    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);',
      '    return new TextDecoder("utf-8").decode(u);',
      '  };',
      '  window.addEventListener("error", function (e) {',
      '    try {',
      '      if (e && e.target && e.target !== window && e.target.nodeType) return;',
      '      K.errors.push(String((e && e.message) || e));',
      '      if (K.errors.length > 60) K.errors.shift();',
      '    } catch (_) {}',
      '  }, true);',
      /* ---- 作品数据 ---- */
      '  var workText = "";',
      '  var wnode = document.querySelector("script[data-k4p-work]");',
      '  if (wnode) {',
      '    workText = wnode.textContent || "";',
      '    if (wnode.getAttribute("data-b64") === "1") workText = window.__k4pB64(workText);',
      '  }',
      '  function normalizeK4(obj) {',
      '    var th = obj && obj.theatre;',
      '    if (!th || !th.scenes || !th.actors) return obj;',
      '    var groups = th.groups || {};',
      '    Object.keys(th.scenes).forEach(function (sid) {',
      '      var sc = th.scenes[sid];',
      '      if (!sc) return;',
      '      if (Array.isArray(sc.actors) && sc.actors.length) return;',
      '      var order = [], seen = {};',
      '      function walk(gid) {',
      '        var g = groups[gid];',
      '        if (!g) return;',
      '        if (g.is_group) { (g.group_order || g.groups || []).forEach(walk); return; }',
      '        (g.actors || []).forEach(function (a) { if (!seen[a]) { seen[a] = 1; order.push(a); } });',
      '      }',
      '      (sc.group_order || []).forEach(walk);',
      '      order.reverse();',
      '      Object.keys(th.actors).forEach(function (aid) {',
      '        var a = th.actors[aid];',
      '        if (a && a.scene === sid && !seen[aid]) order.push(aid);',
      '      });',
      '      sc.actors = order;',
      '    });',
      '    if (!th.current_scene) th.current_scene = (th.scenes_order && th.scenes_order[0]) || Object.keys(th.scenes)[0] || "";',
      '    if (!th.current_entity) th.current_entity = Object.keys(th.actors)[0] || "";',
      '    if (!th.style_collections) th.style_collections = {};',
      '    return obj;',
      '  }',
      '  function waitCompiler(ms) {',
      '    return new Promise(function (resolve) {',
      '      var t0 = Date.now();',
      '      var timer = setInterval(function () {',
      '        var ok = !!(window.__k4c && window.__k4b && window.__k4b.JSONEntityCompiler);',
      '        if (ok || Date.now() - t0 > (ms || 60000)) { clearInterval(timer); resolve(ok); }',
      '      }, 60);',
      '    });',
      '  }',
      '  var workPromise = null;',
      '  window.__k4pWorkText = function () {',
      '    if (workPromise) return workPromise;',
      '    workPromise = Promise.resolve().then(function () {',
      '      if (!workText) throw new Error("作品数据缺失");',
      '      var obj;',
      '      try { obj = JSON.parse(workText); } catch (e) { throw new Error("作品数据不是合法 JSON"); }',
      '      obj = normalizeK4(obj);',
      '      var th0 = obj.theatre || {};',
      '      K.work = {',
      '        scenes: Object.keys(th0.scenes || {}).length,',
      '        actors: Object.keys(th0.actors || {}).length,',
      '        compiled: Array.isArray(obj.compile_result) ? obj.compile_result.length : 0',
      '      };',
      '      if (Array.isArray(obj.compile_result) && obj.compile_result.length) return JSON.stringify(obj);',
      '      return waitCompiler(90000).then(function (ok) {',
      '        var cr = null;',
      '        if (ok && typeof window.__k4pCompileProject === "function") {',
      '          try { cr = window.__k4pCompileProject(obj); } catch (e) { cr = null; }',
      '        }',
      '        if (cr && cr.length) {',
      '          obj.compile_result = cr;',
      '          K.work.compiled = cr.length;',
      '          var th = obj.theatre || {};',
      '          Object.keys(th.scenes || {}).forEach(function (k) { delete th.scenes[k].block_data_json; });',
      '          Object.keys(th.actors || {}).forEach(function (k) { delete th.actors[k].block_data_json; });',
      '        }',
      '        return JSON.stringify(obj);',
      '      });',
      '    });',
      '    workPromise.catch(function () { workPromise = null; });',
      '    return workPromise;',
      '  };',
      '  setTimeout(function () { window.__k4pWorkText().catch(function () {}); }, 0);',
      '})();'
    ].join('\n');
  }

  function pageKernelScriptInline() {
    return [
      '(function(){',
      '  "use strict";',
      '  var K = window.__K4P__ = window.__K4P__ || { errors: [] };',
      '  K.errors = K.errors || [];',
      '  var files = {};',
      '  var nodes = document.querySelectorAll("script[data-k4file]");',
      '  for (var i = 0; i < nodes.length; i++) {',
      '    var nm = nodes[i].getAttribute("data-k4file");',
      '    var tx = nodes[i].textContent || "";',
      '    if (nodes[i].getAttribute("data-b64") === "1") tx = window.__k4pB64(tx);',
      '    files[nm] = tx;',
      '  }',
      '  try { K.kernel = { files: Object.keys(files).length }; } catch (e) {}',
      '  function injectStyle(name, text) {',
      '    var st = document.createElement("style");',
      '    st.setAttribute("data-k4p-file", name);',
      '    st.textContent = text;',
      '    (document.head || document.documentElement).appendChild(st);',
      '  }',
      '  var MAIN_RE = /^(player_v2\\.|runtime\\.|vendors\\.)/i;',
      '  var ID_EXPR = "location.pathname.substr(location.pathname.lastIndexOf(\\"/\\")+1)";',
      '  var ID_PATCH = "(window.__K4P_WORK_ID||\\"\\")";',
      '  function patchWorkId(name, code) {',
      '    if (!/^player_v2\\./i.test(name) || typeof code !== "string") return code;',
      '    if (code.indexOf(ID_EXPR) < 0) return code;',
      '    return code.split(ID_EXPR).join(ID_PATCH);',
      '  }',
      '  function runAll() {',
      '    Object.keys(files).forEach(function (n) {',
      '      if (/\\.css$/i.test(n)) injectStyle(n, files[n]);',
      '    });',
      '    var main = Object.keys(files).filter(function (n) { return MAIN_RE.test(n) && /\\.js$/i.test(n); });',
      '    main.sort(function (a, b) {',
      '      var rank = function (n) { return /^player_v2\\./i.test(n) ? 0 : (/^runtime\\./i.test(n) ? 1 : 2); };',
      '      return rank(a) - rank(b);',
      '    });',
      '    var done = [];',
      '    for (var m = 0; m < main.length; m++) {',
      '      try { (0, eval)(patchWorkId(main[m], files[main[m]])); done.push(main[m].split(".")[0] + ":ok"); }',
      '      catch (e) {',
      '        done.push(main[m].split(".")[0] + ":FAIL");',
      '        try { K.errors.push("eval " + main[m] + " -> " + ((e && e.message) || e)); } catch (_) {}',
      '      }',
      '    }',
      '    try { K.kernel.mains = done; } catch (e) {}',
      '    var chunks = Object.keys(files).filter(function (n) { return /^\\d+\\.[0-9a-f]+\\.js$/i.test(n); });',
      '    chunks.sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); });',
      '    var okChunk = 0;',
      '    for (var c = 0; c < chunks.length; c++) {',
      '      try { (0, eval)(files[chunks[c]]); okChunk++; }',
      '      catch (e) { try { K.errors.push("chunk " + chunks[c] + " -> " + ((e && e.message) || e)); } catch (_) {} }',
      '    }',
      '    try { K.kernel.chunks = okChunk + "/" + chunks.length; } catch (e) {}',
      '    try {',
      '      if (document.readyState !== "loading") {',
      '        document.dispatchEvent(new Event("DOMContentLoaded"));',
      '        window.dispatchEvent(new Event("load"));',
      '      }',
      '    } catch (e) {}',
      '    window.__k4pKernelReady = true;',
      '  }',
      /* 没有内嵌内核时：从官方 CDN 拉（CDN 带 CORS，可以直接取文本再 eval，patch 同样生效） */
      '  function loadCdn() {',
      '    var cdn = window.__K4P_CDN || "";',
      '    var names = window.__K4P_CDN_FILES || [];',
      '    if (!cdn || !names.length) {',
      '      window.__k4pSetBoot("内核缺失：这个网页需要用插件重新生成一次。", true);',
      '      return;',
      '    }',
      '    var left = names.length, fail = 0;',
      '    window.__k4pSetBoot("正在从官方 CDN 加载播放器内核…");',
      '    names.forEach(function (n) {',
      '      fetch(cdn + n, { cache: "force-cache" }).then(function (r) {',
      '        if (!r.ok) throw new Error(r.status);',
      '        return r.text();',
      '      }).then(function (t) {',
      '        files[n] = t;',
      '      }).catch(function () { fail++; }).then(function () {',
      '        left--;',
      '        if (left === 0) {',
      '          if (!Object.keys(files).length) {',
      '            window.__k4pSetBoot("播放器内核加载失败（需要联网访问 kn-cdn.codemao.cn）。", true);',
      '            return;',
      '          }',
      '          try { K.kernel = { files: Object.keys(files).length, cdnFail: fail }; } catch (e) {}',
      '          runAll();',
      '        }',
      '      });',
      '    });',
      '  }',
      '  if (Object.keys(files).length) runAll(); else loadCdn();',
      /* 渲染检测 + 自动开始：以「封面消失」作为真正开始播放的标志 */
      '  var t0 = Date.now();',
      '  var auto = window.__K4P_AUTO_START !== false;',
      '  var playing = false;',
      '  function coverEl() { return document.querySelector(".CUI-player-cover"); }',
      '  if (auto) {',
      '    var at = setInterval(function () {',
      '      if (playing || Date.now() - t0 > 25000) { clearInterval(at); return; }',
      '      var cv = coverEl();',
      '      if (!cv) { clearInterval(at); return; }',
      '      var btn = cv.querySelector(".CUI-player-cover-play-btn") || document.querySelector(".CUI-player-cover-play-btn");',
      '      try { (btn || cv).click(); } catch (e) {}',
      '    }, 400);',
      '  }',
      '  var timer = setInterval(function () {',
      '    var root = document.getElementById("root");',
      '    var cv = coverEl();',
      '    if (root && root.querySelector("canvas") && !cv) {',
      '      playing = true;',
      '      clearInterval(timer);',
      '      window.__k4pKernelReady = true;',
      '      try { if (window.__K4P_WORK_NAME) document.title = window.__K4P_WORK_NAME; } catch (e) {}',
      '      window.__k4pHideBoot();',
      '      return;',
      '    }',
      '    if (Date.now() - t0 > 40000) {',
      '      clearInterval(timer);',
      '      window.__k4pHideBoot();',
      '    }',
      '  }, 200);',
      '})();'
    ].join('\n');
  }

  /* 走 <script src="assets/..."> 的版本：内核由浏览器按文档顺序加载，
     这里只负责「启动提示 / 封面自动点击 / 真正开播后收遮罩」 */
  function pageKernelScriptExt() {
    return [
      '(function(){',
      '  "use strict";',
      '  var K = window.__K4P__ = window.__K4P__ || { errors: [] };',
      '  K.errors = K.errors || [];',
      '  var miss = window.__K4P_LOADERR || [];',
      '  if (miss.length) window.__k4pSetBoot("播放器内核文件缺失：" + miss.join("、") + "，请重新用插件生成一次。", true);',
      '  else window.__k4pSetBoot("正在启动播放器…");',
      '  var t0 = Date.now();',
      '  var auto = window.__K4P_AUTO_START !== false;',
      '  var playing = false;',
      '  function coverEl() { return document.querySelector(".CUI-player-cover"); }',
      '  if (auto) {',
      '    var at = setInterval(function () {',
      '      if (playing || Date.now() - t0 > 30000) { clearInterval(at); return; }',
      '      var cv = coverEl();',
      '      if (!cv) { clearInterval(at); return; }',
      '      var btn = cv.querySelector(".CUI-player-cover-play-btn") || document.querySelector(".CUI-player-cover-play-btn");',
      '      try { (btn || cv).click(); } catch (e) {}',
      '    }, 400);',
      '  }',
      '  var timer = setInterval(function () {',
      '    var root = document.getElementById("root");',
      '    var cv = coverEl();',
      '    if (root && root.querySelector("canvas") && !cv) {',
      '      playing = true;',
      '      clearInterval(timer);',
      '      try { if (window.__K4P_WORK_NAME) document.title = window.__K4P_WORK_NAME; } catch (e) {}',
      '      window.__k4pHideBoot();',
      '      return;',
      '    }',
      '    if (Date.now() - t0 > 45000) {',
      '      clearInterval(timer);',
      '      window.__k4pHideBoot();',
      '    }',
      '  }, 200);',
      '})();'
    ].join('\n');
  }

  /* 把任意代码块安全放进 <script>：含 </script 或 <!-- 就改走 base64 */
  function scriptBlock(attrs, text) {
    var t = String(text == null ? '' : text);
    if (/<\/script|<!--|<script/i.test(t)) {
      return '<script ' + attrs + ' data-b64="1">' + b64utf8(t) + '</script>';
    }
    return '<script ' + attrs + '>' + t + '</script>';
  }

  /* 站内基址：不用真实域名，只用当前站点的 origin */
  var SELF_BASE_JS = '(location.origin && location.origin !== "null" ? location.origin : "") + "/_k4p/"';

  function kernelOrder(names) {
    var main = [], chunks = [], css = [];
    names.forEach(function (n) {
      if (/\.css$/i.test(n)) css.push(n);
      else if (/^(player_v2|runtime|vendors)\./i.test(n)) main.push(n);
      else chunks.push(n);
    });
    function rank(n) { return /^player_v2\./i.test(n) ? 0 : (/^runtime\./i.test(n) ? 1 : 2); }
    main.sort(function (a, b) { return rank(a) - rank(b); });
    chunks.sort(function (a, b) { return (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0); });
    return { main: main, chunks: chunks, css: css, all: main.concat(chunks) };
  }

  function headParts(name, version) {
    var parts = [];
    parts.push('<!DOCTYPE html>');
    parts.push('<html lang="zh-CN">');
    parts.push('<head>');
    parts.push('<meta charset="utf-8">');
    parts.push('<meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no">');
    parts.push('<meta name="full-screen" content="true">');
    parts.push('<meta name="generator" content="pickcat PRO ' + escapeHtml(version || '') + ' · Kitten4 作品转换">');
    parts.push('<title>' + escapeHtml(name) + '</title>');
    parts.push('<style>' + PAGE_CSS + '</style>');
    return parts;
  }

  function globalsScript(name, token, autoStart) {
    return '<script>(function(){' +
      'window.__K4P_WORK_ID="' + token + '";' +
      'window.__K4P_TOKEN="' + token + '";' +
      'window.__K4P_WORK_NAME=' + JSON.stringify(name) + ';' +
      'window.__K4P_SELF_BASE=' + SELF_BASE_JS + ';' +
      'window.__K4P_AUTO_START=' + (autoStart ? 'true' : 'false') + ';' +
      '})();</script>';
  }

  function workBlock(obj) {
    var wtext = localizeText(JSON.stringify(obj));
    if (/<\/script|<!--|<script/i.test(wtext)) {
      return '<script type="application/json" data-k4p-work="1" data-b64="1">' + b64utf8(wtext) + '</script>';
    }
    return '<script type="application/json" data-k4p-work="1">' + wtext + '</script>';
  }

  /* 单文件版：内核全部内联，双击就能看 —— 用于「打开预览」 */
  function buildHtml(opts) {
    var obj = opts.obj;
    var name = String(obj.project_name || obj.projectName || 'Kitten4 作品');
    var token = opts.token;
    var files = opts.kernelFiles || {};
    var ord = kernelOrder(Object.keys(files));

    var parts = headParts(name, opts.version);
    parts.push('</head>');
    parts.push('<body>');
    parts.push('<div id="root"></div>');
    parts.push('<div id="k4p-boot"><div class="k4p-spin"></div><span>正在载入作品…</span></div>');

    parts.push(globalsScript(name, token, opts.autoStart));
    parts.push(scriptBlock('type="text/javascript"', opts.shim));
    parts.push(scriptBlock('type="text/javascript"', opts.compileCore));
    parts.push(scriptBlock('type="text/javascript"', opts.resilience));
    parts.push(scriptBlock('type="text/javascript"', opts.cloud));
    parts.push(workBlock(obj));
    parts.push(scriptBlock('type="text/javascript"', pageShellScript()));

    ord.css.forEach(function (n) {
      parts.push(scriptBlock('type="text/plain" data-k4file="' + escapeHtml(n) + '"', files[n]));
    });
    ord.all.forEach(function (n) {
      parts.push(scriptBlock('type="text/plain" data-k4file="' + escapeHtml(n) + '"', files[n]));
    });
    parts.push(scriptBlock('type="text/javascript"', pageKernelScriptInline()));

    parts.push('</body>');
    parts.push('</html>');
    return parts.join('\n');
  }

  /* 离线包版：index.html + assets/**，全部相对路径，沙箱不联网也能跑 */
  function buildPackage(opts) {
    var obj = opts.obj;
    var name = String(obj.project_name || obj.projectName || 'Kitten4 作品');
    var token = opts.token;
    var files = opts.kernelFiles || {};
    var names = Object.keys(files);
    var ord = kernelOrder(names);
    var enc = new TextEncoder();

    var parts = headParts(name, opts.version);
    // 内核样式内联进 <style>：这样 CSS 里的 url() 以文档为基准，
    // 和 JS 里的资源路径统一，不会出现「相对于 css 文件」的双重前缀
    ord.css.forEach(function (n) {
      parts.push('<style data-k4file="' + escapeHtml(n) + '">' + files[n] + '</style>');
    });
    parts.push('</head>');
    parts.push('<body>');
    parts.push('<div id="root"></div>');
    parts.push('<div id="k4p-boot"><div class="k4p-spin"></div><span>正在载入作品…</span></div>');
    parts.push(globalsScript(name, token, opts.autoStart));
    parts.push('<script src="assets/shim.js"></script>');
    parts.push('<script src="assets/compile-core.js"></script>');
    parts.push('<script src="assets/resilience.js"></script>');
    parts.push('<script src="assets/cloud.js"></script>');
    parts.push(workBlock(obj));
    parts.push(scriptBlock('type="text/javascript"', pageShellScript()));
    ord.all.forEach(function (n) {
      parts.push('<script src="assets/kn/build/' + n +
        '" onerror="(window.__K4P_LOADERR=window.__K4P_LOADERR||[]).push(this.src)"></script>');
    });
    parts.push(scriptBlock('type="text/javascript"', pageKernelScriptExt()));
    parts.push('</body>');
    parts.push('</html>');

    var entries = [];
    entries.push({ name: 'index.html', data: enc.encode(parts.join('\n')) });
    entries.push({ name: 'assets/shim.js', data: enc.encode(opts.shim) });
    entries.push({ name: 'assets/compile-core.js', data: enc.encode(opts.compileCore) });
    entries.push({ name: 'assets/resilience.js', data: enc.encode(opts.resilience) });
    entries.push({ name: 'assets/cloud.js', data: enc.encode(opts.cloud) });
    names.forEach(function (n) { entries.push({ name: 'assets/kn/build/' + n, data: enc.encode(files[n]) }); });
    (opts.resFiles || []).forEach(function (f) { entries.push({ name: f.name, data: f.data }); });
    return entries;
  }

  /* ======================================================================
     五、转换主流程
     ====================================================================== */
  function convert() {
    if (state.busy) return;
    if (!state.obj) { showErr('请先选择一个 .bcm4 工程文件。'); return; }
    clearErr();
    ui.result.classList.remove('show');
    state.busy = true;
    ui.go.disabled = true;
    ui.go.textContent = '转换中…';
    ui.hint.textContent = '';

    var autoStart = !!ui.optAuto.checked;
    var token = rand8();

    setProgress(5, '正在读取扩展内的播放器外壳…');
    var shimP = fetchExt('k4p/shim.js');
    var coreP = fetchExt('k4p/compile-core.js');
    var resP = fetchExt('k4p/resilience.js');
    var cloudP = fetchExt('k4p/cloud.js');

    setProgress(10, '正在获取播放器内核（首次会下载约 5MB，只需一次）…');
    var kernelP = askKernel(false).then(function (k) {
      setProgress(44, '内核已就绪（' + Object.keys(k.files).length + ' 个文件）');
      return k.files;
    });

    Promise.all([shimP, coreP, resP, cloudP, kernelP]).then(function (arr) {
      // 外壳与内核里的外部域名统一换成相对路径
      var shim = localizeText(arr[0]);
      var compileCore = localizeText(arr[1]);
      var resilience = localizeText(arr[2]);
      var cloud = localizeText(arr[3]);
      var raw = arr[4];

      var kernelFiles = {};
      Object.keys(raw).forEach(function (n) {
        var t = localizeText(raw[n]);
        if (/^player_v2\./i.test(n)) {
          t = t.split('location.pathname.substr(location.pathname.lastIndexOf("/")+1)')
            .join('(window.__K4P_WORK_ID||"")');
        }
        kernelFiles[n] = t;
      });

      setProgress(50, '正在把脚本、样式、字体和图片一起打包…');
      var resPaths = collectResPaths(Object.keys(kernelFiles).map(function (k) { return kernelFiles[k]; }));
      return downloadRes(resPaths, function (d, t) {
        setProgress(50 + Math.round(d / t * 34), '正在下载离线资源 ' + d + '/' + t);
      }).then(function (resMap) {
        var resFiles = Object.keys(resMap).map(function (n) { return { name: n, data: resMap[n] }; });
        return {
          shim: shim, compileCore: compileCore, resilience: resilience, cloud: cloud,
          kernelFiles: kernelFiles, resFiles: resFiles
        };
      });
    }).then(function (b) {
      setProgress(88, '正在打包 .zip…');
      var entries = buildPackage({
        obj: state.obj, token: token, autoStart: autoStart, version: VERSION,
        shim: b.shim, compileCore: b.compileCore, resilience: b.resilience,
        cloud: b.cloud, kernelFiles: b.kernelFiles, resFiles: b.resFiles
      });
      return makeZip(entries).then(function (blob) {
        setProgress(96, '正在生成预览页面…');
        var html = buildHtml({
          obj: state.obj, token: token, autoStart: autoStart, version: VERSION,
          shim: b.shim, compileCore: b.compileCore, resilience: b.resilience,
          cloud: b.cloud, kernelFiles: b.kernelFiles
        });
        if (state.blobUrl) { try { URL.revokeObjectURL(state.blobUrl); } catch (e) {} }
        if (state.previewUrl) { try { URL.revokeObjectURL(state.previewUrl); } catch (e) {} }
        state.blobUrl = URL.createObjectURL(blob);
        state.previewUrl = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
        state.bytes = blob.size;
        var wname = state.obj.project_name || state.obj.projectName || 'kitten4-work';
        state.fileName = safeFileName(wname) + '.zip';

        ui.resName.textContent = state.fileName + ' · ' + fmtSize(blob.size) +
          ' · index.html + assets/ 共 ' + entries.length + ' 个文件，全部相对路径、不联网';
        ui.result.classList.add('show');
        setProgress(100, '完成');
        ui.go.textContent = '重新转换';
        ui.hint.textContent = '';
        state.busy = false;
        ui.go.disabled = false;
        downloadResult();
      });
    }).catch(function (e) {
      state.busy = false;
      ui.go.disabled = false;
      ui.go.textContent = '重试转换';
      ui.prog.classList.remove('show');
      showErr('转换失败：' + ((e && e.message) || e));
    });
  }

  function downloadResult() {
    if (!state.blobUrl || !state.fileName) return;
    try {
      var a = document.createElement('a');
      a.href = state.blobUrl;
      a.download = state.fileName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { try { a.remove(); } catch (e) {} }, 1200);
    } catch (e) {
      showErr('下载失败，请点「打开预览」后自行保存。');
    }
  }

  /* 站点内跳转（/works ↔ /publish）后侧栏重建，入口会由 MutationObserver 补回 */
  window.addEventListener('load', function () { mountNav(); });
})();
