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
const PUSH_TARGET = 'https://pickcat.dao3.fun/notifications';

try {
    chrome.alarms.create(PUSH_ALARM, { periodInMinutes: 0.5 });
} catch (e) { /* 老版本 Chrome 或权限缺失时忽略 */ }

try {
    chrome.alarms.onAlarm.addListener((alarm) => {
        if (!alarm || alarm.name !== PUSH_ALARM) return;
        // 隐藏标签页的 setInterval 会被降频到 1 分钟，这里主动催一次
        chrome.tabs.query({ url: 'https://pickcat.dao3.fun/*' }, (tabs) => {
            (tabs || []).forEach((tab) => {
                if (!tab.id) return;
                chrome.tabs.sendMessage(tab.id, { type: 'pickcat-poll-now' }).catch(() => {});
            });
        });
    });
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
        if (!/^https:\/\/pickcat\.dao3\.fun\//.test(s)) return PUSH_TARGET;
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
                contextMessage: 'PICKCAT · pickcat.dao3.fun',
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
        chrome.tabs.query({ url: 'https://pickcat.dao3.fun/*' }, (tabs) => {
            const t = (tabs || [])[0];
            if (t && t.id) {
                if (action === 'summary') {
                    // 月度总结已经存在页面里的设置面板里，只聚焦标签页并通知打开，不要重新导航丢当前页面
                    chrome.tabs.update(t.id, { active: true }).catch(() => {});
                    try { chrome.windows.update(t.windowId, { focused: true }); } catch (e) { /* ignore */ }
                    chrome.tabs.sendMessage(t.id, { type: 'pickcat-open-summary', month: month }).catch(() => {
                        // 页面里没有 content script（比如扩展刚重载）时退回用深链打开
                        chrome.tabs.update(t.id, { url: 'https://pickcat.dao3.fun/#pickcat-summary-' + month }).catch(() => {});
                    });
                } else {
                    chrome.tabs.update(t.id, { active: true, url: target }).catch(() => {});
                    try { chrome.windows.update(t.windowId, { focused: true }); } catch (e) { /* ignore */ }
                }
            } else {
                chrome.tabs.create({ url: action === 'summary' && month ? 'https://pickcat.dao3.fun/#pickcat-summary-' + month : target }).catch(() => {});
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
