/* ==========================================================================
   PICKCAT Plus · 网络出口（background service worker）
   职责：替创意工坊插件发 HTTP 请求。
   为什么要有它：
     1) content script 的 fetch 会带上页面 origin，跨域被 CORS 挡；
        service worker 有 host_permissions，可以不受 CORS 限制。
     2) 沙盒页面被 CSP 设成 connect-src 'none'，插件自己根本连不上网，
        想联网只能走这条唯一出口 —— 这是浏览器强制的，不是我们说了算。

   出口规则（写死，改这里才算数）：
     · 只允许 https
     · 只允许 GET / POST / PUT / PATCH / DELETE
     · 一律不带 Cookie（credentials: 'omit'）
     · 30 秒超时
     · 响应体上限 512KB，超了直接掐断
     · 只回传 status / 少量响应头 / 响应文本
   ========================================================================== */

const NET_TIMEOUT = 30000;
const NET_MAX_BYTES = 512 * 1024;
const NET_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/* 第一件事就把消息监听挂上。
   Chrome 在扩展刚重载/更新、后台还没跑起来时，页面侧发消息会报
   「No SW」（没有 service worker 可投递）。先在最早的位置注册一个占位监听，
   保证后台一开始执行就有监听器存在，后面的初始化即使出错也不会让整个后台「失踪」。
   真正的分发监听在后面照常注册，多个监听器可以并存。 */
try {
    chrome.runtime.onMessage.addListener(function () { return false; });
} catch (e) { /* ignore */ }

try {
    chrome.runtime.onStartup.addListener(function () {});
    chrome.runtime.onInstalled.addListener(function () {});
} catch (e) { /* ignore */ }

function fail(msg) {
    return { ok: false, error: String(msg || '网络请求失败') };
}

async function handleNet(req) {
    let u;
    try {
        u = new URL(String(req.url || ''));
    } catch (e) {
        return fail('非法 URL');
    }
    if (u.protocol !== 'https:') return fail('只允许 https 请求');

    const method = String(req.method || 'GET').toUpperCase();
    if (NET_METHODS.indexOf(method) === -1) return fail('不允许的请求方法：' + method);

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), NET_TIMEOUT);
    try {
        const res = await fetch(u.toString(), {
            method: method,
            headers: (req.headers && typeof req.headers === 'object') ? req.headers : {},
            body: (method === 'GET' || method === 'DELETE') ? undefined : req.body,
            credentials: 'omit',      // 绝不带上任何 Cookie
            cache: 'no-store',
            redirect: 'follow',
            signal: ctrl.signal
        });

        const reader = res.body ? res.body.getReader() : null;
        let text = '';
        if (reader) {
            const decoder = new TextDecoder('utf-8');
            let total = 0;
            for (;;) {
                const step = await reader.read();
                if (step.done) break;
                total += step.value.length;
                if (total > NET_MAX_BYTES) {
                    try { reader.cancel(); } catch (e) { /* ignore */ }
                    return fail('响应超过 512KB，已中断');
                }
                text += decoder.decode(step.value, { stream: true });
            }
            text += decoder.decode();
        } else {
            text = await res.text();
            if (text.length > NET_MAX_BYTES) return fail('响应超过 512KB，已中断');
        }

        return {
            ok: true,
            status: res.status,
            statusText: res.statusText || '',
            url: res.url || u.toString(),
            headers: {
                'content-type': res.headers.get('content-type') || '',
                'x-request-id': res.headers.get('x-request-id') || '',
                'retry-after': res.headers.get('retry-after') || ''
            },
            body: text
        };
    } catch (e) {
        if (e && e.name === 'AbortError') return fail('请求超时（30 秒）');
        return fail((e && e.message) || '网络错误');
    } finally {
        clearTimeout(timer);
    }
}

