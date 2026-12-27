/* ==========================================================
   PICKCAT Plus · 消息系统通知
   站点本身用轮询 GET /api/v1/notification-summary 获取未读数（30s 一次），
   没有 WebSocket。这里由页面侧（同源，cookie 天然可用）轮询通知列表，
   发现新通知就交给 background 用 chrome.notifications 走系统通知渠道
   （前台/后台都推，不再判断浏览器是否在后台）。
   ========================================================== */
(function () {
    if (window.__pickcatPushLoaded) return;
    window.__pickcatPushLoaded = true;

    var LIST_URL = '/api/v1/notifications?limit=8';
    var POLL_MS = 20000;
    var seen = Object.create(null);   // 已见过的通知 id
    var armed = false;                // 是否已建立基线（避免刚打开就弹一堆旧消息）
    var busy = false;
    var timer = null;

    function log() {
        try { console.info.apply(console, ['[pickcat-push]'].concat([].slice.call(arguments))); } catch (e) { /* ignore */ }
    }

    function getJSON(url) {
        return fetch(url, {
            credentials: 'include',
            cache: 'no-store',
            headers: { 'Accept': 'application/json' }
        }).then(function (r) {
            if (r.status === 401) { var e = new Error('unauth'); e.code = 401; throw e; }
            if (!r.ok) { var e2 = new Error('HTTP ' + r.status); e2.code = r.status; throw e2; }
            return r.json();
        });
    }

    function itemsOf(data) {
        if (!data) return [];
        if (Array.isArray(data)) return data;
        if (Array.isArray(data.items)) return data.items;
        if (Array.isArray(data.notifications)) return data.notifications;
        if (Array.isArray(data.data)) return data.data;
        return [];
    }

    var TYPE_TEXT = {
        REPLY_CREATED: '回复了你',
        WORK_COMMENT_CREATED: '评论了你的作品',
        WORK_COMMENT_REPLY_CREATED: '回复了你的评论',
        USER_MENTIONED: '在帖子里 @了你',
        WORK_COMMENT_MENTIONED: '在评论中 @了你',
        POST_LIKED: '赞了你的帖子',
        WORK_LIKED: '赞了你的作品',
        WORK_COMMENT_LIKED: '赞了你的评论',
        USER_FOLLOWED: '关注了你',
        FOLLOWED_AUTHOR_TOPIC_PUBLISHED: '发布了新帖子',
        FOLLOWED_AUTHOR_WORK_PUBLISHED: '发布了新作品',
        TOPIC_EVENT: '你参与的帖子有新动态',
        LEVEL_CERTIFICATION: '等级认证有新进展',
        MANAGEMENT_ACTION: '社区管理通知',
        TAKEDOWN_APPEAL_DECIDED: '下架申诉有结果了',
        WORK_FORK_WARNING: '对你的作品提了 fork 警告',
        WORK_FORK_WARNING_CLEARED: 'fork 警告已解除',
        WORK_FORK_APPEAL_DECIDED: 'fork 申诉有结果了',
        QUESTION_DUPLICATE_REQUEST_DECIDED: '问答重复申请有结果了'
    };

    // 通知条目的 details 可能是对象、也可能是 JSON 字符串，甚至挂在 payload/data 下
    function detailsOf(it) {
        if (!it) return {};
        var d = it.details;
        if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) { d = null; } }
        if (!d || typeof d !== 'object') d = it.payload || it.data || {};
        if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) { d = {}; } }
        return (d && typeof d === 'object') ? d : {};
    }

    function actorOf(it) {
        var d = detailsOf(it);
        var a = d.actor || d.user || (d.comment && d.comment.actor) || (d.post && d.post.actor) || it.actor || {};
        if (typeof a === 'string') return a.trim();
        return String(a.username || a.nickname || a.name || it.actorName || '').trim();
    }

    // 兜底：不知道接口把正文塞在哪一层时，递归找最像正文的字符串
    var SKIP_KEY_RE = /(id|url|href|avatar|image|icon|token|secret|time|at|date|type|kind|status|level|count|number|provider|color|actor|user|nickname|sender)/i;
    function deepText(obj, depth) {
        if (!obj || depth > 4) return '';
        if (typeof obj === 'string') {
            var s = obj.trim();
            if (!s || s.length < 2) return '';
            if (/^(http|data:|blob:)/i.test(s)) return '';
            if (/^\d+$/.test(s)) return '';
            return s.replace(/\s+/g, ' ');
        }
        if (typeof obj !== 'object') return '';
        var keys = Object.keys(obj);
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            if (SKIP_KEY_RE.test(k)) continue;
            var r = deepText(obj[k], depth + 1);
            if (r) return r;
        }
        return '';
    }

    function bodyOf(it) {
        var d = detailsOf(it);
        var cand = [
            // 原始接口
            d.excerpt, d.reply, d.content, d.text, d.message,
            d.comment && (d.comment.content || d.comment.markdown || d.comment.excerpt),
            d.post && (d.post.content || d.post.markdown || d.post.excerpt),
            // 站点已映射过的视图模型
            it.excerpt, it.content, it.text, it.message,
            // 最后才用摘要（摘要通常和标题重复）
            d.summary, it.summary,
            d.publicReasonDetail,
            d.work && d.work.workName,
            d.topic && d.topic.title,
            it.postTitle
        ];
        for (var i = 0; i < cand.length; i++) {
            var v = cand[i];
            if (typeof v === 'string' && v.trim()) {
                return v.replace(/\s+/g, ' ').trim().slice(0, 180);
            }
        }
        var deep = deepText(d, 0) || deepText(it, 0);
        return deep ? deep.slice(0, 180) : '';
    }

    // 站点自己的深链规则（ns()）：/works/{id}#post-{commentNumber}、/forum/post/{topicId}#post-{postNumber}
    function urlOf(it) {
        // 站点已迁到 shequ.pickcat.com，深链必须跟着当前域名走，不能写死旧域
        var base = location.origin;
        var d = detailsOf(it);
        var rel = it.contentHref || it.href || (typeof it.url === 'string' ? it.url : '');
        if (rel) {
            if (rel.charAt(0) === '/') return base + rel;
            // 旧域名写死的绝对地址也拉回当前站点
            return String(rel).replace(/^https?:\/\/pickcat\.dao3\.fun/i, base);
        }
        if (d.work && d.work.id) {
            var cn = d.comment && (d.comment.commentNumber || d.comment.number);
            return base + '/works/' + d.work.id + (cn ? '#post-' + cn : '');
        }
        if (d.topic && d.topic.id) {
            var pn = d.post && d.post.postNumber;
            return base + '/forum/post/' + d.topic.id + (pn && pn > 1 ? '#post-' + pn : '');
        }
        var t = d.target || it.target || {};
        if (t.kind === 'work' || t.kind === 'WORK') {
            var tid = t.workId || t.id;
            if (tid) return base + '/works/' + tid + (t.commentNumber ? '#post-' + t.commentNumber : '');
        }
        if (t.workId) return base + '/works/' + t.workId;
        if (t.topicId) {
            var tp = t.postNumber || t.postId;
            return base + '/forum/post/' + t.topicId + (tp && tp > 1 ? '#post-' + tp : '');
        }
        if (d.workId) return base + '/works/' + d.workId;
        if (d.topicId) return base + '/forum/post/' + d.topicId;
        return base + '/notifications';
    }

    // 点赞类通知不能按类型一刀切：论坛里「楼中楼」也算 post，
    // postNumber > 1 说明被赞的是评论而不是楼主帖。
    function likeTargetOf(it) {
        var d = detailsOf(it);
        if (d.comment || d.workComment) return '评论';
        var k = String(d.kind || it.kind || '').toUpperCase();
        if (k === 'WORK_COMMENT') return '评论';
        var t = d.target || it.target || {};
        if (t.kind === 'WORK_COMMENT' || t.commentNumber) return '评论';
        if (d.post && Number(d.post.postNumber) > 1) return '评论';
        if (k === 'WORK') return '作品';
        if (k === 'POST') return '帖子';
        if (d.post || d.topic) return '帖子';
        if (d.work) return '作品';
        return '内容';
    }

    function titleOf(it) {
        var who = actorOf(it);
        if (/_LIKED$/.test(String(it.type || ''))) {
            var target = likeTargetOf(it);
            var d = detailsOf(it);
            var n = Number(d.likeCount || it.likeCount || 0);
            var head = who ? who + ' ' : '';
            if (n > 1) head += '等 ' + n + ' 人';
            return 'PICKCAT · ' + head + '赞了你的' + target;
        }
        var act = TYPE_TEXT[it.type] || '给你发来一条新消息';
        return 'PICKCAT · ' + (who ? who + ' ' : '') + act;
    }

    function keyOf(it) {
        return String(it && (it.id || it.notificationId || '') || '');
    }

    function poll() {
        if (busy) return;
        busy = true;
        getJSON(LIST_URL).then(function (data) {
            var items = itemsOf(data);
            var fresh = [];
            items.forEach(function (it) {
                var k = keyOf(it);
                if (!k) return;
                if (!armed) { seen[k] = 1; return; }
                if (seen[k]) return;
                seen[k] = 1;
                if (it.readAt) return;            // 已读的不再弹
                fresh.push(it);
            });
            if (!armed) { armed = true; log('baseline', Object.keys(seen).length); return; }
            if (!fresh.length) return;
            // 不再判断浏览器是否在后台：任何时候来新通知都推送
            var payload = fresh.slice(0, 4).map(function (it) {
                return {
                    id: keyOf(it),
                    title: titleOf(it),
                    body: bodyOf(it),
                    url: urlOf(it),
                    site: location.host,
                    at: it.createdAt || 0
                };
            });
            log('notify', payload.length);
            if (!payload[0] || !payload[0].body) {
                // 留一份原始条目，方便排查「正文取不到」是哪一层字段的问题
                try { log('raw', JSON.stringify(fresh[0]).slice(0, 600)); } catch (e) { /* ignore */ }
                try {
                    chrome.storage.local.set({
                        pickcatPushSample: {
                            at: Date.now(),
                            type: (fresh[0] && fresh[0].type) || '',
                            json: JSON.stringify(fresh[0] || {}).slice(0, 3000)
                        }
                    });
                } catch (e) { /* ignore */ }
            }
            try {
                chrome.runtime.sendMessage({ type: 'pickcat-push-items', items: payload }, function () {
                    try { void chrome.runtime.lastError; } catch (e) { /* ignore */ }
                });
            } catch (e) { /* context invalidated */ }
        }).catch(function (e) {
            if (e && e.code === 401) { armed = false; seen = Object.create(null); }
            log('poll fail', (e && e.message) || e);
        }).then(function () {
            busy = false;
        });
    }

    function start() {
        stop();
        poll();
        timer = setInterval(poll, POLL_MS);
    }
    function stop() {
        if (timer) { clearInterval(timer); timer = null; }
    }

    // 后台的 alarm 会来催一次，隐藏标签页的定时器会被浏览器降频，靠这条保证及时性
    try {
        chrome.runtime.onMessage.addListener(function (msg) {
            if (msg && msg.type === 'pickcat-poll-now') { poll(); }
        });
    } catch (e) { /* ignore */ }

    document.addEventListener('visibilitychange', function () {
        // 回到前台时重新建立基线，避免把「后台期间读过的」再弹一次
        poll();
    });
    window.addEventListener('focus', function () { poll(); });

    if (document.readyState === 'complete' || document.readyState === 'interactive') start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });

    // 排查用：控制台执行 __pickcatPush.dump() 可打印接口真实返回的前 3 条
    window.__pickcatPush = {
        poll: poll,
        dump: function () {
            return getJSON(LIST_URL).then(function (d) {
                var items = itemsOf(d);
                items.slice(0, 3).forEach(function (it, i) {
                    console.log('[pickcat-push] item#' + i, it);
                });
                console.log('[pickcat-push] keys', Object.keys(items[0] || {}));
                return items.slice(0, 3);
            });
        }
    };
})();
