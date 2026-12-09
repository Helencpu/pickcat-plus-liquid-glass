/* 作品装载：向父页面（扩展的 content script）要作品 JSON，
   归一化后按需在页面内编译成 compile_result，再交给 shim 顶给播放器。 */
(function () {
  'use strict';
  if (window.__k4pBoot) return;
  window.__k4pBoot = true;

  var qs = new URLSearchParams(location.search);
  var WORK_ID = String(qs.get('id') || '');
  var WORK_UUID = String(qs.get('w') || '');
  window.__K4P_WORK_ID = WORK_ID;
  window.__K4P_WORK_UUID = WORK_UUID;
  var digits = WORK_ID.replace(/\D/g, '') || '0';
  window.__K4P_TOKEN = ('0000000' + digits).slice(-8);

  // 播放器会从 location.pathname 里取作品号（官方页面就是 /new/<id>），
  // 我们的页面在 /player.html 上，先把它改写成 /new/<token>，否则播放器拿到的是文件名。
  try {
    history.replaceState(null, '', '/new/' + window.__K4P_TOKEN);
  } catch (e) { /* 沙盒页可能不允许，忽略 */ }

  window.__K4P__ = window.__K4P__ || { ready: false, errors: [] };

  var rawPromise = null;
  var textPromise = null;

  function askParent() {
    return new Promise(function (resolve, reject) {
      var done = false;
      var t0 = Date.now();
      var timer = setInterval(function () {
        if (done) return;
        if (Date.now() - t0 > 20000) {
          done = true;
          clearInterval(timer);
          window.removeEventListener('message', onMsg);
          reject(new Error('等待作品数据超时'));
        }
      }, 500);

      function onMsg(e) {
        var d = e.data;
        if (!d || d.__k4p !== 'work') return;
        if (d.id && WORK_ID && String(d.id) !== WORK_ID) return;
        done = true;
        clearInterval(timer);
        window.removeEventListener('message', onMsg);
        if (!d.ok) return reject(new Error(d.error || '作品数据获取失败'));
        resolve(String(d.json || ''));
      }
      window.addEventListener('message', onMsg);

      (function poke() {
        try {
          parent.postMessage({ __k4p: 'need', id: WORK_ID, w: WORK_UUID }, '*');
        } catch (e) { /* ignore */ }
      })();
      // 父页面监听器可能还没挂上，多敲几次
      var pokes = 0;
      var pokeTimer = setInterval(function () {
        if (done || pokes++ > 40) { clearInterval(pokeTimer); return; }
        try { parent.postMessage({ __k4p: 'need', id: WORK_ID, w: WORK_UUID }, '*'); } catch (e) { /* ignore */ }
      }, 400);
    });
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
        if (g.is_group) {
          (g.group_order || g.groups || []).forEach(walk);
          return;
        }
        (g.actors || []).forEach(function (a) {
          if (!seen[a]) { seen[a] = 1; order.push(a); }
        });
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

  function waitCompiler(ms) {
    return new Promise(function (resolve) {
      var t0 = Date.now();
      var timer = setInterval(function () {
        var ok = !!(window.__k4c && window.__k4b && window.__k4b.JSONEntityCompiler);
        if (ok || Date.now() - t0 > (ms || 20000)) {
          clearInterval(timer);
          resolve(ok);
        }
      }, 60);
    });
  }

  function fetchRaw() {
    if (rawPromise) return rawPromise;
    rawPromise = askParent();
    return rawPromise;
  }

  window.__k4pWorkText = function () {
    if (textPromise) return textPromise;
    textPromise = fetchRaw().then(function (text) {
      var obj;
      try { obj = JSON.parse(text); } catch (e) { throw new Error('作品数据不是合法 JSON'); }
      obj = normalizeK4(obj);
      var th0 = obj.theatre || {};
      window.__K4P__.work = {
        scenes: Object.keys(th0.scenes || {}).length,
        actors: Object.keys(th0.actors || {}).length,
        compiled: Array.isArray(obj.compile_result) ? obj.compile_result.length : 0
      };
      if (obj && obj.name) window.__K4P_WORK_NAME = obj.name;
      if (Array.isArray(obj.compile_result) && obj.compile_result.length) return JSON.stringify(obj);

      return waitCompiler(90000).then(function (ok) {
        var cr = null;
        if (ok && typeof window.__k4pCompileProject === 'function') {
          try { cr = window.__k4pCompileProject(obj); } catch (e) { cr = null; }
        }
        if (cr && cr.length) {
          obj.compile_result = cr;
          window.__K4P__.work = Object.assign(window.__K4P__.work || {}, { compiled: cr.length });
          var th = obj.theatre || {};
          Object.keys(th.scenes || {}).forEach(function (k) { delete th.scenes[k].block_data_json; });
          Object.keys(th.actors || {}).forEach(function (k) { delete th.actors[k].block_data_json; });
        }
        return JSON.stringify(obj);
      });
    });
    textPromise.catch(function () { textPromise = null; rawPromise = null; });
    return textPromise;
  };

  // 主动预热，尽早开始编译
  setTimeout(function () {
    try { window.__K4P__.work = { phase: 'wait-parent' }; } catch (e) {}
    window.__k4pWorkText().catch(function (e) {
      try { window.__K4P__.work = { err: String((e && (e.message || e)) || 'unknown') }; } catch (_) {}
    });
  }, 0);
})();