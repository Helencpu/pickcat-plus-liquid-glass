/* 迷你服务层：把 kitten-runner 里的本地 Node 服务替换掉。
   播放器只认「/new/<token> 返回作品 JSON」这一条路，这里在页面内伪造响应，
   其余请求统一走真实网络或最小桩。必须最先加载。 */
(function () {
  'use strict';
  if (window.__k4pShim) return;
  window.__k4pShim = true;

  // 只认路径里最后一个 /new/<token>，不锚定开头（独立网页可能在子目录里）
  var WORK_RE = /\/new\/(?![^?#]*\.json)[^?#]*$/;

  /* 沙盒页是 opaque origin，localStorage / sessionStorage 会直接抛 SecurityError，
     播放器只要碰一下就整个起不来，这里先垫一个内存版。 */
  function makeMemStore() {
    var data = {};
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function (k, v) { data[k] = String(v); },
      removeItem: function (k) { delete data[k]; },
      clear: function () { data = {}; },
      key: function (i) { return Object.keys(data)[i] || null; },
      get length() { return Object.keys(data).length; }
    };
  }
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    var store = makeMemStore();   // 必须是同一个实例，否则每次读都是空对象
    try {
      void window[name].length;
    } catch (e) {
      try {
        Object.defineProperty(window, name, { configurable: true, get: function () { return store; } });
      } catch (e2) { /* ignore */ }
    }
  });

  /* 沙盒页读 document.cookie 会抛 SecurityError，而 axios（播放器用它拉配置）
     在发请求前一定会读一次 XSRF cookie，抛出去就被 catch 成「Error fetching config」。
     这里把 cookie 变成一个恒返回空串的普通属性，把这个坑填掉。 */
  try {
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: function () { return ''; },
      set: function (v) { /* 沙盒页不需要真 cookie */ }
    });
  } catch (e) { /* ignore */ }
  try {
    var _cookieDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    if (_cookieDesc && _cookieDesc.get) {
      Object.defineProperty(Document.prototype, 'cookie', {
        configurable: true,
        get: function () { return ''; },
        set: function (v) { /* ignore */ }
      });
    }
  } catch (e) { /* ignore */ }
  (function () {
    var safe = false;
    try { void document.cookie; safe = true; } catch (e) { safe = false; }
    try {
      var p = window.__K4P__ || (window.__K4P__ = { errors: [] });
      p.net = p.net || [];
      p.net.push('COOKIE ' + (safe ? 'shim-ok' : 'shim-FAIL(仍会抛)'));
    } catch (e) { /* ignore */ }
  })();

  /* 作品号必须在内核 eval 之前就位：播放器从 __K4P_WORK_ID 取号 */
  (function () {
    try {
      var q = new URLSearchParams(location.search);
      var id = String(q.get('id') || window.__K4P_WORK_ID || '');
      window.__K4P_WORK_ID = id;
      if (!window.__K4P_TOKEN) {
        var digits = id.replace(/\D/g, '') || '0';
        window.__K4P_TOKEN = ('0000000' + digits).slice(-8);
      }
    } catch (e) { /* ignore */ }
  })();

  function absUrl(u) {
    try { return new URL(String(u), location.href).href; } catch (e) { return String(u || ''); }
  }
  // chrome-extension://<id>/xxx -> /xxx
  // 独立发布的网页可能落在子目录（/works/<id>/），这里把作品目录前缀剥掉
  function pathOf(u) {
    var s = absUrl(u);
    try {
      var uo = new URL(s);
      var p = uo.pathname;
      var mm = /\/(?:new|api|api-creation|kitten|web|k4p|socketcv|socket)\//.exec(p);
      if (mm && mm.index > 0) p = p.slice(mm.index);
      return p + (uo.search || '');
    } catch (e) { return ''; }
  }

  function jsonRes(obj, status) {
    return { status: status || 200, text: JSON.stringify(obj) };
  }

  // 诊断用：把经过这里的请求记下来
  function note(entry) {
    try {
      var p = window.__K4P__ || (window.__K4P__ = { errors: [] });
      p.net = p.net || [];
      p.net.push(String(entry).slice(0, 170));
      if (p.net.length > 200) p.net.shift();
    } catch (e) { /* ignore */ }
  }

  // 播放器配置：沙盒页是 opaque origin，读不了扩展内的静态文件，这里直接内联
  var CLIENT_CONFIG = {
    home: 'https://www.codemao.cn',
    platform: 'player_standard',
    codemao_data: { url: 'https://collection.codemao.cn/report', route: { kitten: 'kitten', sysinfo: 'sysinfo' } },
    enable_test_mode: false,
    google_analytics: { id: '' },
    mobile_server: { host: 'https://mobile.codemao.cn', port: '443' },
    contest: { pid: 'jYEM5wqd', host: 'https://api-contest.codemao.cn' },
    community: 'https://shequ.codemao.cn',
    competition: 'https://contest.codemao.cn',
    iframe_parent_urls: {
      community_work: 'https://shequ.codemao.cn/work',
      community_forum: 'https://shequ.codemao.cn/community',
      community_work_mobile: 'https://shequ.codemao.cn/mobile/work'
    },
    domain: 'codemao.cn',
    debug: false,
    fps: 60,
    codemao_introduction: 'https://mp.weixin.qq.com/s/rxqJv00cDYPcrhsFLal9YQ',
    tts_api: { baidu_tts: 'http://tsn.baidu.com/' },
    third_sign_up_id: { wechat_app_id: 'wxeda82dc272f7fe92', qq_app_id: '101253342' },
    cdn_path: 'https://static.codemao.cn/',
    kn_path: 'https://kn-cdn.codemao.cn/',
    resources: {
      default_preview: 'https://obxuuymk6.qnssl.com/default_preview.png',
      default_resource: {
        en: 'https://static.codemao.cn/kitten/player/bcm/CosmoRun.bcm',
        tw: 'https://static.codemao.cn/kitten/player/bcm/宇宙漫步.bcm',
        zh: 'https://static.codemao.cn/kitten/player/bcm/宇宙漫步.bcm'
      },
      default_scenes_url: 'https://static.codemao.cn/program%2Fide%2F%E7%99%BD%E8%89%B2%E8%83%8C%E6%99%AF.png'
    },
    app_login: 'appinterface://cn.codemao.scheme/login',
    cloud_storage_api: 'https://socketcv.codemao.cn',
    wss_cloud_storage_api: 'wss://socketcv.codemao.cn:9096',
    api: { env: 'prod', host: 'https://api.codemao.cn', port: '443', pid: 'OqMVXvXp' },
    creation_api: 'https://api-creation.codemao.cn',
    open_service_api: 'https://open-service.codemao.cn',
    type: 1,
    third_party_login_prefix: 'https://www.codemao.cn'
  };

  function selfBase() {
    // 沙盒页的 location.origin 是 "null"，只能从 href 里截出 chrome-extension://<id>
    // 独立网页里由生成页直接给一个站内基址，避免把真实域名写进产物
    try {
      if (window.__K4P_SELF_BASE) return String(window.__K4P_SELF_BASE).replace(/\/+$/, '');
      var h = String(location.href).split('?')[0].split('#')[0];
      return h.replace(/\/[^/]*$/, '');
    } catch (e) { return ''; }
  }

  function workInfo(id) {
    var now = Math.floor(Date.now() / 1000);
    return {
      id: Number(id) || id,
      name: window.__K4P_WORK_NAME || '作品',
      preview: window.__K4P_WORK_PREVIEW || '',
      author_nickname: '',
      author_id: 0,
      work_name: window.__K4P_WORK_NAME || '作品',
      source_urls: [selfBase() + '/new/' + (window.__K4P_TOKEN || id)],
      is_bcmc: true,
      ide_type: 'KITTEN',
      version: '4.11.20',
      updated_time: now,
      extra_info: { author_nickname: '', author_id: 0, preview: window.__K4P_WORK_PREVIEW || '' }
    };
  }

  /* 返回 null 表示放行给真实网络；返回对象或 Promise 表示伪造 */
  function route(url) {
    var raw = String(url || '');
    var p = pathOf(raw);

    if (/^\/new\/client_config\.json(?:[?#]|$)/.test(p) || /^\/client_config\.json(?:[?#]|$)/.test(p)) {
      return jsonRes(CLIENT_CONFIG);
    }
    if (WORK_RE.test(raw) || WORK_RE.test(p)) {
      if (!window.__k4pWorkText) return jsonRes({ status: 404, error: 'no project loaded' }, 404);
      return window.__k4pWorkText().then(function (text) {
        return { status: 200, text: text };
      }).catch(function (e) {
        return jsonRes({ status: 500, error: String((e && e.message) || e) }, 500);
      });
    }
    if (/\/kitten\/r2\/work\/player\/load\/[^/?#]+/.test(p) || /\/kitten\/work\/player\/load\/[^/?#]+/.test(p)) {
      var wid = p.split('/').filter(Boolean).pop().split('?')[0];
      return jsonRes(workInfo(wid));
    }
    if (/^\/api\/work\/info\/[^/?#]+/.test(p)) {
      // 这条走的是 api.codemao.cn 的正式接口，返回结构必须是 {code:200,data:{workDetail:{...}}}，
      // 直接把扁平的作品信息丢回去会被判成失败，紧接着播放器就跳去默认作品。
      return jsonRes({
        code: 200,
        msg: 'ok',
        data: {
          workDetail: {
            userInfo: { id: 0, avatar: '', nickname: '' },
            isPraise: false,
            workInfo: {
              id: Number(p.split('/').pop().split('?')[0]) || 0,
              workName: window.__K4P_WORK_NAME || '作品',
              preview: window.__K4P_WORK_PREVIEW || '',
              description: ''
            }
          }
        }
      });
    }
    if (/^\/web\/users\/details/.test(p)) {
      return jsonRes({ code: 401, error: '未登录' }, 401);
    }
    if (/^\/(socket|socketcv|cloudstorage)/.test(p)) {
      return { status: 204, text: '' };
    }
    if (/^\/k4p\/report-error/.test(p)) {
      return jsonRes({ ok: true });
    }
    if (/^\/k4p\/compile-result/.test(p)) {
      // 本播放器在页面内直接编译，不需要回写，故意失败以免触发 reload
      return jsonRes({ ok: false }, 500);
    }
    return null;
  }

  function mockXHR(xhr, res) {
    var type = xhr.responseType || '';
    var text = res.text == null ? '' : res.text;
    note('MOCK ' + res.status + ' ' + (xhr.__k4pUrl || ''));
    try {
      Object.defineProperty(xhr, 'readyState', { configurable: true, get: function () { return 4; } });
      Object.defineProperty(xhr, 'status', { configurable: true, get: function () { return res.status; } });
      Object.defineProperty(xhr, 'statusText', { configurable: true, get: function () { return res.status === 200 ? 'OK' : 'Error'; } });
      Object.defineProperty(xhr, 'responseURL', { configurable: true, get: function () { return xhr.__k4pUrl || ''; } });
      Object.defineProperty(xhr, 'responseText', {
        configurable: true,
        get: function () {
          try { if (type === 'json') return ''; } catch (e) {}
          return text;
        }
      });
      Object.defineProperty(xhr, 'response', {
        configurable: true,
        get: function () {
          if (type === 'json') { try { return JSON.parse(text); } catch (e) { return null; } }
          if (type === 'arraybuffer' || type === 'blob') return text;
          return text;
        }
      });
    } catch (e) { /* ignore */ }
    ['readystatechange', 'load', 'loadend'].forEach(function (name) {
      try {
        var ev;
        if (name === 'load' || name === 'loadend') {
          ev = (typeof ProgressEvent === 'function') ? new ProgressEvent(name) : new Event(name);
        } else {
          ev = new Event(name);
        }
        xhr.dispatchEvent(ev);
      } catch (e) { /* ignore */ }
    });
  }

  var XO = XMLHttpRequest.prototype.open;
  var XS = XMLHttpRequest.prototype.send;

  /* 注意：withCredentials / responseType 只在「被伪造的那个实例」上替换，
     不动原型，否则真实网络请求（内核的 json 资源）也会被改成假的。 */
  function mockProps(xhr) {
    try {
      Object.defineProperty(xhr, 'withCredentials', {
        configurable: true,
        get: function () { return !!xhr.__k4pCred; },
        set: function (v) { xhr.__k4pCred = !!v; }
      });
    } catch (e) { /* ignore */ }
    try {
      Object.defineProperty(xhr, 'responseType', {
        configurable: true,
        get: function () { return xhr.__k4pResponseType || ''; },
        set: function (v) { xhr.__k4pResponseType = String(v || ''); }
      });
    } catch (e) { /* ignore */ }
  }

  function headersText(xhr) {
    var ct = xhr && xhr.__k4pContentType;
    return ct ? ('content-type: ' + ct + '\r\n') : 'content-type: application/json; charset=utf-8\r\n';
  }
  var realGAH = XMLHttpRequest.prototype.getAllResponseHeaders;
  var realGRH = XMLHttpRequest.prototype.getResponseHeader;
  XMLHttpRequest.prototype.getAllResponseHeaders = function () {
    if (this.__k4pMocked) return headersText(this);
    try { return realGAH.call(this); } catch (e) { return ''; }
  };
  XMLHttpRequest.prototype.getResponseHeader = function (name) {
    if (this.__k4pMocked) {
      var n = String(name || '').toLowerCase();
      if (n === 'content-type') return this.__k4pContentType || 'application/json; charset=utf-8';
      return null;
    }
    try { return realGRH.call(this, name); } catch (e) { return null; }
  };

  var realSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    // 伪造的请求没有真正 open，原生 setRequestHeader 会抛 InvalidStateError
    if (this.__k4pMocked) return;
    try { return realSetHeader.call(this, name, value); } catch (e) { /* ignore */ }
  };

  // responseType 同理：伪造的请求用内存值，别走原生 setter（在 open() 里按实例替换）

  XMLHttpRequest.prototype.open = function (m, u) {
    this.__k4pUrl = absUrl(u);
    this.__k4pMethod = String(m || 'GET').toUpperCase();
    note('OPEN ' + this.__k4pMethod + ' ' + this.__k4pUrl);
    // 先判断这条要不要伪造：要伪造就完全不走原生 open，
    // 免得跨域 + 不透明源在这里抛异常（异常一抛，axios 就直接失败了）
    var r = null;
    try { r = route(this.__k4pUrl); } catch (e) { r = null; }
    this.__k4pRoute = r;
    if (r) {
      this.__k4pMocked = true;
      this.__k4pContentType = 'application/json; charset=utf-8';
      mockProps(this);
      try {
        Object.defineProperty(this, 'readyState', { configurable: true, get: function () { return 1; } });
        Object.defineProperty(this, 'status', { configurable: true, get: function () { return 0; } });
      } catch (e) { /* ignore */ }
      return;
    }
    try { return XO.apply(this, arguments); } catch (e) {
      note('OPEN-EX ' + ((e && e.message) || e));
      return;
    }
  };

  XMLHttpRequest.prototype.send = function () {
    var self = this;
    var r = this.__k4pRoute;
    if (r === undefined) { try { r = route(this.__k4pUrl); } catch (e) { r = null; } }
    if (!r) { note('RAW ' + this.__k4pUrl); return XS.apply(this, arguments); }
    if (typeof r.then === 'function') {
      r.then(function (res) { mockXHR(self, res); }, function (e) {
        mockXHR(self, { status: 500, text: JSON.stringify({ error: String((e && e.message) || e) }) });
      });
      return;
    }
    mockXHR(this, r);
  };

  var realAbort = XMLHttpRequest.prototype.abort;
  XMLHttpRequest.prototype.abort = function () {
    if (this.__k4pMocked) return;
    try { return realAbort.call(this); } catch (e) { /* ignore */ }
  };

  var of = window.fetch;
  if (typeof of === 'function') {
    window.fetch = function (input) {
      var u = (typeof input === 'string') ? input : (input && input.url) || '';
      var r;
      try { r = route(u); } catch (e) { r = null; }
      if (!r) { note('RAW fetch ' + u); return of.apply(window, arguments); }
      note('MOCK fetch ' + u);
      return Promise.resolve(r).then(function (res) {
        return new Response(res.text == null ? '' : res.text, {
          status: res.status,
          statusText: res.status === 200 ? 'OK' : 'Error',
          headers: { 'content-type': 'application/json; charset=utf-8' }
        });
      }, function () {
        return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } });
      });
    };
  }

  // sendBeacon 打不到扩展页面，直接吞掉上报请求（resilience.js 用）
  try {
    if (navigator.sendBeacon) {
      var ob = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = function (u) {
        var p;
        try { p = pathOf(u); } catch (e) { p = ''; }
        if (/^\/k4p\//.test(p) || /^\/new\//.test(p)) return true;
        return ob.apply(null, arguments);
      };
    }
  } catch (e) { /* ignore */ }
})();