/* ==========================================================================
   消息系统通知：content script 检测到「页面在后台 + 有新通知」时发过来，
   这里用 chrome.notifications 走 Windows 系统通知中心（不是网页内 toast）。
   去重靠 storage 里记最近 200 个通知 id —— 多个 tab 同时轮询也只弹一次。
   ========================================================================== */
const PUSH_SEEN_KEY = 'pickcatPushSeen';
const PUSH_ALARM = 'pickcat-push-poll';
// 站点已迁到 shequ.pickcat.com，旧域仍可访问，两个都认
const PICKCAT_ORIGINS = ['https://shequ.pickcat.com', 'https://pickcat.dao3.fun'];
const PICKCAT_MATCHES = ['https://shequ.pickcat.com/*', 'https://pickcat.dao3.fun/*'];
const PUSH_TARGET = 'https://shequ.pickcat.com/notifications';

try {
    chrome.alarms.create(PUSH_ALARM, { periodInMinutes: 0.5 });
} catch (e) { /* 老版本 Chrome 或权限缺失时忽略 */ }

/* 隐藏标签页的 setInterval 会被浏览器降频到 1 分钟，所以每 30 秒主动催一次。
   两个域名的标签页都要催 —— 之前只查旧域，站点迁到 shequ.pickcat.com 后
   新站标签页永远收不到催促，后台就只剩被降频的定时器，看起来像「完全不弹」。 */
function nudgeAllTabs() {
    let tabsApi;
    try {
        if (!chrome.tabs || !chrome.tabs.query) return;
        tabsApi = chrome.tabs;
    } catch (e) { return; }
    const poke = (tabs) => {
        (tabs || []).forEach((tab) => {
            if (!tab || !tab.id) return;
            const u = String(tab.url || '');
            if (u && !PICKCAT_ORIGINS.some((o) => u.indexOf(o + '/') === 0)) return;
            try {
                tabsApi.sendMessage(tab.id, { type: 'pickcat-poll-now' }, () => {
                    // 该 tab 没有 content script 时会报 lastError，读掉即可
                    void chrome.runtime.lastError;
                });
            } catch (e) { /* ignore */ }
        });
    };
    try {
        tabsApi.query({ url: PICKCAT_MATCHES }, (tabs) => {
            if (chrome.runtime.lastError) { void chrome.runtime.lastError; }
            poke(tabs);
        });
    } catch (e) { /* ignore */ }
}

try {
    chrome.alarms.onAlarm.addListener((alarm) => {
        if (!alarm || alarm.name !== PUSH_ALARM) return;
        nudgeAllTabs();
        swPoll();
    });
} catch (e) { /* ignore */ }

/* --------------------------------------------------------------------------
   SW 侧保底轮询：标签页被浏览器彻底冻结（省电模式 / 长时间后台）时，
   页面里的 push.js 一行都不会跑，只能由这里自己去拉一次通知。
   跨站 fetch 能否带登录 Cookie 取决于站点 Cookie 的 SameSite，
   拿不到就静默跳过（401 时记一次日志后停用），完全不影响页面侧那套。
   -------------------------------------------------------------------------- */
