/* ==========================================================
   PICKCAT Plus · 用户主页「订阅」铃铛 + 新帖提醒
   ----------------------------------------------------------
   站点在别人的主页上只放了一颗「关注」按钮（button.flex-1）。
   这里把它拆成两颗等宽按钮：关注 + 🔔 订阅。
   父容器是 flex + gap-2，两颗都吃 flex-1，所以
   「关注 + 8px 间距 + 订阅」的总宽 = 原来那颗关注按钮的宽，不多不少。

   订阅关系存在 pickcatSubscriptions：
     { [userId]: { name, avatar, lastTopicId, lastTopicAt, at } }
   轮询 GET /api/v1/users/{id}/topics?limit=3，出现比 lastTopicAt 更新的帖子
   就交给 background 用 chrome.notifications 走系统通知（跟消息通知同一套渠道）。
   ========================================================== */
(function () {
    if (window.__pickcatSubscribeLoaded) return;
    window.__pickcatSubscribeLoaded = true;

    var SUB_KEY = 'pickcatSubscriptions';
    var CHECK_MS = 5 * 60 * 1000;     // 两次检查至少隔 5 分钟
    var TICK_MS = 60 * 1000;          // 每分钟看一眼该不该检查

    var subs = null;                  // 内存里的订阅表
    var selfId = '';                  // 当前登录用户 id
    var selfChecked = false;
    var busy = false;
    var lastRun = 0;
    var pending = null;               // 读取 storage 的 Promise

    var BELL_OUTLINE = '<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 4.3a1.7 1.7 0 0 1 3.4 0 7.1 7.1 0 0 1 4.1 6.4v3.4a3.6 3.6 0 0 0 1.8 3.1H4.4a3.6 3.6 0 0 0 1.8-3.1v-3.4a7.1 7.1 0 0 1 4.1-6.4z"/><path d="M9.5 17.3v.6a2.5 2.5 0 0 0 5 0v-.6"/></svg>';
    var BELL_FILL = '<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 4.3a1.7 1.7 0 0 1 3.4 0 7.1 7.1 0 0 1 4.1 6.4v3.4a3.6 3.6 0 0 0 1.8 3.1H4.4a3.6 3.6 0 0 0 1.8-3.1v-3.4a7.1 7.1 0 0 1 4.1-6.4z"/><path d="M9.5 17.3v.6a2.5 2.5 0 0 0 5 0v-.6" fill="none" stroke-width="2"/></svg>';

    /* ---------------- 基础工具 ---------------- */

    function api(url) {
        return fetch(url, {
            credentials: 'include',
            cache: 'no-store',
            headers: { 'Accept': 'application/json' }
        }).then(function (r) {
            if (!r.ok) { var e = new Error('HTTP ' + r.status); e.code = r.status; throw e; }
            return r.json();
        });
    }

    function itemsOf(j) {
        if (!j) return [];
        if (Array.isArray(j)) return j;
        if (Array.isArray(j.items)) return j.items;
        if (Array.isArray(j.data)) return j.data;
        return [];
    }

    function toast(text) {
        try {
            if (typeof window.showToast === 'function') { window.showToast(text); return; }
        } catch (e) { /* ignore */ }
        // content.js 的 showToast 在闭包里，页面侧兜底自己弹一个
        var d = document.createElement('div');
        d.textContent = text;
        d.style.cssText = 'position:fixed;left:50%;bottom:64px;transform:translateX(-50%);z-index:2147483000;' +
            'background:rgba(20,20,22,.92);color:#fff;font-size:13px;line-height:1.4;padding:10px 16px;border-radius:10px;' +
            'box-shadow:0 6px 24px rgba(0,0,0,.28);pointer-events:none;transition:opacity .25s ease;';
        (document.body || document.documentElement).appendChild(d);
        setTimeout(function () { d.style.opacity = '0'; }, 2200);
        setTimeout(function () { try { d.remove(); } catch (e) { /* ignore */ } }, 2600);
    }

    function primaryColor() {
        try {
            var v = getComputedStyle(document.documentElement).getPropertyValue('--ui-primary').trim();
            if (v) return v;
        } catch (e) { /* ignore */ }
        return '#fa322d';
    }

    function profileId() {
        var m = String(location.pathname || '').match(/^\/profile\/([0-9a-zA-Z_-]+)/);
        return m ? m[1] : '';
    }

    function profileName() {
        var h = document.querySelector('h1');
        var t = h ? String(h.textContent || '').trim() : '';
        return t || '你订阅的用户';
    }

    /* ---------------- 订阅表 ---------------- */

    function loadSubs() {
        if (pending) return pending;
        pending = new Promise(function (resolve) {
            if (subs) { resolve(subs); return; }
            try {
                chrome.storage.local.get([SUB_KEY], function (res) {
                    var v = res && res[SUB_KEY];
                    subs = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
                    resolve(subs);
                });
            } catch (e) { subs = {}; resolve(subs); }
        });
        return pending;
    }

    function saveSubs() {
        try { chrome.storage.local.set({ [SUB_KEY]: subs || {} }); } catch (e) { /* ignore */ }
    }

    function loadSelf() {
        if (selfChecked) return Promise.resolve(selfId);
        selfChecked = true;
        return api('/api/v1/session').then(function (j) {
            var u = (j && (j.user || j)) || {};
            selfId = String(u.id || '');
            return selfId;
        }).catch(function () {
            selfChecked = false;   // 未登录/网络失败，下次再问
            return '';
        });
    }

    /* ---------------- 关注按钮 → 关注 + 订阅 ---------------- */

    var FOLLOW_RE = /^(关注|已关注|互相关注|相互关注|回关|已回关|取消关注)$/;
    var BELL_ATTR = 'data-pickcat-sub-bell';

    // 归一化：去掉空格、加号、零宽字符（站点会在按钮里塞「+」图标和 &nbsp;）
    function norm(s) {
        return String(s == null ? '' : s).replace(/[\s\u200b-\u200d\ufeff+＋·•]/g, '');
    }

    // 只在用户主页头像/昵称那一片找，避免把帖子卡片里的按钮当成关注按钮
    function nearName(rect) {
        var h1 = document.querySelector('h1');
        if (!h1) return true;
        var hr = h1.getBoundingClientRect();
        if (!hr.height) return true;
        var dy = rect.top - hr.bottom;
        return dy > -48 && dy < 340;
    }

    function isActionBtn(el, rect) {
        return !!el && el.tagName === 'BUTTON' && !el.hasAttribute(BELL_ATTR) &&
            rect.width >= 50 && rect.height >= 24 && rect.height <= 60;
    }

    /**
     * 关注按钮识别分两层：
     *  1) 结构优先：主页动作行里那颗「更多」（aria-haspopup="menu"）按钮的兄弟就是关注按钮。
     *     不管站点把文案写成「关注 / 已关注 / 互相关注」，也不管 class 怎么变，都找得到。
     *  2) 文字兜底：归一化后匹配常见文案。
     * 之前只认「class 含 flex-1 + 文案严格等于 关注」，互关的人按钮换了 class 就漏掉了。
     */
    function findFollowBtn() {
        var menus = document.querySelectorAll('button[aria-haspopup="menu"]');
        for (var i = 0; i < menus.length; i++) {
            var m = menus[i];
            if (m.hasAttribute(BELL_ATTR)) continue;
            var p = m.parentElement;
            if (!p) continue;
            var kids = Array.prototype.slice.call(p.children);
            for (var j = 0; j < kids.length; j++) {
                var el = kids[j];
                if (el === m) continue;
                var r = el.getBoundingClientRect();
                if (!isActionBtn(el, r)) continue;
                if (!nearName(r)) continue;
                return el;
            }
        }
        var list = document.querySelectorAll('button');
        for (var k = 0; k < list.length; k++) {
            var b = list[k];
            if (b.hasAttribute(BELL_ATTR)) continue;
            if (!FOLLOW_RE.test(norm(b.textContent))) continue;
            var br = b.getBoundingClientRect();
            if (!isActionBtn(b, br)) continue;
            if (!nearName(br)) continue;
            return b;
        }
        return null;
    }

    /**
     * 把「关注 + 订阅」摆成原来的宽度：
     * 父级是 flex 时两颗都吃 flex:1 1 0%，中间多出来的间距正好等于原来的按钮宽；
     * 父级不是 flex 时退化成手算二分之一宽。
     */
    function layoutPair(follow, bell) {
        if (!follow || !bell) return;
        var p = follow.parentElement;
        var disp = '';
        try { disp = getComputedStyle(p).display; } catch (e) { disp = ''; }
        var r = follow.getBoundingClientRect();
        if (r.height) bell.style.height = Math.round(r.height) + 'px';
        if (/flex|grid/.test(disp)) {
            follow.style.flex = '1 1 0%';
            follow.style.minWidth = '0';
            follow.style.overflow = 'hidden';
            follow.style.whiteSpace = 'nowrap';
            follow.style.paddingLeft = '4px';
            follow.style.paddingRight = '4px';
            bell.style.flex = '1 1 0%';
            bell.style.minWidth = '0';
        } else {
            var w = r.width || 200;
            var half = Math.max(42, Math.floor((w - 8) / 2));
            follow.style.flex = '0 0 ' + half + 'px';
            follow.style.width = half + 'px';
            bell.style.flex = '0 0 ' + half + 'px';
            bell.style.width = half + 'px';
            bell.style.marginLeft = '8px';
        }
    }

    function paintBell(bell, on) {
        var p = primaryColor();
        bell.innerHTML = on ? BELL_FILL : BELL_OUTLINE;
        if (on) {
            bell.style.setProperty('background', p, 'important');
            bell.style.setProperty('background-color', p, 'important');
            bell.style.setProperty('color', '#ffffff', 'important');
            bell.style.setProperty('border-color', p, 'important');
        } else {
            bell.style.removeProperty('background');
            bell.style.removeProperty('background-color');
            bell.style.removeProperty('color');
            bell.style.removeProperty('border-color');
        }
        bell.title = on ? '已订阅：TA 发新帖会通知你（点击取消）' : '订阅 TA 的新帖提醒';
        bell.setAttribute('aria-label', bell.title);
        bell.setAttribute('aria-pressed', on ? 'true' : 'false');
    }

    function makeBell(followBtn, uid, on) {
        var bell = document.createElement('button');
        bell.type = 'button';
        bell.setAttribute(BELL_ATTR, '1');
        bell.setAttribute('data-uid', uid);
        bell.className = String(followBtn.className || '').replace(/\bw-full\b/g, '').trim();
        bell.style.cssText = 'flex:1 1 0%;min-width:0;padding:0 4px;justify-content:center;align-items:center;overflow:hidden;';
        paintBell(bell, on);
        bell.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            toggle(bell, uid);
        });
        return bell;
    }

    function toggle(bell, uid) {
        if (!uid) return;
        loadSelf().then(function (me) {
            if (me && me === uid) return;
            return loadSubs().then(function () {
                if (subs[uid]) {
                    delete subs[uid];
                    saveSubs();
                    paintBell(bell, false);
                    toast('已取消订阅');
                    return;
                }
                if (!me) { toast('请先登录再订阅'); return; }
                var entry = {
                    name: profileName(),
                    lastTopicId: '',
                    lastTopicAt: new Date().toISOString(),
                    at: Date.now()
                };
                subs[uid] = entry;
                saveSubs();
                paintBell(bell, true);
                toast('已订阅，TA 发新帖会通知你 🔔');
                // 拿一条最新帖当基线，避免把「订阅之前」的旧帖当新帖弹出来
                api('/api/v1/users/' + encodeURIComponent(uid) + '/topics?limit=1').then(function (j) {
                    var t = itemsOf(j)[0];
                    if (!t || !subs[uid]) return;
                    subs[uid].lastTopicId = String(t.id || '');
                    subs[uid].lastTopicAt = String(t.createdAt || subs[uid].lastTopicAt);
                    saveSubs();
                }).catch(function () { /* 拿不到就用订阅时间当基线 */ });
            });
        });
    }

    /** 每次 tick 都跑：把关注按钮旁边补齐铃铛（站点重渲染会自动补回） */
    function syncBell() {
        var uid = profileId();
        if (!uid) return;
        var existing = document.querySelector('button[' + BELL_ATTR + ']');
        if (selfId && selfId === uid) {          // 自己的主页不放订阅
            if (existing) existing.remove();
            return;
        }
        loadSubs().then(function () {
            var on = !!subs[uid];
            var bell = document.querySelector('button[' + BELL_ATTR + ']');
            if (bell) {
                if (bell.getAttribute('data-uid') !== uid) { bell.remove(); bell = null; }
                else {
                    if (bell.getAttribute('aria-pressed') !== (on ? 'true' : 'false')) paintBell(bell, on);
                    var br = bell.getBoundingClientRect();
                    if (br.width >= 12 && br.height >= 12) return;   // 已经摆好了
                    bell.remove();                                    // 被站点重排成 0 宽，重来一次
                    bell = null;
                }
            }
            var follow = findFollowBtn();
            if (!follow) return;
            var fresh = makeBell(follow, uid, on);
            layoutPair(follow, fresh);
            follow.parentElement.insertBefore(fresh, follow.nextSibling);
        });
    }

    /* ---------------- 新帖轮询 ---------------- */

    function checkAll(force) {
        if (busy) return;
        if (!force && Date.now() - lastRun < CHECK_MS) return;
        lastRun = Date.now();
        loadSubs().then(function () {
            var ids = Object.keys(subs || {});
            if (!ids.length) return;
            busy = true;
            var payload = [];
            var chain = Promise.resolve();
            ids.forEach(function (uid) {
                chain = chain.then(function () {
                    var e = subs[uid];
                    if (!e) return null;
                    return api('/api/v1/users/' + encodeURIComponent(uid) + '/topics?limit=3').then(function (j) {
                        var list = itemsOf(j);
                        if (!list.length) return null;
                        var base = e.lastTopicAt ? new Date(e.lastTopicAt).getTime() : 0;
                        var fresh = list.filter(function (t) {
                            if (!t || !t.id) return false;
                            if (String(t.id) === String(e.lastTopicId)) return false;
                            var at = new Date(t.createdAt || 0).getTime();
                            return base > 0 && at > base;
                        });
                        var newest = list[0];
                        if (fresh.length) {
                            fresh.reverse().forEach(function (t) {
                                payload.push({
                                    id: 'sub-' + String(uid).slice(-8) + '-' + String(t.id),
                                    title: '🔔 ' + (e.name || '你订阅的用户') + ' 发了新帖',
                                    body: String(t.title || '（无标题）').slice(0, 160),
                                    url: 'https://pickcat.dao3.fun/forum/post/' + t.id,
                                    at: t.createdAt || 0
                                });
                            });
                        }
                        e.lastTopicId = String(newest.id || e.lastTopicId || '');
                        e.lastTopicAt = String(newest.createdAt || e.lastTopicAt || '');
                        return null;
                    }).catch(function () { return null; });
                });
            });
            chain.then(function () {
                saveSubs();
                busy = false;
                if (!payload.length) return;
                try {
                    chrome.runtime.sendMessage({ type: 'pickcat-push-items', items: payload }, function () {
                        try { void chrome.runtime.lastError; } catch (e) { /* ignore */ }
                    });
                } catch (e) { /* 扩展刚重载时上下文失效 */ }
            });
        });
    }

    /* ---------------- 启动 ---------------- */

    function boot() {
        loadSubs();
        loadSelf();
        syncBell();
        checkAll(false);
        setInterval(function () { try { syncBell(); } catch (e) { /* ignore */ } }, 1200);
        setInterval(function () { checkAll(false); }, TICK_MS);
        // 站点是 SPA：路由变化后重新对齐一次
        ['pushState', 'replaceState'].forEach(function (k) {
            var orig = history[k];
            if (typeof orig !== 'function') return;
            history[k] = function () {
                var r = orig.apply(this, arguments);
                setTimeout(function () { try { syncBell(); } catch (e) { /* ignore */ } }, 300);
                return r;
            };
        });
        window.addEventListener('popstate', function () {
            setTimeout(function () { try { syncBell(); } catch (e) { /* ignore */ } }, 300);
        });
        try {
            chrome.runtime.onMessage.addListener(function (msg) {
                if (msg && msg.type === 'pickcat-poll-now') checkAll(false);
            });
        } catch (e) { /* ignore */ }
    }

    // 暴露给控制台排查
    window.__pickcatSub = {
        list: function () { return loadSubs().then(function () { return subs; }); },
        check: function () { return checkAll(true); },
        bell: syncBell
    };

    if (document.readyState === 'complete' || document.readyState === 'interactive') boot();
    else document.addEventListener('DOMContentLoaded', boot, { once: true });
})();