/* pickcat PRO · Kitten4 播放器扩展包（提前探路）
   为什么要在 document_start 就单开一个脚本：
     player-swap.js 在 document_idle 才跑，它要先读存储、再请求作品信息，
     这段时间站点往往已经把官方播放器 iframe 建好并开始加载了。
     点开作品时「有时是官方播放器、有时是我们的」就是这段竞速造成的。
   这里只做一件事：页面一出现就去拿作品信息，结果留在 window 上给后脚本直接用。 */
(function () {
  'use strict';
  if (window.__k4pEarly) return;
  window.__k4pEarly = true;

  function uuidOf() {
    var m = /\/works\/([0-9a-fA-F-]{8,})/.exec(location.pathname);
    if (m) return m[1];
    m = /[?&](?:id|workId|work|work_id)=([0-9a-fA-F-]{8,})/.exec(location.search);
    return m ? m[1] : '';
  }

  function grab(uuid) {
    if (!uuid) return Promise.resolve(null);
    try {
      return fetch('https://pickcat.dao3.fun/api/v1/works/' + uuid, {
        headers: { accept: 'application/json' }, credentials: 'include', cache: 'no-store'
      }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (j) {
        var w = (j && (j.data || j)) || null;
        if (w && !w.id) w.id = uuid;
        window.__k4pWorkCache = w;
        return w;
      }).catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }

  var first = uuidOf();
  window.__k4pWorkUuid = first;
  window.__k4pWorkPromise = grab(first);

  // SPA 里切作品时提前再抓一次，省得后脚本每次都等网络
  var lastPath = location.pathname;
  setInterval(function () {
    if (location.pathname === lastPath) return;
    lastPath = location.pathname;
    var u = uuidOf();
    window.__k4pWorkUuid = u;
    window.__k4pWorkCache = null;
    window.__k4pWorkPromise = grab(u);
  }, 500);
})();