const SW_STATE_KEY = 'pickcatSwPollState';
const SW_TYPE_TEXT = {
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
let swState = null;             // { armed: bool, seen: string[], deadAt: number }

async function loadSwState() {
    if (swState) return swState;
    swState = { armed: false, seen: [], deadAt: 0 };
    try {
        const r = await chrome.storage.local.get([SW_STATE_KEY]);
        const v = r && r[SW_STATE_KEY];
        if (v && typeof v === 'object') {
            swState = {
                armed: !!v.armed,
                seen: Array.isArray(v.seen) ? v.seen.map(String) : [],
                deadAt: Number(v.deadAt) || 0
            };
        }
    } catch (e) { /* ignore */ }
    return swState;
}

async function saveSwState() {
    try {
        await chrome.storage.local.set({
            [SW_STATE_KEY]: { armed: !!swState.armed, seen: (swState.seen || []).slice(-200), deadAt: Number(swState.deadAt) || 0 }
        });
    } catch (e) { /* ignore */ }
}

function swItemText(it) {
    const type = String((it && it.type) || '').toUpperCase();
    const d = (it && it.details && typeof it.details === 'object') ? it.details : {};
    const actor = (d.actor && (d.actor.username || d.actor.nickname || d.actor.name)) || '';
    let head = actor ? actor + ' ' : '';
    if (/_LIKED$/.test(type)) {
        const n = Number(d.likeCount || it.likeCount || 0);
        if (n > 1) head += '等 ' + n + ' 人';
        const kind = d.workComment || d.comment ? '评论' : (d.work ? '作品' : '帖子');
        return { title: 'PICKCAT · ' + head + '赞了你的' + kind };
    }
    return { title: 'PICKCAT · ' + head + (SW_TYPE_TEXT[type] || '给你发来一条新消息') };
}

function swItemUrl(it, origin) {
    const d = (it && it.details && typeof it.details === 'object') ? it.details : {};
    if (d.work && d.work.id) {
        const cn = d.comment && (d.comment.commentNumber || d.comment.number);
        return origin + '/works/' + d.work.id + (cn ? '#post-' + cn : '');
    }
    if (d.topic && d.topic.id) {
        const pn = d.post && d.post.postNumber;
        return origin + '/forum/post/' + d.topic.id + (pn && pn > 1 ? '#post-' + pn : '');
    }
    return origin + '/notifications';
}

async function swPoll() {
    const st = await loadSwState();
    if (st.deadAt && Date.now() - st.deadAt < 6 * 3600 * 1000) return { ok: true, skipped: 'dead' };
    for (const origin of PICKCAT_ORIGINS) {
        let j;
        try {
            const r = await fetch(origin + '/api/v1/notifications?limit=8', {
                credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(12000)
            });
            if (r.status === 401 || r.status === 403) {
                // 跨站拿不到 Cookie，这条路走不通，记一次就停用，不要每 30 秒白请求
                st.deadAt = Date.now();
                await saveSwState();
                return { ok: true, skipped: 'no-cookie' };
            }
            if (!r.ok) continue;
            j = await r.json();
        } catch (e) { continue; }
        const items = (j && (j.items || j.notifications || j.data)) || [];
        if (!items.length) continue;
        const seenSet = new Set(st.seen);
        const fresh = [];
        items.forEach((it) => {
            const k = String(it && it.id || '');
            if (!k) return;
            if (!st.armed) { seenSet.add(k); return; }
            if (seenSet.has(k)) return;
            seenSet.add(k);
            if (it.readAt) return;
            fresh.push(it);
        });
        st.seen = Array.from(seenSet).slice(-200);
        if (!st.armed) { st.armed = true; await saveSwState(); return { ok: true, baseline: st.seen.length }; }
        await saveSwState();
        if (!fresh.length) return { ok: true, fresh: 0 };
        const payload = fresh.slice(0, 4).map((it) => {
            const t = swItemText(it);
            const d = (it.details && typeof it.details === 'object') ? it.details : {};
            const body = (d.excerpt || d.content || (d.topic && d.topic.title) || (d.post && d.post.title) || '').toString().slice(0, 180);
            return { id: String(it.id || ''), title: t.title, body: body || '点击查看详情', url: swItemUrl(it, origin), site: origin.replace(/^https:\/\//, '') };
        });
        return await showPushItems(payload);
    }
    return { ok: true, fresh: 0 };
}

try {
    chrome.runtime.onStartup.addListener(() => { nudgeAllTabs(); swPoll(); });
    chrome.runtime.onInstalled.addListener(() => { nudgeAllTabs(); swPoll(); });
} catch (e) { /* ignore */ }

function pushIcon() {
    // 用 PICKCAT 站点自己的 favicon（icons/site-logo.png），而不是插件图标
    try { return chrome.runtime.getURL('icons/site-logo.png'); } catch (e) { return undefined; }
}

// 通知 → 深链映射：点了要跳「那条回复/那个帖子」，不能一律跳消息中心
const PUSH_LINKS_KEY = 'pickcatPushLinks';
let pushLinks = {};

async function loadPushLinks() {
    try {
        const r = await chrome.storage.local.get([PUSH_LINKS_KEY]);
        const v = r && r[PUSH_LINKS_KEY];
        pushLinks = (v && typeof v === 'object') ? v : {};
    } catch (e) { pushLinks = {}; }
    return pushLinks;
}

function safePickcatUrl(u) {
    try {
        const s = String(u || '');
        if (!/^https:\/\/(shequ\.pickcat\.com|pickcat\.dao3\.fun)\//.test(s)) return PUSH_TARGET;
        return s;
    } catch (e) { return PUSH_TARGET; }
}

async function persistPushLinks() {
    try {
        const keys = Object.keys(pushLinks);
        if (keys.length > 120) {
            keys.slice(0, keys.length - 120).forEach((k) => { delete pushLinks[k]; });
        }
        await chrome.storage.local.set({ [PUSH_LINKS_KEY]: pushLinks });
    } catch (e) { /* ignore */ }
}

let pushSeenMem = null;         // 内存去重表（SW 存活期间权威，防多标签页并发重复弹）
let pushSeenReady = null;       // 首次从 storage 载入的 Promise

function loadPushSeen() {
    if (pushSeenReady) return pushSeenReady;
    pushSeenReady = (async () => {
        const set = new Set();
        try {
            const r = await chrome.storage.local.get([PUSH_SEEN_KEY]);
            const list = (r && Array.isArray(r[PUSH_SEEN_KEY])) ? r[PUSH_SEEN_KEY] : [];
            list.forEach((x) => set.add(String(x)));
        } catch (e) { /* ignore */ }
        pushSeenMem = set;
        return set;
    })();
    return pushSeenReady;
}

async function persistPushSeen() {
    try {
        const list = Array.from(pushSeenMem || []).slice(-200);
        await chrome.storage.local.set({ [PUSH_SEEN_KEY]: list });
    } catch (e) { /* ignore */ }
}

async function showPushItems(items) {
    if (!items || !items.length) return { ok: true, shown: 0 };
    await loadPushSeen();
    let shown = 0;
    for (const it of items) {
        const key = String(it.id || '');
        if (!key || pushSeenMem.has(key)) continue;
        pushSeenMem.add(key);            // 先占位，再 await，避免并发重复
        try {
            await chrome.notifications.create('pickcat-' + key, {
                type: 'basic',
                iconUrl: pushIcon(),
                title: String(it.title || 'PICKCAT 新消息').slice(0, 80),
                message: String(it.body || '点击查看详情').slice(0, 200),
                contextMessage: 'PICKCAT · ' + String(it.site || 'shequ.pickcat.com').slice(0, 40),
                priority: 2
            });
            pushLinks['pickcat-' + key] = {
                url: safePickcatUrl(it.url),
                action: String(it.action || ''),
                month: String(it.month || '')
            };
            shown += 1;
        } catch (e) { /* 系统关了通知权限时会失败，不阻断 */ }
    }
    await persistPushSeen();
    await persistPushLinks();
    return { ok: true, shown: shown };
}

try {
    chrome.notifications.onClicked.addListener(async (nid) => {
        if (!String(nid || '').startsWith('pickcat-')) return;
        await loadPushLinks();
        const entry = pushLinks[String(nid)] || '';
        const isObj = entry && typeof entry === 'object';
        const target = safePickcatUrl(isObj ? entry.url : entry);
        const action = isObj ? String(entry.action || '') : '';
        const month = isObj ? String(entry.month || '') : '';
        chrome.tabs.query({ url: PICKCAT_MATCHES }, (tabs) => {
            const list = tabs || [];
            const want = String(target || '');
            // 优先复用「同站点」的那个标签页，避免在旧域里打开新域链接
            const t = list.find((x) => want.indexOf(String(x.url || '').split('/').slice(0, 3).join('/')) === 0) || list[0];
            const dynOrigin = (() => {
                try { return new URL(String(t && t.url || '')).origin; } catch (e) { return PICKCAT_ORIGINS[0]; }
            })();
            if (t && t.id) {
                if (action === 'summary') {
                    // 月度总结已经存在页面里的设置面板里，只聚焦标签页并通知打开，不要重新导航丢当前页面
                    chrome.tabs.update(t.id, { active: true }).catch(() => {});
                    try { chrome.windows.update(t.windowId, { focused: true }); } catch (e) { /* ignore */ }
                    try {
                        chrome.tabs.sendMessage(t.id, { type: 'pickcat-open-summary', month: month }, () => {
                            const err = chrome.runtime.lastError;
                            if (err) {
                                // 页面里还没有 content script（扩展刚重载）时退回用深链打开
                                if (/Receiving end does not exist/i.test(String(err.message || ''))) {
                                    chrome.tabs.update(t.id, { url: dynOrigin + '/#pickcat-summary-' + month }).catch(() => {});
                                }
                            }
                        });
                    } catch (e) { /* ignore */ }
                } else {
                    chrome.tabs.update(t.id, { active: true, url: target }).catch(() => {});
                    try { chrome.windows.update(t.windowId, { focused: true }); } catch (e) { /* ignore */ }
                }
            } else {
                chrome.tabs.create({
                    url: (action === 'summary' && month) ? (PICKCAT_ORIGINS[0] + '/#pickcat-summary-' + month) : target
                }).catch(() => {});
            }
            try { chrome.notifications.clear(nid); } catch (e) { /* ignore */ }
        });
    });
} catch (e) { /* ignore */ }

/* ==========================================================================
   Kitten4 播放器扩展包：作品数据出口
   播放器沙盒页没有网络能力，content script 也跨不了域，所以固定走这里：
     作品号 → 官方作品信息 → 作品数据（.bcm4 JSON 文本）
   只允许编程猫自家域名，不带 Cookie。
   ========================================================================== */
const K4P_WORK_API = 'https://api-creation.codemao.cn/kitten/r2/work/player/load/';
const K4P_HOSTS = ['api-creation.codemao.cn', 'creation.bcmcdn.com', 'bcmcdn.com'];

function k4pHostAllowed(u) {
    const h = String(u.hostname || '');
    return K4P_HOSTS.some((x) => h === x || h.endsWith('.' + x));
}

async function handleK4pWork(id) {
    if (!/^\d{3,12}$/.test(String(id || ''))) return fail('作品号不合法');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    try {
        const metaRes = await fetch(K4P_WORK_API + id, {
            credentials: 'omit', cache: 'no-store', signal: ctrl.signal
        });
        if (!metaRes.ok) return fail('作品信息 HTTP ' + metaRes.status);
        const info = await metaRes.json();
        const urls = (info && info.source_urls) || [];
        if (!urls.length) return fail('作品不存在或不可公开访问');
        let dataUrl;
        try { dataUrl = new URL(urls[0]); } catch (e) { return fail('作品数据地址非法'); }
        if (dataUrl.protocol !== 'https:' || !k4pHostAllowed(dataUrl)) return fail('作品数据来自非白名单域名');
        const dataRes = await fetch(dataUrl.toString(), {
            credentials: 'omit', cache: 'no-store', signal: ctrl.signal
        });
        if (!dataRes.ok) return fail('作品数据 HTTP ' + dataRes.status);
        const text = await dataRes.text();
        if (text.length > 60 * 1024 * 1024) return fail('作品数据过大');
        return { ok: true, text: text, name: (info && info.name) || '' };
    } catch (e) {
        return fail((e && e.message) || e);
    } finally {
        clearTimeout(timer);
    }
}

/* ==========================================================================
   Kitten4 播放器扩展包：内核下载与缓存
   内核（约 4.8 MB）不随扩展打包，安装扩展包时才从官方 CDN 拉一次，
   存在扩展自己的 IndexedDB 里，之后离线可复用。
   ========================================================================== */
const K4P_DB = 'pickcatK4pKernel';
let k4pKernelTask = null;

function k4pOpenDb() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(K4P_DB, 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

function k4pDbRun(mode, fn) {
    return k4pOpenDb().then((db) => new Promise((resolve, reject) => {
        const tx = db.transaction('files', mode);
        const req = fn(tx.objectStore('files'));
        let value;
        if (req && typeof req === 'object') req.onsuccess = () => { value = req.result; };
        tx.oncomplete = () => { try { db.close(); } catch (e) {} resolve(value === undefined ? null : value); };
        tx.onerror = () => { try { db.close(); } catch (e) {} reject(tx.error); };
        tx.onabort = () => { try { db.close(); } catch (e) {} reject(tx.error); };
    }));
}

function k4pCacheGet(name) {
    return k4pDbRun('readonly', (store) => store.get(name));
}

function k4pCachePut(name, text) {
    return k4pDbRun('readwrite', (store) => store.put(text, name)).then(() => true);
}

async function k4pLoadKernel(force) {
    if (k4pKernelTask && !force) return k4pKernelTask;
    k4pKernelTask = (async () => {
        const meta = await (await fetch(chrome.runtime.getURL('packs/kitten-player.json'), { cache: 'no-store' })).json();
        const cdn = String(meta.cdn || '');
        const list = Array.isArray(meta.files) ? meta.files : [];
        if (!/^https:\/\//.test(cdn) || !list.length) throw new Error('内核清单不可用');
        const files = {};
        const missing = [];
        for (const name of list) {
            const hit = await k4pCacheGet(name).catch(() => null);
            if (typeof hit === 'string' && hit.length) files[name] = hit;
            else missing.push(name);
        }
        for (const name of missing) {
            const res = await fetch(cdn + name, { credentials: 'omit', cache: 'force-cache' });
            if (!res.ok) throw new Error('内核文件下载失败：' + name + '（HTTP ' + res.status + '）');
            const text = await res.text();
            if (!text) throw new Error('内核文件为空：' + name);
            files[name] = text;
            await k4pCachePut(name, text).catch(() => {});
        }
        return { ok: true, files: files, cached: missing.length === 0, version: String(meta.version || '') };
    })();
    k4pKernelTask.catch(() => { k4pKernelTask = null; });
    return k4pKernelTask;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'pickcat-push-items') {
        if (sender && sender.id && sender.id !== chrome.runtime.id) return false;
        showPushItems(msg.items).then(sendResponse, (e) => sendResponse(fail(e && e.message)));
        return true;
    }
    if (msg && msg.type === 'k4p-kernel') {
        if (sender && sender.id && sender.id !== chrome.runtime.id) return false;
        k4pLoadKernel(!!msg.force).then(sendResponse, (e) => sendResponse(fail(e && e.message)));
        return true;
    }
    if (msg && msg.type === 'k4p-work') {
        if (sender && sender.id && sender.id !== chrome.runtime.id) return false;
        handleK4pWork(msg.id).then(sendResponse, (e) => sendResponse(fail(e && e.message)));
        return true;
    }
    if (!msg || msg.type !== 'pickcat-net') return false;
    // 只接受来自本扩展页面的请求
    if (sender && sender.id && sender.id !== chrome.runtime.id) return false;
    handleNet(msg.payload || {}).then(sendResponse, (e) => sendResponse(fail(e && e.message)));
    return true;   // 异步回包
});
