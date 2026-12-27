console.log('🚀 pickcat PRO 已启动');

// ==========================================
// 模块 0：核心数据配置与通信
// ==========================================
let config = {
    hideCat: false,
    kitten4: false,
    shortcuts: [],
    categoryList: false,
    creationGrid: false,
    maskEnabled: false,
    bgUrl: '',
    bgBase64: '',
    bgMedia: null,
    cursorStyle: 'default',
    customCursor: '',
    widgets: [],
    glassSite: false,
    glassStyle: 'frosted',
};

function safeGetURL(path) {
    try {
        if (chrome.runtime && chrome.runtime.id) return chrome.runtime.getURL(path);
    } catch (e) { return path; }
    return path;
}

// 读取页面“显式声明”的主题，返回 'dark' | 'light' | null（没声明）
function detectExplicitTheme() {
    const roots = [];
    if (document.documentElement) roots.push(document.documentElement);
    if (document.body && document.body !== document.documentElement) roots.push(document.body);

    for (let i = 0; i < roots.length; i++) {
        const el = roots[i];
        try {
            if (el.classList.contains('dark')) return 'dark';
            if (el.classList.contains('light')) return 'light';

            const theme = (el.getAttribute('data-theme') || '').trim().toLowerCase();
            if (theme === 'dark') return 'dark';
            if (theme === 'light') return 'light';

            const colorMode = (el.getAttribute('data-color-mode') || '').trim().toLowerCase();
            if (colorMode === 'dark') return 'dark';
            if (colorMode === 'light') return 'light';
        } catch (e) { /* 忽略单个节点异常 */ }
    }

    // 没有 class / attribute 时，看 CSS 的 color-scheme（Tailwind v4、原生 dark: 常用）
    if (roots[0]) {
        try {
            const scheme = String(getComputedStyle(roots[0]).colorScheme || '').toLowerCase();
            if (scheme.includes('dark') && !scheme.includes('light')) return 'dark';
            if (scheme.includes('light') && !scheme.includes('dark')) return 'light';
        } catch (e) { /* 忽略 */ }
    }

    return null;
}

function isDarkMode() {
    let explicit = null;
    try { explicit = detectExplicitTheme(); } catch (e) { explicit = null; }

    // ★ 网站自己声明了主题，就听网站的；不再让系统深色覆盖网站的亮色
    if (explicit === 'dark') return true;
    if (explicit === 'light') return false;

    // 网站完全没声明主题，才跟随系统
    try {
        return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch (e) {
        return false;
    }
}

// ==========================================
// 模块 1：外观（背景、遮罩、指针）
// ==========================================
function injectCursorStyle(cursorStyle, customBase64) {
    let cursorStyleTag = document.getElementById('pickcat-cursor-style');
    if (!cursorStyle || cursorStyle === 'default') {
        if (cursorStyleTag) cursorStyleTag.remove();
        return;
    }
    if (!cursorStyleTag) {
        cursorStyleTag = document.createElement('style');
        cursorStyleTag.id = 'pickcat-cursor-style';
        document.head.appendChild(cursorStyleTag);
    }
    // custom 但没存自定义图时，直接当默认指针处理（否则会去请求不存在的 cursors/custom.png）
    if (cursorStyle === 'custom' && !customBase64) {
        if (cursorStyleTag) cursorStyleTag.remove();
        return;
    }
    let normal = cursorStyle === 'custom' ? customBase64 : safeGetURL(`cursors/${cursorStyle}.png`);
    cursorStyleTag.textContent = `
        html, body, div, span, p, h1, h2, h3, h4, h5, h6, li, ul, ol, table, tr, td, th, main, header, footer, section, article, textarea, input, a, button, [role="button"], select, option, summary, img, canvas, svg, video { cursor: url('${normal}'), auto !important; }
        a, a *, button, button *, [role="button"], .cursor-pointer, select, option, summary, [onclick], .btn { cursor: url('${normal}'), pointer !important; }
        input, textarea, [contenteditable="true"], p, span, .prose, .markdown-body { cursor: url('${normal}'), text !important; }
    `;
}

// ==========================================
// 自适应剥离站点「大背景层」
// 站点每次改版都会换容器类名（2026-10 的新版把背景画在
// div.flex.min-h-[var(--page-scroll-height,100dvh)]...bg-muted 上，
// 老的 body / #root / .min-h-dvh 全都不匹配了），所以不再靠写死选择器，
// 改成按「尺寸 + 实际计算出的背景」现场判定：占屏幕 ≥70% 宽、≥50% 高
// 且真的画了底色/背景图的元素才打标记，CSS 只对带标记的元素透明化。
// 标记是纯 attribute，随时可整批摘掉，不动任何 React 节点。
// ==========================================
const BG_STRIP_ATTR = 'data-pickcat-bg-strip';
let bgStripActive = false;
let bgStripObserver = null;
let bgStripTimer = 0;

function ensureBgStripStyle() {
    let st = document.getElementById('pickcat-bg-strip-style');
    if (!st) {
        st = document.createElement('style');
        st.id = 'pickcat-bg-strip-style';
        st.textContent = `[${BG_STRIP_ATTR}="1"] { background-color: transparent !important; background-image: none !important; }`;
        (document.head || document.documentElement).appendChild(st);
    }
}

function contentRoot() {
    return document.querySelector('main') ||
        document.querySelector('#__nuxt') ||
        document.querySelector('article') ||
        document.body;
}

function stripBigBackgrounds() {
    if (!bgStripActive || !document.body) return 0;
    let hits = 0;
    let node = contentRoot();
    while (node && node !== document.documentElement) {
        const parent = node.parentElement;
        if (!parent || parent === document.documentElement) break;
        if (parent.id === 'pickcat-settings-host' || parent.id === 'pickcat-ws-toast') {
            node = parent;
            continue;
        }
        const s = getComputedStyle(parent);
        const bgc = s.backgroundColor;
        const paints = (bgc && bgc !== 'rgba(0, 0, 0, 0)' && bgc !== 'transparent')
            || (s.backgroundImage && s.backgroundImage !== 'none');
        const bf = s.backdropFilter || s.webkitBackdropFilter;
        const isBlur = !!(bf && bf !== 'none');
        const isOverlay = s.position === 'fixed';
        let alpha = 1;
        const mA = /rgba?\(([^)]+)\)/.exec(bgc || '');
        if (mA) {
            const parts = mA[1].split(',');
            if (parts.length >= 4) alpha = parseFloat(parts[3]);
        }
        const isDim = bgc && bgc !== 'transparent' && bgc.indexOf('rgba(') === 0 && alpha < 0.9;
        if (paints && !isBlur && !isOverlay && !isDim) {
            if (parent.getAttribute(BG_STRIP_ATTR) !== '1') {
                parent.setAttribute(BG_STRIP_ATTR, '1');
                hits++;
            }
        }
        node = parent;
    }
    return hits;
}

function scheduleBgStrip(delay) {
    if (bgStripTimer) clearTimeout(bgStripTimer);
    bgStripTimer = setTimeout(() => {
        bgStripTimer = 0;
        try { stripBigBackgrounds(); } catch (e) { /* 布局未就绪时忽略 */ }
    }, typeof delay === 'number' ? delay : 600);
}

function stopBgStrip() {
    bgStripActive = false;
    if (bgStripTimer) { clearTimeout(bgStripTimer); bgStripTimer = 0; }
    if (bgStripObserver) {
        try { bgStripObserver.disconnect(); } catch (e) { /* ignore */ }
        bgStripObserver = null;
    }
    const marked = document.querySelectorAll('[' + BG_STRIP_ATTR + ']');
    for (let i = 0; i < marked.length; i++) marked[i].removeAttribute(BG_STRIP_ATTR);
    const st = document.getElementById('pickcat-bg-strip-style');
    if (st) st.remove();
}

function startBgStrip() {
    ensureBgStripStyle();
    bgStripActive = true;
    // 站点是 SPA，首屏/hydrate/换页都可能晚一步才画出背景层，多打几枪
    [0, 400, 1200, 2600].forEach((d) => {
        setTimeout(() => { if (bgStripActive) { try { stripBigBackgrounds(); } catch (e) { /* ignore */ } } }, d);
    });
    if (!bgStripObserver && document.body) {
        bgStripObserver = new MutationObserver(() => {
            if (bgStripActive) scheduleBgStrip(600);
        });
        bgStripObserver.observe(document.body, { childList: true, subtree: true });
    }
}

// ==========================================
// 动态背景：GIF / 视频
// 静态图走 html 的 background-image；GIF 直链本来就会自己循环，也走背景图。
// 但视频（以及本地上传、被压缩会丢帧的 GIF）必须是真的 DOM 节点，
// 所以这里统一铺一层 fixed 媒体层：视频静音 + 自动循环，GIF 用 <img> 自动循环。
// 本地文件存 IndexedDB（不占 chrome.storage 配额，也不进设置包）。
// ==========================================
const BG_MEDIA_DB = 'pickcat-bg-media';
const BG_MEDIA_STORE = 'files';
const BG_MEDIA_KEY = 'bg';
const BG_MEDIA_LAYER_ID = 'pickcat-bg-media-layer';
let bgMediaPlayUrl = '';
let bgMediaCur = null;
let bgMediaObjectUrl = '';
let bgMediaWatchTimer = 0;

function bgMediaParse(raw) {
    let o = raw;
    if (typeof raw === 'string') {
        if (!raw) return null;
        try { o = JSON.parse(raw); } catch (e) { return null; }
    }
    if (!o || typeof o !== 'object') return null;
    const kind = o.kind === 'video' ? 'video' : (o.kind === 'gif' ? 'gif' : '');
    if (!kind) return null;
    return {
        kind,
        src: o.src === 'idb' ? 'idb' : 'url',
        url: typeof o.url === 'string' ? o.url : '',
        name: typeof o.name === 'string' ? o.name : '',
        size: Number(o.size) || 0
    };
}

// 从地址猜类型：站内图床的 /api/v1/files/xxx 没有扩展名，猜不出来就返回空
function mediaKindFromUrl(u) {
    const t = String(u || '').split('#')[0].split('?')[0].toLowerCase();
    if (/\.gif$/.test(t)) return 'gif';
    if (/\.(mp4|webm|ogv|ogg|m4v|mov)$/.test(t)) return 'video';
    return '';
}

function bgMediaDb() {
    return new Promise((resolve, reject) => {
        let req;
        try { req = indexedDB.open(BG_MEDIA_DB, 1); } catch (e) { reject(e); return; }
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(BG_MEDIA_STORE)) db.createObjectStore(BG_MEDIA_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('indexedDB 打不开'));
    });
}

function bgMediaIdb(op, payload) {
    return bgMediaDb().then((db) => new Promise((resolve, reject) => {
        let tx;
        try { tx = db.transaction(BG_MEDIA_STORE, op === 'get' ? 'readonly' : 'readwrite'); } catch (e) { reject(e); return; }
        const store = tx.objectStore(BG_MEDIA_STORE);
        let req;
        if (op === 'get') req = store.get(BG_MEDIA_KEY);
        else if (op === 'put') req = store.put(payload, BG_MEDIA_KEY);
        else req = store.delete(BG_MEDIA_KEY);
        tx.oncomplete = () => { try { db.close(); } catch (e) { /* ignore */ } };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('indexedDB 读写失败'));
    }));
}

function ensureBgMediaStyle() {
    let st = document.getElementById('pickcat-bg-media-style');
    if (st) return st;
    st = document.createElement('style');
    st.id = 'pickcat-bg-media-style';
    st.textContent = `
        #${BG_MEDIA_LAYER_ID} { position: fixed !important; inset: 0 !important; z-index: -1 !important; pointer-events: none !important; overflow: hidden !important; display: none; }
        #${BG_MEDIA_LAYER_ID}[data-on="1"] { display: block !important; }
        #${BG_MEDIA_LAYER_ID} video, #${BG_MEDIA_LAYER_ID} img { width: 100% !important; height: 100% !important; object-fit: cover !important; object-position: center !important; display: block !important; }
        #${BG_MEDIA_LAYER_ID}::after { content: ''; position: absolute; inset: 0; pointer-events: none; background: transparent; }
        #${BG_MEDIA_LAYER_ID}[data-mask="1"]::after { background: var(--pickcat-bg-media-mask, rgba(15, 15, 15, 0.85)); }
    `;
    (document.head || document.documentElement).appendChild(st);
    return st;
}

function bgMediaLayer() {
    let el = document.getElementById(BG_MEDIA_LAYER_ID);
    if (!el) {
        ensureBgMediaStyle();
        el = document.createElement('div');
        el.id = BG_MEDIA_LAYER_ID;
        (document.body || document.documentElement).appendChild(el);
    }
    return el;
}

function stopBgMediaWatch() {
    if (bgMediaWatchTimer) { clearInterval(bgMediaWatchTimer); bgMediaWatchTimer = 0; }
}

function clearBgMediaLayer() {
    stopBgMediaWatch();
    const el = document.getElementById(BG_MEDIA_LAYER_ID);
    if (el) el.remove();
    if (bgMediaObjectUrl) {
        try { URL.revokeObjectURL(bgMediaObjectUrl); } catch (e) { /* ignore */ }
        bgMediaObjectUrl = '';
    }
}

function applyBgMediaLayer(media, playUrl, maskEnabled) {
    if (!media || !playUrl) return false;
    const el = bgMediaLayer();
    const sig = media.kind + '|' + playUrl;
    if (el.getAttribute('data-sig') !== sig) {
        el.textContent = '';
        if (media.kind === 'video') {
            const v = document.createElement('video');
            v.muted = true;
            v.defaultMuted = true;
            v.loop = true;
            v.autoplay = true;
            v.playsInline = true;
            v.preload = 'auto';
            v.setAttribute('muted', '');
            v.setAttribute('autoplay', '');
            v.setAttribute('loop', '');
            v.setAttribute('playsinline', '');
            v.setAttribute('disablepictureinpicture', '');
            v.src = playUrl;
            el.appendChild(v);
        } else {
            const img = document.createElement('img');
            img.alt = '自定义动态背景';
            img.src = playUrl;
            el.appendChild(img);
        }
        el.setAttribute('data-sig', sig);
    }
    el.setAttribute('data-on', '1');
    el.setAttribute('data-mask', maskEnabled ? '1' : '0');
    el.style.setProperty('--pickcat-bg-media-mask', isDarkMode() ? 'rgba(15, 15, 15, 0.85)' : 'rgba(255, 255, 255, 0.85)');

    const v = el.querySelector('video');
    if (v) {
        const kick = () => {
            const p = v.play();
            if (p && typeof p.catch === 'function') p.catch(() => { /* 需要用户手势时静默失败，巡检会再试 */ });
        };
        kick();
        if (v.readyState < 2) v.addEventListener('loadeddata', kick, { once: true });
        // 站点换页/重建节点或系统省电策略都可能把视频按暂停，轻量巡检兜住
        stopBgMediaWatch();
        bgMediaWatchTimer = setInterval(() => {
            if (!v.isConnected) { stopBgMediaWatch(); return; }
            if (document.hidden) return;
            if (v.paused) kick();
        }, 3000);
    }
    return true;
}

// 按配置解析出可播放地址：远程直接用，本地从 IndexedDB 取 Blob 造 objectURL
function resolveBgMedia(done) {
    const media = config.bgMedia;
    if (!media) {
        bgMediaCur = null;
        bgMediaPlayUrl = '';
        done('');
        return;
    }
    if (media.src === 'url') {
        const u = media.url ? normalizeImgInput(media.url) : '';
        if (!u) {
            bgMediaCur = null;
            bgMediaPlayUrl = '';
            done('empty');
            return;
        }
        bgMediaCur = media;
        bgMediaPlayUrl = u;
        done('');
        return;
    }
    bgMediaIdb('get').then((rec) => {
        if (!rec || !rec.blob) {
            bgMediaCur = null;
            bgMediaPlayUrl = '';
            done('missing');
            return;
        }
        // 同一个本地文件（名字和大小都没变）就复用已造好的 objectURL，避免重复读盘和闪一下
        if (bgMediaObjectUrl && bgMediaCur && bgMediaCur.src === 'idb' &&
            bgMediaCur.name === media.name && bgMediaCur.size === media.size) {
            bgMediaCur = media;
            bgMediaPlayUrl = bgMediaObjectUrl;
            done('');
            return;
        }
        if (bgMediaObjectUrl) {
            try { URL.revokeObjectURL(bgMediaObjectUrl); } catch (e) { /* ignore */ }
        }
        bgMediaObjectUrl = URL.createObjectURL(rec.blob);
        bgMediaCur = media;
        bgMediaPlayUrl = bgMediaObjectUrl;
        done('');
    }).catch(() => {
        bgMediaCur = null;
        bgMediaPlayUrl = '';
        done('error');
    });
}

function applyBackground(bgUrl, bgBase64, maskEnabled) {
    let finalUrl = bgBase64 ? bgBase64 : bgUrl;
    // 动态背景（GIF / 视频）优先：铺一层真实媒体节点并让静态图背景让位
    const mediaOk = applyBgMediaLayer(bgMediaCur, bgMediaPlayUrl, maskEnabled);
    if (!mediaOk && document.getElementById(BG_MEDIA_LAYER_ID)) clearBgMediaLayer();
    // 关键：只有真的设了自定义背景，才允许把站点的背景层扒掉。
    // 否则（没设背景时）连 .bg-canvas 这种装饰层一起被 background-image:none 干掉，
    // 会导致「隐藏大猫」开关怎么切都看不到猫。
    const hasBg = mediaOk || !!(finalUrl && String(finalUrl).trim().length >= 5);

    if (!hasBg || mediaOk) {
        document.documentElement.style.removeProperty('background-image');
        document.documentElement.style.removeProperty('background-size');
        document.documentElement.style.removeProperty('background-position');
        document.documentElement.style.removeProperty('background-attachment');
        document.documentElement.style.removeProperty('background-repeat');
    } else {
        // 主题包支持纯 CSS 渐变（不走图床，零请求、零字节）
        const isGradient = /^(repeating-)?(linear|radial|conic)-gradient\(/i.test(String(finalUrl).trim());
        let finalBgImage = isGradient ? String(finalUrl).trim() : `url('${finalUrl}')`;
        if (maskEnabled) {
            const isDark = isDarkMode();
            const maskColor = isDark ? 'rgba(15, 15, 15, 0.85)' : 'rgba(255, 255, 255, 0.85)';
            finalBgImage = `linear-gradient(${maskColor}, ${maskColor}), ${isGradient ? String(finalUrl).trim() : `url('${finalUrl}')`}`;
        }
        document.documentElement.style.setProperty('background-image', finalBgImage, 'important');
        document.documentElement.style.setProperty('background-size', 'cover', 'important');
        document.documentElement.style.setProperty('background-position', 'center', 'important');
        document.documentElement.style.setProperty('background-attachment', 'fixed', 'important');
        document.documentElement.style.setProperty('background-repeat', 'no-repeat', 'important');
    }
    let style = document.getElementById('pickcat-custom-theme-style');
    if (!style) {
        style = document.createElement('style');
        style.id = 'pickcat-custom-theme-style';
        document.head.appendChild(style);
    }
    style.textContent = `
        ${hasBg ? `body { background-color: transparent !important; background-image: none !important; }` : ''}
        .pickcat-grid-layout { display: grid !important; grid-template-columns: repeat(2, minmax(0, 1fr)) !important; gap: 12px !important; width: 100% !important; }
        .pickcat-category-listified { display: flex !important; flex-direction: column !important; gap: 12px !important; width: 100% !important; }
        [data-pickcat-hidden] { display: none !important; }
    `;

    // 站点的大背景层靠「现场判定」处理，别写死类名（站点一改版就失效）
    if (hasBg) {
        // 已经在跑就只补一枪，别每次都重建 observer / 重排 4 个定时器
        if (bgStripActive) scheduleBgStrip(0);
        else startBgStrip();
    } else {
        stopBgStrip();
    }
}

// 站点 2026-12 从 pickcat.dao3.fun 换到了 shequ.pickcat.com（旧域名仍会跳转），
// 站内图床/接口一律按当前实际 origin 拼，别写死旧域名。
const SITE_ORIGIN = /(^|\.)pickcat\.(com|dao3\.fun)$/i.test(location.hostname)
    ? location.origin
    : 'https://pickcat.dao3.fun';

// 把用户贴进来的东西变成能直接用的图片地址：直链 / 站内图床 / 只贴图片 ID / data URI / CSS 值
function normalizeImgInput(v) {
    let t = String(v == null ? '' : v).trim();
    if (!t) return '';
    t = t.replace(/^[<"'\s]+|[>"'\s]+$/g, '').trim();
    if (!t) return '';
    if (/^data:image\//i.test(t)) return t;
    const md = t.match(/^!?\[([^\]\s]{6,})\]$/);
    if (md) t = md[1];
    if (/^(repeating-)?(linear|radial|conic)-gradient\(/i.test(t)) return t;
    if (/^url\(/i.test(t)) return t;
    if (/^#[0-9a-fA-F]{3,8}$/.test(t)) return t;
    if (/^(rgba?|hsla?|oklch|oklab|lab|lch|color)\(/i.test(t)) return t;
    const m = t.match(/^(?:https?:\/\/(?:www\.)?pickcat\.dao3\.fun)?\/?(?:api\/v1\/)?files\/([A-Za-z0-9_-]{6,})\/?$/i);
    if (m) return SITE_ORIGIN + '/api/v1/files/' + m[1];
    if (/^[A-Za-z0-9_-]{6,}$/.test(t) && t.indexOf('.') < 0) return SITE_ORIGIN + '/api/v1/files/' + t;
    if (/^\/\//.test(t)) return 'https:' + t;
    if (/^\//.test(t)) return SITE_ORIGIN + t;
    if (!/^https?:\/\//i.test(t)) return 'https://' + t;
    return t;
}

function logoValueText(v) {
    const t = String(v || '');
    if (!t) return '未设置';
    if (t.startsWith('data:')) return '已设置（上传的图片）';
    if (t.indexOf('/api/v1/files/') >= 0) return '已设置（站内图床）';
    return '已设置（外部链接）';
}

function logoPair() {
    const single = normalizeImgInput(config.logo || '');
    if (!config.logoSplit) return { light: single, dark: single };
    const L = normalizeImgInput(config.logoLight || config.logoDark || config.logo || '');
    const D = normalizeImgInput(config.logoDark || config.logoLight || config.logo || '');
    return { light: L, dark: D };
}

function compressImageFile(file, maxWidth, cb) {
    if (!file) { cb(''); return; }
    const reader = new FileReader();
    reader.onload = (ev) => {
        const img = new Image();
        img.onload = () => {
            try {
                const canvas = document.createElement('canvas');
                const limit = maxWidth || 512;
                let width = img.width, height = img.height;
                if (width > limit) { height = Math.round((height * limit) / width); width = limit; }
                canvas.width = width; canvas.height = height;
                canvas.getContext('2d').drawImage(img, 0, 0, width, height);
                cb(canvas.toDataURL('image/png'));
            } catch (e) { cb(''); }
        };
        img.onerror = () => cb('');
        img.src = ev.target.result;
    };
    reader.onerror = () => cb('');
    reader.readAsDataURL(file);
}

// 替换站点左上角 PICKCAT logo。
// 站点新版品牌区是「猫头标 + PICKCAT 字标」两张 <img>（pickcat-header-mark.png / pickcat-wordmark.svg），
// 旧版是单张 pickcat-logo 图，所以这里两种都认：
//   1) 旧版单图：直接换 src，原 src 存储在属性里以便还原；
//   2) 新版品牌区：整块换成一张自定义图（其余子节点用 CSS 隐藏），关闭后原样还原。
// SPA 会随路由 / 主题重渲染，observer 每轮都重新扫一遍。
const BRAND_LOGO_ATTR = 'data-pickcat-brand';
const BRAND_LOGO_IMG = 'data-pickcat-logo';

function logoStyleNode() {
    let st = document.getElementById('pickcat-logo-style');
    if (!st) {
        st = document.createElement('style');
        st.id = 'pickcat-logo-style';
        (document.head || document.documentElement).appendChild(st);
    }
    const css = 'img[' + BRAND_LOGO_IMG + ']{object-fit:contain !important;}' +
        'a[' + BRAND_LOGO_ATTR + '="1"] > :not(img[' + BRAND_LOGO_IMG + ']){display:none !important;}';
    if (st.textContent !== css) st.textContent = css;
    return st;
}

/**
 * 找站点品牌链接（页头 / 扩展顶栏里的那个）。站点改版很频繁，单靠 aria-label 容易失手，
 * 因此按可信度逐级兜底：
 *   1) aria-label="PICKCAT 首页"
 *   2) 页头里第一个「指向 /、不含文字、内部有 img/svg」的链接
 *   3) 页头里的站点品牌图（/images/brand/* 或旧 pickcat-logo）往上找最近的 <a>
 *   4) 已经搬进扩展顶栏的首页链接
 */
function brandAnchors() {
    const set = new Set();
    const add = (el) => { if (el && el.tagName === 'A') set.add(el); };

    document.querySelectorAll('a[aria-label="PICKCAT 首页"]').forEach(add);

    document.querySelectorAll('header a[href="/"], #pickcat-pro-bar a[href="/"]').forEach((a) => {
        if ((a.textContent || '').trim()) return;
        if (a.querySelector('img, svg')) add(a);
    });

    document.querySelectorAll(
        'img[src*="/images/brand/"], img[src*="pickcat-logo"], img[src*="pickcat-header-mark"], img[src*="pickcat-wordmark"]'
    ).forEach((img) => {
        const a = img.closest('a');
        if (!a) return;
        if (!a.closest('header') && !a.closest('#pickcat-pro-bar')) return;
        add(a);
    });

    return Array.from(set);
}

function applyLogo() {
    const pair = (config.logoOn === false) ? { light: '', dark: '' } : logoPair();
    const L = (pair.light && String(pair.light).trim()) || '';
    const D = (pair.dark && String(pair.dark).trim()) || '';
    const any = L || D;
    const want = isDarkMode() ? (D || L) : (L || D);

    // —— 旧版单张 logo 图 ——
    const OLD_SEL = 'a[href="/"] img[src*="pickcat-logo"], img[src*="pickcat-logo"]';
    document.querySelectorAll(OLD_SEL + ', img[' + BRAND_LOGO_IMG + ']').forEach((img) => {
        if (img.closest('a[' + BRAND_LOGO_ATTR + '="1"]')) return;   // 新版品牌区里的自绘图不在这里处理
        if (!any) {
            const orig = img.getAttribute('data-pickcat-orig-src');
            if (orig !== null) {
                img.setAttribute('src', orig);
                img.removeAttribute('data-pickcat-orig-src');
                img.removeAttribute(BRAND_LOGO_IMG);
                img.style.objectFit = '';
            }
            return;
        }
        if (!img.hasAttribute('data-pickcat-orig-src')) img.setAttribute('data-pickcat-orig-src', img.getAttribute('src') || '');
        img.setAttribute(BRAND_LOGO_IMG, '1');
        const orig = String(img.getAttribute('data-pickcat-orig-src') || '').toLowerCase();
        const wantDark = orig.indexOf('dark') >= 0 && orig.indexOf('light') < 0;
        const v = wantDark ? (D || L) : (L || D);
        if (v && img.getAttribute('src') !== v) {
            img.removeAttribute('srcset');
            img.removeAttribute('sizes');
            img.setAttribute('src', v);
        }
        img.style.objectFit = 'contain';
    });

    // —— 新版品牌区：整块替换 ——
    brandAnchors().forEach((anchor) => {
        if (!any) {
            anchor.removeAttribute(BRAND_LOGO_ATTR);
            const own = anchor.querySelector('img[' + BRAND_LOGO_IMG + ']');
            if (own) own.remove();
            return;
        }
        anchor.setAttribute(BRAND_LOGO_ATTR, '1');
        let own = anchor.querySelector('img[' + BRAND_LOGO_IMG + ']');
        if (!own) {
            own = document.createElement('img');
            own.setAttribute(BRAND_LOGO_IMG, '1');
            own.setAttribute('alt', '');
            own.style.cssText = 'height:32px;width:auto;max-width:180px;max-height:32px;object-fit:contain;display:block;';
            anchor.appendChild(own);
        }
        if (want && own.getAttribute('src') !== want) own.setAttribute('src', want);
    });

    const st = document.getElementById('pickcat-logo-style');
    if (!any) { if (st) st.remove(); return; }
    logoStyleNode();
}

// 全站磨砂玻璃 / 通透玻璃：整站背景光感 + 卡片玻璃化（圆角 / 悬停升起 / 光标随手光晕）
// 评论区改成整块玻璃罩住，单条评论不再各自一块玻璃
const GLASS_CARD_ATTR = 'data-pc-card';
const GLASS_ZONE_ATTR = 'data-pc-comments';
let glassZoneTimer = 0;
let glassGlowCard = null;
let glassGlowRaf = 0;
let glowTimer = 0;

// 给「主内容卡片」打标记，给「整个评论区」打标记；评论内的 article 不参与玻璃
function markGlassZones() {
    const path = String(location.pathname || '');
    document.documentElement.setAttribute('data-pc-page',
        path.startsWith('/profile') ? 'profile'
        : path.startsWith('/notifications') ? 'notice'
        : path.startsWith('/creator') ? 'creator'
        : path.startsWith('/forum/editor') ? 'editor'
        : path.startsWith('/forum/post') ? 'post'
        : 'other');
    document.querySelectorAll('section.mt-12').forEach((sec) => {
        if (sec.getAttribute(GLASS_ZONE_ATTR) === '1') return;
        const head = sec.firstElementChild;
        const headText = head ? String(head.textContent || '').slice(0, 40) : '';
        if (sec.querySelector('article') && (/评论|回复|comment/i.test(headText) || sec.querySelector('div[class*="reply-composer"]'))) sec.setAttribute(GLASS_ZONE_ATTR, '1');
    });
    // 创作者中心（帖子管理 / 作品管理 / 合集管理 / 创作百科）：侧栏、工具条、列表项全是
    // bg-default 的圆角块，没有 article，所以要按它们自己的结构单独认一遍
    if (path.startsWith('/creator')) {
        document.querySelectorAll('main [data-slot="root"], main [class*="ui-card"], main li[class*="bg-default"][class*="rounded"], main div[class*="bg-default"][class*="rounded-lg"]').forEach((el) => {
            if (el.closest('[' + GLASS_ZONE_ATTR + ']')) return;
            // 只认最外层：列表项里还会套一层同样带 bg-default 的 div，套两层玻璃会发白
            if (el.parentElement && el.parentElement.closest('[' + GLASS_CARD_ATTR + ']')) return;
            if (!el.offsetHeight) return;
            if (!el.hasAttribute(GLASS_CARD_ATTR)) el.setAttribute(GLASS_CARD_ATTR, '1');
        });
    }
    // 消息通知页：右侧每条消息卡片玻璃化
    if (path.startsWith('/notifications')) {
        document.querySelectorAll('main div[class*="gap-3"] > section').forEach((s) => {
            if ((s.className || '').toString().indexOf('bg-default') >= 0 && !s.hasAttribute(GLASS_CARD_ATTR)) s.setAttribute(GLASS_CARD_ATTR, '1');
        });
    }
    document.querySelectorAll('article').forEach((a) => {
        if (a.closest('[' + GLASS_ZONE_ATTR + ']')) {
            if (a.hasAttribute(GLASS_CARD_ATTR)) a.removeAttribute(GLASS_CARD_ATTR);
        } else if (!a.hasAttribute(GLASS_CARD_ATTR)) {
            a.setAttribute(GLASS_CARD_ATTR, '1');
        }
    });
    // 作品卡（封面图铺满）：也给玻璃与随手光团，光团走一层很淡的覆盖光斑，
    // 否则 background-image 会被封面图整个盖掉，看不到任何高光
    document.querySelectorAll('main a[href*="/works/"]').forEach((a) => {
        if (!a.offsetHeight || !a.querySelector('img')) return;
        if (!a.hasAttribute(GLASS_CARD_ATTR)) a.setAttribute(GLASS_CARD_ATTR, '1');
        if (!a.hasAttribute('data-pc-work')) a.setAttribute('data-pc-work', '1');
    });
}

function startGlassZones() {
    markGlassZones();
    if (glassZoneTimer) return;
    glassZoneTimer = setInterval(() => {
        if (document.visibilityState === 'hidden') return;
        markGlassZones();
    }, 1500);
}

function bindGlassGlow() {
    if (window.__pickcatGlassGlow) return;
    window.__pickcatGlassGlow = true;
    let curX = 50;
    let curY = 50;
    let tgtX = 50;
    let tgtY = 50;
    let phase = 0;
    let idleMs = 0;          // 指针静止多久了：只有停下才让光团自己游走
    let lastPX = -1;
    let lastPY = -1;
    const stopGlow = () => {
        if (glowTimer) { clearTimeout(glowTimer); glowTimer = 0; }
    };
    // 指针位置 → 卡片内百分比。中间区域 1:1 跟随（触碰感），只在最外侧 4% 内收，避免高光顶到描边
    const mapPos = (card, cx, cy) => {
        const r = card.getBoundingClientRect();
        const w = r.width || 1;
        const h = r.height || 1;
        let px = (cx - r.left) / w;
        let py = (cy - r.top) / h;
        px = Math.max(0.04, Math.min(0.96, px));
        py = Math.max(0.04, Math.min(0.96, py));
        return [px * 100, py * 100];
    };
    const glowTick = () => {
        glowTimer = 0;
        const card = glassGlowCard;
        if (!card || !card.isConnected) { stopGlow(); return; }
        const idle = idleMs >= 200;
        if (idle) phase += 0.05;
        const driftX = idle ? Math.sin(phase) * 1.2 : 0;
        const driftY = idle ? Math.cos(phase * 0.8) * 1.0 : 0;
        const ease = idle ? 0.16 : 0.34;      // 移动时跟得紧，静止后变柔，才敢自己漂
        curX += (tgtX - curX) * ease;
        curY += (tgtY - curY) * ease;
        card.style.setProperty('--pcg-mx', (curX + driftX).toFixed(2) + '%');
        card.style.setProperty('--pcg-my', (curY + driftY).toFixed(2) + '%');
        idleMs += 16;
        glowTimer = setTimeout(glowTick, 16);
    };
    const glowMove = (e) => {
        const x = e.clientX;
        const y = e.clientY;
        if (typeof x !== 'number' || (x === lastPX && y === lastPY)) return;
        lastPX = x;
        lastPY = y;
        const card = e.target && e.target.closest ? e.target.closest('[' + GLASS_CARD_ATTR + ']') : null;
        if (card !== glassGlowCard) {
            // 换卡时直接把光团落到指针所在位置：以前是重置到 50% 再往回追，看起来就是
            // 「指针贴边时猛飘到别处又闪回来」，现在从第一帧就贴在指针下
            if (card) {
                const p = mapPos(card, x, y);
                curX = p[0];
                curY = p[1];
                tgtX = p[0];
                tgtY = p[1];
                idleMs = 0;
                phase = 0;
                card.style.setProperty('--pcg-mx', curX.toFixed(2) + '%');
                card.style.setProperty('--pcg-my', curY.toFixed(2) + '%');
            }
            glassGlowCard = card;
            // 离开卡片不擦位置：亮度由 :hover 的 --pcg-glow-a 淡出，位置留着，回来时不会闪
        }
        if (!card) { stopGlow(); return; }
        const p = mapPos(card, x, y);
        tgtX = p[0];
        tgtY = p[1];
        idleMs = 0;
        if (!glowTimer) glowTimer = setTimeout(glowTick, 16);
    };
    document.addEventListener('pointermove', glowMove, { passive: true });
    document.addEventListener('mousemove', glowMove, { passive: true });
}

function applyGlassSite(enabled, bgUrl, bgBase64, glassStyle) {
    const STYLE_ID = 'pickcat-glass-site-style';
    let style = document.getElementById(STYLE_ID);
    if (!enabled) {
        if (style) style.remove();
        document.documentElement.removeAttribute('data-pc-glass');
        document.querySelectorAll('[' + GLASS_CARD_ATTR + ']').forEach((el) => el.removeAttribute(GLASS_CARD_ATTR));
        document.querySelectorAll('[' + GLASS_ZONE_ATTR + ']').forEach((el) => el.removeAttribute(GLASS_ZONE_ATTR));
        if (glassZoneTimer) { clearInterval(glassZoneTimer); glassZoneTimer = 0; }
        return;
    }
    const mode = glassStyle === 'clear' ? 'clear' : 'frosted';
    document.documentElement.setAttribute('data-pc-glass', mode);
    // 历史上可能残留多份同 id 的样式（旧版本 append 到过 body），只留一份，
    // 否则后面的旧表会盖住新表：切磨砂 / 通透看着没反应，刷新才对
    const dupes = document.querySelectorAll('#' + STYLE_ID);
    if (dupes.length > 1) {
        for (let i = 1; i < dupes.length; i++) dupes[i].remove();
    }
    style = document.getElementById(STYLE_ID);

    const hasBg = !!bgMediaPlayUrl || !!(bgBase64 && String(bgBase64).trim().length >= 5) || !!(bgUrl && String(bgUrl).trim().length >= 5);
    const isDark = isDarkMode();

    if (!style) {
        style = document.createElement('style');
        style.id = STYLE_ID;
    }
    if (style.parentNode !== document.head) document.head.appendChild(style);

    const blobsLight = `
 radial-gradient(70% 50% at 10% 6%, rgba(96,145,255,.32), transparent 62%),
 radial-gradient(60% 50% at 92% 10%, rgba(255,120,205,.24), transparent 62%),
 radial-gradient(70% 60% at 50% 108%, rgba(90,238,196,.26), transparent 62%),
 radial-gradient(50% 45% at 82% 70%, rgba(255,205,110,.20), transparent 64%),
 linear-gradient(180deg,#f6f9ff,#edf2fb)`;
    const blobsDark = `
 radial-gradient(70% 50% at 10% 6%, rgba(70,120,235,.50), transparent 62%),
 radial-gradient(60% 50% at 92% 10%, rgba(165,70,160,.42), transparent 62%),
 radial-gradient(70% 60% at 50% 108%, rgba(0,168,160,.38), transparent 62%),
 radial-gradient(50% 45% at 82% 70%, rgba(120,90,220,.36), transparent 64%),
 linear-gradient(180deg,#0d1220,#090d16)`;

    // 背景层只做一层极淡的提亮 / 压暗，不再自带模糊：
    // 「背景高斯模糊」是独立开关（applyBgBlur），开不开玻璃都能单独用
    const bgLayer = hasBg
        ? (isDark
            ? 'background:rgba(10,14,24,.14);'
            : 'background:rgba(255,255,255,.10);')
        : 'background:' + (isDark ? blobsDark : blobsLight) + ';';

    const frostedVars = isDark ? `
--pcg-card-bg:rgba(28,36,54,.40);--pcg-fill:linear-gradient(rgba(28,36,54,.40),rgba(28,36,54,.40));--pcg-card-bd:rgba(255,255,255,.14);--pcg-card-blur:blur(18px) saturate(150%);
--pcg-card-sh:0 10px 30px rgba(0,0,0,.32),inset 0 1px 0 rgba(255,255,255,.10);
--pcg-card-sh-hot:0 24px 54px rgba(0,0,0,.50),inset 0 1px 0 rgba(255,255,255,.18);
--pcg-glow:rgba(0,0,0,.38);--pcg-halo:rgba(0,0,0,.14);--pcg-spot:rgba(150,195,255,.34);--pcg-spot2:rgba(150,195,255,.10);--pcg-ring:rgba(255,255,255,.32);--pcg-sep:rgba(255,255,255,.10);
--pcg-head-bg:rgba(16,22,36,.55);--pcg-head-bd:rgba(255,255,255,.10);
--pcg-side-bg:rgba(28,36,54,.38);--pcg-side-bd:rgba(255,255,255,.14);
--pcg-tile-bg:rgba(28,36,54,.38);--pcg-tile-bd:rgba(255,255,255,.13);
--pcg-row-bg:rgba(28,36,54,.34);--pcg-row-bd:rgba(255,255,255,.12);
--pcg-sheet-bg:rgba(26,33,50,.42);--pcg-sheet-bd:rgba(255,255,255,.18);
` : `
--pcg-card-bg:rgba(255,255,255,.46);--pcg-fill:linear-gradient(rgba(255,255,255,.46),rgba(255,255,255,.46));--pcg-card-bd:rgba(255,255,255,.78);--pcg-card-blur:blur(20px) saturate(175%);
--pcg-card-sh:0 12px 34px rgba(30,45,80,.10),0 1px 2px rgba(30,45,80,.06),inset 0 1px 0 rgba(255,255,255,.85);
--pcg-card-sh-hot:0 26px 58px rgba(30,45,80,.20),0 2px 6px rgba(30,45,80,.08),inset 0 1px 0 rgba(255,255,255,1);
--pcg-glow:rgba(20,32,60,.10);--pcg-halo:rgba(255,255,255,.42);--pcg-spot:rgba(122,166,255,.40);--pcg-spot2:rgba(122,166,255,.12);--pcg-ring:rgba(255,255,255,.88);--pcg-sep:rgba(30,45,80,.10);
--pcg-head-bg:rgba(255,255,255,.55);--pcg-head-bd:rgba(255,255,255,.55);
--pcg-side-bg:rgba(255,255,255,.40);--pcg-side-bd:rgba(255,255,255,.68);
--pcg-tile-bg:rgba(255,255,255,.36);--pcg-tile-bd:rgba(255,255,255,.60);
--pcg-row-bg:rgba(255,255,255,.32);--pcg-row-bd:rgba(255,255,255,.55);
--pcg-sheet-bg:rgba(255,255,255,.30);--pcg-sheet-bd:rgba(255,255,255,.75);
`;

    const clearVars = isDark ? `
--pcg-card-bg:linear-gradient(180deg,rgba(255,255,255,.12),rgba(255,255,255,.03));--pcg-fill:linear-gradient(180deg,rgba(255,255,255,.12),rgba(255,255,255,.03));--pcg-card-bd:rgba(255,255,255,.26);--pcg-card-blur:blur(8px) saturate(180%) brightness(1.10);
--pcg-card-sh:0 8px 26px rgba(0,0,0,.34),inset 0 1px 0 rgba(255,255,255,.38),inset 0 -1px 0 rgba(255,255,255,.14);
--pcg-card-sh-hot:0 18px 44px rgba(0,0,0,.50),inset 0 1px 0 rgba(255,255,255,.52),inset 0 -1px 0 rgba(255,255,255,.20);
--pcg-glow:rgba(255,255,255,.55);--pcg-halo:rgba(255,255,255,.14);--pcg-spot:rgba(255,255,255,.30);--pcg-spot2:rgba(255,255,255,.08);--pcg-ring:rgba(255,255,255,.70);--pcg-sep:rgba(255,255,255,.12);
--pcg-head-bg:rgba(16,22,36,.35);--pcg-head-bd:rgba(255,255,255,.18);
--pcg-side-bg:rgba(255,255,255,.05);--pcg-side-bd:rgba(255,255,255,.16);
--pcg-tile-bg:rgba(255,255,255,.05);--pcg-tile-bd:rgba(255,255,255,.16);
--pcg-row-bg:rgba(255,255,255,.04);--pcg-row-bd:rgba(255,255,255,.14);
--pcg-sheet-bg:rgba(20,26,42,.45);--pcg-sheet-bd:rgba(255,255,255,.20);
` : `
--pcg-card-bg:linear-gradient(180deg,rgba(255,255,255,.30),rgba(255,255,255,.06));--pcg-fill:linear-gradient(180deg,rgba(255,255,255,.30),rgba(255,255,255,.06));--pcg-card-bd:rgba(255,255,255,.55);--pcg-card-blur:blur(8px) saturate(200%);
--pcg-card-sh:0 10px 30px rgba(30,45,80,.12),0 1px 1px rgba(30,45,80,.06),inset 0 1px 0 rgba(255,255,255,1),inset 0 -1px 0 rgba(255,255,255,.45);
--pcg-card-sh-hot:0 20px 48px rgba(30,45,80,.18),inset 0 1px 0 rgba(255,255,255,1),inset 0 -1px 0 rgba(255,255,255,.55);
--pcg-glow:rgba(255,255,255,.90);--pcg-halo:rgba(255,255,255,.55);--pcg-spot:rgba(140,180,255,.40);--pcg-spot2:rgba(140,180,255,.12);--pcg-ring:rgba(255,255,255,.98);--pcg-sep:rgba(30,45,80,.10);
--pcg-head-bg:rgba(255,255,255,.12);--pcg-head-bd:rgba(255,255,255,.45);
--pcg-side-bg:rgba(255,255,255,.10);--pcg-side-bd:rgba(255,255,255,.45);
--pcg-tile-bg:rgba(255,255,255,.10);--pcg-tile-bd:rgba(255,255,255,.45);
--pcg-row-bg:rgba(255,255,255,.08);--pcg-row-bd:rgba(255,255,255,.40);
--pcg-sheet-bg:rgba(255,255,255,.12);--pcg-sheet-bd:rgba(255,255,255,.60);
`;

    const base = `
html::before{content:'';position:fixed;inset:0;z-index:-1;pointer-events:none;${bgLayer}}
body,.bg-muted,main{background-color:transparent!important;}

[${GLASS_CARD_ATTR}]{position:relative;border-radius:16px!important;background-color:transparent!important;background-image:radial-gradient(circle 86px at var(--pcg-mx,50%) var(--pcg-my,50%),rgba(255,253,249,calc(.58*var(--pcg-glow-a,0))) 0%,rgba(255,251,246,calc(.19*var(--pcg-glow-a,0))) 44%,rgba(255,251,246,0) 76%),radial-gradient(circle 126px at var(--pcg-mx,50%) var(--pcg-my,50%),rgba(255,222,190,calc(.12*var(--pcg-glow-a,0))) 0%,rgba(255,228,200,calc(.04*var(--pcg-glow-a,0))) 52%,rgba(255,228,200,0) 80%),var(--pcg-fill)!important;-webkit-backdrop-filter:var(--pcg-card-blur)!important;backdrop-filter:var(--pcg-card-blur)!important;border:1px solid var(--pcg-card-bd)!important;box-shadow:var(--pcg-card-sh)!important;transition:transform .5s cubic-bezier(.32,.72,0,1),box-shadow .5s cubic-bezier(.32,.72,0,1),--pcg-glow-a .18s ease-out!important;}
[${GLASS_CARD_ATTR}]:hover{transform:translateY(-6px) scale(1.008)!important;box-shadow:var(--pcg-card-sh-hot)!important;--pcg-glow-a:1;}
[${GLASS_CARD_ATTR}]::before{content:'';position:absolute;inset:0;border-radius:inherit;pointer-events:none;box-shadow:inset 0 0 0 1px var(--pcg-ring);opacity:.28;z-index:1;}
[data-pc-work]{position:relative;}
[data-pc-work]::after{content:'';position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:2;background-image:radial-gradient(circle 108px at var(--pcg-mx,50%) var(--pcg-my,50%),rgba(255,252,246,calc(.34*var(--pcg-glow-a,0))) 0%,rgba(255,246,236,calc(.11*var(--pcg-glow-a,0))) 55%,rgba(255,246,236,0) 82%);}

[${GLASS_ZONE_ATTR}]{background:var(--pcg-card-bg)!important;-webkit-backdrop-filter:var(--pcg-card-blur)!important;backdrop-filter:var(--pcg-card-blur)!important;border:1px solid var(--pcg-card-bd)!important;border-radius:20px!important;box-shadow:var(--pcg-card-sh)!important;padding:18px 18px 96px!important;margin-top:18px!important;}
[${GLASS_ZONE_ATTR}] article{background:transparent!important;border:0!important;box-shadow:none!important;-webkit-backdrop-filter:none!important;backdrop-filter:none!important;border-radius:0!important;animation:none!important;transition:none!important;transform:none!important;will-change:auto!important;}
[${GLASS_ZONE_ATTR}] article::before,[${GLASS_ZONE_ATTR}] article::after{display:none!important;}
[${GLASS_ZONE_ATTR}] article:hover{transform:none!important;box-shadow:none!important;}
[${GLASS_ZONE_ATTR}] .post-comment-replies{background-color:transparent!important;border:0!important;box-shadow:none!important;}

header[class*="sticky"][class*="top-0"]{background-color:var(--pcg-head-bg)!important;-webkit-backdrop-filter:blur(22px) saturate(175%)!important;backdrop-filter:blur(22px) saturate(175%)!important;border-bottom:1px solid var(--pcg-head-bd)!important;}
aside div[class*="desktop:sticky"]>div[class*="bg-default"][class*="rounded-lg"]{background-color:var(--pcg-side-bg)!important;-webkit-backdrop-filter:blur(22px) saturate(180%)!important;backdrop-filter:blur(22px) saturate(180%)!important;border:1px solid var(--pcg-side-bd)!important;border-radius:16px!important;box-shadow:var(--pcg-card-sh)!important;}
aside div[class*="desktop:sticky"]>div[class*="bg-default"] nav button:hover{background-color:rgba(127,127,127,.14)!important;}
header form[class*="w-67.5"]{background:var(--pcg-row-bg)!important;-webkit-backdrop-filter:blur(22px) saturate(200%)!important;backdrop-filter:blur(22px) saturate(200%)!important;border:1px solid var(--pcg-row-bd)!important;border-radius:14px!important;box-shadow:inset 0 1px 0 rgba(255,255,255,.60),0 6px 18px rgba(30,45,80,.09)!important;transition:background-color .3s,box-shadow .3s!important;}
header form[class*="w-67.5"]:focus-within{box-shadow:inset 0 1px 0 rgba(255,255,255,.70),0 10px 26px rgba(30,45,80,.16)!important;}
header form[class*="w-67.5"] input{background:transparent!important;}
header button[aria-label="创作"]{background-color:rgba(250,50,45,.58)!important;background-image:linear-gradient(180deg,rgba(255,255,255,.34),rgba(255,255,255,0) 62%)!important;-webkit-backdrop-filter:blur(18px) saturate(190%)!important;backdrop-filter:blur(18px) saturate(190%)!important;border:1px solid rgba(255,255,255,.70)!important;box-shadow:0 10px 26px rgba(220,50,70,.28),inset 0 1px 0 rgba(255,255,255,.70)!important;border-radius:12px!important;transition:background-color .3s,transform .35s cubic-bezier(.32,.72,0,1),box-shadow .35s!important;}
header button[aria-label="创作"]:hover{background-color:rgba(250,50,45,.68)!important;transform:translateY(-1px);}
[data-slot="content"]{background:var(--pcg-sheet-bg)!important;-webkit-backdrop-filter:blur(34px) saturate(200%)!important;backdrop-filter:blur(34px) saturate(200%)!important;border:1px solid var(--pcg-sheet-bd)!important;border-radius:20px!important;box-shadow:0 26px 70px rgba(25,40,75,.22),inset 0 1px 0 rgba(255,255,255,.90)!important;}
[data-slot="content"] a[class*="bg-default"]{background:var(--pcg-row-bg)!important;-webkit-backdrop-filter:blur(18px) saturate(185%)!important;backdrop-filter:blur(18px) saturate(185%)!important;border:1px solid var(--pcg-row-bd)!important;border-radius:12px!important;box-shadow:inset 0 1px 0 rgba(255,255,255,.60)!important;transition:background-color .3s,transform .35s cubic-bezier(.32,.72,0,1)!important;}
[data-slot="content"] a[class*="bg-default"]:hover{transform:translateY(-1px);}
a[class*="aspect-square"]{background-color:var(--pcg-tile-bg)!important;-webkit-backdrop-filter:blur(16px) saturate(175%)!important;backdrop-filter:blur(16px) saturate(175%)!important;border:1px solid var(--pcg-tile-bd)!important;border-radius:14px!important;box-shadow:0 8px 22px rgba(30,45,80,.07),inset 0 1px 0 rgba(255,255,255,.78)!important;transition:transform .4s cubic-bezier(.32,.72,0,1),box-shadow .4s,background-color .3s!important;}
a[class*="aspect-square"]:hover{transform:translateY(-4px);box-shadow:0 16px 34px rgba(30,45,80,.14),inset 0 1px 0 rgba(255,255,255,.90)!important;}
a[class*="overflow-hidden"][class*="min-h-12"]{background-color:var(--pcg-row-bg)!important;-webkit-backdrop-filter:blur(14px) saturate(165%)!important;backdrop-filter:blur(14px) saturate(165%)!important;border:1px solid var(--pcg-row-bd)!important;border-radius:12px!important;box-shadow:inset 0 1px 0 rgba(255,255,255,.60)!important;transition:background-color .3s,transform .3s!important;}
a[class*="overflow-hidden"][class*="min-h-12"]:hover{transform:translateY(-1px);}
a[class*="posting-entry"]{background-color:rgba(250,50,45,.62)!important;background-image:linear-gradient(180deg,rgba(255,255,255,.30),rgba(255,255,255,0) 62%)!important;-webkit-backdrop-filter:blur(16px) saturate(180%)!important;backdrop-filter:blur(16px) saturate(180%)!important;border:1px solid rgba(255,255,255,.60)!important;border-radius:14px!important;box-shadow:0 10px 26px rgba(220,50,70,.24),inset 0 1px 0 rgba(255,255,255,.62)!important;transition:transform .35s cubic-bezier(.32,.72,0,1),box-shadow .35s,background-color .3s!important;}
a[class*="posting-entry"]:hover{transform:translateY(-1px);}
article *{backdrop-filter:none!important;-webkit-backdrop-filter:none!important;}
html[data-pc-page="editor"] textarea,html[data-pc-page="editor"] [contenteditable="true"],html[data-pc-comments] textarea,html[data-pc-comments] [contenteditable="true"]{background-color:rgba(255,255,255,.34)!important;background-image:none!important;-webkit-backdrop-filter:blur(14px) saturate(170%)!important;backdrop-filter:blur(14px) saturate(170%)!important;border:0!important;border-radius:12px!important;box-shadow:inset 0 0 0 1px var(--pcg-row-bd),inset 0 1px 0 rgba(255,255,255,.75)!important;}
html[data-pc-page="editor"] div[class*="rounded-lg"][class*="border"],html[data-pc-page="editor"] div[class*="rounded"][class*="bg-default"],html[data-pc-page="editor"] [class*="toolbar"],html[data-pc-comments] form{background-color:transparent!important;background-image:var(--pcg-fill)!important;-webkit-backdrop-filter:var(--pcg-card-blur)!important;backdrop-filter:var(--pcg-card-blur)!important;border:1px solid var(--pcg-card-bd)!important;border-radius:16px!important;box-shadow:var(--pcg-card-sh)!important;}
html[data-pc-comments] button[type="submit"],html[data-pc-comments] button[class*="primary"]{background-image:linear-gradient(180deg,rgba(255,255,255,.40),rgba(255,255,255,0) 62%)!important;-webkit-backdrop-filter:blur(14px) saturate(185%)!important;backdrop-filter:blur(14px) saturate(185%)!important;border:1px solid rgba(255,255,255,.62)!important;border-radius:10px!important;box-shadow:0 8px 20px rgba(220,50,70,.18),inset 0 1px 0 rgba(255,255,255,.72)!important;}
html[data-pc-page="profile"] div[class*="bg-default"][class*="rounded-lg"]{background-color:transparent!important;background-image:var(--pcg-fill)!important;-webkit-backdrop-filter:var(--pcg-card-blur)!important;backdrop-filter:var(--pcg-card-blur)!important;border:1px solid var(--pcg-card-bd)!important;border-radius:18px!important;box-shadow:var(--pcg-card-sh)!important;}
/* 回复输入框：真正可见的框是 div.reply-composer，textarea 本身透明 */
div[class*="reply-composer"]:not(textarea){background-color:transparent!important;background-image:var(--pcg-fill)!important;-webkit-backdrop-filter:var(--pcg-card-blur)!important;backdrop-filter:var(--pcg-card-blur)!important;border:1px solid var(--pcg-card-bd)!important;border-radius:14px!important;box-shadow:var(--pcg-card-sh)!important;transition:box-shadow .3s!important;}
div[class*="reply-composer"]:not(textarea) textarea{background:transparent!important;background-image:none!important;border:0!important;box-shadow:none!important;-webkit-backdrop-filter:none!important;backdrop-filter:none!important;border-radius:10px!important;}
button[aria-label="发送评论"]{background-color:rgba(250,50,45,.55)!important;background-image:linear-gradient(180deg,rgba(255,255,255,.42),rgba(255,255,255,0) 62%)!important;-webkit-backdrop-filter:blur(14px) saturate(190%)!important;backdrop-filter:blur(14px) saturate(190%)!important;border:1px solid rgba(255,255,255,.72)!important;border-radius:10px!important;box-shadow:0 8px 20px rgba(220,50,70,.24),inset 0 1px 0 rgba(255,255,255,.80)!important;color:#fff!important;transition:transform .35s cubic-bezier(.32,.72,0,1),box-shadow .35s!important;}
button[aria-label="发送评论"]:hover{transform:translateY(-1px);box-shadow:0 12px 26px rgba(220,50,70,.30),inset 0 1px 0 rgba(255,255,255,.90)!important;}
html[data-pc-glass="clear"] div[class*="reply-composer"]:not(textarea){border-color:transparent!important;box-shadow:inset 0 1px 0 rgba(255,255,255,.55),0 10px 30px rgba(30,45,80,.10)!important;}
html[data-pc-page="notice"] [data-pc-card]:hover{transform:none!important;}
/* 创作者中心是后台管理界面：列表项不做上浮，只留玻璃与光团，免得鼠标划过一行就跳 */
html[data-pc-page="creator"] [data-pc-card]:hover{transform:none!important;}
html[data-pc-page="creator"] [data-pc-card]{border-radius:14px!important;transition:box-shadow .45s cubic-bezier(.32,.72,0,1),--pcg-glow-a .18s ease-out!important;}
/* 侧栏导航里的当前项保持站点自己的底色，别被玻璃盖掉 */
html[data-pc-page="creator"] aside [data-pc-card]{border-radius:16px!important;}
@media (prefers-reduced-motion:reduce){[${GLASS_CARD_ATTR}]{transition:none!important}}
`;

    // 通透玻璃：接近苹果液态玻璃 —— 边缘一圈光折射，中间几乎透明，像水珠
    const clearCss = `
html[data-pc-glass="clear"] [${GLASS_CARD_ATTR}]{border-color:transparent!important;}
html[data-pc-glass="clear"] [${GLASS_CARD_ATTR}]::before{content:'';position:absolute;inset:0;border-radius:inherit;pointer-events:none;padding:1.8px;background:conic-gradient(from 200deg at 50% 50%,rgba(255,255,255,1),rgba(125,215,255,.55) 13%,rgba(30,45,80,.16) 21%,rgba(255,255,255,.90) 33%,rgba(255,170,225,.48) 45%,rgba(30,45,80,.18) 53%,rgba(255,255,255,1) 68%,rgba(170,255,215,.45) 80%,rgba(30,45,80,.14) 88%,rgba(255,255,255,1));-webkit-mask:linear-gradient(#000,#000) content-box,linear-gradient(#000,#000);-webkit-mask-composite:xor;mask-composite:exclude;box-shadow:none;opacity:1;z-index:3;}
html[data-pc-glass="clear"] [${GLASS_ZONE_ATTR}]{border-color:transparent!important;}
html[data-pc-glass="clear"] [${GLASS_ZONE_ATTR}]::before{content:'';position:absolute;inset:0;border-radius:inherit;pointer-events:none;padding:1.8px;background:conic-gradient(from 200deg at 50% 50%,rgba(255,255,255,1),rgba(125,215,255,.50) 13%,rgba(30,45,80,.14) 21%,rgba(255,255,255,.88) 33%,rgba(255,170,225,.42) 45%,rgba(30,45,80,.16) 53%,rgba(255,255,255,1) 68%,rgba(170,255,215,.40) 80%,rgba(30,45,80,.12) 88%,rgba(255,255,255,1));-webkit-mask:linear-gradient(#000,#000) content-box,linear-gradient(#000,#000);-webkit-mask-composite:xor;mask-composite:exclude;box-shadow:none;z-index:3;}
html[data-pc-glass="clear"] [${GLASS_ZONE_ATTR}]{position:relative;}
`;

    const glowProp = '@property --pcg-glow-a{syntax:"<number>";inherits:true;initial-value:0;}';
    const css = glowProp + ':root{' + frostedVars + '}html[data-pc-glass="clear"]{' + clearVars + '}' + base + clearCss;
    if (style.textContent !== css) style.textContent = css;

    startGlassZones();
    bindGlassGlow();
}

// ==========================================
// 背景高斯模糊：完全独立于液态玻璃，只糊背景层（静态图 / GIF / 视频）
// ==========================================
const BG_BLUR_STYLE_ID = 'pickcat-bg-blur-style';
const BG_BLUR_LAYER_ID = 'pickcat-bg-blur-layer';

function bgBlurLayer() {
    let el = document.getElementById(BG_BLUR_LAYER_ID);
    if (!el && document.body) {
        el = document.createElement('div');
        el.id = BG_BLUR_LAYER_ID;
        el.setAttribute('aria-hidden', 'true');
        document.body.insertBefore(el, document.body.firstChild);
    }
    return el;
}

function applyBgBlur(on) {
    document.documentElement.setAttribute('data-pc-bgblur', on ? '1' : '0');
    let style = document.getElementById(BG_BLUR_STYLE_ID);
    if (!on) {
        if (style) style.remove();
        const old = document.getElementById(BG_BLUR_LAYER_ID);
        if (old) old.remove();
        return;
    }
    if (!style) {
        style = document.createElement('style');
        style.id = BG_BLUR_STYLE_ID;
        (document.head || document.documentElement).appendChild(style);
    }
    const css = '#' + BG_BLUR_LAYER_ID + '{position:fixed;left:-3vw;top:-3vh;width:106vw;height:106vh;pointer-events:none;z-index:-2;background-size:cover;background-position:center;background-repeat:no-repeat;filter:blur(26px) saturate(115%);}'
        + 'html[data-pc-bgblur="1"] [id="' + BG_MEDIA_LAYER_ID + '"] video,html[data-pc-bgblur="1"] [id="' + BG_MEDIA_LAYER_ID + '"] img{filter:blur(26px) saturate(115%);transform:scale(1.06);}';
    if (style.textContent !== css) style.textContent = css;
    if (!document.body) return;
    const layer = bgBlurLayer();
    if (!layer) return;
    // 静态背景图：复制一份到模糊层（动态背景走媒体层自己的 filter）
    const htmlBg = (document.documentElement.style.getPropertyValue('background-image') || '').trim();
    const useMedia = !!bgMediaPlayUrl;
    const bg = (!useMedia && htmlBg) ? htmlBg : 'none';
    if (layer.style.backgroundImage !== bg) layer.style.backgroundImage = bg;
}

// ==========================================
// 灵动动画：滚轮惯性缓停 + 帖子 / 作品切换时的滑出滑入
// ==========================================
const MOTION_ATTR = 'data-pc-motion';
const MOTION_STYLE_ID = 'pickcat-motion-style';
const MOTION_NAV_FLAG = 'pickcatMotionNavTo';
let motionWheelBound = false;
let motionNavBound = false;
let motionEnterDone = false;
let motionGlideRaf = 0;
let motionWheelVel = 0;
let motionWheelStopTimer = 0;
let motionScrollerEl = null;

function motionScrollEl() {
    if (motionScrollerEl && motionScrollerEl.isConnected) return motionScrollerEl;
    const sels = ['.v3-scroll-body', '.v3-scroll-body.isPc'];
    for (let i = 0; i < sels.length; i++) {
        const el = document.querySelector(sels[i]);
        if (el && el.scrollHeight > el.clientHeight + 40) { motionScrollerEl = el; return el; }
    }
    motionScrollerEl = null;
    return null;
}

function motionScrollBy(v) {
    const el = motionScrollEl();
    if (el) el.scrollTop = el.scrollTop + v;
    else window.scrollBy(0, v);
}

let motionBrakeTimers = [];

function clearMotionBrake() {
    for (let i = 0; i < motionBrakeTimers.length; i++) clearTimeout(motionBrakeTimers[i]);
    motionBrakeTimers = [];
}

// 刹车：整页不再「一块铁板」整体滑行，而是让每条卡片按队列各自往前冲一点、再各自缓停。
// 越靠后的卡片位移更大、停得更晚，卡片之间会短暂拉开再各自归位，
// 读起来就是前面先慢慢停、后面跟着停。
// 刹车只给「信息流里的帖子卡」：个人主页 / 通知 / 创作者中心 / 作品页那些布局
// 一旦跟着散开就显得诡异，所以这里单独收一份列表，不再复用整页收集
function collectBrakeCards() {
    const path = String(location.pathname || '/');
    const isFeed = path === '/' || path === '/forum' || path.startsWith('/forum/category') || path.startsWith('/forum/tag');
    if (!isFeed) return [];
    return Array.from(document.querySelectorAll('main article')).filter((el) => el.offsetHeight > 0 && !el.closest('aside'));
}

function motionBrake(v) {
    clearMotionBrake();
    const items = collectBrakeCards();
    if (!items.length) return;
    const mag = Math.min(1, Math.abs(v) / 28);
    if (mag < 0.08) return;
    const dir = v > 0 ? -1 : 1;   // 向下滚 = 内容向上跑，卡片先向上偏
    items.forEach((el, i) => {
        const k = Math.min(i, 10);
        const lag = k * 18;
        const dur = 230 + k * 30;
        const dist = dir * (3.4 + k * 1.6) * mag;
        motionSet(el, 'transition', 'transform ' + Math.round(dur * 0.42) + 'ms cubic-bezier(.2,.9,.4,1) ' + lag + 'ms');
        motionSet(el, 'transform', 'translateY(' + dist.toFixed(1) + 'px)');
        motionBrakeTimers.push(setTimeout(() => {
            motionSet(el, 'transition', 'transform ' + dur + 'ms cubic-bezier(.16,1,.3,1)');
            motionSet(el, 'transform', 'translateY(0px)');
        }, Math.round(dur * 0.42) + lag));
        motionBrakeTimers.push(setTimeout(() => motionClear(el), dur * 1.7 + lag + 120));
    });
}

function bindMotionWheel() {
    if (motionWheelBound) return;
    motionWheelBound = true;
    window.addEventListener('wheel', (e) => {
        if (document.documentElement.getAttribute(MOTION_ATTR) !== '1') return;
        if (e.ctrlKey) return;
        const t = e.target;
        if (t && t.closest && t.closest('input,textarea,select,[contenteditable="true"],[data-pc-noscroll]')) return;
        const dy = Number(e.deltaY) || 0;
        if (!dy) return;
        clearMotionBrake();
        motionWheelVel = Math.max(-52, Math.min(52, dy * 0.24));
        document.documentElement.classList.add('pc-motion-scrolling');
        if (motionWheelStopTimer) clearTimeout(motionWheelStopTimer);
        motionWheelStopTimer = setTimeout(() => {
            motionWheelStopTimer = 0;
            document.documentElement.classList.remove('pc-motion-scrolling');
            motionBrake(motionWheelVel);
        }, 110);
    }, { passive: true });
}

// 收集要参与滑动的条目：先把信息流条目按顺序排好，再补右侧固定卡片
function collectMotionItems() {
    let items = Array.from(document.querySelectorAll('main article'));
    if (!items.length) items = Array.from(document.querySelectorAll('main a[href*="/works/"]'));
    const out = [];
    items.forEach((el) => {
        if (!el || out.indexOf(el) >= 0) return;
        if (out.some((o) => o.contains(el))) return;
        if (!el.offsetHeight) return;
        out.push(el);
    });
    const aside = document.querySelector('aside');
    if (aside) {
        const cards = Array.from(aside.querySelectorAll('a[class*="aspect-square"], a[class*="posting-entry"], a[class*="overflow-hidden"][class*="min-h-12"], div[class*="bg-default"]'));
        cards.forEach((el) => {
            if (!el.offsetHeight) return;
            if (out.some((o) => o === el || o.contains(el) || el.contains(o))) return;
            out.push(el);
        });
    }
    return out.slice(0, 46);
}

function motionSet(el, prop, val) {
    try { el.style.setProperty(prop, val, 'important'); } catch (e) { /* ignore */ }
}

function motionClear(el) {
    try {
        el.style.removeProperty('transform');
        el.style.removeProperty('opacity');
        el.style.removeProperty('transition');
        el.style.removeProperty('transition-delay');
    } catch (e) { /* ignore */ }
}

function runMotionExit() {
    const items = collectMotionItems();
    items.forEach((el, i) => {
        motionSet(el, 'transition', 'transform .42s cubic-bezier(.4,0,.7,1), opacity .42s ease');
        motionSet(el, 'transition-delay', Math.min(i, 14) * 20 + 'ms');
        void el.offsetWidth;
        setTimeout(() => {
            motionSet(el, 'transform', 'translateX(-84px)');
            motionSet(el, 'opacity', '0');
        }, 0);
    });
    const wait = 300 + Math.min(items.length, 14) * 20;
    return new Promise((resolve) => setTimeout(resolve, wait));
}

// 逐条从右侧滑进来（越往下越晚），帖子页 / 作品页共用
function motionEnterItems(items) {
    items.forEach((el, i) => {
        const delay = Math.min(i, 16) * 42;
        motionSet(el, 'transition', 'none');
        motionSet(el, 'transform', 'translateX(72px)');
        motionSet(el, 'opacity', '0');
        void el.offsetWidth;   // 让「起点状态」先落地，否则两次样式会被合并、动画不触发
        setTimeout(() => {
            motionSet(el, 'transition', 'transform .62s cubic-bezier(.22,1,.36,1) ' + delay + 'ms, opacity .46s ease ' + delay + 'ms');
            motionSet(el, 'transform', 'translateX(0)');
            motionSet(el, 'opacity', '1');
        }, 20);
        setTimeout(() => motionClear(el), 1500 + delay);
    });
}

// 站内软导航（Nuxt 客户端路由）不会重跑 loadAllConfigs，所以这里自己盯着列表出现
function watchMotionEnter(path) {
    const t0 = Date.now();
    const iv = setInterval(() => {
        if (Date.now() - t0 > 5000) { clearInterval(iv); return; }
        if (location.pathname !== path) return;
        const items = collectMotionItems();
        if (items.length < 2) return;
        clearInterval(iv);
        motionEnterItems(items);
    }, 70);
}

function runMotionEnter() {
    if (motionEnterDone) return;
    motionEnterDone = true;
    let target = '';
    try { target = sessionStorage.getItem(MOTION_NAV_FLAG) || ''; } catch (e) { target = ''; }
    if (!target || target !== location.pathname) return;
    try { sessionStorage.removeItem(MOTION_NAV_FLAG); } catch (e) { /* ignore */ }
    let tries = 0;
    const tick = () => {
        const items = collectMotionItems();
        if (items.length < 2 && tries++ < 45) { setTimeout(tick, 120); return; }
        motionEnterItems(items);
    };
    setTimeout(tick, 140);
}

let motionBypassNav = false;

function bindMotionNav() {
    if (motionNavBound) return;
    motionNavBound = true;
    document.addEventListener('click', (e) => {
        // 放行我们自己补发的那一次点击，交给站点原生路由（不整页刷新）
        if (motionBypassNav) { motionBypassNav = false; return; }
        if (document.documentElement.getAttribute(MOTION_ATTR) !== '1') return;
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        if (!a || !a.closest('header')) return;
        let url = null;
        try { url = new URL(a.getAttribute('href'), location.href); } catch (err) { return; }
        if (url.origin !== location.origin) return;
        if (url.pathname !== '/' && url.pathname !== '/works') return;
        if (url.pathname === location.pathname) return;
        e.preventDefault();
        e.stopPropagation();
        const target = url.pathname;
        try { sessionStorage.setItem(MOTION_NAV_FLAG, target); } catch (err) { /* ignore */ }
        runMotionExit().then(() => {
            watchMotionEnter(target);
            motionBypassNav = true;
            a.click();     // 交回站点自己导航：帖子页 ↔ 作品页是软切换，不会白屏重载
        });
    }, true);
}

function applyMotion(on) {
    document.documentElement.setAttribute(MOTION_ATTR, on ? '1' : '0');
    if (!on) document.documentElement.classList.remove('pc-motion-scrolling');
    let style = document.getElementById(MOTION_STYLE_ID);
    if (!on) {
        if (style) style.remove();
        clearMotionBrake();
        return;
    }
    if (!style) {
        style = document.createElement('style');
        style.id = MOTION_STYLE_ID;
        (document.head || document.documentElement).appendChild(style);
    }
    const css = `
html[data-pc-motion="1"] main article,html[data-pc-motion="1"] main a[href*="/works/"]{will-change:transform;}
html[data-pc-motion="1"].pc-motion-scrolling [data-pc-card]{transform:scale(.988)!important;box-shadow:0 20px 44px rgba(30,45,80,.14)!important;}
html[data-pc-motion="1"] main article{transition:transform .55s cubic-bezier(.22,1,.36,1),box-shadow .55s!important;}
@media (prefers-reduced-motion:reduce){html[data-pc-motion="1"] main article{transition:none!important}}
`;
    if (style.textContent !== css) style.textContent = css;
    bindMotionWheel();
    bindMotionNav();
    runMotionEnter();
}

const POST_POPUP_HOST_ID = 'pickcat-post-popup-host';
let postPopupClickHandler = null;
let postPopupEscHandler = null;
let postPopupOriginEl = null;
let postPopupGeom = null;
let postPopupList = [];
let postPopupIndex = -1;
let postPopupKeyHandler = null;

function pickcatAbsUrl(u) {
    const s = String(u || '');
    if (!s) return '';
    if (/^https?:/i.test(s) || /^data:/i.test(s)) return s;
    return location.origin + (s.charAt(0) === '/' ? s : '/' + s);
}

function pickcatSanitizeHtml(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = String(html || '');
    tpl.content.querySelectorAll('script,style,iframe,object,embed,link,meta,form,input,textarea').forEach((n) => n.remove());
    tpl.content.querySelectorAll('*').forEach((n) => {
        Array.prototype.slice.call(n.attributes).forEach((at) => {
            const name = String(at.name || '').toLowerCase();
            if (name.indexOf('on') === 0) n.removeAttribute(at.name);
            if ((name === 'href' || name === 'src') && /^\s*javascript:/i.test(at.value)) n.removeAttribute(at.name);
        });
    });
    return tpl.content;
}

function pickcatFmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function closePostPopup() {
    const host = document.getElementById(POST_POPUP_HOST_ID);
    if (postPopupEscHandler) {
        document.removeEventListener('keydown', postPopupEscHandler);
        postPopupEscHandler = null;
    }
    if (!host) return;
    document.documentElement.style.removeProperty('overflow');

    const panel = host.shadowRoot ? host.shadowRoot.querySelector('.panel') : null;
    const mask = host.shadowRoot ? host.shadowRoot.querySelector('.mask') : null;
    let from = postPopupGeom;
    if (postPopupOriginEl && postPopupOriginEl.isConnected) {
        const r = postPopupOriginEl.getBoundingClientRect();
        from = { left: r.left, top: r.top, width: r.width, height: r.height };
    }

    if (panel && from) {
        const pl = parseFloat(panel.style.left) || 0;
        const pt = parseFloat(panel.style.top) || 0;
        const pw = panel.offsetWidth || 1;
        const ph = panel.offsetHeight || 1;
        const sx = Math.max(0.12, from.width / pw);
        const sy = Math.max(0.05, Math.min(1, from.height / ph));
        panel.style.transition = 'transform 0.46s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.34s cubic-bezier(0.32, 0.72, 0, 1)';
        panel.style.transform = 'translate(' + (from.left - pl) + 'px,' + (from.top - pt) + 'px) scale(' + sx + ',' + sy + ')';
        panel.style.opacity = '0';
        if (mask) mask.style.transition = 'opacity 0.34s cubic-bezier(0.32, 0.72, 0, 1)';
        if (mask) mask.style.opacity = '0';
        host.classList.add('pk-out');
        setTimeout(() => {
            if (host.parentNode) host.remove();
            const dk = document.getElementById(POST_POPUP_DOCK_ID);
            if (dk) dk.style.display = '';
        }, 540);
        return;
    }

    host.classList.add('pk-out');
    setTimeout(() => {
        if (host.parentNode) host.remove();
        const dk = document.getElementById(POST_POPUP_DOCK_ID);
        if (dk) dk.style.display = '';
    }, 240);
}

function destroyPostPopup() {
    const host = document.getElementById(POST_POPUP_HOST_ID);
    if (postPopupEscHandler) {
        document.removeEventListener('keydown', postPopupEscHandler);
        postPopupEscHandler = null;
    }
    if (host) host.remove();
    const dk = document.getElementById(POST_POPUP_DOCK_ID);
    if (dk) dk.style.display = '';
    document.documentElement.style.removeProperty('overflow');
}

const POST_POPUP_DOCK_ID = 'pickcat-post-popup-dock';
const POST_POPUP_DOCK_MAX = 3;
let postPopupDock = [];
let postPopupCurrentId = '';
let postPopupTitle = '';

function collapsePostPopup() {
    const host = document.getElementById(POST_POPUP_HOST_ID);
    if (!host || !host.shadowRoot) return;
    const shadow = host.shadowRoot;
    const panel = shadow.querySelector('.panel');
    const mask = shadow.querySelector('.mask');
    const id = postPopupCurrentId;
    const title = postPopupTitle;
    if (postPopupEscHandler) {
        document.removeEventListener('keydown', postPopupEscHandler);
        postPopupEscHandler = null;
    }
    if (panel) {
        const pl = parseFloat(panel.style.left) || 0;
        const pt = parseFloat(panel.style.top) || 0;
        const tx = 8 - pl;
        const ty = window.innerHeight / 2 - pt - panel.offsetHeight * 0.62;
        panel.style.transformOrigin = 'left center';
        panel.style.transition = 'transform 0.48s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.38s cubic-bezier(0.32, 0.72, 0, 1)';
        panel.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(0.16)';
        panel.style.opacity = '0';
        if (mask) {
            mask.style.transition = 'opacity 0.3s cubic-bezier(0.32, 0.72, 0, 1)';
            mask.style.opacity = '0';
        }
        shadow.querySelectorAll('.nav-btn').forEach((b) => {
            b.style.transition = 'opacity 0.2s';
            b.style.opacity = '0';
            b.style.pointerEvents = 'none';
        });
    }
    setTimeout(() => {
        destroyPostPopup();
        pushPostPopupDock(id, title);
    }, 460);
}

function pushPostPopupDock(id, title) {
    if (!id) return;
    postPopupDock = postPopupDock.filter((d) => d.id !== id);
    postPopupDock.push({ id, title: title || '帖子' });
    while (postPopupDock.length > POST_POPUP_DOCK_MAX) postPopupDock.shift();
    renderPostPopupDock();
}

function removePostPopupDock(id) {
    postPopupDock = postPopupDock.filter((d) => d.id !== id);
    renderPostPopupDock();
}

function renderPostPopupDock() {
    const old = document.getElementById(POST_POPUP_DOCK_ID);
    if (!postPopupDock.length) {
        if (old) old.remove();
        return;
    }
    const dark = isDarkMode();
    let host = old;
    if (!host) {
        host = document.createElement('div');
        host.id = POST_POPUP_DOCK_ID;
        host.style.cssText = 'position:fixed;left:0;top:50%;transform:translateY(-50%);z-index:2147483000;pointer-events:none;';
        host.attachShadow({ mode: 'open' });
        document.documentElement.appendChild(host);
    }
    const shadow = host.shadowRoot;
    shadow.innerHTML = `
        <style>
            :host { display: block; width: max-content; pointer-events: none; }
            .dock { display: flex; flex-direction: column; gap: 8px; padding: 10px 0 10px 10px; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Segoe UI", sans-serif; }
            .card {
                pointer-events: auto; width: 164px; box-sizing: border-box; cursor: pointer;
                display: flex; align-items: center; gap: 8px; padding: 8px;
                border-radius: 14px;
                color: ${dark ? '#f2f6ff' : '#16213a'};
                background: ${dark ? 'rgba(30,38,58,0.86)' : 'rgba(255,255,255,0.84)'};
                -webkit-backdrop-filter: blur(24px) saturate(180%); backdrop-filter: blur(24px) saturate(180%);
                border: 1px solid ${dark ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.9)'};
                box-shadow: 0 10px 26px rgba(15,28,60,0.22), inset 0 1px 0 ${dark ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.9)'};
                transition: transform 0.3s cubic-bezier(0.32,0.72,0,1), box-shadow 0.3s;
            }
            .card:hover { transform: translateX(6px) scale(1.03); }
            .ava { width: 34px; height: 34px; border-radius: 10px; flex: 0 0 auto; display: flex; align-items: center; justify-content: center; font-size: 14px; font-weight: 800; color: #fff; background: linear-gradient(135deg, #fa322d, #ff8f6b); }
            .txt { flex: 1; min-width: 0; }
            .t { font-size: 11.5px; font-weight: 700; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
            .x { width: 18px; height: 18px; flex: 0 0 auto; border: none; border-radius: 50%; padding: 0; cursor: pointer; color: inherit; opacity: 0.5; font-size: 12px; line-height: 18px; text-align: center; background: transparent; }
            .x:hover { opacity: 1; background: ${dark ? 'rgba(255,255,255,0.14)' : 'rgba(15,25,50,0.10)'}; }
            @keyframes pk-dock-in { from { opacity: 0; transform: translateX(-56px) scale(0.92); } to { opacity: 1; transform: none; } }
        </style>
        <div class="dock"></div>
    `;
    const dock = shadow.querySelector('.dock');
    postPopupDock.forEach((d) => {
        const card = document.createElement('div');
        card.className = 'card';
        card.title = d.title;
        const ava = document.createElement('div');
        ava.className = 'ava';
        ava.textContent = String(d.title || '帖').trim().charAt(0);
        const txt = document.createElement('div');
        txt.className = 'txt';
        const t = document.createElement('div');
        t.className = 't';
        t.textContent = d.title;
        txt.appendChild(t);
        const x = document.createElement('button');
        x.className = 'x';
        x.title = '移除';
        x.textContent = '×';
        x.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            removePostPopupDock(d.id);
        });
        card.appendChild(ava);
        card.appendChild(txt);
        card.appendChild(x);
        card.addEventListener('click', () => {
            removePostPopupDock(d.id);
            destroyPostPopup();
            openPostPopup(d.id, null, null, 0);
        });
        dock.appendChild(card);
    });
}

function collectPostList() {
    const out = [];
    const seen = {};
    document.querySelectorAll('a[href*="/forum/post/"]').forEach((a) => {
        if (a.closest('#' + POST_POPUP_HOST_ID)) return;
        const art = a.closest('article');
        if (!art) return;
        const m = String(a.getAttribute('href') || '').match(/\/forum\/post\/([0-9a-zA-Z-]+)/);
        if (!m || seen[m[1]]) return;
        seen[m[1]] = 1;
        out.push({ id: m[1], el: art });
    });
    return out;
}

function navPostPopup(dir) {
    if (!postPopupList.length) return;
    const next = postPopupIndex + dir;
    if (next < 0 || next >= postPopupList.length) return;
    const item = postPopupList[next];
    postPopupIndex = next;
    destroyPostPopup();
    openPostPopup(item.id, null, item.el, dir);
}

function openPostPopup(topicId, cardRect, cardEl, dir) {
    if (!topicId) return;
    postPopupCurrentId = topicId;
    postPopupTitle = '';
    if (cardEl) {
        const tA = cardEl.querySelector('a[href*="/forum/post/"]');
        if (tA) postPopupTitle = String(tA.textContent || '').trim();
    }
    const old = document.getElementById(POST_POPUP_HOST_ID);
    if (old) old.remove();
    const dkOld = document.getElementById(POST_POPUP_DOCK_ID);
    if (dkOld) dkOld.style.display = 'none';

    const host = document.createElement('div');
    host.id = POST_POPUP_HOST_ID;
    document.documentElement.style.overflow = 'hidden';
    const shadow = host.attachShadow({ mode: 'open' });
    const dark = isDarkMode();

    shadow.innerHTML = `
        <style>
            :host { all: initial; }
            .mask {
                position: fixed; inset: 0;
                background: rgba(10, 16, 30, 0.42);
                -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);
                opacity: 0; transition: opacity 0.35s cubic-bezier(0.32, 0.72, 0, 1);
            }
            .panel {
                position: fixed; display: flex; flex-direction: column; overflow: hidden;
                font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Segoe UI", sans-serif;
                color: ${dark ? '#f2f6ff' : '#16213a'};
                background: ${dark
                    ? 'linear-gradient(180deg, rgba(26,34,52,0.92), rgba(18,24,38,0.90))'
                    : 'linear-gradient(180deg, rgba(255,255,255,0.94), rgba(250,252,255,0.88))'};
                -webkit-backdrop-filter: blur(30px) saturate(180%);
                backdrop-filter: blur(30px) saturate(180%);
                border: 1px solid ${dark ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.75)'};
                border-radius: 26px;
                box-shadow: 0 32px 90px rgba(10,20,45,0.34), inset 0 1px 0 ${dark ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.95)'};
                transform-origin: top left;
                will-change: transform, opacity;
                opacity: 0;
            }
            .head { display: flex; align-items: flex-start; gap: 14px; padding: 20px 24px 14px; border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,25,50,0.07)'}; }
            .head-main { flex: 1; min-width: 0; }
            .title { font-size: 19px; font-weight: 800; line-height: 1.4; margin: 0; letter-spacing: 0.2px; }
            .sub { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 12px; color: ${dark ? '#a9b6cd' : '#64748b'}; flex-wrap: wrap; }
            .head-ava { width: 34px; height: 34px; border-radius: 50%; object-fit: cover; flex: 0 0 auto; background: rgba(120,130,150,0.2); border: 1px solid ${dark ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.9)'}; }
            .tag { padding: 2px 9px; border-radius: 999px; font-size: 11px; background: ${dark ? 'rgba(255,255,255,0.10)' : 'rgba(250,50,45,0.08)'}; color: ${dark ? '#ffb3b0' : '#e14b45'}; }
            .open-btn {
                width: 32px; height: 32px; border-radius: 50%; border: none; cursor: pointer; flex: 0 0 auto;
                display: flex; align-items: center; justify-content: center; padding: 0;
                background: ${dark ? 'rgba(255,255,255,0.10)' : 'rgba(15,25,50,0.06)'};
                color: inherit;
                transition: transform 0.25s cubic-bezier(0.32,0.72,0,1), background 0.25s;
            }
            .open-btn:hover { transform: scale(1.1); background: ${dark ? 'rgba(255,255,255,0.18)' : 'rgba(15,25,50,0.12)'}; }
            .open-btn:active { transform: scale(0.94); }
            .open-btn svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
            .min-btn {
                width: 32px; height: 32px; border-radius: 50%; border: none; cursor: pointer; flex: 0 0 auto;
                display: flex; align-items: center; justify-content: center; padding: 0;
                background: ${dark ? 'rgba(255,255,255,0.10)' : 'rgba(15,25,50,0.06)'};
                color: inherit;
                transition: transform 0.25s cubic-bezier(0.32,0.72,0,1), background 0.25s;
            }
            .min-btn:hover { transform: scale(1.1); background: ${dark ? 'rgba(255,255,255,0.18)' : 'rgba(15,25,50,0.12)'}; }
            .min-btn:active { transform: scale(0.94); }
            .min-btn svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
            .close {
                width: 32px; height: 32px; border-radius: 50%; border: none; cursor: pointer; flex: 0 0 auto;
                background: ${dark ? 'rgba(255,255,255,0.10)' : 'rgba(15,25,50,0.06)'};
                color: inherit; font-size: 17px; line-height: 32px; text-align: center;
                transition: transform 0.25s cubic-bezier(0.32,0.72,0,1), background 0.25s;
            }
            .close:hover { transform: rotate(90deg) scale(1.08); background: ${dark ? 'rgba(255,255,255,0.18)' : 'rgba(15,25,50,0.12)'}; }
            .body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 360px; }
            .post { overflow: auto; padding: 18px 26px 30px; font-size: 14.5px; line-height: 1.78; }
            .post img { max-width: 100%; border-radius: 12px; }
            .post p { margin: 0 0 14px; }
            .post a { color: ${dark ? '#8ab4ff' : '#2f6fe4'}; }
            .comments { min-height: 0; display: flex; flex-direction: column; border-left: 1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,25,50,0.07)'}; background: ${dark ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.42)'}; }
            .c-head { padding: 14px 18px 10px; font-size: 13px; font-weight: 700; letter-spacing: 0.3px; border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,25,50,0.05)'}; }
            .c-list { overflow: auto; padding: 6px 14px 22px; }
            .c-item { display: flex; gap: 10px; padding: 12px 6px; border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,25,50,0.05)'}; animation: pk-c-in 0.4s cubic-bezier(0.32,0.72,0,1) both; }
            .c-item.c-reply { border-bottom: none; padding: 9px 6px 9px 10px; background: ${dark ? 'rgba(255,255,255,0.035)' : 'rgba(250,50,45,0.035)'}; border-left: 2px solid ${dark ? 'rgba(255,120,115,0.5)' : 'rgba(250,50,45,0.35)'}; border-radius: 0 10px 10px 0; }
            .c-ava { width: 30px; height: 30px; border-radius: 50%; object-fit: cover; flex: 0 0 auto; background: rgba(120,130,150,0.2); }
            .c-ava.c-ava-sm { width: 22px; height: 22px; }
            .c-floor { font-size: 10.5px; font-weight: 700; color: ${dark ? '#ffb3b0' : '#e14b45'}; padding: 1px 6px; border-radius: 6px; background: ${dark ? 'rgba(250,50,45,0.16)' : 'rgba(250,50,45,0.09)'}; }
            .c-reply-to { display: flex; align-items: center; gap: 6px; margin: 2px 0 4px; font-size: 11px; color: ${dark ? '#93a1b8' : '#8a96ab'}; }
            .c-reply-to b { font-weight: 700; }
            .c-main { flex: 1; min-width: 0; }
            .c-top { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
            .c-name { font-size: 12.5px; font-weight: 700; }
            .c-time { font-size: 11px; color: ${dark ? '#93a1b8' : '#8a96ab'}; }
            .c-body { font-size: 13.5px; line-height: 1.7; margin-top: 4px; word-break: break-word; }
            .c-body p { margin: 0 0 6px; }
            .c-body img { max-width: 100%; border-radius: 8px; }
            .c-like { margin-top: 4px; font-size: 11px; color: ${dark ? '#93a1b8' : '#98a3b7'}; }
            .c-more {
                display: block; margin: 6px 0 12px 10px; padding: 5px 12px;
                font-size: 11.5px; font-family: inherit; cursor: pointer;
                color: ${dark ? '#ffb3b0' : '#e14b45'};
                background: ${dark ? 'rgba(250,50,45,0.14)' : 'rgba(250,50,45,0.07)'};
                border: 1px solid ${dark ? 'rgba(250,50,45,0.34)' : 'rgba(250,50,45,0.22)'};
                border-radius: 999px;
                transition: background 0.25s, transform 0.25s;
            }
            .c-more:hover { transform: translateY(-1px); background: ${dark ? 'rgba(250,50,45,0.24)' : 'rgba(250,50,45,0.13)'}; }
            .c-expand {
                display: inline-block; margin-top: 2px; padding: 0; border: none; background: none; cursor: pointer;
                font-family: inherit; font-size: 11.5px; color: ${dark ? '#8ab4ff' : '#3f74d4'};
            }
            .c-expand:hover { text-decoration: underline; }
            .c-body.c-clamp { position: relative; max-height: 118px; overflow: hidden; }
            .c-body.c-clamp::after {
                content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 42px; pointer-events: none;
                background: linear-gradient(180deg, ${dark ? 'rgba(26,32,48,0)' : 'rgba(255,255,255,0)'}, ${dark ? 'rgba(26,32,48,0.96)' : 'rgba(255,255,255,0.96)'});
            }
            .loading { padding: 40px 20px; text-align: center; font-size: 13px; color: ${dark ? '#a9b6cd' : '#7b879c'}; }
            .err { padding: 40px 20px; text-align: center; font-size: 13px; color: #e05252; }
            .nav-btn {
                position: fixed; top: 50%; transform: translateY(-50%); z-index: 2;
                width: 54px; height: 54px; border-radius: 50%; border: none; cursor: pointer;
                display: flex; align-items: center; justify-content: center;
                font-size: 26px; line-height: 1; padding: 0 0 4px;
                color: ${dark ? '#f2f6ff' : '#16213a'};
                background: ${dark ? 'rgba(38,48,70,0.72)' : 'rgba(255,255,255,0.72)'};
                -webkit-backdrop-filter: blur(22px) saturate(180%);
                backdrop-filter: blur(22px) saturate(180%);
                border: 1px solid ${dark ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.8)'};
                box-shadow: 0 12px 32px rgba(10,20,45,0.26), inset 0 1px 0 ${dark ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.9)'};
                transition: transform 0.3s cubic-bezier(0.32,0.72,0,1), opacity 0.25s, background 0.25s;
            }
            .nav-btn:hover { transform: translateY(-50%) scale(1.1); }
            .nav-btn:active { transform: translateY(-50%) scale(0.94); }
            .nav-btn[disabled] { opacity: 0.28; cursor: default; transform: translateY(-50%); }
            @keyframes pk-c-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
            @media (max-width: 820px) {
                .body { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) 42vh; }
                .comments { border-left: none; border-top: 1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,25,50,0.07)'}; }
            }
        </style>
        <div class="mask"></div>
        <button class="nav-btn nav-prev" title="上一个帖子（←）">‹</button>
        <button class="nav-btn nav-next" title="下一个帖子（→）">›</button>
        <div class="panel">
            <div class="head">
                <img class="head-ava" alt="">
                <div class="head-main">
                    <h1 class="title">加载中…</h1>
                    <div class="sub"></div>
                </div>
                <button class="min-btn" title="收起（堆叠到左侧）">
                    <svg viewBox="0 0 24 24"><path d="M15 4l-7 8 7 8"/></svg>
                </button>
                <button class="open-btn" title="在新标签打开原帖">
                    <svg viewBox="0 0 24 24"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></svg>
                </button>
                <button class="close" title="关闭">×</button>
            </div>
            <div class="body">
                <div class="post"><div class="loading">正在读取帖子…</div></div>
                <aside class="comments">
                    <div class="c-head">评论</div>
                    <div class="c-list"><div class="loading">正在读取评论…</div></div>
                </aside>
            </div>
        </div>
    `;

    document.documentElement.appendChild(host);

    const panel = shadow.querySelector('.panel');
    const mask = shadow.querySelector('.mask');

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const panelW = Math.min(1080, vw - 72);
    const panelH = Math.min(760, vh - 88);
    const panelLeft = Math.round((vw - panelW) / 2);
    const panelTop = Math.round((vh - panelH) / 2);
    panel.style.width = panelW + 'px';
    panel.style.height = panelH + 'px';
    panel.style.left = panelLeft + 'px';
    panel.style.top = panelTop + 'px';

    const from = cardRect && cardRect.width > 40
        ? cardRect
        : { left: panelLeft, top: panelTop, width: panelW * 0.72, height: 90 };
    postPopupGeom = from;
    postPopupOriginEl = cardEl || null;

    const prevBtn = shadow.querySelector('.nav-prev');
    const nextBtn = shadow.querySelector('.nav-next');
    prevBtn.style.left = (panelLeft - 27) + 'px';
    nextBtn.style.left = (panelLeft + panelW - 27) + 'px';
    prevBtn.disabled = postPopupIndex <= 0;
    nextBtn.disabled = postPopupIndex < 0 || postPopupIndex >= postPopupList.length - 1;
    prevBtn.addEventListener('click', () => navPostPopup(-1));
    nextBtn.addEventListener('click', () => navPostPopup(1));
    const dx = from.left - panelLeft;
    const dy = from.top - panelTop;
    const sx = Math.max(0.2, from.width / panelW);
    const sy = Math.max(0.08, Math.min(1, from.height / panelH));
    if (dir) {
        panel.style.transform = 'translateX(' + (dir > 0 ? 96 : -96) + 'px) scale(0.97)';
        mask.style.opacity = '1';
    } else {
        panel.style.transform = 'translate(' + dx + 'px,' + dy + 'px) scale(' + sx + ',' + sy + ')';
    }
    panel.style.opacity = '0';

    requestAnimationFrame(() => {
        mask.style.opacity = '1';
        panel.style.transition = 'transform 0.55s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.42s cubic-bezier(0.32, 0.72, 0, 1)';
        panel.style.transform = 'none';
        panel.style.opacity = '1';
    });

    mask.addEventListener('click', closePostPopup);
    shadow.querySelector('.close').addEventListener('click', closePostPopup);
    shadow.querySelector('.min-btn').addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        collapsePostPopup();
    });
    shadow.querySelector('.open-btn').addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        window.open(location.origin + '/forum/post/' + encodeURIComponent(topicId), '_blank', 'noopener');
    });
    postPopupEscHandler = (ev) => {
        if (ev.key === 'Escape') { closePostPopup(); return; }
        if (ev.key === 'ArrowLeft') { ev.preventDefault(); navPostPopup(-1); return; }
        if (ev.key === 'ArrowRight') { ev.preventDefault(); navPostPopup(1); }
    };
    document.addEventListener('keydown', postPopupEscHandler);

    const titleEl = shadow.querySelector('.title');
    const subEl = shadow.querySelector('.sub');
    const headAva = shadow.querySelector('.head-ava');
    const postEl = shadow.querySelector('.post');
    const cHead = shadow.querySelector('.c-head');
    const cList = shadow.querySelector('.c-list');

    Promise.all([
        fetch('/api/v1/topics/' + encodeURIComponent(topicId), { credentials: 'same-origin' }).then((r) => r.json()),
        fetch('/api/v1/topics/' + encodeURIComponent(topicId) + '/posts?limit=100&sort=earliest', { credentials: 'same-origin' })
            .then((r) => r.json()).catch(() => ({ items: [] }))
    ]).then(([topic, posts]) => {
        if (!topic || !topic.title) throw new Error('empty');
        titleEl.textContent = topic.title;
        postPopupTitle = topic.title;

        const tc = topic.tags && topic.tags.length ? topic.tags.slice(0, 3) : [];
        const meta = document.createElement('span');
        meta.textContent = (topic.author && topic.author.username ? topic.author.username : '')
            + ' · ' + pickcatFmtTime(topic.createdAt)
            + ' · 👁 ' + (topic.viewCount || 0)
            + ' · 💬 ' + (topic.replyCount || 0);
        subEl.appendChild(meta);
        tc.forEach((t) => {
            const s = document.createElement('span');
            s.className = 'tag';
            s.textContent = '#' + t.name;
            subEl.appendChild(s);
        });

        const av = topic.author && topic.author.avatar;
        const avSrc = av && av.url ? pickcatAbsUrl(av.url) : (av && av.id ? '/api/v1/avatars/' + av.id : '');
        if (avSrc) { headAva.src = avSrc; headAva.style.visibility = 'visible'; } else { headAva.style.visibility = 'hidden'; }

        postEl.innerHTML = '';
        const frag = pickcatSanitizeHtml(topic.firstPost && topic.firstPost.cookedHtml ? topic.firstPost.cookedHtml : '');
        postEl.appendChild(frag);

        const items = (posts && posts.items) ? posts.items : [];
        const byNum = {};
        items.forEach((p) => { p.__kids = []; byNum[p.postNumber] = p; });
        const roots = [];
        items.forEach((p) => {
            const parent = p.replyToPostNumber > 1 ? byNum[p.replyToPostNumber] : null;
            if (parent) parent.__kids.push(p);
            else roots.push(p);
        });
        const byFloor = (a, b) => (a.postNumber || 0) - (b.postNumber || 0);
        roots.sort(byFloor);
        const total = topic.replyCount || items.length;
        cHead.textContent = items.length >= total ? ('全部评论（' + total + '）') : ('评论（已载入 ' + items.length + ' / 共 ' + total + '）');
        cList.innerHTML = '';
        if (!items.length) {
            const empty = document.createElement('div');
            empty.className = 'loading';
            empty.textContent = '还没有评论';
            cList.appendChild(empty);
            return;
        }
        let seq = 0;
        const countKids = (p) => p.__kids.reduce((s, k) => s + 1 + countKids(k), 0);
        const renderOne = (p, depth, forced, anchor) => {
            p.__kids.sort(byFloor);
            const d = Math.min(depth, 3);
            const row = document.createElement('div');
            row.className = 'c-item' + (depth > 0 ? ' c-reply' : '');
            row.style.marginLeft = d * 16 + 'px';
            row.style.animationDelay = Math.min(seq++, 12) * 0.03 + 's';
            row.dataset.floor = String(p.postNumber || '');
            row.dataset.depth = String(depth);

            const ava = document.createElement('img');
            ava.className = 'c-ava' + (depth > 0 ? ' c-ava-sm' : '');
            ava.loading = 'lazy';
            ava.alt = '';
            const pa = p.author && p.author.avatar;
            const paSrc = pa && pa.url ? pickcatAbsUrl(pa.url) : (pa && pa.id ? '/api/v1/avatars/' + pa.id : '');
            if (paSrc) ava.src = paSrc;
            row.appendChild(ava);

            const main = document.createElement('div');
            main.className = 'c-main';

            const top = document.createElement('div');
            top.className = 'c-top';
            const floor = document.createElement('span');
            floor.className = 'c-floor';
            floor.textContent = '#' + (p.postNumber || '');
            const name = document.createElement('span');
            name.className = 'c-name';
            name.textContent = (p.author && p.author.username) ? p.author.username : '匿名';
            const time = document.createElement('span');
            time.className = 'c-time';
            time.textContent = pickcatFmtTime(p.createdAt);
            top.appendChild(floor);
            top.appendChild(name);
            top.appendChild(time);
            main.appendChild(top);

            if (p.replyToPostNumber && p.replyToPostNumber > 1) {
                const to = document.createElement('div');
                to.className = 'c-reply-to';
                const parent = byNum[p.replyToPostNumber];
                to.textContent = '↳ 回复 #' + p.replyToPostNumber + (parent && parent.author && parent.author.username ? ' ' + parent.author.username : '');
                main.appendChild(to);
            }

            const body = document.createElement('div');
            body.className = 'c-body';
            body.appendChild(pickcatSanitizeHtml(p.cookedHtml));
            main.appendChild(body);

            const plainLen = String(body.textContent || '').trim().length;
            if (plainLen > 180 && !body.querySelector('img')) {
                body.classList.add('c-clamp');
                const exp = document.createElement('button');
                exp.className = 'c-expand';
                exp.textContent = '展开';
                exp.addEventListener('click', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const clamped = body.classList.toggle('c-clamp');
                    exp.textContent = clamped ? '展开' : '收起';
                });
                main.appendChild(exp);
            }

            if (p.likeCount) {
                const like = document.createElement('div');
                like.className = 'c-like';
                like.textContent = '♥ ' + p.likeCount;
                main.appendChild(like);
            }

            row.appendChild(main);
            if (anchor && anchor.parentNode === cList) cList.insertBefore(row, anchor.nextSibling);
            else cList.appendChild(row);
            let tail = row;
            const kidTotal = countKids(p);
            if (!forced && kidTotal > 3) {
                const fold = document.createElement('button');
                fold.className = 'c-more';
                fold.style.marginLeft = (Math.min(depth + 1, 3) * 16 + 10) + 'px';
                fold.textContent = '展开 ' + kidTotal + ' 条回复';
                fold.addEventListener('click', () => {
                    const base = fold.previousElementSibling;
                    let t = base;
                    p.__kids.forEach((k) => { t = renderOne(k, depth + 1, true, t); });
                    fold.remove();
                });
                cList.insertBefore(fold, tail.nextSibling);
                tail = fold;
            } else {
                p.__kids.forEach((k) => { tail = renderOne(k, depth + 1, forced, tail); });
            }
            return tail;
        };
        let tail0 = null;
        roots.forEach((p) => { tail0 = renderOne(p, 0, false, tail0); });

        if (total > items.length) {
            const more = document.createElement('div');
            more.className = 'loading';
            more.textContent = '仅显示前 ' + items.length + ' 条，共 ' + total + ' 条（可在原帖查看全部）';
            cList.appendChild(more);
        }
    }).catch(() => {
        postEl.innerHTML = '<div class="err">读取失败，请稍后再试</div>';
        cList.innerHTML = '<div class="err">读取失败</div>';
    });
}

function applyPostPopup(enabled) {
    applySpacePreview(enabled);
    if (!enabled) {
        if (postPopupClickHandler) {
            window.removeEventListener('click', postPopupClickHandler, true);
            postPopupClickHandler = null;
        }
        closePostPopup();
        postPopupDock = [];
        renderPostPopupDock();
        return;
    }
    if (postPopupClickHandler) return;

    postPopupClickHandler = (ev) => {
        if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
        if (location.pathname.indexOf('/forum/post/') === 0) return;
        const target = ev.target;
        if (!target || !target.closest) return;
        if (target.closest('#' + POST_POPUP_HOST_ID) || target.closest('#' + POST_POPUP_DOCK_ID) || target.closest('#pickcat-settings-host')) return;
        const art = target.closest('article');
        if (!art) return;
        // 整张卡片都能点开浮窗；只放过卡片内的按钮类控件（点赞、回复、菜单等）
        if (target.closest('button, [role="button"], input, textarea, select')) return;
        const link = art.querySelector('a[href*="/forum/post/"]');
        if (!link) return;
        const m = String(link.getAttribute('href') || '').match(/\/forum\/post\/([0-9a-zA-Z-]+)/);
        if (!m) return;
        postPopupList = collectPostList();
        postPopupIndex = postPopupList.findIndex((x) => x.id === m[1]);
        if (postPopupIndex < 0) {
            postPopupList.unshift({ id: m[1], el: art });
            postPopupIndex = 0;
        }
        const rect = art.getBoundingClientRect();
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        openPostPopup(m[1], { left: rect.left, top: rect.top, width: rect.width, height: rect.height }, art);
    };
    window.addEventListener('click', postPopupClickHandler, true);
}

/* ---- 空格临时预览：鼠标悬在帖子上按住空格打开浮窗，松开收回 ---- */
let spacePreviewOpen = false;
let spaceKeyDownHandler = null;
let spaceKeyUpHandler = null;
let spaceBlurHandler = null;

function isTypingTarget(el) {
    if (!el || !el.tagName) return false;
    const tag = String(el.tagName).toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    if (el.isContentEditable) return true;
    return false;
}

function hoveredPostCard() {
    const arts = document.querySelectorAll('article:hover');
    for (let i = 0; i < arts.length; i++) {
        const a = arts[i];
        if (a.closest('#' + POST_POPUP_HOST_ID) || a.closest('#pickcat-settings-host') || a.closest('#pickcat-widget-panel')) continue;
        if (a.querySelector('a[href*="/forum/post/"]')) return a;
    }
    return null;
}

function spacePreviewStart(ev) {
    if (ev.code !== 'Space' || ev.repeat) return;
    if (location.pathname.indexOf('/forum/post/') === 0) return;
    if (isTypingTarget(ev.target)) return;
    if (ev.target && ev.target.closest && ev.target.closest('#' + POST_POPUP_HOST_ID + ',#pickcat-settings-host,#pickcat-widget-panel')) return;
    if (document.getElementById(POST_POPUP_HOST_ID)) return;
    const art = hoveredPostCard();
    if (!art) return;
    const link = art.querySelector('a[href*="/forum/post/"]');
    const m = String(link.getAttribute('href') || '').match(/\/forum\/post\/([0-9a-zA-Z-]+)/);
    if (!m) return;
    ev.preventDefault();
    ev.stopPropagation();
    postPopupList = collectPostList();
    postPopupIndex = postPopupList.findIndex((x) => x.id === m[1]);
    if (postPopupIndex < 0) {
        postPopupList.unshift({ id: m[1], el: art });
        postPopupIndex = 0;
    }
    const rect = art.getBoundingClientRect();
    spacePreviewOpen = true;
    openPostPopup(m[1], { left: rect.left, top: rect.top, width: rect.width, height: rect.height }, art);
}

function spacePreviewEnd(ev) {
    if (ev.code !== 'Space' || !spacePreviewOpen) return;
    spacePreviewOpen = false;
    ev.preventDefault();
    closePostPopup();
}

function applySpacePreview(enabled) {
    if (enabled && !spaceKeyDownHandler) {
        spaceKeyDownHandler = (e) => spacePreviewStart(e);
        spaceKeyUpHandler = (e) => spacePreviewEnd(e);
        spaceBlurHandler = () => {
            if (!spacePreviewOpen) return;
            spacePreviewOpen = false;
            closePostPopup();
        };
        window.addEventListener('keydown', spaceKeyDownHandler, true);
        window.addEventListener('keyup', spaceKeyUpHandler, true);
        window.addEventListener('blur', spaceBlurHandler);
        return;
    }
    if (!enabled && spaceKeyDownHandler) {
        window.removeEventListener('keydown', spaceKeyDownHandler, true);
        window.removeEventListener('keyup', spaceKeyUpHandler, true);
        window.removeEventListener('blur', spaceBlurHandler);
        spaceKeyDownHandler = null;
        spaceKeyUpHandler = null;
        spaceBlurHandler = null;
        if (spacePreviewOpen) {
            spacePreviewOpen = false;
            closePostPopup();
        }
    }
}

const BELL_PREVIEW_ID = 'pickcat-bell-preview';let bellPreviewWired = false;
let bellPreviewTimer = null;
let bellPreviewHideTimer = null;
let bellPreviewWatch = null;

/* 通知文案：与站点改版后的 19 种通知类型一一对应 */
const BELL_NOTIF_TEXT = {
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
    TOPIC_EVENT: '参与的帖子有新动态',
    LEVEL_CERTIFICATION: '等级认证有新进展',
    MANAGEMENT_ACTION: '社区管理通知',
    TAKEDOWN_APPEAL_DECIDED: '下架申诉有结果了',
    WORK_FORK_WARNING: '对你的作品提了 fork 警告',
    WORK_FORK_WARNING_CLEARED: 'fork 警告已解除',
    WORK_FORK_APPEAL_DECIDED: 'fork 申诉有结果了',
    QUESTION_DUPLICATE_REQUEST_DECIDED: '问答重复申请有结果了'
};

function bellNotifText(type) {
    return BELL_NOTIF_TEXT[String(type || '').toUpperCase()] || '有新消息';
}

const BELL_ANIM_FRAMES = 12;
function bellTween(el, from, to, dur, done) {
    const t0 = Date.now();
    let finished = false;
    const apply = (o, y, s) => {
        el.style.opacity = String(o);
        el.style.transform = 'translateY(' + y + 'px) scale(' + s + ')';
    };
    const finish = () => {
        if (finished) return;
        finished = true;
        apply(to.o, to.y, to.s);
        if (done) done();
    };
    const step = () => {
        if (finished) return;
        const k = Math.min(1, (Date.now() - t0) / dur);
        const e = 1 - Math.pow(1 - k, 3);
        apply(from.o + (to.o - from.o) * e, from.y + (to.y - from.y) * e, from.s + (to.s - from.s) * e);
        if (k < 1) setTimeout(step, Math.max(12, Math.round(dur / BELL_ANIM_FRAMES)));
        else finish();
    };
    step();
    setTimeout(finish, dur + 70);
}

function removeBellPreview(hard) {
    const el = document.getElementById(BELL_PREVIEW_ID);
    if (!el) return;
    if (hard) { el.remove(); return; }
    const panel = el.shadowRoot && el.shadowRoot.querySelector('.bell-panel');
    if (!panel) { el.remove(); return; }
    if (panel.dataset.leaving === '1') return;
    panel.dataset.leaving = '1';
    bellTween(panel, { o: 1, y: 0, s: 1 }, { o: 0, y: -7, s: 0.96 }, 150, () => {
        if (document.getElementById(BELL_PREVIEW_ID) === el) el.remove();
    });
}

function positionBellPreview(host, anchor) {
    const panel = host.shadowRoot && host.shadowRoot.querySelector('.bell-panel');
    if (!panel) return;
    const r = anchor.getBoundingClientRect();
    const w = panel.offsetWidth || 300;
    let left = r.right - w;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    panel.style.left = Math.round(left) + 'px';
    panel.style.top = Math.round(r.bottom + 8) + 'px';
}

function showBellPreview(anchor) {
    removeBellPreview(true);
    const dark = isDarkMode();
    const host = document.createElement('div');
    host.id = BELL_PREVIEW_ID;
    host.style.cssText = 'position:fixed;left:0;top:0;z-index:2147482900;';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
        <style>
            :host { display: block; }
            .bell-panel {
                position: fixed; width: 306px; max-height: 336px; overflow: hidden;
                display: flex; flex-direction: column; border-radius: 16px;
                font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Segoe UI", sans-serif;
                color: ${dark ? '#f2f6ff' : '#16213a'};
                background: ${dark ? 'rgba(26,33,50,0.90)' : 'rgba(255,255,255,0.92)'};
                -webkit-backdrop-filter: blur(26px) saturate(180%); backdrop-filter: blur(26px) saturate(180%);
                border: 1px solid ${dark ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.8)'};
                box-shadow: 0 18px 46px rgba(12,22,45,0.28), inset 0 1px 0 ${dark ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.9)'};
                opacity: 1; transform: none; transform-origin: top right;
            }
            .hd { display: flex; align-items: center; gap: 8px; padding: 11px 14px; font-size: 12.5px; font-weight: 700; border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(15,25,50,0.06)'}; }
            .dot { width: 7px; height: 7px; border-radius: 50%; background: #fa322d; display: none; }
            .meta { margin-left: auto; font-size: 11px; font-weight: 500; color: ${dark ? '#93a1b8' : '#8a96ab'}; }
            .list { overflow: auto; }
            .row { display: flex; gap: 9px; padding: 9px 13px; cursor: pointer; border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.05)' : 'rgba(15,25,50,0.04)'}; }
            .row:hover { background: ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(250,50,45,0.05)'}; }
            .row:last-child { border-bottom: none; }
            .ava { width: 28px; height: 28px; border-radius: 50%; flex: 0 0 auto; object-fit: cover; background: rgba(120,130,150,0.22); }
            .mid { flex: 1; min-width: 0; }
            .l1 { font-size: 12px; font-weight: 700; line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .l2 { font-size: 11.5px; line-height: 1.45; color: ${dark ? '#a9b6cd' : '#66738a'}; margin-top: 2px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
            .t { font-size: 10.5px; color: ${dark ? '#8b98ad' : '#96a1b4'}; flex: 0 0 auto; margin-top: 2px; }
            .unread { width: 6px; height: 6px; border-radius: 50%; background: #fa322d; flex: 0 0 auto; margin-top: 10px; }
            .ft { padding: 9px 14px; text-align: center; font-size: 11.5px; color: ${dark ? '#93a1b8' : '#8a96ab'}; border-top: 1px solid ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,25,50,0.05)'}; }
        </style>
        <div class="bell-panel">
            <div class="hd"><span class="dot"></span><span>消息</span><span class="meta">加载中…</span></div>
            <div class="list"></div>
            <div class="ft">点击进入消息中心</div>
        </div>
    `;
    document.documentElement.appendChild(host);
    const panel = shadow.querySelector('.bell-panel');
    positionBellPreview(host, anchor);
    panel.style.opacity = '1';
    panel.style.transform = 'translateY(-8px) scale(0.96)';
    bellTween(panel, { o: 1, y: -8, s: 0.96 }, { o: 1, y: 0, s: 1 }, 200);

    panel.addEventListener('click', () => {
        removeBellPreview(true);
        location.href = '/notifications';
    });
    panel.addEventListener('mouseenter', () => {
        if (bellPreviewHideTimer) { clearTimeout(bellPreviewHideTimer); bellPreviewHideTimer = null; }
    });
    panel.addEventListener('mouseleave', () => {
        bellPreviewHideTimer = setTimeout(() => removeBellPreview(), 220);
    });

    fetch('/api/v1/notifications?limit=6', { credentials: 'same-origin' })
        .then((r) => r.json())
        .then((data) => {
            const items = (data && data.items) ? data.items : [];
            const list = shadow.querySelector('.list');
            const meta = shadow.querySelector('.meta');
            if (!list || !host.isConnected) return;
            const unread = items.filter((i) => !i.readAt).length;
            const dot = shadow.querySelector('.dot');
            if (dot) dot.style.display = unread ? 'block' : 'none';
            meta.textContent = items.length ? (unread ? unread + ' 条未读' : '暂无未读') : '';
            if (!items.length) {
                list.innerHTML = '<div style="padding:22px 14px;text-align:center;font-size:12px;">还没有消息</div>';
                return;
            }
            items.forEach((n) => {
                const d = n.details || {};
                const actor = d.actor || {};
                const topic = d.topic || {};
                const row = document.createElement('div');
                row.className = 'row';
                const ava = document.createElement('img');
                ava.className = 'ava';
                ava.alt = '';
                ava.loading = 'lazy';
                const a = actor.avatar;
                if (a && a.url) ava.src = pickcatAbsUrl(a.url);
                else if (a && a.id) ava.src = '/api/v1/avatars/' + a.id;
                const mid = document.createElement('div');
                mid.className = 'mid';
                const l1 = document.createElement('div');
                l1.className = 'l1';
                l1.textContent = (actor.username || '有人') + ' ' + bellNotifText(n.type);
                const l2 = document.createElement('div');
                l2.className = 'l2';
                l2.textContent = topic.title || '';
                mid.appendChild(l1);
                if (topic.title) mid.appendChild(l2);
                const t = document.createElement('div');
                t.className = 't';
                t.textContent = pickcatFmtTime(n.createdAt).slice(5);
                row.appendChild(ava);
                row.appendChild(mid);
                row.appendChild(t);
                if (!n.readAt) {
                    const ud = document.createElement('div');
                    ud.className = 'unread';
                    row.appendChild(ud);
                }
                row.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    if (topic.id) location.href = '/forum/post/' + topic.id;
                    else location.href = '/notifications';
                });
                list.appendChild(row);
                const ri = list.children.length - 1;
                row.style.opacity = '1';
                row.style.transform = 'translateY(7px)';
                setTimeout(() => {
                    if (!row.isConnected) return;
                    bellTween(row, { o: 1, y: 7, s: 1 }, { o: 1, y: 0, s: 1 }, 180);
                }, 40 + ri * 34);
            });
            positionBellPreview(host, anchor);
        })
        .catch(() => {
            const list = shadow.querySelector('.list');
            if (list) list.innerHTML = '<div style="padding:22px 14px;text-align:center;font-size:12px;">读取失败</div>';
        });
}

function applyBellPreview(enabled) {
    if (!enabled) {
        bellPreviewWired = false;
        if (bellPreviewWatch) { clearInterval(bellPreviewWatch); bellPreviewWatch = null; }
        if (bellPreviewTimer) { clearTimeout(bellPreviewTimer); bellPreviewTimer = null; }
        if (bellPreviewHideTimer) { clearTimeout(bellPreviewHideTimer); bellPreviewHideTimer = null; }
        removeBellPreview(true);
        return;
    }
    if (bellPreviewWired) return;
    bellPreviewWired = true;

    const wire = () => {
        if (!bellPreviewWired) return;
        const bell = document.querySelector('header a[aria-label="消息中心"], header a[href="/notifications"]');
        if (!bell || bell.dataset.pickcatBell === '1') return;
        bell.dataset.pickcatBell = '1';
        bell.addEventListener('mouseenter', () => {
            if (bellPreviewTimer) clearTimeout(bellPreviewTimer);
            if (bellPreviewHideTimer) { clearTimeout(bellPreviewHideTimer); bellPreviewHideTimer = null; }
            bellPreviewTimer = setTimeout(() => {
                if (bellPreviewWired) showBellPreview(bell);
            }, 260);
        });
        bell.addEventListener('mouseleave', () => {
            if (bellPreviewTimer) { clearTimeout(bellPreviewTimer); bellPreviewTimer = null; }
            bellPreviewHideTimer = setTimeout(() => removeBellPreview(), 260);
        });
        bell.addEventListener('click', () => {
            if (bellPreviewTimer) { clearTimeout(bellPreviewTimer); bellPreviewTimer = null; }
            removeBellPreview();
        });
    };
    wire();
    bellPreviewWatch = setInterval(wire, 2000);
}

function applyHideCat(hide) {
    let style = document.getElementById('pickcat-hide-cat-style');
    if (hide) {
        if (!style) {
            style = document.createElement('style');
            style.id = 'pickcat-hide-cat-style';
            document.head.appendChild(style);
        }
        style.textContent = `
            img[src*="home-decoration"], img[src*="search-decoration"], img[src*="post-composer-decoration"] { display: none !important; }
            [style*="home-decoration"], [style*="search-decoration"] { background-image: none !important; }
        `;
    } else {
        if (style) style.remove();
    }
}

// ==========================================
// 模块 1.5：自定义快捷键（填充内容 / 开关功能）
// ==========================================
const HOTKEYS_KEY = 'pickcatHotkeys';
const HOTKEY_FUNCS = [
    { id: 'glassSite', label: '全站磨砂玻璃', key: 'pickcatGlassSite', def: false },
    { id: 'hideCat', label: '隐藏右下角大猫', key: 'pickcatHideCat', def: false },
    { id: 'mask', label: '背景遮罩', key: 'pickcatMaskEnabled', def: false },
    { id: 'postPopup', label: '发帖弹窗', key: 'pickcatPostPopup', def: true },
    { id: 'bellPreview', label: '通知预览', key: 'pickcatBellPreview', def: false },
    { id: 'logoOn', label: '站点 Logo 替换', key: 'pickcatLogoOn', def: true }
];
let customHotkeys = [];
let lastEditable = null;

function hotkeyComboFromEvent(e) {
    const parts = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Meta');
    const code = e.code || '';
    let key = '';
    if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
    else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
    else if (/^Numpad[0-9]$/.test(code)) key = code;
    else if (/^F([1-9]|1[0-2])$/.test(code)) key = code;
    else if (/^(Slash|Comma|Period|Semicolon|Quote|BracketLeft|BracketRight|Backslash|Backquote|Minus|Equal|Space|Enter|Tab|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|Insert|Delete|Backspace)$/.test(code)) key = code;
    else {
        key = e.key || '';
        if (!key || key === 'Control' || key === 'Alt' || key === 'Shift' || key === 'Meta') return '';
        if (key === ' ') key = 'Space';
        else if (key.length === 1) key = key.toUpperCase();
    }
    parts.push(key);
    return parts.join('+');
}

function hotkeyIsModifierOnly(e) {
    return ['Control', 'Alt', 'Shift', 'Meta'].indexOf(e.key) >= 0;
}

function loadCustomHotkeys() {
    try {
        chrome.storage.local.get([HOTKEYS_KEY], (res) => {
            const list = res && res[HOTKEYS_KEY];
            customHotkeys = Array.isArray(list) ? list.filter((it) => it && it.combo) : [];
        });
    } catch (e) { customHotkeys = []; }
}

function hotkeyFindEditableTarget() {
    const ae = document.activeElement;
    if (ae && (ae.isContentEditable || ae.tagName === 'TEXTAREA' || (ae.tagName === 'INPUT' && /^(text|url|email|search)$/i.test(ae.type)))) {
        return ae;
    }
    if (lastEditable && document.contains(lastEditable) && lastEditable.offsetParent !== null) return lastEditable;
    const cand = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], input[type="text"]'))
        .filter((el) => el.offsetHeight > 0 && el.offsetWidth > 0 && !el.disabled && !el.readOnly);
    return cand.length ? cand[0] : null;
}

function hotkeyInsertText(text) {
    const el = hotkeyFindEditableTarget();
    if (!el) {
        showToast('⚠️ 没找到可输入的位置，先点一下输入框再按快捷键');
        return false;
    }
    el.focus();
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
        const pos = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length;
        const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : pos;
        const next = el.value.slice(0, pos) + text + el.value.slice(end);
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, next);
        el.selectionStart = el.selectionEnd = pos + text.length;
        el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount) return false;
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const node = document.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
    return true;
}

function hotkeyToggleFunc(fnId) {
    const meta = HOTKEY_FUNCS.find((f) => f.id === fnId);
    if (!meta) return false;
    chrome.storage.local.get([meta.key], (res) => {
        const cur = res[meta.key] === undefined ? meta.def : res[meta.key] === true;
        const next = !cur;
        chrome.storage.local.set({ [meta.key]: next }, () => {
            try { loadAllConfigs(); } catch (e) { /* 配置尚未就绪时忽略 */ }
            showToast((next ? '✅ 已开启：' : '⛔ 已关闭：') + meta.label);
        });
    });
    return true;
}

function runCustomHotkey(rule) {
    if (!rule) return;
    if (rule.type === 'toggle') hotkeyToggleFunc(rule.fn);
    else hotkeyInsertText(rule.text || '');
}

function hotkeyDeepTarget(e) {
    if (typeof e.composedPath === 'function') {
        const path = e.composedPath();
        if (path && path.length) return path[0];
    }
    return e.target;
}

function hotkeyOnKeyDown(e) {
    if (e.__pickcatHkHandled) return;
    const deep = hotkeyDeepTarget(e);
    if (deep && deep.classList && deep.classList.contains('hk-combo')) return;
    if (!customHotkeys.length) return;
    if (hotkeyIsModifierOnly(e)) return;
    const combo = hotkeyComboFromEvent(e);
    if (!combo) return;
    const rule = customHotkeys.find((it) => it.combo === combo);
    if (!rule) return;
    e.__pickcatHkHandled = true;
    e.preventDefault();
    e.stopPropagation();
    runCustomHotkey(rule);
}
window.addEventListener('keydown', hotkeyOnKeyDown, true);
document.addEventListener('keydown', hotkeyOnKeyDown, true);
window.addEventListener('keydown', hotkeyOnKeyDown, false);
document.addEventListener('keydown', hotkeyOnKeyDown, false);

document.addEventListener('focusin', (e) => {
    const t = hotkeyDeepTarget(e);
    if (t && (t.isContentEditable || t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && /^(text|url|email|search)$/i.test(t.type)))) {
        lastEditable = t;
    }
}, true);

try {
    loadCustomHotkeys();
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes[HOTKEYS_KEY]) loadCustomHotkeys();
    });
} catch (e) { /* ignore */ }

// ==========================================
// 模块 2：社区优化
// ==========================================
// ---- 创作栏快捷入口（Kitten3 / Kitten4 / BoxPlay / VOXA）----
// 做法统一：克隆站点现有的 KittenN 卡片，只换标题 / 图标 / 链接 / 简介，
// 原节点一根手指都不动，关掉开关就把克隆删掉，页面当场回到原样。
const KITTEN3_DESC = '和搭积木一样有趣的编程';
const CREATION_SHORTCUTS = [
    { id: 'pickcat-custom-kitten4', title: 'Kitten4', url: 'https://kitten4.codemao.cn/', icon: 'icons/kitten4.png', desc: '体验全新升级的源码编辑器' },
    { id: 'pickcat-custom-kitten3', title: 'Kitten3', url: 'https://kitten.codemao.cn/', icon: 'icons/kitten3.png', desc: KITTEN3_DESC },
    { id: 'pickcat-custom-boxplay', title: 'BoxPlay', url: 'https://boxplay.dao3.fun/', icon: 'icons/boxplay.png', desc: '把想象变成作品' },
    { id: 'pickcat-custom-voxa', title: 'VOXA', url: 'https://staging-local.dao3.fun/voxa/', icon: 'icons/dao3.png', desc: '岛3模型在线编辑器' }
];
const SHORTCUT_BY_TITLE = {};
CREATION_SHORTCUTS.forEach(sc => { SHORTCUT_BY_TITLE[sc.title] = sc; });

const CREATION_SHORTCUT_TITLES = CREATION_SHORTCUTS.map(sc => sc.title);
function creationSelected() {
    const raw = Array.isArray(config.shortcuts) ? config.shortcuts : CREATION_SHORTCUT_TITLES;
    const list = raw.filter(t => CREATION_SHORTCUT_TITLES.indexOf(t) >= 0);
    return CREATION_SHORTCUTS.filter(sc => list.indexOf(sc.title) >= 0);
}

function shortLabelOf(el) {
    const span = el.querySelector('span');
    const fromSpan = span ? span.textContent.trim() : '';
    const fromAria = (el.getAttribute('aria-label') || '').trim();
    const fromAll = (el.textContent || '').trim();
    return fromSpan || fromAria || fromAll;
}

function injectCreationShortcuts() {
    // 开关关着：把已经插进去的克隆全撤掉（不等刷新）
    if (!config.kitten4) { removeCreationShortcuts(); return; }

    // 修历史遗留：早期误把帖子链接当模板克隆出来的入口，没有 data-pickcat-sc 标记，删掉重建
    document.querySelectorAll('a[id^="pickcat-custom-"]').forEach((el) => {
        if (el.getAttribute('data-pickcat-sc') !== el.id) el.remove();
    });

    const selected = creationSelected();
    CREATION_SHORTCUTS.forEach(sc => {
        if (selected.indexOf(sc) < 0) {
            const old = document.getElementById(sc.id);
            if (old) old.remove();
        }
    });

    // 模板必须是创作栏里的编辑器入口：外链 codemao / dao3，主标题短，不能是帖子 / 搜索 / 个人页
    const isEditorEntry = (link) => {
        if (CREATION_SHORTCUTS.some(sc => sc.id === link.id)) return false;
        const href = link.getAttribute('href') || '';
        if (!href) return false;
        if (href.indexOf('/forum') >= 0 || href.indexOf('/post') >= 0 ||
            href.indexOf('/search') >= 0 || href.indexOf('/profile') >= 0) return false;
        if (!(/codemao\.cn/i.test(href) || /dao3\.fun/i.test(href))) return false;
        const label = shortLabelOf(link);
        if (!label || label.length > 24) return false;
        return link.textContent.includes('KittenN');
    };

    let template = null;
    document.querySelectorAll('a').forEach(link => {
        if (template) return;
        if (isEditorEntry(link)) template = link;
    });
    if (!template) return;

    const parent = template.parentNode;
    if (!parent || !parent.isConnected) return;

    // 按顺序接在 KittenN 后面：Kitten4 → Kitten3 → BoxPlay → VOXA
    let anchor = template;
    selected.forEach(sc => {
        let node = document.getElementById(sc.id);
        if (!node) {
            node = template.cloneNode(true);
            node.id = sc.id;
            node.href = sc.url;
            node.target = '_blank';
            node.setAttribute('data-pickcat-sc', sc.id);
            node.setAttribute('aria-label', sc.title);
            const img = node.querySelector('img');
            if (img) {
                // 站点的图标是 <img srcset="/_ipx/s_28x28/… 1x, … 2x">。
                // 只改 src 的话浏览器仍会按 srcset 取图 —— 结果要么显示 KittenN 的图标，
                // 要么因为候选地址异常而整个空白（就是一个空的深色方块），所以先摘掉 srcset / sizes。
                img.removeAttribute('srcset');
                img.removeAttribute('sizes');
                img.removeAttribute('loading');
                img.src = safeGetURL(sc.icon);
                img.style.objectFit = 'contain';
                // 站点的 <span data-image-state> 只在图片加载完成后才恢复显示；克隆节点里这个状态
                // 是跟着原生节点一起复制过来的，可能停在占位态，这里直接标记为已加载。
                const shell = img.parentElement;
                if (shell && shell.hasAttribute('data-image-state')) shell.setAttribute('data-image-state', 'loaded');
            }
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            let textNode;
            while ((textNode = walker.nextNode())) {
                if (textNode.nodeValue.includes('KittenN')) {
                    textNode.nodeValue = textNode.nodeValue.replace('KittenN', sc.title);
                    break;
                }
            }
            // 副标题那行小字换成自己的简介（原生文案是 KittenN 的「三端合一…」）
            node.querySelectorAll('span, div, p').forEach(el => {
                if (el.children.length === 0 && el.textContent.trim().startsWith('三端合一')) {
                    el.textContent = sc.desc;
                }
            });
            if (anchor.parentNode !== parent || !anchor.isConnected) anchor = template;
            parent.insertBefore(node, anchor.nextSibling);
        }
        anchor = node;
    });
}

function removeCreationShortcuts() {
    CREATION_SHORTCUTS.forEach(sc => {
        const node = document.getElementById(sc.id);
        if (node) node.remove();
    });
    document.querySelectorAll('[data-pickcat-sc]').forEach((n) => n.remove());
}

let creationShortcutObserver = null;
let creationPopoverTimer = null;

function injectPopoverShortcuts() {
    const grid = document.querySelector('[data-slot="content"] div[class*="grid-cols-3"]');
    if (!grid) return;
    const selected = config.kitten4 ? creationSelected() : [];
    const want = selected.map((sc) => sc.id).join('|');
    const clones = Array.prototype.slice.call(grid.querySelectorAll('a[data-pickcat-sc]'));
    if (clones.map((n) => n.getAttribute('data-pickcat-sc')).join('|') === want) return;
    let template = null;
    Array.prototype.slice.call(grid.querySelectorAll('a')).forEach((a) => {
        if (template || a.getAttribute('data-pickcat-sc')) return;
        const href = a.getAttribute('href') || '';
        if (/codemao\.cn|dao3\.fun/.test(href)) template = a;
    });
    clones.forEach((n) => n.remove());
    if (!selected.length || !template) return;
    selected.forEach((sc) => {
        const node = template.cloneNode(true);
        node.removeAttribute('style');
        node.removeAttribute('data-v-43cf4649');
        node.classList.remove('animate-creation-pop', 'desktop:animate-creation-unfold');
        node.style.opacity = '1';
        node.setAttribute('data-pickcat-sc', sc.id);
        node.setAttribute('aria-label', sc.title);
        node.href = sc.url;
        node.target = '_blank';
        node.rel = 'noopener noreferrer';
        const img = node.querySelector('img');
        if (img) {
            img.removeAttribute('srcset');
            img.removeAttribute('sizes');
            img.removeAttribute('loading');
            img.src = safeGetURL(sc.icon);
            img.style.objectFit = 'contain';
            const shell = img.parentElement;
            if (shell && shell.hasAttribute('data-image-state')) shell.setAttribute('data-image-state', 'loaded');
        }
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        let tn;
        while ((tn = walker.nextNode())) {
            if (tn.nodeValue.indexOf('KittenN') >= 0) {
                tn.nodeValue = tn.nodeValue.replace('KittenN', sc.title);
                break;
            }
        }
        grid.appendChild(node);
    });
}

function watchCreationPopover() {
    if (creationShortcutObserver) return;
    creationShortcutObserver = new MutationObserver(() => {
        if (creationPopoverTimer) return;
        creationPopoverTimer = setTimeout(() => {
            creationPopoverTimer = null;
            injectPopoverShortcuts();
        }, 120);
    });
    creationShortcutObserver.observe(document.documentElement, { childList: true, subtree: true });
}

// 兼容旧调用名（别的地方还在用）
function injectKitten4() { injectCreationShortcuts(); }
function injectKitten3() { /* 已并入 injectCreationShortcuts */ }
function removeKitten4() { removeCreationShortcuts(); }
function removeKitten3() { /* 已并入 removeCreationShortcuts */ }

function processLinks() {
    const currentHost = window.location.hostname;
    document.querySelectorAll('a').forEach(link => {
        const href = link.getAttribute('href');
        if (!href || href.includes('/forum/category/')) return;
        const raw = href.trim();
        if (/^https?:$/i.test(raw) || raw === '' || raw === '#') return;
        if (!href.startsWith('#') && !href.includes(currentHost) && !href.startsWith('javascript:') && !href.startsWith('/')) {
            let abs = '';
            try { abs = new URL(raw, window.location.href).href; } catch (e) { abs = ''; }
            if (!abs || (!abs.startsWith('http://') && !abs.startsWith('https://'))) return;
            if (abs === window.location.href) return;
            link.setAttribute('target', '_blank');
            if (!link.dataset.externalHooked) {
                link.dataset.externalHooked = 'true';
                link.addEventListener('click', function(e) {
                    if (e.button !== 0) return;
                    const h = (link.getAttribute('href') || '').trim();
                    let u = '';
                    try { u = new URL(h, window.location.href).href; } catch (err) { u = ''; }
                    if (!u || (!u.startsWith('http://') && !u.startsWith('https://')) || u === window.location.href) return;
                    e.preventDefault();
                    e.stopPropagation();
                    try { window.open(u, '_blank', 'noopener'); } catch (err) { /* ignore */ }
                });
            }
        }
    });
}

// ---- 小组件（天气 / 木鱼 / 倒数日）----
const WIDGET_HOST_ID = 'pickcat-widget-host';
const WIDGET_CELL = 28;
const WIDGET_ROWS = 1;
const WIDGET_LAYOUT = '4';
const COUNTDOWN_KEY = 'pickcatCountdown';
const WIDGET_DEFS = {
    weather: { h: 1 },
    muyu: { h: 1 },
    countdown: { h: 1 },
    notify: { h: 1 }
};
const WIDGET_DEFAULT = [{ id: 'weather', col: 0, row: 0 }, { id: 'muyu', col: 3, row: 0 }, { id: 'countdown', col: 5, row: 0 }];

let widgetGrid = { cols: 6, gap: 4, sizes: { weather: { w: 3, h: 1 }, muyu: { w: 3, h: 1 }, countdown: { w: 3, h: 1 } } };
let muyuCount = 0;
let weatherCache = null;
let countdownData = { title: '倒数日', date: '' };
let widgetExpanded = false;

function parseCountdown(raw) {
    if (!raw) return { title: '倒数日', date: '' };
    try {
        const d = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return {
            title: String((d && d.title) || '倒数日').slice(0, 24),
            date: /^\d{4}-\d{2}-\d{2}$/.test(String((d && d.date) || '')) ? String(d.date) : ''
        };
    } catch (e) { return { title: '倒数日', date: '' }; }
}

function countdownDays(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(date + 'T00:00:00');
    if (isNaN(target.getTime())) return null;
    return Math.round((target.getTime() - today.getTime()) / 86400000);
}

function countdownLabel(date) {
    const diff = countdownDays(date);
    if (diff === null) return '未设置日期';
    if (diff > 0) return '还有 ' + diff + ' 天';
    if (diff === 0) return '就是今天';
    return '已过去 ' + (-diff) + ' 天';
}

function defaultCountdownDate() {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString().slice(0, 10);
}

function widgetSize(id) {
    const s = widgetGrid.sizes && widgetGrid.sizes[id];
    if (s) return s;
    return { w: 3, h: 1 };
}

function widgetSizesFor(cols) {
    const weather = Math.max(2, Math.min(4, cols - 2));
    const muyu = Math.max(2, Math.min(3, cols - weather));
    return { weather: { w: weather, h: 1 }, muyu: { w: muyu, h: 1 }, countdown: { w: Math.max(2, Math.min(3, cols - 2)), h: 1 }, notify: { w: 3, h: 1 } };
}

function computeWidgetGrid(host) {
    // Dock/顶部横条模式：固定 10 列，卡片按列自由摆放，空位显示灰色占位
    if (document.documentElement.classList.contains('pickcat-pro-bar-on')) {
        widgetGrid = {
            cols: 10, gap: 6, safeRight: 10, cellW: 0, cellH: 44,
            sizes: { weather: { w: 3, h: 1 }, muyu: { w: 2, h: 1 }, countdown: { w: 2, h: 1 }, notify: { w: 3, h: 1 } }
        };
        return widgetGrid;
    }
    const header = document.querySelector('header[class*="h-16"]');
    const right = header && header.querySelector('.ml-auto');
    if (!header || !right) {
        widgetGrid = { cols: 12, gap: 6, safeRight: 12, sizes: widgetSizesFor(12) };
        return widgetGrid;
    }
    const prev = host ? host.style.display : null;
    if (host) host.style.display = 'none';
    const headerRect = header.getBoundingClientRect();
    let navEnd = headerRect.left;
    Array.prototype.forEach.call(header.children, (el) => {
        if (el === right || el === host) return;
        const r = el.getBoundingClientRect();
        if (r.width && r.right > navEnd) navEnd = r.right;
    });
    if (host) host.style.display = prev || '';
    const avail = right.getBoundingClientRect().left - navEnd - 14;
    const gap = 6;
    let cols = Math.floor((avail + gap) / (WIDGET_CELL + gap));
    cols = Math.max(3, Math.min(cols, 40));
    widgetGrid = { cols, gap, safeRight: cols, avail, sizes: widgetSizesFor(cols) };
    return widgetGrid;
}

function widgetClamp(col, row, id) {
    const def = widgetSize(id);
    return {
        col: Math.max(0, Math.min(Number(col) || 0, widgetGrid.cols - def.w)),
        row: Math.max(0, Math.min(Number(row) || 0, WIDGET_ROWS - def.h))
    };
}

function widgetFreeSlot(list, id) {
    const def = widgetSize(id);
    const start = Math.max(0, (widgetGrid.safeRight || widgetGrid.cols) - def.w);
    for (let r = 0; r <= WIDGET_ROWS - def.h; r++) {
        for (let c = start; c >= 0; c--) {
            const hit = list.some((it) => {
                const d = widgetSize(it.id);
                if (!WIDGET_DEFS[it.id]) return false;
                return c < it.col + d.w && it.col < c + def.w && r < it.row + d.h && it.row < r + def.h;
            });
            if (!hit) return { col: c, row: r };
        }
    }
    return { col: Math.max(0, start), row: 0 };
}

function weatherEmoji(code) {
    const c = Number(code);
    if (c === 0) return '☀️';
    if (c <= 3) return '⛅';
    if (c === 45 || c === 48) return '🌫️';
    if (c >= 51 && c <= 67) return '🌦️';
    if (c >= 71 && c <= 77) return '❄️';
    if (c >= 80 && c <= 82) return '🌧️';
    if (c >= 85 && c <= 86) return '🌨️';
    if (c >= 95) return '⛈️';
    return '☁️';
}

let weatherLoc = null;

function reverseCity(lat, lon) {
    return fetch('https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=' + lat + '&longitude=' + lon + '&localityLanguage=zh-CN')
        .then((r) => r.json())
        .then((d) => (d && (d.city || d.locality || d.principalSubdivision)) || '')
        .catch(() => '');
}

function ipLocate() {
    const chain = ['https://ipwho.is/', 'https://ipapi.co/json/'];
    const next = (i) => {
        if (i >= chain.length) return Promise.reject(new Error('ip fail'));
        return fetch(chain[i]).then((r) => r.json()).then((d) => {
            if (!d) throw new Error('ip fail');
            const lat = d.latitude !== undefined ? d.latitude : d.lat;
            const lon = d.longitude !== undefined ? d.longitude : d.lon;
            if (d.success === false || lat === undefined || lon === undefined) throw new Error('ip fail');
            return { lat: Number(lat), lon: Number(lon), city: d.city || d.region || d.country_name || '' };
        }).catch(() => next(i + 1));
    };
    return next(0);
}

function geoLocate() {
    return new Promise((res, rej) => {
        if (!navigator.geolocation) return rej(new Error('no geo'));
        navigator.geolocation.getCurrentPosition(
            (p) => res({ lat: p.coords.latitude, lon: p.coords.longitude, city: '' }),
            (e) => rej(e),
            { timeout: 6000, maximumAge: 60 * 60 * 1000, enableHighAccuracy: false }
        );
    });
}

function resolveWeatherLoc() {
    if (weatherLoc) return Promise.resolve(weatherLoc);
    const done = (loc) => {        weatherLoc = { lat: loc.lat, lon: loc.lon, city: loc.city || '', ts: Date.now() };
        try { chrome.storage.local.set({ pickcatWeatherLoc: JSON.stringify(weatherLoc) }); } catch (e) { /* ignore */ }
        return weatherLoc;
    };
    return ipLocate()
        .then((loc) => reverseCity(loc.lat, loc.lon).then((city) => done({ lat: loc.lat, lon: loc.lon, city: city || loc.city })))
        .catch(() => geoLocate().then((loc) => reverseCity(loc.lat, loc.lon).then((city) => done({ lat: loc.lat, lon: loc.lon, city: city })))
            .catch(() => done({ lat: 32.0603, lon: 118.7969, city: '南京' })));
}

function paintWeather() {
    if (!weatherCache) return;
    try { renderWidgetDock(); } catch (e) { /* ignore */ }
}

function loadWeather(force) {
    const now = Date.now();
    if (!force && weatherCache && now - weatherCache.ts < 10 * 60 * 1000) return;
    resolveWeatherLoc().then((loc) => {
        const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + Number(loc.lat).toFixed(4) +
            '&longitude=' + Number(loc.lon).toFixed(4) +
            '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m' +
            '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=1';
        return fetch(url).then((r) => r.json()).then((d) => {
            const cur = d && d.current;
            if (!cur || cur.temperature_2m === null || cur.temperature_2m === undefined) return;
            const daily = (d && d.daily) || {};
            const num = (v) => (v === null || v === undefined || isNaN(Number(v)) ? null : Math.round(Number(v)));
            weatherCache = {
                ts: Date.now(),
                t: Math.round(cur.temperature_2m),
                code: cur.weather_code,
                hum: num(cur.relative_humidity_2m),
                wind: num(cur.wind_speed_10m),
                apparent: num(cur.apparent_temperature),
                max: num((daily.temperature_2m_max || [])[0]),
                min: num((daily.temperature_2m_min || [])[0]),
                precip: num((daily.precipitation_probability_max || [])[0]),
                city: loc.city || ''
            };
            try { chrome.storage.local.set({ pickcatWeatherCache: JSON.stringify(weatherCache) }); } catch (e) { /* ignore */ }
            paintWeather();
        });
    }).catch(() => {
        setTimeout(() => { loadWeather(true); }, 60 * 1000);
    });
}

setInterval(() => { loadWeather(true); }, 10 * 60 * 1000);

function parseWidgets(raw) {
    if (raw === undefined || raw === null || raw === '') return null;
    try {
        const arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return null;
        return arr.filter((it) => it && WIDGET_DEFS[it.id]).map((it) => {
            return { id: it.id, col: Number(it.col) || 0, row: Number(it.row) || 0 };
        });
    } catch (e) { return null; }
}

function saveWidgets(list) {
    config.widgets = (list || []).slice();
    config.widgetsV = WIDGET_LAYOUT;
    try { renderWidgetDock(); } catch (e) { /* ignore */ }
    try { refreshWidgetPanel(); } catch (e) { /* ignore */ }
    try {
        chrome.storage.local.set({ pickcatWidgets: JSON.stringify(config.widgets), pickcatWidgetsV: WIDGET_LAYOUT }, () => {
            loadAllConfigs();
            if (panelRefreshHook) { try { panelRefreshHook(); } catch (e) { /* ignore */ } }
            try { refreshWidgetPanel(); } catch (e) { /* ignore */ }
        });
    } catch (e) { /* ignore */ }
}


/* ---- 信息角标（回复与 @ / 收到的赞 / 关注动态 / 系统通知）----
   站点 2026-12 改版后消息中心分成 4 个 tab（?tab=reply|like|follow|system），
   这四组正好覆盖 /api/v1/notification-summary 里 unreadCountByType 的全部 19 个类型，
   角标按同一套分组显示，数字和站点 tab 上的一致。 */
const NOTIFY_TTL = 8 * 1000;
const NOTIFY_POLL = 10 * 1000;
let notifyWatching = false;
let notifyPollTimer = null;
let notifyLastHref = '';
const NOTIFY_KEYS = ['reply', 'like', 'follow', 'sys'];
const NOTIFY_GROUPS = {
    reply: ['REPLY_CREATED', 'WORK_COMMENT_CREATED', 'WORK_COMMENT_REPLY_CREATED', 'USER_MENTIONED', 'WORK_COMMENT_MENTIONED'],
    like: ['POST_LIKED', 'WORK_LIKED', 'WORK_COMMENT_LIKED'],
    follow: ['FOLLOWED_AUTHOR_TOPIC_PUBLISHED', 'FOLLOWED_AUTHOR_WORK_PUBLISHED'],
    sys: [
        'MANAGEMENT_ACTION', 'TOPIC_EVENT', 'LEVEL_CERTIFICATION', 'USER_FOLLOWED',
        'WORK_FORK_WARNING', 'WORK_FORK_WARNING_CLEARED', 'WORK_FORK_APPEAL_DECIDED',
        'TAKEDOWN_APPEAL_DECIDED', 'QUESTION_DUPLICATE_REQUEST_DECIDED'
    ]
};
const NOTIFY_TYPE_GROUP = {};
Object.keys(NOTIFY_GROUPS).forEach((g) => { NOTIFY_GROUPS[g].forEach((t) => { NOTIFY_TYPE_GROUP[t] = g; }); });
const NOTIFY_TAB = { reply: 'reply', like: 'like', follow: 'follow', sys: 'system' };
const NOTIFY_LABEL = { reply: '回复与 @', like: '收到的赞', follow: '关注动态', sys: '系统通知' };
const notifySeenTypes = new Set();
let notifyData = { at: 0, ok: false, pending: false, counts: { reply: 0, like: 0, follow: 0, sys: 0 } };

/* 站点通知类型不止 REPLY_CREATED 一种（评论/追更/楼层回复各有一套命名），
   只按三个枚举精确匹配会把回复漏到「系统通知」里。改成读所有可能的类型字段，
   再按关键词归类，认不出来的才落到系统通知。 */
function notifyTypeText(it) {
    if (!it) return '';
    if (typeof it === 'string') return it;
    const parts = [];
    ['type', 'kind', 'event', 'eventType', 'category', 'action', 'subtype'].forEach((k) => {
        if (it[k] != null) parts.push(String(it[k]));
    });
    ['payload', 'data', 'meta', 'target'].forEach((k) => {
        const o = it[k];
        if (o && typeof o === 'object') {
            ['type', 'kind', 'event', 'eventType', 'action'].forEach((kk) => {
                if (o[kk] != null) parts.push(String(o[kk]));
            });
        }
    });
    return parts.join(' ');
}

/* 先按站点真实枚举精确归组；只有完全没见过的类型才退回关键词兜底 */
function notifyClassify(it) {
    const parts = notifyTypeText(it).toUpperCase().split(/\s+/).filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
        const g = NOTIFY_TYPE_GROUP[parts[i]];
        if (g) return g;
    }
    const t = parts.join(' ');
    if (/MENTION|USER_AT|_AT_|@/.test(t)) return 'reply';
    if (/REPLY|REPLIED|COMMENT|RESPOND|ANSWER|QUOTE|FEEDBACK|回复|评论|追更/.test(t)) return 'reply';
    if (/LIKE|LIKED|THUMB|VOTE|FAVOU?RITE|STAR|HEART|REACTION|点赞|赞/.test(t)) return 'like';
    if (/FOLLOW|SUBSCRIBE|关注|新作品|新帖/.test(t)) return 'follow';
    /* 类型字段缺失或只有数字枚举时，看结构兜底 */
    if (it && typeof it === 'object') {
        if (it.comment || it.reply || it.replyId || it.commentId) return 'reply';
        if (it.like || it.likeId) return 'like';
        if (it.mention || it.mentionId) return 'reply';
        if (it.follow || it.followedUserId) return 'follow';
    }
    return 'sys';
}

function notifyTitle() {
    if (!notifyData.ok) return '登录后才能读取通知数（点一下去消息中心）';
    const c = notifyData.counts;
    return '未读：回复与 @ ' + c.reply + ' · 收到的赞 ' + c.like + ' · 关注动态 ' + c.follow + ' · 系统 ' + c.sys;
}

function paintNotify() {
    const host = document.getElementById(WIDGET_HOST_ID);
    if (!host || !host.shadowRoot) return;
    const card = host.shadowRoot.querySelector('.w-notify');
    if (!card) return;
    const c = notifyData.counts;
    NOTIFY_KEYS.forEach((k) => {
        const el = card.querySelector('.nf[data-k="' + k + '"]');
        if (!el) return;
        const b = el.querySelector('.nf-n');
        if (b) b.textContent = notifyData.ok ? String(c[k] || 0) : '–';
        el.classList.toggle('zero', notifyData.ok && !c[k]);
    });
    const dt = card.querySelector('.detail');
    if (dt) dt.textContent = notifyTitle();
    card.title = notifyTitle();
}

function notifyEmptyCounts() { return { reply: 0, like: 0, follow: 0, sys: 0 }; }

/* 计数来源优先级：
   1) /api/v1/notification-summary 的 unreadCountByType —— 站点自己也在用，数字与 tab 完全一致；
   2) 接口不可用（旧站点、未登录、字段改名）时退回拉通知列表自己归组，保证不空白。 */
function loadNotify(force) {
    const now = Date.now();
    if (!force && notifyData.at && now - notifyData.at < NOTIFY_TTL) return;
    if (notifyData.pending) return;
    notifyData.pending = true;

    const settle = (ok, counts) => {
        notifyData = { at: Date.now(), ok: ok, pending: false, counts: counts || notifyEmptyCounts() };
        paintNotify();
    };

    const fromList = () => fetch('/api/v1/notifications?limit=50', { credentials: 'same-origin', signal: AbortSignal.timeout(8000) })
        .then((r) => {
            if (r.status === 401 || r.status === 403) throw new Error('login');
            return r.ok ? r.json() : null;
        })
        .then((j) => {
            const arr = Array.isArray(j) ? j : ((j && (j.items || j.notifications || j.data || j.results)) || []);
            const c = notifyEmptyCounts();
            arr.forEach((it) => {
                if (!it || it.readAt) return;
                const kind = notifyClassify(it);
                if (kind === 'sys') {
                    const raw = notifyTypeText(it).trim();
                    if (raw && !NOTIFY_TYPE_GROUP[raw.toUpperCase()] && !notifySeenTypes.has(raw)) {
                        notifySeenTypes.add(raw);
                        try { console.debug('[pickcat] 未识别的通知类型：', raw, it); } catch (e) { /* ignore */ }
                    }
                }
                c[kind]++;
            });
            settle(true, c);
        })
        .catch(() => settle(false, null));

    fetch('/api/v1/notification-summary', { credentials: 'same-origin', signal: AbortSignal.timeout(6000) })
        .then((r) => {
            if (r.status === 401 || r.status === 403) throw new Error('login');
            return r.ok ? r.json() : null;
        })
        .then((j) => {
            const byType = j && (j.unreadCountByType || j.unread_count_by_type);
            if (!byType || typeof byType !== 'object') throw new Error('no-summary');
            const c = notifyEmptyCounts();
            Object.keys(byType).forEach((t) => {
                const n = Number(byType[t]) || 0;
                const key = String(t).toUpperCase();
                const g = NOTIFY_TYPE_GROUP[key];
                if (!g && n && !notifySeenTypes.has(key)) {
                    notifySeenTypes.add(key);
                    try { console.debug('[pickcat] 未识别的通知类型：', t); } catch (e) { /* ignore */ }
                }
                if (!n) return;
                c[g || 'sys'] += n;
            });
            settle(true, c);
        })
        .catch(() => fromList());
}

const NOTIFY_ICONS = {
    reply: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    like: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>',
    follow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="9.5" cy="8" r="3.6"/><path d="M3.5 20a6 6 0 0 1 12 0"/><path d="M18.5 8.5v6"/><path d="M21.5 11.5h-6"/></svg>',
    sys: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg>',
};

function startNotifyWatch() {
    if (notifyWatching) { paintNotify(); return; }
    notifyWatching = true;
    notifyLastHref = location.href;
    loadNotify(true);
    notifyPollTimer = setInterval(() => {
        if (!document.getElementById(WIDGET_HOST_ID)) return;
        if (location.href !== notifyLastHref) { notifyLastHref = location.href; loadNotify(true); return; }
        loadNotify(true);
    }, NOTIFY_POLL);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') loadNotify(true);
    });
    window.addEventListener('focus', () => loadNotify(true));
    window.addEventListener('popstate', () => setTimeout(() => loadNotify(true), 400));
    try {
        ['pushState', 'replaceState'].forEach((fn) => {
            const orig = history[fn];
            if (typeof orig !== 'function' || orig.__pickcatNotifyPatched) return;
            const wrapped = function () {
                const r = orig.apply(this, arguments);
                setTimeout(() => loadNotify(true), 400);
                return r;
            };
            wrapped.__pickcatNotifyPatched = true;
            history[fn] = wrapped;
        });
    } catch (e) { /* ignore */ }
}

function notifyDot(k) {
    const c = notifyData.counts;
    const txt = notifyData.ok ? String(c[k] || 0) : '–';
    const zero = notifyData.ok && !c[k];
    const icon = NOTIFY_ICONS[k] || NOTIFY_ICONS.sys;
    return '<span class="nf' + (zero ? ' zero' : '') + '" data-k="' + k + '" title="' + (NOTIFY_LABEL[k] || '') + '"><i>' + icon + '</i><b class="nf-n">' + txt + '</b></span>';
}

function renderWidgetDock() {    let items = (config.widgets || []).filter((it) => WIDGET_DEFS[it.id]);
    const header = document.querySelector('header[class*="h-16"]');
    const barMode = document.documentElement.classList.contains('pickcat-pro-bar-on');
    let host = document.getElementById(WIDGET_HOST_ID);
    if (!header && !barMode) {
        if (host) host.remove();
        return;
    }
    if (!host) {
        host = document.createElement('div');
        host.id = WIDGET_HOST_ID;
        if (barMode) {
            const barWidgets = document.getElementById('pickcat-pro-bar-widgets');
            (barWidgets || document.body).appendChild(host);
        } else {
            const right = header.querySelector('.ml-auto');
            if (right && right.parentElement === header) header.insertBefore(host, right);
            else header.appendChild(host);
        }
    }

    const dark = isDarkMode();
    const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    host.style.display = (items.length || widgetDrag) ? '' : 'none';
    computeWidgetGrid(host);
    const gap = widgetGrid.gap;

    if (!barMode && config.widgetsV !== WIDGET_LAYOUT && items.length) {
        const migrated = [];
        let c = widgetGrid.safeRight || widgetGrid.cols;
        items.slice().reverse().forEach((it) => {
            const d = widgetSize(it.id);
            c = Math.max(0, c - d.w);
            migrated.unshift({ id: it.id, col: c, row: 0 });
            c = Math.max(0, c - 1);
        });
        items = migrated;
        config.widgets = migrated;
        config.widgetsV = WIDGET_LAYOUT;
        try {
            chrome.storage.local.set({ pickcatWidgets: JSON.stringify(migrated), pickcatWidgetsV: WIDGET_LAYOUT });
        } catch (e) { /* ignore */ }
    }

    if (barMode) {
        const barWidgets = document.getElementById('pickcat-pro-bar-widgets');
        if (barWidgets && host.parentElement !== barWidgets) barWidgets.appendChild(host);
        host.style.position = 'relative';
        host.style.top = 'auto';
        host.style.left = 'auto';
        host.style.transform = 'none';
        host.style.width = '100%';
        host.style.maxWidth = 'none';
        host.style.margin = '0';
        host.style.alignSelf = 'flex-start';
        host.style.zIndex = 'auto';
        host.style.pointerEvents = 'auto';
    } else {
        const dockW = widgetGrid.cols * WIDGET_CELL + (widgetGrid.cols - 1) * gap;
        const headerRect = header.getBoundingClientRect();
        const rightGroup = header.querySelector('.ml-auto');
        const rightLeft = rightGroup ? rightGroup.getBoundingClientRect().left : headerRect.right;
        host.style.position = 'absolute';
        host.style.top = '50%';
        host.style.transform = 'translateY(-50%)';
        host.style.left = Math.max(6, rightLeft - headerRect.left - dockW - 14) + 'px';
        host.style.width = dockW + 'px';
        host.style.maxWidth = 'none';
        host.style.zIndex = 'auto';
    }

    const cityText = (weatherCache && weatherCache.city) || (weatherLoc && weatherLoc.city) || '';
    const wxRange = weatherCache && weatherCache.max !== null && weatherCache.max !== undefined && weatherCache.min !== null && weatherCache.min !== undefined
        ? weatherCache.min + '°~' + weatherCache.max + '°' : '--°';
    const wxDetail = weatherCache
        ? [
            weatherCache.apparent !== undefined && weatherCache.apparent !== null ? '体感 ' + weatherCache.apparent + '°' : '',
            weatherCache.precip !== undefined && weatherCache.precip !== null ? '降水 ' + weatherCache.precip + '%' : '',
            weatherCache.hum !== undefined && weatherCache.hum !== null ? '湿度 ' + weatherCache.hum + '%' : '',
            weatherCache.wind !== undefined && weatherCache.wind !== null ? '风 ' + weatherCache.wind + 'km/h' : ''
        ].filter(Boolean).join(' · ') || '实时天气'
        : '正在获取天气…';
    const cdLabel = countdownLabel(countdownData.date);
    const cdClass = countdownData.date && countdownDays(countdownData.date) < 0 ? 'past' : '';

    const placedNow = [];
    const cards = items.map((it) => {
        const def = widgetSize(it.id);
        let pos = widgetClamp(it.col, it.row, it.id);
        if (widgetOverlapCheck(placedNow, it.id, pos.col, pos.row)) pos = widgetFreeSlot(placedNow, it.id);
        placedNow.push({ id: it.id, col: pos.col, row: pos.row });
        const area = 'grid-column:' + (pos.col + 1) + '/span ' + def.w + ';grid-row:' + (pos.row + 1) + '/span ' + def.h + ';';
        if (it.id === 'weather') {
            return '<div class="w-card w-weather" style="' + area + '"><span class="ico">' +
                (weatherCache ? weatherEmoji(weatherCache.code) : '⛅') + '</span><span class="txt"><b class="temp">' +
                (weatherCache ? weatherCache.t + '°' : '--°') + '</b><i class="range">' + wxRange + '</i>' +
                (cityText ? '<i class="city">' + cityText + '</i>' : '') + '</span>' +
                '<span class="detail">' + wxDetail + '</span></div>';
        }
        if (it.id === 'countdown') {
            return '<div class="w-card w-countdown" style="' + area + '"><span class="ico">📅</span><span class="txt">' +
                '<b class="cd-title">' + (countdownData.title || '倒数日') + '</b>' +
                '<i class="cd-label ' + cdClass + '">' + cdLabel + '</i>' +
                (countdownData.date ? '<i class="cd-date">' + countdownData.date + '</i>' : '') + '</span>' +
                '<span class="detail">' + (countdownData.date ? '目标日期 ' + countdownData.date : '在扩展设置「顶部栏小组件」里选日期') + '</span></div>';
        }

        if (it.id === 'notify') {
            return '<button class="w-card w-notify" style="' + area + '" type="button" title="' + notifyTitle() + '">' +
                '<span class="ico">🔔</span><span class="nf-row">' +
                notifyDot('reply') + notifyDot('like') + notifyDot('follow') + notifyDot('sys') +
                '</span><span class="detail">' + notifyTitle() + '</span></button>';
        }
        const label = barMode ? '' : (def.w >= 3 ? '功德 ' : '');
        const count = barMode ? muyuCount : (def.w >= 2 ? muyuCount : '');
        return '<button class="w-card w-muyu" style="' + area + '" type="button"><span class="fish">🐟</span><span class="merit">' +
            label + count + '</span><span class="detail">点一下积一点功德 · 共 ' + muyuCount + ' 次</span></button>';
    }).join('');
    const slots = '';

    shadow.innerHTML = `
        <style>
            :host { display: block; align-self: center; position: relative; pointer-events: none; }
            .dock { display: grid; gap: ${gap}px; grid-template-columns: repeat(${widgetGrid.cols}, ${WIDGET_CELL}px); grid-auto-rows: ${WIDGET_CELL}px; min-height: ${WIDGET_ROWS * WIDGET_CELL + (WIDGET_ROWS - 1) * gap}px; }
            .dock.bar-mode {
                position: relative; display: grid; width: 100%;
                grid-template-columns: repeat(${widgetGrid.cols}, minmax(0, 1fr));
                grid-auto-rows: ${widgetGrid.cellH || 44}px; gap: ${gap}px; min-height: 0;
            }
            .bar-mode .grid-slots { position: absolute; inset: 0; display: grid; grid-template-columns: repeat(${widgetGrid.cols}, minmax(0, 1fr)); grid-auto-rows: ${widgetGrid.cellH || 44}px; gap: ${gap}px; pointer-events: none; z-index: 0; }
            .bar-mode .grid-slots span { border-radius: 13px; border: 1px dashed ${dark ? 'rgba(160,175,200,.22)' : 'rgba(120,135,160,.22)'}; background: ${dark ? 'rgba(120,135,160,.055)' : 'rgba(120,135,160,.05)'}; box-sizing: border-box; }
            .w-card { pointer-events: auto; }
            .w-card {
                display: flex; align-items: center; gap: 6px; padding: 0 8px; overflow: hidden; box-sizing: border-box;
                border-radius: 10px; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
                color: ${dark ? '#f2f6ff' : '#16213a'};
                background: ${dark ? 'rgba(34,44,64,.42)' : 'rgba(255,255,255,.34)'};
                border: 1px solid ${dark ? 'rgba(255,255,255,.16)' : 'rgba(255,255,255,.62)'};
                -webkit-backdrop-filter: blur(18px) saturate(175%); backdrop-filter: blur(18px) saturate(175%);
                box-shadow: inset 0 1px 0 ${dark ? 'rgba(255,255,255,.14)' : 'rgba(255,255,255,.85)'}, 0 4px 12px rgba(20,30,50,.08);
            }
            .bar-mode .w-card {
                position: relative; z-index: 1; min-width: 0; width: auto; height: ${widgetGrid.cellH || 44}px; border-radius: 13px;
                transition: height .38s cubic-bezier(.2,.8,.2,1), background .2s ease, box-shadow .2s ease;
            }
            :host(.expanded) .bar-mode .w-card { height: 96px; align-items: flex-start; padding-top: 9px; }
            :host(.expanded) .bar-mode .w-card { box-shadow: inset 0 1px 0 ${dark ? 'rgba(255,255,255,.18)' : 'rgba(255,255,255,.94)'}, 0 14px 28px rgba(20,30,50,.16); }
            .w-weather .ico { font-size: 15px; line-height: 1; }
            .w-weather .txt { display: flex; flex-direction: row; align-items: baseline; gap: 5px; line-height: 1; min-width: 0; }
            .bar-mode .w-weather .txt { flex-wrap: wrap; align-items: center; row-gap: 4px; }
            .w-weather .temp { font-size: 13px; font-weight: 700; }
            .w-weather .range { font-size: 10px; font-style: normal; opacity: .72; white-space: nowrap; }
            .w-weather .city { font-size: 9.5px; font-style: normal; opacity: .68; white-space: nowrap; }
            .w-countdown .ico { font-size: 15px; line-height: 1; }
            .w-countdown .txt { display: flex; flex-direction: column; gap: 3px; min-width: 0; line-height: 1.1; }
            .w-countdown .cd-title { font-size: 11px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 104px; }
            .w-countdown .cd-label { font-size: 10.5px; font-style: normal; font-weight: 700; color: ${dark ? '#9ec5ff' : '#2f6bdb'}; white-space: nowrap; }
            .w-countdown .cd-label.past { color: ${dark ? '#ffb4a8' : '#d64635'}; }
            .w-countdown .cd-date { font-size: 9px; font-style: normal; opacity: .58; white-space: nowrap; }
            .w-muyu { cursor: pointer; justify-content: center; padding: 0 6px; font: inherit; transition: transform .18s cubic-bezier(.32,.72,0,1); }
            .w-muyu:active { transform: scale(.94); }
            .w-muyu .fish { font-size: 17px; line-height: 1; }
            .w-muyu .merit { font-size: 10px; font-weight: 600; white-space: nowrap; }
            .w-notify { cursor: pointer; font: inherit; text-align: left; }
            .w-notify .ico { font-size: 13px; line-height: 1; }
            .w-notify .nf-row { display: flex; align-items: center; gap: 7px; min-width: 0; }
            .w-notify .nf { display: inline-flex; align-items: center; gap: 2px; font-size: 10.5px; font-weight: 800; line-height: 1; }
            .w-notify .nf i { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; }
            .w-notify .nf i svg { width: 13px; height: 13px; display: block; }
            .w-notify .nf[data-k="follow"] { color: #3b82f6; }
            .w-notify .nf[data-k="reply"] { color: #22c55e; }
            .w-notify .nf[data-k="like"] { color: #ef4444; }
            .w-notify .nf[data-k="sys"] { color: #a855f7; }
            .w-notify .nf[data-k="follow"] i svg { filter: drop-shadow(0 0 3px rgba(59,130,246,.45)); }
            .w-notify .nf[data-k="reply"] i svg { filter: drop-shadow(0 0 3px rgba(34,197,94,.45)); }
            .w-notify .nf[data-k="like"] i svg { filter: drop-shadow(0 0 3px rgba(239,68,68,.45)); }
            .w-notify .nf[data-k="sys"] i svg { filter: drop-shadow(0 0 3px rgba(168,85,247,.45)); }
            .w-notify .nf b { font-weight: 800; opacity: .92; }
            .w-notify .nf.zero { opacity: .34; }
            .w-notify .detail { border-top-color: ${dark ? 'rgba(255,255,255,.12)' : 'rgba(20,30,50,.10)'}; }            .w-card .detail {
                display: none; position: absolute; left: 10px; right: 10px; bottom: 8px;
                font-size: 9.5px; line-height: 1.35; opacity: .72; white-space: normal;
                border-top: 1px solid ${dark ? 'rgba(255,255,255,.12)' : 'rgba(20,30,50,.10)'}; padding-top: 5px;
            }
            :host(.expanded) .bar-mode .w-card .detail { display: block; }

            .w-pop { position: absolute; font-size: 11px; font-weight: 700; color: #fa322d; pointer-events: none; }
        </style>
        <div class="dock ${barMode ? 'bar-mode' : ''}">${slots}${cards}</div>
    `;

    const muyu = shadow.querySelector('.w-muyu');
    if (muyu) {
        muyu.addEventListener('click', () => {
            muyuCount += 1;
            const merit = shadow.querySelector('.w-muyu .merit');
            if (merit) merit.textContent = (barMode ? '' : '功德 ') + muyuCount;
            try { chrome.storage.local.set({ pickcatMuyuCount: String(muyuCount) }); } catch (e) { /* ignore */ }
            const pop = document.createElement('span');
            pop.className = 'w-pop';
            const r = muyu.getBoundingClientRect();
            pop.textContent = '+1';
            pop.style.left = Math.round(r.left - host.getBoundingClientRect().left + r.width / 2 - 6) + 'px';
            pop.style.top = '6px';
            shadow.appendChild(pop);
            bellTween(pop, { o: 1, y: 0, s: 1 }, { o: 0, y: -18, s: 1 }, 600, () => pop.remove());
        });
    }
    const nfCard = shadow.querySelector('.w-notify');
    if (nfCard) {
        nfCard.addEventListener('click', (ev) => {
            const dot = ev.target && ev.target.closest ? ev.target.closest('.nf') : null;
            const k = dot && dot.getAttribute('data-k');
            const tab = k && NOTIFY_TAB[k];
            location.href = tab ? '/notifications?tab=' + tab : '/notifications';
        });
    }
    bindWidgetExpansion(host);
    host.__rendered = true;
    loadWeather();
    startNotifyWatch();
    updateWidgetExpansion();
}

let widgetExpansionBound = false;
function updateWidgetExpansion() {
    const host = document.getElementById(WIDGET_HOST_ID);
    if (!host) return;
    const on = host.classList.contains('manual-open') || (host.matches && host.matches(':hover'));
    if (widgetExpanded === on && host.classList.contains('expanded') === on) return;
    widgetExpanded = on;
    host.classList.toggle('expanded', on);
}

function bindWidgetExpansion(host) {
    if (host.__expansionBound) return;
    host.__expansionBound = true;
    host.addEventListener('mouseenter', () => {
        host.classList.add('manual-open');
        updateWidgetExpansion();
    });
    host.addEventListener('mouseleave', () => {
        host.classList.remove('manual-open');
        updateWidgetExpansion();
    });
    if (!widgetExpansionBound) {
        widgetExpansionBound = true;
        new MutationObserver(updateWidgetExpansion).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    }
}

window.addEventListener('pickcat-pro-bar-ready', () => {
    try { renderWidgetDock(); } catch (e) { /* ignore */ }
});
window.addEventListener('pickcat-pro-bar-hover', updateWidgetExpansion);
window.renderWidgetDock = renderWidgetDock;


const WDRAG_ID = 'pickcat-widget-drag';
const WPANEL_ID = 'pickcat-widget-panel';
let widgetDrag = null;
let widgetPanelHost = null;

function widgetOverlapCheck(list, id, col, row) {
    const def = widgetSize(id);
    return list.some((it) => {
        if (it.id === id || !WIDGET_DEFS[it.id]) return false;
        const d = widgetSize(it.id);
        return col < it.col + d.w && it.col < col + def.w && row < it.row + d.h && it.row < row + def.h;
    });
}

function endWidgetDrag() {
    const hadDrag = !!widgetDrag;
    const ov = document.getElementById(WDRAG_ID);
    if (ov) ov.remove();
    window.removeEventListener('pointermove', onWidgetDragMove, true);
    window.removeEventListener('pointerup', onWidgetDragUp, true);
    window.removeEventListener('pointercancel', onWidgetDragUp, true);
    const host = document.getElementById(WIDGET_HOST_ID);
    if (host) host.style.opacity = '';
    widgetDrag = null;
    if (widgetPanelHost && widgetPanelHost.shadowRoot) {
        widgetPanelHost.shadowRoot.querySelectorAll('.wp-card.dragging').forEach((c) => c.classList.remove('dragging'));
    }
    if (!(config.widgets || []).length) renderWidgetDock();
    if (hadDrag) restoreWidgetDrawer();
}

function updateWidgetDrag(clientX, clientY) {
    if (!widgetDrag) return;
    const st = widgetDrag;
    const def = widgetSize(st.id);
    const gap = widgetGrid.gap;
    const cellW = st.cellW || WIDGET_CELL;
    const cellH = st.cellH || WIDGET_CELL;
    const stepX = cellW + gap;
    const stepY = cellH + gap;
    const col = Math.round((clientX - st.rect.left - cellW / 2) / stepX);
    const row = Math.round((clientY - st.rect.top - cellH / 2) / stepY);
    if (col < 0 || col > widgetGrid.cols - def.w || row < 0 || row > WIDGET_ROWS - def.h) {
        st.col = null;
        st.row = null;
        st.valid = false;
        if (st.ghost) st.ghost.style.display = 'none';
        return;
    }
    st.col = col;
    st.row = row;
    st.valid = !widgetOverlapCheck(st.list, st.id, col, row);
    if (st.ghost) {
        st.ghost.style.display = 'block';
        st.ghost.style.left = (col * stepX) + 'px';
        st.ghost.style.top = (row * stepY) + 'px';
        st.ghost.style.width = (def.w * cellW + (def.w - 1) * gap) + 'px';
        st.ghost.style.height = (def.h * cellH + (def.h - 1) * gap) + 'px';
        st.ghost.style.background = st.valid ? 'rgba(100,116,139,0.55)' : 'rgba(239,68,68,0.42)';
    }
}

function onWidgetDragMove(e) {
    updateWidgetDrag(e.clientX, e.clientY);
}

function onWidgetDragUp() {
    if (!widgetDrag) return;
    const st = widgetDrag;
    const ok = st.valid && st.col !== null;
    const col = st.col;
    const row = st.row;
    const id = st.id;
    if (ok) {
        const base = (config.widgets || []).filter((it) => it.id !== id);
        base.push({ id, col, row });
        config.widgets = base;
    }
    endWidgetDrag();
    if (!ok) return;
    saveWidgets(config.widgets);
}

function startWidgetDrag(id) {
    if (!WIDGET_DEFS[id]) return;
    const barMode = document.documentElement.classList.contains('pickcat-pro-bar-on');
    const header = document.querySelector('header[class*="h-16"]');
    if (!header && !barMode) return;
    endWidgetDrag();
    renderWidgetDock();
    const host = document.getElementById(WIDGET_HOST_ID);
    if (!host) return;
    host.style.display = '';
    const rect = host.getBoundingClientRect();
    const gap = widgetGrid.gap;
    const cols = widgetGrid.cols;
    let cellW = WIDGET_CELL;
    let cellH = WIDGET_CELL;
    if (barMode) {
        cellW = Math.max(18, (rect.width - gap * (cols - 1)) / cols);
        cellH = widgetGrid.cellH || 44;
    }
    widgetGrid.cellW = cellW;
    const ov = document.createElement('div');
    ov.id = WDRAG_ID;
    ov.style.cssText = 'position:fixed;left:' + rect.left + 'px;top:' + rect.top + 'px;width:' + rect.width + 'px;z-index:2147483010;pointer-events:none;background:rgba(148,163,184,0.10);border-radius:14px;';
    const grid = document.createElement('div');
    grid.style.cssText = 'display:grid;grid-template-columns:repeat(' + cols + ',' + cellW + 'px);grid-auto-rows:' + cellH + 'px;gap:' + gap + 'px;';
    for (let i = 0; i < cols * WIDGET_ROWS; i++) {
        const cell = document.createElement('div');
        cell.style.cssText = 'border-radius:10px;background:rgba(148,163,184,0.16);border:1px dashed rgba(100,116,139,0.45);box-sizing:border-box;';
        grid.appendChild(cell);
    }
    const ghost = document.createElement('div');
    ghost.style.cssText = 'display:none;position:absolute;border-radius:10px;background:rgba(100,116,139,0.55);box-shadow:0 2px 10px rgba(30,40,60,0.18);';
    ov.appendChild(grid);
    ov.appendChild(ghost);
    document.body.appendChild(ov);
    widgetDrag = { id, rect, list: (config.widgets || []).slice(), ghost, col: null, row: null, valid: false, cellW, cellH };
    host.style.transition = 'opacity .2s';
    host.style.opacity = '0.35';
    collapseWidgetDrawer();
    window.addEventListener('pointermove', onWidgetDragMove, true);
    window.addEventListener('pointerup', onWidgetDragUp, true);
    window.addEventListener('pointercancel', onWidgetDragUp, true);
}

function bindWidgetDragSource(el, id) {
    el.setAttribute('draggable', 'false');
    el.addEventListener('dragstart', (e) => { e.preventDefault(); e.stopPropagation(); });
    el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        el.classList.add('dragging');
        startWidgetDrag(id);
        updateWidgetDrag(e.clientX, e.clientY);
    });
}

function removeWidget(id) {
    const base = (config.widgets || []).filter((it) => it.id !== id);
    saveWidgets(base);
    refreshWidgetPanel();
}

function addWidget(id) {
    if (!WIDGET_DEFS[id]) return;
    if ((config.widgets || []).some((it) => it.id === id)) return;
    const base = (config.widgets || []).filter((it) => WIDGET_DEFS[it.id]);
    const slot = widgetFreeSlot(base, id);
    base.push({ id, col: slot.col, row: slot.row });
    if (id === 'countdown' && !countdownData.date) {
        countdownData = { title: countdownData.title || '倒数日', date: defaultCountdownDate() };
        try { chrome.storage.local.set({ [COUNTDOWN_KEY]: JSON.stringify(countdownData) }); } catch (e) { /* ignore */ }
    }
    saveWidgets(base);
    refreshWidgetPanel();
}

function moveWidget(id, dir) {
    const base = (config.widgets || []).filter((it) => WIDGET_DEFS[it.id]);
    const from = base.findIndex((it) => it.id === id);
    const to = from + dir;
    if (from < 0 || to < 0 || to >= base.length) return;
    const tmp = base[from];
    base[from] = base[to];
    base[to] = tmp;
    saveWidgets(base);
    refreshWidgetPanel();
}

function widgetPanelMarkup() {
    const placed = (config.widgets || []).filter((it) => WIDGET_DEFS[it.id]);
    const defs = {
        weather: { icon: '⛅', name: '天气', desc: '当前温度、今日最高最低温与详情' },
        muyu: { icon: '🐟', name: '电子木鱼', desc: '点一下积一点功德' },
        countdown: { icon: '📅', name: '倒数日', desc: '选一个日期，显示还有 / 已过去多少天' },
        notify: { icon: '🔔', name: '信息角标', desc: '四个图标分别显示 @ 提及、回复、点赞、系统通知的未读数' }
    };
    const cards = Object.keys(WIDGET_DEFS).filter((id) => defs[id]).map((id) => {
        const d = defs[id];
        const on = placed.some((it) => it.id === id);
        return '<div class="wp-card" data-wid="' + id + '">' +
            '<div class="wp-icon">' + d.icon + '</div>' +
            '<div class="wp-meta"><div class="wp-name">' + d.name + '</div>' +
            '<div class="wp-desc">' + d.desc + '</div></div>' +
            (on ? '<div class="wp-badge">已放置</div>' : '<button class="wp-add" data-add="' + id + '">添加</button>') +
            '</div>';
    }).join('');
    const rows = placed.length ? placed.map((it, index) => {
        const d = defs[it.id];
        if (!d) return '';
        const pos = widgetClamp(it.col, it.row, it.id);
        const barMode = document.documentElement.classList.contains('pickcat-pro-bar-on');
        const dateInput = it.id === 'countdown'
            ? '<label class="wp-date-wrap">日期<input type="date" class="wp-date" data-date="countdown" value="' + (countdownData.date || '') + '"></label>'
            : '';
        const order = '<span class="wp-pos">第 ' + (pos.col + 1) + ' 格</span>';
        return '<div class="wp-row"><span>' + d.icon + ' ' + d.name + '</span>' + dateInput +
            order + '<button class="wp-del" data-del="' + it.id + '">移除</button></div>';
    }).join('') : '<div class="wp-empty">还没有放置任何组件</div>';

    return `
        <style>
            :host { --text: #16213a; --glass-border: rgba(255,255,255,0.70); --cell: rgba(255,255,255,0.30); }
            :host(.pickcat-dark) { --text: #eef3ff; --glass-border: rgba(255,255,255,0.16); --cell: rgba(255,255,255,0.10); }
            .sheet {
                pointer-events: auto; margin: 0 auto; box-sizing: border-box;
                width: min(620px, calc(100vw - 20px)); max-height: 66vh; overflow: auto; padding: 6px 16px 14px;
                border-radius: 18px 18px 0 0; color: var(--text);
                font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
                background: linear-gradient(180deg, rgba(255,255,255,0.72), rgba(255,255,255,0.40));
                border: 1px solid var(--glass-border); border-bottom: none;
                -webkit-backdrop-filter: blur(30px) saturate(200%) brightness(1.06); backdrop-filter: blur(30px) saturate(200%) brightness(1.06);
                box-shadow: 0 -14px 40px rgba(20,30,55,0.22), inset 0 1px 0 rgba(255,255,255,0.75), inset 0 -1px 0 rgba(255,255,255,0.12);
                transform: translateY(calc(100% + 24px)); will-change: transform;
            }
            .sheet.pickcat-dark-sheet,
            :host(.pickcat-dark) .sheet {
                background: linear-gradient(180deg, rgba(28,36,50,0.78), rgba(24,32,44,0.52));
                box-shadow: 0 -14px 40px rgba(0,0,0,0.34), inset 0 1px 0 rgba(255,255,255,0.16);
            }
            .grip { width: 42px; height: 4px; border-radius: 999px; margin: 4px auto 8px; background: currentColor; opacity: .26; cursor: pointer; }
            .head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
            .title { font-size: 14px; font-weight: 700; }
            .x { border: none; background: transparent; font-size: 18px; line-height: 1; cursor: pointer; color: inherit; opacity: .55; }
            .x:hover { opacity: 1; }
            .tip { margin: 5px 0 10px; font-size: 11.5px; line-height: 1.55; opacity: .7; }
            .wp-lib { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 10px; }
            .wp-card {
                position: relative; display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 12px;
                cursor: grab; user-select: none; -webkit-user-drag: none; touch-action: none;
                background: var(--cell); border: 1px solid var(--glass-border);
                -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
                transition: transform .16s cubic-bezier(.32,.72,0,1), background .16s;
            }
            .wp-card:hover { background: rgba(255,255,255,0.42); }
            .wp-card.pressing { transform: scale(.96); background: rgba(255,255,255,0.46); }
            .wp-card.dragging { transform: scale(.94); opacity: .85; cursor: grabbing; }
            .wp-icon { font-size: 22px; line-height: 1; }
            .wp-meta { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
            .wp-name { font-size: 13px; font-weight: 700; }
            .wp-desc { font-size: 11px; opacity: .66; }
            .wp-badge { position: absolute; top: 6px; right: 8px; font-size: 10px; padding: 1px 6px; border-radius: 999px; color: #fff; background: #4F46E5; }
            .wp-add { position: absolute; top: 6px; right: 8px; border: 1px solid var(--glass-border); background: rgba(255,255,255,0.20); color: inherit; border-radius: 999px; font-size: 10px; padding: 2px 8px; cursor: pointer; }
            .wp-add:hover { background: rgba(255,255,255,0.42); }
            .wp-date-wrap { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; opacity: .85; }
            .wp-date { border: 1px solid var(--glass-border); background: rgba(255,255,255,0.22); color: inherit; border-radius: 8px; padding: 3px 6px; font: inherit; font-size: 11px; color-scheme: light; }
            .wp-move { border: 1px solid var(--glass-border); background: rgba(255,255,255,0.16); color: inherit; border-radius: 7px; width: 22px; height: 22px; padding: 0; font-size: 11px; cursor: pointer; }
            .wp-move:disabled { opacity: .34; cursor: default; }
            .wp-sub { margin: 12px 0 4px; font-size: 12px; font-weight: 600; opacity: .8; }
            .wp-row { display: flex; align-items: center; gap: 10px; padding: 6px 2px; font-size: 12px; border-bottom: 1px solid var(--glass-border); }
            .wp-pos { font-size: 11px; opacity: .55; flex: 1; }
            .wp-del { border: 1px solid var(--glass-border); background: rgba(255,255,255,0.16); color: inherit; border-radius: 8px; font-size: 11px; padding: 3px 9px; cursor: pointer; }
            .wp-del:hover { background: rgba(255,255,255,0.3); }
            .wp-empty { font-size: 11.5px; opacity: .5; padding: 8px 2px; }
        </style>
        <div class="sheet" id="wpSheet">
            <div class="grip" id="wpGrip"></div>
            <div class="head"><span class="title">🧩 顶部栏小组件</span><button class="x" id="wpClose">×</button></div>
            <div class="tip">按住卡片拖到顶部栏的灰色方格上松手，想放哪格就放哪格；也可以点「添加」自动找空位。倒数日在「已放置」里选日期。</div>
            <div class="wp-lib">${cards}</div>
            <div class="wp-sub">已放置</div>
            <div class="wp-placed">${rows}</div>
        </div>
    `;
}

function refreshWidgetPanel() {
    if (!widgetPanelHost) return;
    const shadow = widgetPanelHost.shadowRoot;
    if (!shadow) return;
    const sheet = shadow.getElementById('wpSheet');
    const wasOpen = !!(sheet && sheet.classList.contains('open'));
    computeWidgetGrid(document.getElementById(WIDGET_HOST_ID));
    shadow.innerHTML = widgetPanelMarkup();
    bindWidgetPanel(shadow);
    if (wasOpen) {
        const s = shadow.getElementById('wpSheet');
        if (s) {
            s.classList.add('open');
            s.__y = 0;
            s.style.transform = 'translateY(0)';
        }
    }
}

function bindWidgetPanel(shadow) {
    const close = shadow.getElementById('wpClose');
    if (close) close.addEventListener('click', closeWidgetPanel);
    const grip = shadow.getElementById('wpGrip');
    if (grip) grip.addEventListener('click', closeWidgetPanel);
    shadow.querySelectorAll('.wp-card').forEach((card) => {
        bindWidgetDragSource(card, card.getAttribute('data-wid'));
    });
    shadow.querySelectorAll('.wp-del').forEach((btn) => {
        btn.addEventListener('click', () => removeWidget(btn.getAttribute('data-del')));
    });
    shadow.querySelectorAll('.wp-add').forEach((btn) => {
        btn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        btn.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            addWidget(btn.getAttribute('data-add'));
        });
    });
    shadow.querySelectorAll('.wp-move').forEach((btn) => {
        btn.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            moveWidget(btn.getAttribute('data-move'), Number(btn.getAttribute('data-dir')));
        });
    });
    const dateInput = shadow.querySelector('[data-date="countdown"]');
    if (dateInput) {
        dateInput.addEventListener('change', () => {
            countdownData = { title: countdownData.title || '倒数日', date: dateInput.value || '' };
            try { chrome.storage.local.set({ [COUNTDOWN_KEY]: JSON.stringify(countdownData) }); } catch (e) { /* ignore */ }
            renderWidgetDock();
            refreshWidgetPanel();
        });
    }
}

function openWidgetSettings() {
    if (!widgetPanelHost) {
        widgetPanelHost = document.createElement('div');
        widgetPanelHost.id = WPANEL_ID;
        widgetPanelHost.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483005;display:none;pointer-events:none;';
        widgetPanelHost.attachShadow({ mode: 'open' });
        document.body.appendChild(widgetPanelHost);
    }
    widgetPanelHost.style.display = 'block';
    syncWidgetPanelTheme();
    refreshWidgetPanel();
    showWidgetSheet();
}

function sheetClosedY(sheet) {
    return (sheet.offsetHeight || 275) + 24;
}

function animateWidgetSheet(sheet, toOpen) {
    if (!sheet) return;
    if (sheet.__timer) { clearTimeout(sheet.__timer); sheet.__timer = 0; }
    const closed = sheetClosedY(sheet);
    const startY = typeof sheet.__y === 'number' ? sheet.__y : (toOpen ? closed : 0);
    const endY = toOpen ? 0 : closed;
    const t0 = Date.now();
    const dur = 300;
    const apply = (y) => {
        sheet.__y = y;
        sheet.style.transform = 'translateY(' + y + 'px)';
    };
    const finish = () => {
        if (sheet.__timer) { clearTimeout(sheet.__timer); sheet.__timer = 0; }
        apply(endY);
    };
    const step = () => {
        const k = Math.min(1, (Date.now() - t0) / dur);
        const e = 1 - Math.pow(1 - k, 3);
        apply(startY + (endY - startY) * e);
        if (k < 1) sheet.__timer = setTimeout(step, 16);
        else sheet.__timer = 0;
    };
    step();
    setTimeout(finish, dur + 60);
}

function showWidgetSheet() {
    const sheet = widgetPanelHost && widgetPanelHost.shadowRoot && widgetPanelHost.shadowRoot.getElementById('wpSheet');
    if (!sheet) return;
    sheet.classList.add('open');
    animateWidgetSheet(sheet, true);
}

function collapseWidgetDrawer() {
    if (!widgetPanelHost || widgetPanelHost.style.display === 'none') return;
    const sheet = widgetPanelHost.shadowRoot && widgetPanelHost.shadowRoot.getElementById('wpSheet');
    if (!sheet) return;
    sheet.classList.remove('open');
    animateWidgetSheet(sheet, false);
}

function restoreWidgetDrawer() {
    if (!widgetPanelHost || widgetPanelHost.style.display === 'none') return;
    refreshWidgetPanel();
    showWidgetSheet();
}

function closeWidgetPanel() {
    if (!widgetPanelHost) return;
    const sheet = widgetPanelHost.shadowRoot && widgetPanelHost.shadowRoot.getElementById('wpSheet');
    if (!sheet) { widgetPanelHost.style.display = 'none'; return; }
    sheet.classList.remove('open');
    animateWidgetSheet(sheet, false);
    setTimeout(() => {
        const s = widgetPanelHost.shadowRoot && widgetPanelHost.shadowRoot.getElementById('wpSheet');
        if (!s) { widgetPanelHost.style.display = 'none'; return; }
        if (typeof s.__y === 'number' ? s.__y > 40 : true) widgetPanelHost.style.display = 'none';
    }, 340);
}

function syncWidgetPanelTheme() {
    if (!widgetPanelHost) return;
    widgetPanelHost.classList.toggle('pickcat-dark', isDarkMode());
}

function ensureWidgetDock() {
    if (!document.querySelector('header[class*="h-16"]')) return false;
    const host = document.getElementById(WIDGET_HOST_ID);
    if (host && host.isConnected && host.__rendered) return true;
    try { renderWidgetDock(); } catch (e) { /* ignore */ }
    return true;
}

let widgetBootTimers = [];
function bootWidgetDock() {
    widgetBootTimers.forEach((t) => clearTimeout(t));
    widgetBootTimers = [0, 120, 320, 760, 1500, 3000].map((t) => setTimeout(() => {
        ensureWidgetDock();
    }, t));
}

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') ensureWidgetDock();
});

let widgetResizeTimer = 0;
window.addEventListener('resize', () => {
    clearTimeout(widgetResizeTimer);
    widgetResizeTimer = setTimeout(() => {
        try {
            renderWidgetDock();
            refreshWidgetPanel();
        } catch (e) { /* ignore */ }
    }, 160);
});

// ==========================================
// 模块 3：首页倒反天罡

// ==========================================
// ---- 倒反天罡：原节点保留在 DOM 里只是隐藏，另插一个克隆节点做新布局 ----
// 这样做的好处：开关从「开」拨回「关」时，删掉克隆节点 + 去掉隐藏标记就完事，
// 不用刷新页面，也不会破坏 React 管理的原节点。

const CLONE_FLAG = 'data-pickcat-clone';
const HIDDEN_FLAG = 'data-pickcat-hidden';

function revertByKind(kind, containerClass) {
    document.querySelectorAll(`[${CLONE_FLAG}="${kind}"]`).forEach(node => node.remove());
    document.querySelectorAll(`[${HIDDEN_FLAG}="${kind}"]`).forEach(node => node.removeAttribute(HIDDEN_FLAG));
    if (containerClass) {
        document.querySelectorAll('.' + containerClass).forEach(box => box.classList.remove(containerClass));
    }
}

function revertCreationCards() {
    revertByKind('creation', 'pickcat-grid-layout');
}

function revertCategoryList() {
    revertByKind('category', 'pickcat-category-listified');
}

function isCreationLink(a) {
    // 「创作」区那一列入口都是外链编辑器（codemao / dao3）或我们注入的 pickcat-custom-* 克隆
    if (a.hasAttribute(CLONE_FLAG)) return false;
    if (a.id && a.id.indexOf('pickcat-custom-') === 0) return true;
    const href = a.getAttribute('href') || '';
    if (!href) return false;
    if (href.indexOf('/forum') >= 0 || href.indexOf('/post') >= 0 ||
        href.indexOf('/search') >= 0 || href.indexOf('/profile') >= 0) return false;
    return /codemao\.cn/i.test(href) || /dao3\.fun/i.test(href);
}

function transformCreationCards() {
    if (!config.creationGrid) { revertCreationCards(); return; }

    // 标题必须是「纯文字」的 创作，且它的下一个兄弟容器里真有编辑器入口；
    // 搜索结果页上的外层容器也满足 textContent==='创作'，以前会误把整页结果当成创作列表重排
    const candidates = Array.from(document.querySelectorAll('h2, h3, div'))
        .filter((el) => el.textContent.trim() === '创作')
        .filter((el) => el.tagName !== 'DIV' || el.children.length === 0);

    let heading = null;
    let listContainer = null;
    for (let i = 0; i < candidates.length; i++) {
        const box = candidates[i].nextElementSibling;
        if (!box || box.tagName !== 'DIV') continue;
        const links = Array.from(box.querySelectorAll('a')).filter(isCreationLink);
        if (links.length === 0) continue;
        heading = candidates[i];
        listContainer = box;
        break;
    }
    if (!heading || !listContainer) { revertCreationCards(); return; }
    if (listContainer.classList.contains('pickcat-grid-layout')) return;

    const items = Array.from(listContainer.querySelectorAll('a')).filter(isCreationLink);
    if (items.length === 0) { revertCreationCards(); return; }

    listContainer.classList.add('pickcat-grid-layout');

    const sawShortcut = {};
    items.forEach(item => {
        const href = item.getAttribute('href');
        const titleText = item.querySelector('span.flex-1')?.textContent.trim() || item.textContent.trim();
        const imgSrc = item.querySelector('img')?.getAttribute('src');
        const sc = SHORTCUT_BY_TITLE[titleText];
        if (sc) sawShortcut[titleText] = true;

        let descText = '';
        if (sc) {
            descText = sc.desc;
        } else if (titleText.includes('Python') || titleText.includes('Py') || titleText.includes('海龟')) {
            descText = '学习python，如此简单';
        } else if (titleText.includes('KittenN') || titleText.includes('KN')) {
            descText = '三端合一的新一代编辑器';
        } else if (titleText.includes('CoCo')) {
            descText = '让世界没有难做的App';
        }

        const clone = document.createElement('a');
        clone.setAttribute(CLONE_FLAG, 'creation');
        clone.className = "overflow-visible flex aspect-square w-full min-w-0 flex-col rounded-lg p-3.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50 bg-(--ui-card-translucent) text-default hover:bg-(--ui-card-interactive)";
        if (href) clone.setAttribute('href', href);
        if (href && href.startsWith('http') && !href.includes(location.hostname)) {
            clone.setAttribute('target', '_blank');
        }
        if (titleText) clone.setAttribute('aria-label', titleText);

        let innerHtml = `
            <div data-slot="body" class="p-4 sm:p-6 min-w-0 contents">
                <span class="text-[15px] leading-[1.4] font-bold desktop:text-base">${titleText}</span>
                <span class="mt-1 text-[11px] leading-4 text-muted">${descText}</span>
        `;

        if (imgSrc) {
            let finalImgSrc = imgSrc;
            if (titleText === 'Kitten4') finalImgSrc = safeGetURL('icons/kitten4.png');
            if (titleText === 'Kitten3') finalImgSrc = safeGetURL('icons/kitten3.png');

            innerHtml += `
                <span class="inline-flex shrink-0 items-center justify-center rounded-md bg-info/10 text-info mt-auto size-9 self-end">
                    <img src="${finalImgSrc}" alt="" class="size-6 object-contain">
                </span>
            `;
        } else {
            innerHtml += `
                <span class="inline-flex shrink-0 items-center justify-center rounded-md bg-info/10 text-info mt-auto size-9 self-end">
                    <svg xmlns="http://www.w3.org/2000/svg" class="iconify iconify--mingcute" width="1em" height="1em" viewBox="0 0 24 24" style="font-size: 24px;"><path fill="none" stroke="currentColor" stroke-width="2" d="M21.526 6.5c.461.798-.064 2.054-1.74 3.656a8 8 0 0 1-13.274 7.665c-2.227.65-3.577.478-4.038-.32m0 0c.828 1.434 4.53.847 11.026-2.903s8.855-6.663 8.026-8.098c-.415-.72-1.744-.82-3.69-.325a.53.53 0 0 1-.484-.121a8 8 0 0 0-13.179 7.61a.53.53 0 0 1-.137.48C2.634 15.58 2.058 16.78 2.474 17.5Z"></path></svg>
                </span>
            `;
        }
        innerHtml += `</div>`;
        clone.innerHTML = innerHtml;

        const parent = item.parentNode;
        if (!parent) return;
        parent.insertBefore(clone, item.nextSibling);
        item.setAttribute(HIDDEN_FLAG, 'creation');
    });

    // 兜底：某个快捷入口没被收成卡（例如克隆节点晚于本次渲染才出现），
    // 就在网格里补一张同款卡，保证 K3/K4/BoxPlay/VOXA 一个都不缺。
    if (config.kitten4) {
        CREATION_SHORTCUTS.forEach((item) => {
            if (sawShortcut[item.title]) return;
            if (listContainer.querySelector('#' + item.id)) return;
            const card = document.createElement('a');
            card.setAttribute(CLONE_FLAG, 'creation');
            card.setAttribute('data-pickcat-shortcut', item.title);
            card.className = "overflow-visible flex aspect-square w-full min-w-0 flex-col rounded-lg p-3.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50 bg-(--ui-card-translucent) text-default hover:bg-(--ui-card-interactive)";
            card.setAttribute('href', item.url);
            card.setAttribute('target', '_blank');
            card.setAttribute('aria-label', item.title);
            card.innerHTML = `
            <div data-slot="body" class="p-4 sm:p-6 min-w-0 contents">
                <span class="text-[15px] leading-[1.4] font-bold desktop:text-base">${item.title}</span>
                <span class="mt-1 text-[11px] leading-4 text-muted">${item.desc}</span>
                <span class="inline-flex shrink-0 items-center justify-center rounded-md bg-info/10 text-info mt-auto size-9 self-end">
                    <img src="${safeGetURL(item.icon)}" alt="" class="size-6 object-contain">
                </span>
            </div>`;

            const anchor = listContainer.querySelector('[aria-label="Kitten4"]') ||
                           listContainer.querySelector('[aria-label="KittenN"]');
            if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(card, anchor.nextSibling);
            else listContainer.appendChild(card);
        });
    }
}

function transformCategoriesToList() {
    if (!config.categoryList) { revertCategoryList(); return; }

    const firstCard = document.querySelector(`a[aria-label="创作与作品"]:not([${CLONE_FLAG}])`);
    if (!firstCard) return;

    const listContainer = firstCard.parentElement;
    if (!listContainer) return;
    if (listContainer.classList.contains('pickcat-category-listified')) return;

    const items = Array.from(listContainer.querySelectorAll('a')).filter(a => !a.hasAttribute(CLONE_FLAG));
    if (items.length === 0) return;

    listContainer.classList.add('pickcat-category-listified');

    items.forEach(item => {
        const titleText = item.querySelector('span.font-bold')?.textContent.trim() || item.getAttribute('aria-label') || '';
        const descText = item.querySelector('span.text-muted')?.textContent.trim() || '';
        const href = item.getAttribute('href');

        const iconSpan = item.querySelector('span.inline-flex');
        const iconSvg = iconSpan ? iconSpan.querySelector('svg') : null;
        const iconBgClass = iconSpan ? iconSpan.className : 'bg-info/10 text-info';

        const clone = document.createElement('a');
        clone.setAttribute(CLONE_FLAG, 'category');
        clone.className = "flex items-center gap-4 w-full rounded-lg p-3 bg-(--ui-card-translucent) text-default hover:bg-(--ui-card-interactive) transition-colors";
        if (href) clone.setAttribute('href', href);
        if (href && href.startsWith('http') && !href.includes(location.hostname)) {
            clone.setAttribute('target', '_blank');
        }
        if (titleText) clone.setAttribute('aria-label', titleText);

        let newHtml = '';
        if (iconSvg) {
            // 克隆一份再改，别动原节点
            const svgCopy = iconSvg.cloneNode(true);
            svgCopy.setAttribute('style', 'font-size: 26px;');
            newHtml += `<div class="flex items-center justify-center size-12 shrink-0 rounded-xl ${iconBgClass}">${svgCopy.outerHTML}</div>`;
        }

        newHtml += `<div class="flex flex-col text-left">
            <span class="text-[15px] font-bold">${titleText}</span>
            <span class="text-[12px] text-muted mt-0.5">${descText}</span>
        </div>`;

        newHtml += `<div class="ml-auto text-muted"><svg xmlns="http://www.w3.org/2000/svg" class="iconify iconify--mingcute" width="1em" height="1em" viewBox="0 0 24 24" style="font-size: 20px;"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.343 6.343L15 12l-5.657 5.657"></path></svg></div>`;

        clone.innerHTML = newHtml;

        const parent = item.parentNode;
        if (!parent) return;
        parent.insertBefore(clone, item.nextSibling);
        item.setAttribute(HIDDEN_FLAG, 'category');
    });
}

// ==========================================
// 模块 3.5：侧栏（保持站点原生，不再做拖拽排序）
// ==========================================
// 之前这里做过「卡片可拖动排序」，但在站点上反复出现动画错位、换位来回抽搐、
// 拖拽期间连带页面重渲染异常的问题，现已整段移除：侧栏完全交回站点自己管，
// 不注入按钮、不拦截指针、不写顺序，用户看到的就是官方原生的「板块入口 / 创作」两栏。

// ==========================================
// 模块 4：输入增强（加后缀）
// ==========================================
const SUFFIX_ENABLED_KEY = 'pickcat_enabled';
const SUFFIXES_KEY = 'pickcat_suffixes_v2';
const RANDOM_KEY = 'pickcat_random';
const MODE_KEY = 'pickcat_suffix_mode';
const TOAST_ENABLED_KEY = 'pickcat_toast_enabled';
// 文字替换：规则形如 { from: '哈哈', to: '嘿嘿', enabled: true }，from 相同可配多条，随机模式下每次随机取一条
const REPLACE_KEY = 'pickcat_replace_v2';
const REPLACE_ENABLED_KEY = 'pickcat_replace_enabled';
const REPLACE_RANDOM_KEY = 'pickcat_replace_random';

let isSuffixEnabled = false; 
let isConfigLoaded = false;  
let isSuffixRandom = false;
let isToastEnabled = true; 
let suffixesList = [{ text: '喵', enabled: true }];
let currentMode = 'line'; 
let lastToastTime = 0; 
let replaceRules = [];
let isReplaceEnabled = false;
let isReplaceRandom = false;

function showToast(text) {
    const now = Date.now();
    if (now - lastToastTime < 10000) return;
    lastToastTime = now;

    let toast = document.getElementById('pickcat-toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'pickcat-toast';
        toast.style.cssText = `position: fixed; bottom: 30px; right: 30px; z-index: 999999; background: linear-gradient(180deg, rgba(255,255,255,0.72), rgba(255,255,255,0.42)); color: #1f2937; padding: 12px 24px; border-radius: 999px; font-size: 14px; font-weight: 600; box-shadow: inset 0 1px 0 rgba(255,255,255,0.8), 0 12px 34px rgba(15,20,40,0.2); backdrop-filter: blur(24px) saturate(180%); -webkit-backdrop-filter: blur(24px) saturate(180%); border: 1px solid rgba(255,255,255,0.55); pointer-events: none; transition: opacity 0.4s cubic-bezier(0.32,0.72,0,1), transform 0.5s cubic-bezier(0.34,1.56,0.64,1); opacity: 0; transform: translateY(24px) scale(0.92); font-family: -apple-system, system-ui, sans-serif;`;
        document.body.appendChild(toast);
    }
    toast.textContent = text;
    toast.offsetHeight; 
    toast.style.opacity = '1';
    toast.style.transform = 'translateY(0)';
    clearTimeout(toast.hideTimer);
    toast.hideTimer = setTimeout(() => { toast.style.opacity = '0'; toast.style.transform = 'translateY(24px) scale(0.92)'; }, 2500);
}

function initSuffixModule() {
    function loadConfig() {
        chrome.storage.local.get([SUFFIX_ENABLED_KEY, SUFFIXES_KEY, RANDOM_KEY, MODE_KEY, TOAST_ENABLED_KEY,
            REPLACE_KEY, REPLACE_ENABLED_KEY, REPLACE_RANDOM_KEY], (result) => {
            isSuffixEnabled = result[SUFFIX_ENABLED_KEY] === true;
            isSuffixRandom = result[RANDOM_KEY] === true;
            isToastEnabled = result[TOAST_ENABLED_KEY] === true;
            currentMode = result[MODE_KEY] || 'line';
            if (Array.isArray(result[SUFFIXES_KEY])) suffixesList = result[SUFFIXES_KEY];
            isReplaceEnabled = result[REPLACE_ENABLED_KEY] === true;
            isReplaceRandom = result[REPLACE_RANDOM_KEY] === true;
            if (Array.isArray(result[REPLACE_KEY])) replaceRules = result[REPLACE_KEY];
            isConfigLoaded = true; 
        });
    }
    loadConfig();
    
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local') {
            if (changes[SUFFIX_ENABLED_KEY]) isSuffixEnabled = changes[SUFFIX_ENABLED_KEY].newValue === true;
            if (changes[TOAST_ENABLED_KEY]) isToastEnabled = changes[TOAST_ENABLED_KEY].newValue === true;
            if (changes[SUFFIXES_KEY]) suffixesList = changes[SUFFIXES_KEY].newValue || [];
            if (changes[RANDOM_KEY]) isSuffixRandom = changes[RANDOM_KEY].newValue === true;
            if (changes[MODE_KEY]) currentMode = changes[MODE_KEY].newValue || 'line';
            if (changes[REPLACE_ENABLED_KEY]) isReplaceEnabled = changes[REPLACE_ENABLED_KEY].newValue === true;
            if (changes[REPLACE_RANDOM_KEY]) isReplaceRandom = changes[REPLACE_RANDOM_KEY].newValue === true;
            if (changes[REPLACE_KEY]) replaceRules = changes[REPLACE_KEY].newValue || [];
        }
    });

    function getActiveSuffixes() { return suffixesList.filter(s => s.enabled).map(s => s.text); }
    function getOneSuffix() {
        const active = getActiveSuffixes();
        if (active.length === 0) return '';
        return isSuffixRandom ? active[Math.floor(Math.random() * active.length)] : active[0];
    }
    function endsWithAnySuffix(text) { return getActiveSuffixes().some(s => text.endsWith(s)); }
    // 文字替换：普通模式按规则顺序做全量替换；随机模式下同一 from 的多条 to 里每处随机取一个
    function applyReplace(text) {
        if (!isReplaceEnabled || !text) return text;
        const rules = replaceRules.filter(r => r && r.enabled && r.from);
        if (rules.length === 0) return text;
        if (isReplaceRandom) {
            const groups = new Map();
            rules.forEach((r) => {
                const list = groups.get(r.from) || [];
                list.push(r.to || '');
                groups.set(r.from, list);
            });
            let out = text;
            groups.forEach((tos, from) => {
                out = out.split(from).map((seg, i) => (i === 0 ? seg : tos[Math.floor(Math.random() * tos.length)] + seg)).join('');
            });
            return out;
        }
        let out = text;
        rules.forEach((r) => { out = out.split(r.from).join(r.to || ''); });
        return out;
    }
    function setNativeValue(el, value) {
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    }
    function isSearchPage() { return location.pathname.startsWith('/search'); }
    function isSearchInput(el) {
        if (el.tagName !== 'INPUT') return false;
        if (el.type === 'search') return true;
        const placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
        if (placeholder.includes('搜索') || placeholder.includes('search')) return true;
        let parent = el.parentElement;
        for (let i = 0; i < 3 && parent; i++) {
            if ((parent.id + ' ' + parent.className).toLowerCase().includes('search')) return true;
            parent = parent.parentElement;
        }
        return false;
    }
    function findEditable(node) {
        let n = node;
        while (n && n !== document.body) {
            if (n.nodeType === 1) {
                if (n.isContentEditable) return n;
                if (n.tagName === 'TEXTAREA') return n;
                if (n.tagName === 'INPUT' && /^(text|url|email)$/i.test(n.type)) {
                    if (isSearchInput(n)) return null;
                    return n;
                }
            }
            n = n.parentNode;
        }
        return null;
    }
    function processText(rawText) {
        if (!rawText) return rawText;
        const text = applyReplace(rawText);
        if (!isSuffixEnabled) return text;
        const suffix = getOneSuffix();
        if (!suffix) return text;
        if (currentMode === 'sentence') {
            return text.replace(/([。！？；])/g, (match, p1, offset, string) => {
                const before = string.slice(0, offset);
                if (endsWithAnySuffix(before)) return match;
                return suffix + match;
            });
        } else {
            const lines = text.split('\n');
            return lines.map(line => {
                const trimmed = line.replace(/[\s\r]+$/, '');
                if (!trimmed || endsWithAnySuffix(trimmed)) return line;
                return trimmed + suffix + line.slice(trimmed.length);
            }).join('\n');
        }
    }
    function insertAtCursor(el) {
        if (currentMode === 'sentence') return;
        const suffix = getOneSuffix();
        if (!suffix) return;
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            const pos = el.selectionStart ?? el.value.length;
            const before = el.value.slice(0, pos);
            const currentLine = before.split('\n').pop() || '';
            const trimmed = currentLine.replace(/[\s\r]+$/, '');
            if (!trimmed || endsWithAnySuffix(trimmed)) return;
            setNativeValue(el, before + suffix + el.value.slice(pos));
            el.selectionStart = el.selectionEnd = pos + suffix.length;
            el.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (el.isContentEditable) {
            const sel = window.getSelection();
            if (!sel || !sel.rangeCount) return;
            const range = sel.getRangeAt(0);
            const container = range.startContainer;
            const before = container.nodeType === 3 ? container.textContent.slice(0, range.startOffset) : '';
            const trimmed = before.replace(/[\s\r]+$/, '');
            if (!trimmed || endsWithAnySuffix(trimmed)) return;
            const node = document.createTextNode(suffix);
            try { range.insertNode(node); } catch (e) { return; }
            range.setStartAfter(node);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: suffix }));
        }
    }
    function ensureAllText(el) {
        if (!el) return false;
        let changed = false;
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            const newText = processText(el.value);
            if (newText !== el.value) {
                setNativeValue(el, newText);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                changed = true;
            }
        } else if (el.isContentEditable) {
            const newText = processText(el.innerText);
            if (newText !== el.innerText) {
                el.innerText = newText;
                el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '' }));
                changed = true;
            }
        }
        return changed;
    }
    // 只做替换（不补后缀），用于回车前先替换掉旧字，避免后缀插到半截词中间
    function replaceInEditor(el) {
        if (!isReplaceEnabled || !el) return false;
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            const next = applyReplace(el.value);
            if (next === el.value) return false;
            setNativeValue(el, next);
            el.selectionStart = el.selectionEnd = next.length;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
        }
        if (el.isContentEditable) {
            const next = applyReplace(el.innerText);
            if (next === el.innerText) return false;
            el.innerText = next;
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '' }));
            return true;
        }
        return false;
    }
    function doScanAndToast() {
        const activeEditors = Array.from(document.querySelectorAll('textarea, [contenteditable="true"]')).filter(el => el.offsetHeight > 0 && el.offsetWidth > 0);
        let changed = false;
        activeEditors.forEach(el => { if (ensureAllText(el)) changed = true; });
        if (location.pathname.startsWith('/forum/editor')) {
            document.querySelectorAll('input[type="text"]').forEach(el => {
                if (!isSearchInput(el) && el.offsetHeight > 0 && el.offsetWidth > 0) {
                    if (ensureAllText(el)) changed = true;
                }
            });
        }
        if (isToastEnabled) showToast(isSuffixEnabled ? '✅ 已全局扫描，自动加喵成功！' : '✅ 已全局扫描，文字替换完成！');
    }
    document.addEventListener('keydown', (e) => {
        if (!isConfigLoaded || (!isSuffixEnabled && !isReplaceEnabled) || e.key !== 'Enter' || e.shiftKey || isSearchPage()) return;
        const el = findEditable(e.target);
        if (el) {
            replaceInEditor(el);
            if (isSuffixEnabled) insertAtCursor(el);
        }
    }, true);
    document.addEventListener('blur', (e) => {
        if (!isConfigLoaded || (!isSuffixEnabled && !isReplaceEnabled) || isSearchPage()) return;
        const el = findEditable(e.target);
        if (el) ensureAllText(el);
    }, true);
    document.addEventListener('click', (e) => {
        if (!isConfigLoaded || (!isSuffixEnabled && !isReplaceEnabled) || isSearchPage()) return;
        let isPublishBtn = false;
        const btn = e.target.closest('button, [type="submit"], [role="button"]');
        if (btn) {
            const btnText = (btn.textContent || '').trim();
            if (/(发布|发送|回复|发表|提交)/.test(btnText) && btnText.length <= 10) isPublishBtn = true;
        }
        const isEditorPage = location.pathname.includes('/editor') || document.querySelector('textarea:focus, [contenteditable="true"]:focus');
        const isInteractive = e.target.closest('button, a, input, textarea, [contenteditable="true"], [role="button"]');
        if (isPublishBtn || (isEditorPage && !isInteractive)) doScanAndToast();
    }, true);
}

// ==========================================
// 模块 4.6：账号月度总结
// ------------------------------------------------------------
// 数据全部走站点自己的同源接口（带登录 Cookie，页面侧 fetch 就能用）：
//   GET /api/v1/session                          当前账号
//   GET /api/v1/users/{id}/topics?limit=20       自己发的主题帖 + 浏览/点赞/回复数
//   GET /api/v1/users/{id}/badges                勋章（带 grantedAt）
//   GET /api/v1/users/{id}/profile-activities?year=YYYY&limit=50
//                                               发帖 / 回复 / 升级 动态
//   GET /api/v1/users/{id}/level-contributions/{year}
//                                               每日能力/责任/关怀贡献
//   GET /api/v1/notifications?limit=20&cursor=   被 @ / 被回复 / 被点赞 通知
// 汇总结果存在 chrome.storage.local，按月份进历史；每月首次访问自动补上上个月。
// ==========================================
const SUMMARY_KEY = 'pickcatSummaryHistory';
const SUMMARY_AUTO_KEY = 'pickcatSummaryAutoMonth';
const SUMMARY_MAX = 24;

function pcPad(n) { return String(n).padStart(2, '0'); }
function pcMonthKey(d) { d = d || new Date(); return d.getFullYear() + '-' + pcPad(d.getMonth() + 1); }
function pcMonthLabel(key) { const p = String(key).split('-'); return p[0] + '年' + Number(p[1]) + '月'; }
function pcMonthRange(key) {
    const p = String(key).split('-');
    const y = Number(p[0]), m = Number(p[1]) - 1;
    return { start: new Date(y, m, 1, 0, 0, 0, 0), end: new Date(y, m + 1, 1, 0, 0, 0, 0) };
}
function pcPrevMonthKey() {
    const now = new Date();
    return pcMonthKey(new Date(now.getFullYear(), now.getMonth() - 1, 15));
}
function pcDate(v) {
    if (!v) return null;
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
}
function pcDayKey(v) {
    const d = pcDate(v);
    return d ? d.getFullYear() + '-' + pcPad(d.getMonth() + 1) + '-' + pcPad(d.getDate()) : '';
}
function pcTimeLabel(v) {
    const d = pcDate(v);
    if (!d) return '';
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + pcPad(d.getHours()) + ':' + pcPad(d.getMinutes());
}
function pcEsc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
}

function pcApiGet(path) {
    return fetch('/api/v1' + path, {
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Accept': 'application/json' }
    }).then(function (r) {
        if (r.status === 401) { const e = new Error('请先登录 PICKCAT 账号'); e.status = 401; throw e; }
        if (!r.ok) { const e = new Error('接口 ' + r.status); e.status = r.status; throw e; }
        return r.json();
    });
}
function pcItems(j) {
    if (!j) return [];
    if (Array.isArray(j)) return j;
    if (Array.isArray(j.items)) return j.items;
    if (Array.isArray(j.data)) return j.data;
    return [];
}

function pcFetchTopics(userId, start) {
    const out = [];
    let cursor = null;
    return (async function loop() {
        for (let i = 0; i < 12; i++) {
            let url = '/users/' + encodeURIComponent(userId) + '/topics?limit=20';
            if (cursor) url += '&cursor=' + encodeURIComponent(cursor);
            const j = await pcApiGet(url);
            const list = pcItems(j);
            let reachedOld = false;
            list.forEach(function (t) {
                const d = pcDate(t.createdAt);
                if (d && d < start) { reachedOld = true; return; }
                out.push(t);
            });
            const pi = j && j.pageInfo;
            if (reachedOld || !pi || !pi.hasNextPage || !pi.nextCursor) break;
            cursor = pi.nextCursor;
        }
        return out;
    })();
}

function pcFetchActivities(userId, year, start) {
    const out = [];
    let cursor = null;
    return (async function loop() {
        for (let i = 0; i < 12; i++) {
            let url = '/users/' + encodeURIComponent(userId) + '/profile-activities?year=' + year + '&limit=50';
            if (cursor) url += '&cursor=' + encodeURIComponent(cursor);
            const j = await pcApiGet(url);
            const list = pcItems(j);
            let reachedOld = false;
            list.forEach(function (it) {
                const d = pcDate(it.occurredAt);
                if (d && d < start) { reachedOld = true; return; }
                out.push(it);
            });
            const pi = j && j.pageInfo;
            if (reachedOld || !pi || !pi.hasNextPage || !pi.nextCursor) break;
            cursor = pi.nextCursor;
        }
        return out;
    })();
}

function pcFetchBadges(userId) {
    return pcApiGet('/users/' + encodeURIComponent(userId) + '/badges').then(function (j) {
        return pcItems(j);
    });
}

function pcFetchNotifications(start) {
    const out = [];
    let cursor = null;
    return (async function loop() {
        for (let i = 0; i < 40; i++) {
            let url = '/notifications?limit=20';
            if (cursor) url += '&cursor=' + encodeURIComponent(cursor);
            const j = await pcApiGet(url);
            const list = pcItems(j);
            let reachedOld = false;
            list.forEach(function (it) {
                const d = pcDate(it.createdAt || it.occurredAt || (it.details && it.details.createdAt));
                if (!d) return;
                if (d < start) { reachedOld = true; return; }
                out.push(it);
            });
            const pi = j && j.pageInfo;
            if (reachedOld || !pi || !pi.hasNextPage || !pi.nextCursor) break;
            cursor = pi.nextCursor;
        }
        return out;
    })();
}

function pcNotifDetails(it) {
    let d = it && (it.details || it.payload || it.data);
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) { d = null; } }
    return (d && typeof d === 'object') ? d : {};
}
function pcNotifType(it) {
    return String((it && (it.type || it.kind)) || '').toUpperCase();
}
function pcLikeCount(it) {
    const d = pcNotifDetails(it);
    const n = Number((d && d.likeCount) || (it && it.likeCount) || 0);
    return n > 1 ? n : 1;
}

function pcSumNotifications(items) {
    let mentions = 0, replies = 0, likes = 0;
    (items || []).forEach(function (it) {
        const t = pcNotifType(it);
        if (/MENTIONED/.test(t)) mentions += 1;
        else if (/REPLY_CREATED|WORK_COMMENT_CREATED|REPLIED/.test(t)) replies += 1;
        else if (/_LIKED$/.test(t) || /^LIKE/.test(t)) likes += pcLikeCount(it);
    });
    return { mentions: mentions, replies: replies, likes: likes };
}

function pcPostInfo(t, label) {
    if (!t) return null;
    return {
        id: t.id,
        title: t.title || '(无标题)',
        createdAt: t.createdAt,
        day: pcDayKey(t.createdAt),
        viewCount: Number(t.viewCount) || 0,
        likeCount: Number(t.likeCount) || 0,
        replyCount: Number(t.replyCount) || 0,
        url: SITE_ORIGIN + '/forum/post/' + encodeURIComponent(t.id || '')
    };
}
function pcPickTop(list, field) {
    if (!list.length) return null;
    return list.reduce(function (a, b) {
        return (Number(b[field]) || 0) > (Number(a[field]) || 0) ? b : a;
    });
}

async function pcBuildSummary(monthKey, opts) {
    opts = opts || {};
    const range = pcMonthRange(monthKey);
    const year = Number(String(monthKey).split('-')[0]);
    const warnings = [];

    let session;
    try { session = await pcApiGet('/session'); } catch (e) { throw new Error(e.status === 401 ? '未登录，无法生成总结' : ('读取账号失败：' + e.message)); }
    const user = (session && (session.user || session)) || {};
    const userId = user.id;
    if (!userId) throw new Error('读取不到当前账号 ID');

    const results = await Promise.all([
        pcFetchTopics(userId, range.start).catch(function (e) { warnings.push('帖子列表读取失败'); return []; }),
        pcFetchBadges(userId).catch(function (e) { warnings.push('勋章读取失败'); return []; }),
        pcFetchActivities(userId, year, range.start).catch(function (e) { warnings.push('动态读取失败'); return []; }),
        pcApiGet('/users/' + encodeURIComponent(userId) + '/level-contributions/' + year).catch(function (e) { warnings.push('等级贡献读取失败'); return null; }),
        pcFetchNotifications(range.start).catch(function (e) { warnings.push('通知读取失败'); return []; })
    ]);
    const topics = results[0] || [];
    const badgesAll = results[1] || [];
    const acts = results[2] || [];
    const levelData = results[3];
    const notices = results[4] || [];

    // 只留本月
    const inMonth = function (v) { const d = pcDate(v); return !!d && d >= range.start && d < range.end; };
    const topicsIn = topics.filter(function (t) { return inMonth(t.createdAt); });
    const actsIn = acts.filter(function (a) { return inMonth(a.occurredAt); });
    const badgesIn = badgesAll.filter(function (b) { return inMonth(b.grantedAt); });
    const noticesIn = notices.filter(function (it) {
        const d = pcDate(it.createdAt || it.occurredAt || (it.details && it.details.createdAt));
        return !!d && d >= range.start && d < range.end;
    });

    const posts = topicsIn.map(function (t) { return pcPostInfo(t); });
    posts.sort(function (a, b) { return new Date(a.createdAt) - new Date(b.createdAt); });
    const firstPost = posts[0] || null;
    const lastPost = posts[posts.length - 1] || null;
    const topView = pcPickTop(posts, 'viewCount');
    const topLike = pcPickTop(posts, 'likeCount');
    const topComment = pcPickTop(posts, 'replyCount');

    const badges = badgesIn.map(function (b) {
        return { name: (b.badge && b.badge.name) || b.badgeId || '勋章', grantedAt: b.grantedAt };
    }).sort(function (a, b) { return new Date(a.grantedAt) - new Date(b.grantedAt); });

    const levels = actsIn.filter(function (a) { return String(a.kind).toUpperCase() === 'LEVEL_UP'; })
        .map(function (a) { return { level: Number(a.level) || 0, occurredAt: a.occurredAt }; })
        .sort(function (a, b) { return new Date(a.occurredAt) - new Date(b.occurredAt); });

    const notif = pcSumNotifications(noticesIn);

    // 日历：按本地日期归组
    const dayMap = {};
    const touch = function (day) {
        if (!day) return null;
        if (!dayMap[day]) dayMap[day] = { date: day, posts: [], replies: 0, levels: [], badges: [] };
        return dayMap[day];
    };
    posts.forEach(function (p) {
        const d = touch(p.day);
        if (d) d.posts.push({ title: p.title, url: p.url });
    });
    actsIn.forEach(function (a) {
        const kind = String(a.kind || '').toUpperCase();
        const day = touch(pcDayKey(a.occurredAt));
        if (!day) return;
        if (kind === 'REPLIED') day.replies += 1;
        else if (kind === 'LEVEL_UP') day.levels.push(Number(a.level) || 0);
    });
    badges.forEach(function (b) {
        const day = touch(pcDayKey(b.grantedAt));
        if (day) day.badges.push(b.name);
    });
    const calendar = Object.keys(dayMap).sort().map(function (k) { return dayMap[k]; });

    let contrib = { ability: 0, responsibility: 0, care: 0 };
    if (levelData && Array.isArray(levelData.days)) {
        levelData.days.forEach(function (d) {
            if (!d || String(d.date).slice(0, 7) !== monthKey) return;
            contrib.ability += Number(d.ability) || 0;
            contrib.responsibility += Number(d.responsibility) || 0;
            contrib.care += Number(d.care) || 0;
        });
    }

    return {
        month: monthKey,
        label: pcMonthLabel(monthKey),
        generatedAt: new Date().toISOString(),
        partial: !!opts.partial,
        owner: { id: userId, username: user.username || '' },
        stats: {
            mentions: notif.mentions,
            replies: notif.replies,
            likes: notif.likes,
            posts: posts.length,
            repliesMade: actsIn.filter(function (a) { return String(a.kind).toUpperCase() === 'REPLIED'; }).length
        },
        posts: { first: firstPost, last: lastPost, topView: topView, topLike: topLike, topComment: topComment },
        badges: badges,
        levels: levels,
        levelNow: (user.level && user.level.current) || null,
        contributions: contrib,
        calendar: calendar,
        warnings: warnings
    };
}

function pcSummaryRange(sum) {
    const month = String(sum.month || '');
    const y = Number(month.split('-')[0]) || new Date().getFullYear();
    const m = Number(month.split('-')[1]) || (new Date().getMonth() + 1);
    const start = new Date(y, m - 1, 1);
    const end = sum.partial ? new Date() : new Date(y, m, 0);
    return { start: start, end: end };
}

function pcFmtDay(d) {
    return d.getFullYear() + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.' + String(d.getDate()).padStart(2, '0');
}

function pcSummaryRangeText(sum) {
    const r = pcSummaryRange(sum);
    return pcFmtDay(r.start) + ' — ' + pcFmtDay(r.end);
}

function pcSummaryTimeline(sum) {
    const list = [];
    (sum.calendar || []).forEach(function (d) {
        const ev = [];
        (d.posts || []).forEach(function (p) { ev.push('发帖《' + (p.title || '无标题') + '》' + (p.viewCount ? ' ' + p.viewCount + ' 浏览' : '')); });
        if (d.replies) ev.push('回复 ' + d.replies + ' 条');
        (d.levels || []).forEach(function (l) { ev.push('升级到 Lv' + l); });
        (d.badges || []).forEach(function (b) { ev.push('获得「' + b + '」勋章'); });
        if (ev.length) list.push({ date: d.date, text: ev.join(' · ') });
    });
    list.sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); });
    return list;
}

function pcDrawSummaryCanvas(sum) {
    const W = 900, PAD = 52, DPR = 2, MAXH = 3200;
    const cv = document.createElement('canvas');
    cv.width = W * DPR;
    cv.height = MAXH * DPR;
    const ctx = cv.getContext('2d');
    ctx.scale(DPR, DPR);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, MAXH);
    const FAMILY = '"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif';
    const font = function (size, weight) { return (weight || 400) + ' ' + size + 'px ' + FAMILY; };
    const RED = '#d7263d', INK = '#17181c', MUTED = '#8b8f99', LINE = '#efeff2', SUB = '#4a4d55';

    function txt(str, x, y, size, weight, color) {
        ctx.font = font(size, weight);
        ctx.fillStyle = color;
        ctx.textAlign = 'left';
        ctx.fillText(String(str == null ? '' : str), x, y);
    }
    function txtR(str, x, y, size, weight, color) {
        ctx.font = font(size, weight);
        ctx.fillStyle = color;
        ctx.textAlign = 'right';
        ctx.fillText(String(str == null ? '' : str), x, y);
        ctx.textAlign = 'left';
    }
    function wrap(str, maxW, size, weight) {
        ctx.font = font(size, weight);
        const chars = String(str == null ? '' : str).split('');
        const lines = [];
        let cur = '';
        chars.forEach(function (ch) {
            const next = cur + ch;
            if (cur && ctx.measureText(next).width > maxW) { lines.push(cur); cur = ch; }
            else cur = next;
        });
        if (cur) lines.push(cur);
        return lines.length ? lines : [''];
    }
    function cut(str, maxW, size, weight) {
        ctx.font = font(size, weight);
        let s = String(str == null ? '' : str);
        if (ctx.measureText(s).width <= maxW) return s;
        while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
        return s + '…';
    }
    function rrect(x, y, w, h, r, fill, stroke) {
        const rr = Math.min(r, w / 2, h / 2);
        ctx.beginPath();
        ctx.moveTo(x + rr, y);
        ctx.arcTo(x + w, y, x + w, y + h, rr);
        ctx.arcTo(x + w, y + h, x, y + h, rr);
        ctx.arcTo(x, y + h, x, y, rr);
        ctx.arcTo(x, y, x + w, y, rr);
        ctx.closePath();
        if (fill) { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
    }
    function chips(items, yy, bg, fg, size, h) {
        const maxW = W - PAD * 2;
        let cx = PAD, cyy = yy;
        h = h || 24;
        items.forEach(function (t) {
            ctx.font = font(size, 600);
            const w = Math.min(maxW, ctx.measureText(t).width + 20);
            if (cx > PAD && cx + w > PAD + maxW) { cx = PAD; cyy += h + 6; }
            rrect(cx, cyy, w, h, h / 2, bg);
            ctx.fillStyle = fg;
            ctx.font = font(size, 600);
            ctx.textBaseline = 'middle';
            ctx.fillText(cut(t, w - 20, size, 600), cx + 10, cyy + h / 2 + 0.5);
            ctx.textBaseline = 'alphabetic';
            cx += w + 6;
        });
        return cyy + h;
    }

    const s = sum.stats || {};
    const posts = sum.posts || {};
    const contrib = sum.contributions || {};
    const timeline = pcSummaryTimeline(sum);
    const monthNum = String(sum.month || '').split('-')[1] || '';
    const user = (sum.owner && sum.owner.username) ? '@' + sum.owner.username : '@匿名';

    const HEAD_H = 366;
    ctx.fillStyle = '#0d0d10';
    ctx.fillRect(0, 0, W, HEAD_H);
    ctx.fillStyle = RED;
    ctx.fillRect(PAD, 44, 4, 14);
    txt('PICKCAT · MONTHLY REPORT', PAD + 12, 56, 11.5, 600, '#b9bcc4');
    txt('月度总结', PAD, 138, 68, 800, '#ffffff');
    ctx.globalAlpha = 0.10;
    txtR(monthNum, W - PAD, 148, 150, 800, '#ffffff');
    ctx.globalAlpha = 1;
    txt(pcSummaryRangeText(sum), PAD, 166, 14, 400, '#8f939c');
    txt(user, PAD, 198, 14, 700, '#ffffff');
    ctx.font = font(14, 700);
    const uW = ctx.measureText(user).width;
    txt('|', PAD + uW + 10, 198, 13, 400, '#4a4d55');
    txt('以有涯随无涯，殆而已矣', PAD + uW + 24, 198, 13, 400, '#9a9ea8');
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fillRect(PAD, 222, W - PAD * 2, 1);
    const statW = (W - PAD * 2) / 4;
    [['帖', s.posts], ['回复', s.repliesMade], ['被 @', s.mentions], ['被赞', s.likes]].forEach(function (it, i) {
        txt(String(it[1] || 0), PAD + statW * i, 276, 40, 800, '#ffffff');
        txt(it[0], PAD + statW * i, 296, 12, 400, '#9a9ea8');
    });
    txt('一个月，把「在场」留成了一份记录。', PAD, 336, 13, 400, '#b9bcc4');

    let y = HEAD_H + 40;
    function secHead(no, title, top) {
        txt(no, PAD, top + 18, 12, 800, RED);
        txt(title, PAD + 26, top + 18, 20, 800, INK);
        return top + 18 + 14;
    }

    const gap = 10;
    let cy = secHead('01', '这个月的数据', y);
    const tileW = (W - PAD * 2 - gap * 3) / 4;
    const tileH = 76;
    const tiles = [
        [s.posts || 0, '发帖'],
        [s.repliesMade || 0, '我发出的回复'],
        [s.mentions || 0, '被 @'],
        [s.likes || 0, '被点赞'],
        [(sum.badges || []).length, '获得勋章'],
        [sum.levelNow ? ('Lv' + sum.levelNow) : '—', '当前等级'],
        [(sum.levels || []).length, '本月升级'],
        [timeline.length, '记录天数']
    ];
    tiles.forEach(function (t, i) {
        const x = PAD + (i % 4) * (tileW + gap);
        const ty = cy + Math.floor(i / 4) * (tileH + gap);
        rrect(x, ty, tileW, tileH, 12, '#fafafb', LINE);
        txt(String(t[0]), x + 12, ty + 36, 26, 800, INK);
        txt(t[1], x + 12, ty + 58, 11.5, 400, MUTED);
    });
    cy += tileH * 2 + gap;
    txt('数据按你所在时区的自然日统计' + (sum.partial ? '，截至今天' : '') + '。', PAD, cy + 16, 11, 400, MUTED);
    y = cy + 26;

    cy = secHead('02', '本月之最', y + 34);
    const cw = (W - PAD * 2 - gap * 2) / 3;
    const cH = 108;
    [['浏览最多', posts.topView, 'viewCount', ' 浏览'],
     ['点赞最多', posts.topLike, 'likeCount', ' 赞'],
     ['评论最多', posts.topComment, 'replyCount', ' 回复']].forEach(function (it, i) {
        const x = PAD + i * (cw + gap);
        rrect(x, cy, cw, cH, 12, '#ffffff', LINE);
        txt(it[0], x + 14, cy + 24, 11.5, 400, MUTED);
        if (!it[1]) {
            txt('本月暂无数据', x + 14, cy + 56, 12, 400, MUTED);
            return;
        }
        const n = it[1][it[2]] || 0;
        txt(String(n), x + 14, cy + 58, 30, 800, RED);
        txt(cut(it[1].title || '无标题', cw - 28, 12, 600), x + 14, cy + 80, 12, 600, INK);
        txt(pcDayKey(it[1].createdAt) + ' · ' + n + it[3], x + 14, cy + 98, 11, 400, MUTED);
    });
    y = cy + cH;

    cy = secHead('03', '时间线', y + 34) + 2;
    if (!timeline.length) {
        txt('本月还没有记录', PAD, cy + 12, 12, 400, MUTED);
        cy += 24;
    } else {
        const textW = W - PAD * 2 - 76;
        timeline.slice(0, 16).forEach(function (it) {
            const lines = wrap(it.text, textW, 12, 400);
            const rowH = 22 + lines.length * 17;
            txt(it.date, PAD, cy + 13, 12, 700, INK);
            lines.forEach(function (ln, i) {
                txt(ln, PAD + 76, cy + 13 + i * 17, 12, 400, SUB);
            });
            ctx.fillStyle = LINE;
            ctx.fillRect(PAD, cy + rowH, W - PAD * 2, 1);
            cy += rowH;
        });
    }
    y = cy;

    cy = secHead('04', '勋章与等级', y + 34) + 4;
    const badgeItems = (sum.badges || []).map(function (b) { return b.name + ' · ' + pcDayKey(b.grantedAt); });
    if (badgeItems.length) cy = chips(badgeItems, cy, '#fdf0f1', RED, 11.5, 24) + 6;
    else { txt('本月没有获得新勋章', PAD, cy + 14, 12, 400, MUTED); cy += 24; }
    const levelItems = (sum.levels || []).map(function (l) { return 'Lv' + l.level + ' · ' + pcDayKey(l.occurredAt); });
    if (levelItems.length) cy = chips(levelItems, cy, '#f3f4f7', INK, 11.5, 24) + 6;
    else {
        txt('本月没有升级' + (sum.levelNow ? ('（当前 Lv' + sum.levelNow + '）') : ''), PAD, cy + 14, 12, 400, MUTED);
        cy += 24;
    }
    txt('本月贡献：能力 ' + (contrib.ability || 0) + ' · 责任 ' + (contrib.responsibility || 0) + ' · 关怀 ' + (contrib.care || 0), PAD, cy + 14, 12, 400, MUTED);
    y = cy + 24;

    y += 30;
    ctx.fillStyle = LINE;
    ctx.fillRect(PAD, y, W - PAD * 2, 1);
    txt('#创作与作品　#PICKCAT　#月度总结', PAD, y + 28, 11.5, 600, RED);
    txtR(user + ' · 生成于 ' + pcTimeLabel(sum.generatedAt), W - PAD, y + 28, 11, 400, MUTED);

    const finalH = Math.min(MAXH, Math.ceil(y + 44));
    const out = document.createElement('canvas');
    out.width = W * DPR;
    out.height = finalH * DPR;
    const octx = out.getContext('2d');
    octx.fillStyle = '#ffffff';
    octx.fillRect(0, 0, out.width, out.height);
    octx.drawImage(cv, 0, 0, W * DPR, finalH * DPR, 0, 0, out.width, out.height);
    return out;
}

function pcSummaryText(sum) {
    const s = sum.stats || {};
    const posts = sum.posts || {};
    const contrib = sum.contributions || {};
    const timeline = pcSummaryTimeline(sum);
    const user = (sum.owner && sum.owner.username) ? '@' + sum.owner.username : '@匿名';
    const out = [];
    out.push('PICKCAT 月度总结 · ' + (sum.label || sum.month) + (sum.partial ? '（截至今天）' : ''));
    out.push(user + ' · ' + pcSummaryRangeText(sum));
    out.push('');
    out.push('01 这个月的数据');
    out.push('发帖 ' + (s.posts || 0) + ' · 我发出的回复 ' + (s.repliesMade || 0) + ' · 被 @ ' + (s.mentions || 0)
        + ' · 被赞 ' + (s.likes || 0) + ' · 勋章 ' + (sum.badges || []).length + ' · 当前 ' + (sum.levelNow ? 'Lv' + sum.levelNow : '—'));
    out.push('');
    out.push('02 本月之最');
    const lineOf = function (label, p, n, unit) {
        return label + '：' + (p ? ('《' + (p.title || '无标题') + '》' + (n || 0) + unit + '（' + pcDayKey(p.createdAt) + '）') : '本月暂无');
    };
    out.push(lineOf('浏览最多', posts.topView, posts.topView && posts.topView.viewCount, ' 浏览'));
    out.push(lineOf('点赞最多', posts.topLike, posts.topLike && posts.topLike.likeCount, ' 赞'));
    out.push(lineOf('评论最多', posts.topComment, posts.topComment && posts.topComment.replyCount, ' 回复'));
    out.push('');
    out.push('03 时间线');
    if (timeline.length) timeline.forEach(function (it) { out.push(it.date + '  ' + it.text); });
    else out.push('本月还没有记录');
    out.push('');
    out.push('04 勋章与等级');
    out.push('勋章：' + ((sum.badges || []).length ? sum.badges.map(function (b) { return b.name + '(' + pcDayKey(b.grantedAt) + ')'; }).join('、') : '本月无'));
    out.push('等级：' + ((sum.levels || []).length ? sum.levels.map(function (l) { return 'Lv' + l.level; }).join(' → ') : '本月无升级'));
    out.push('贡献：能力 ' + (contrib.ability || 0) + ' / 责任 ' + (contrib.responsibility || 0) + ' / 关怀 ' + (contrib.care || 0));
    out.push('');
    out.push('#创作与作品 #PICKCAT #月度总结');
    out.push('生成于 ' + pcTimeLabel(sum.generatedAt));
    if (sum.warnings && sum.warnings.length) out.push('注：' + sum.warnings.join('、') + ' 部分数据可能不全');
    return out.join('\n');
}

function pcDownloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { a.remove(); URL.revokeObjectURL(url); }, 4000);
}

function pcSummaryFileBase(sum) {
    return 'pickcat-月度总结-' + (sum.month || '') + (sum.partial ? '-截至今天' : '');
}

function pcExportSummaryImage(sum, done) {
    let canvas;
    try {
        canvas = pcDrawSummaryCanvas(sum);
    } catch (e) {
        if (done) done(e);
        return;
    }
    canvas.toBlob(function (b) {
        if (b) pcDownloadBlob(b, pcSummaryFileBase(sum) + '.png');
        if (done) done(b ? null : new Error('生成图片失败'));
    }, 'image/png');
}
function pcExportSummaryText(sum) {
    const text = pcSummaryText(sum);
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    pcDownloadBlob(blob, pcSummaryFileBase(sum) + '.txt');
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text);
    } catch (e) { /* 复制失败不影响下载 */ }
}

function pcStorageGet(keys) {
    return new Promise(function (res) {
        try { chrome.storage.local.get(keys, res); } catch (e) { res({}); }
    });
}
function pcStorageSet(obj) {
    return new Promise(function (res) {
        try { chrome.storage.local.set(obj, res); } catch (e) { res(); }
    });
}

const PC_UPDATE_TOPIC_ID = '01a114db-5507-7fb6-8fba-471fc74646d0';
const PC_UPDATE_ZIP = 'https://github.com/Helencpu/pickcat-plus-liquid-glass/archive/refs/heads/main.zip';

// 版本号统一按「主.中.小.补丁」四段读：远端写 1.3.9、1.4.8.2、v1.3.9.4-beta 都归一
function pcVerParts(v) {
    const raw = String(v == null ? '' : v).trim().replace(/^v/i, '').split(/[^0-9]+/);
    const out = [];
    for (let i = 0; i < 4; i++) {
        const n = parseInt(raw[i], 10);
        out.push(isFinite(n) && n > 0 ? n : 0);
    }
    return out;
}

function pcNormVer(v) {
    const p = pcVerParts(v);
    return p[0] + '.' + p[1] + '.' + p[2] + '.' + p[3];
}

function pcCmpVer(a, b) {
    const x = pcVerParts(a);
    const y = pcVerParts(b);
    for (let i = 0; i < 4; i++) {
        const d = x[i] - y[i];
        if (d) return d > 0 ? 1 : -1;
    }
    return 0;
}

async function pcFetchLatestVersion() {
    const r = await fetch('/api/v1/topics/' + PC_UPDATE_TOPIC_ID, {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
        cache: 'no-store'
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const fp = j.firstPost || {};
    const text = String(fp.plainText || '') + '\n' + String(fp.cookedHtml || '');
    const m = text.match(/版\s*本[^0-9]{0,16}(\d+(?:\.\d+)+)/i) || text.match(/\bv\s*(\d+(?:\.\d+)+)/i);
    return {
        version: m ? m[1] : '',
        title: j.title || '',
        text: String(fp.plainText || ''),
        topicId: PC_UPDATE_TOPIC_ID
    };
}

async function pcSaveMonthly(sum) {
    const store = await pcStorageGet([SUMMARY_KEY]);
    const list = Array.isArray(store[SUMMARY_KEY]) ? store[SUMMARY_KEY] : [];
    const idx = list.findIndex(function (s) { return s && s.month === sum.month; });
    if (idx >= 0) list[idx] = sum; else list.push(sum);
    list.sort(function (a, b) { return String(b.month).localeCompare(String(a.month)); });
    await pcStorageSet({ [SUMMARY_KEY]: list.slice(0, SUMMARY_MAX) });
    return list.slice(0, SUMMARY_MAX);
}

function pcNotifySummary(sum) {
    const s = sum.stats || {};
    const top = sum.posts && sum.posts.topView;
    const body = sum.label + '：被 @' + (s.mentions || 0) + ' 次、被回复 ' + (s.replies || 0) + ' 次、被赞 ' + (s.likes || 0) + ' 次；发帖 ' + (s.posts || 0) + ' 篇'
        + (top ? '，最热《' + top.title + '》' + (top.viewCount || 0) + ' 浏览' : '');
    try {
        chrome.runtime.sendMessage({
            type: 'pickcat-push-items',
            items: [{
                id: 'summary-' + sum.month,
                title: '📊 PICKCAT ' + sum.label + '总结已生成',
                body: body.slice(0, 190),
                url: SITE_ORIGIN + '/#pickcat-summary-' + sum.month,
                action: 'summary',
                month: sum.month
            }]
        }, function () { });
    } catch (e) { /* 通知失败不影响总结本身 */ }
}

let pcAutoRunning = false;
async function pcAutoSummaryIfNeeded() {
    if (pcAutoRunning) return;
    pcAutoRunning = true;
    try {
        const now = new Date();
        const cur = pcMonthKey(now);
        const prev = pcPrevMonthKey();
        const store = await pcStorageGet([SUMMARY_KEY, SUMMARY_AUTO_KEY]);
        const hist = Array.isArray(store[SUMMARY_KEY]) ? store[SUMMARY_KEY] : [];
        if (hist.some(function (s) { return s && s.month === prev; })) return;
        if (store[SUMMARY_AUTO_KEY] === cur) return;
        const sum = await pcBuildSummary(prev, {});
        await pcSaveMonthly(sum);
        await pcStorageSet({ [SUMMARY_AUTO_KEY]: cur });
        pcNotifySummary(sum);
    } catch (e) {
        console.info('[pickcat-summary] 自动总结跳过：', e && e.message);
    } finally {
        pcAutoRunning = false;
    }
}

// ---------- 总结界面渲染 ----------
function pcPostLine(label, p) {
    if (!p) return '<div class="row-desc">' + label + '：无</div>';
    return '<div class="row-desc">' + label + '：<a class="sum-link" href="' + pcEsc(p.url) + '" target="_blank">'
        + pcEsc(p.title) + '</a> <span style="opacity:.6">（' + pcEsc(pcTimeLabel(p.createdAt)) + '，'
        + (p.viewCount || 0) + ' 浏览 / ' + (p.likeCount || 0) + ' 赞 / ' + (p.replyCount || 0) + ' 回复）</span></div>';
}

function pcRenderSummary(sum, box) {
    if (!sum) { box.innerHTML = ''; return; }
    const s = sum.stats || {};
    const stats = [
        ['被 @', s.mentions], ['被回复', s.replies], ['被点赞', s.likes], ['发帖', s.posts]
    ].map(function (x) {
        return '<div class="sum-stat"><div class="sum-num">' + (x[1] == null ? '—' : x[1]) + '</div><div class="sum-label">' + x[0] + '</div></div>';
    }).join('');

    const badgeHtml = (sum.badges && sum.badges.length)
        ? sum.badges.map(function (b) { return '<span class="sum-chip badge">' + pcEsc(b.name) + ' · ' + pcEsc(pcDayKey(b.grantedAt)) + '</span>'; }).join('')
        : '<span class="row-desc">本月没有获得新勋章</span>';

    const levelHtml = (sum.levels && sum.levels.length)
        ? sum.levels.map(function (l) { return '<span class="sum-chip level">Lv' + l.level + ' · ' + pcEsc(pcDayKey(l.occurredAt)) + '</span>'; }).join('')
        : '<span class="row-desc">本月没有升级' + (sum.levelNow ? '（当前 Lv' + sum.levelNow + '）' : '') + '</span>';

    const rows = (sum.calendar || []).map(function (d) {
        const ev = [];
        d.posts.forEach(function (p) { ev.push('发帖《<a class="sum-link" href="' + pcEsc(p.url) + '" target="_blank">' + pcEsc(p.title) + '</a>》'); });
        if (d.replies) ev.push('回复 ' + d.replies + ' 条');
        d.levels.forEach(function (l) { ev.push('<span class="sum-chip level">升级 Lv' + l + '</span>'); });
        d.badges.forEach(function (b) { ev.push('<span class="sum-chip badge">获得「' + pcEsc(b) + '」</span>'); });
        return '<tr><td style="white-space:nowrap;">' + pcEsc(d.date) + '</td><td>' + (ev.join(' · ') || '—') + '</td></tr>';
    }).join('');

    const contrib = sum.contributions || {};
    box.innerHTML =
        '<div class="row-card" style="flex-direction: column; align-items: stretch; gap: 8px;">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">' +
                '<div style="font-weight:700;color:var(--text-main);">' + pcEsc(sum.label) + (sum.partial ? '（截至今天）' : '') + '</div>' +
                '<div class="row-desc">生成于 ' + pcEsc(pcTimeLabel(sum.generatedAt)) + (sum.owner && sum.owner.username ? ' · @' + pcEsc(sum.owner.username) : '') + '</div>' +
            '</div>' +
            '<div class="sum-stats">' + stats + '</div>' +
            (sum.warnings && sum.warnings.length ? '<div class="row-desc">⚠️ ' + pcEsc(sum.warnings.join('、')) + ' 部分数据可能不全</div>' : '') +
            '<div class="sum-sec"><div class="sum-sec-title">本月发帖</div>' +
                pcPostLine('第一篇', sum.posts && sum.posts.first) +
                pcPostLine('最后一篇', sum.posts && sum.posts.last) +
            '</div>' +
            '<div class="sum-sec"><div class="sum-sec-title">本月最热</div>' +
                pcPostLine('最多观看', sum.posts && sum.posts.topView) +
                pcPostLine('最多点赞', sum.posts && sum.posts.topLike) +
                pcPostLine('最多评论', sum.posts && sum.posts.topComment) +
            '</div>' +
            '<div class="sum-sec"><div class="sum-sec-title">勋章</div>' + badgeHtml + '</div>' +
            '<div class="sum-sec"><div class="sum-sec-title">等级变化</div>' + levelHtml +
                '<div class="row-desc" style="margin-top:4px;">本月贡献：能力 ' + (contrib.ability || 0) + ' · 责任 ' + (contrib.responsibility || 0) + ' · 关怀 ' + (contrib.care || 0) + '（本月回复 ' + (s.repliesMade || 0) + ' 条）</div>' +
            '</div>' +
        '</div>' +
        '<div class="row-card" style="flex-direction: column; align-items: stretch;">' +
            '<div class="row-title">本月日期表</div>' +
            (rows ? '<table class="sum-table"><thead><tr><th>日期</th><th>发帖与大事件</th></tr></thead><tbody>' + rows + '</tbody></table>' : '<div class="row-desc">本月还没有记录</div>') +
        '</div>';
}

function pcRenderHistory(list, box) {
    if (!box) return;
    box.innerHTML = '';
    if (!list.length) {
        box.innerHTML = '<div class="row-desc sum-hist-empty">还没有历史总结，点上面的按钮生成，或等下个月自动总结。</div>';
        return;
    }
    const chevSvg = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
    list.forEach(function (sum) {
        const card = document.createElement('div');
        card.className = 'sum-hist-card';
        const head = document.createElement('div');
        head.className = 'sum-hist-head';
        head.setAttribute('role', 'button');
        head.setAttribute('tabindex', '0');
        head.setAttribute('aria-expanded', 'false');
        const title = document.createElement('div');
        title.className = 'sum-hist-title';
        title.textContent = sum.label || String(sum.month || '');
        if (sum.partial) {
            const tag = document.createElement('span');
            tag.className = 'sum-hist-tag';
            tag.textContent = '临时';
            title.appendChild(tag);
        }
        const chev = document.createElement('span');
        chev.className = 'sum-hist-chev';
        chev.innerHTML = chevSvg;

        const acts = document.createElement('div');
        acts.className = 'sum-hist-acts';
        const imgAct = document.createElement('button');
        imgAct.type = 'button';
        imgAct.className = 'sum-hist-act';
        imgAct.title = '导出图片';
        imgAct.setAttribute('aria-label', '导出图片');
        imgAct.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.4"/><path d="M20 15.5l-4.3-4.3L8 19"/></svg>';
        const txtAct = document.createElement('button');
        txtAct.type = 'button';
        txtAct.className = 'sum-hist-act';
        txtAct.title = '导出文字';
        txtAct.setAttribute('aria-label', '导出文字');
        txtAct.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6h14"/><path d="M5 11h14"/><path d="M5 16h9"/></svg>';
        imgAct.addEventListener('click', function (e) {
            e.stopPropagation();
            imgAct.disabled = true;
            setTimeout(function () {
                pcExportSummaryImage(sum, function (err) {
                    imgAct.disabled = false;
                    if (err) alert('导出图片失败：' + err.message);
                });
            }, 20);
        });
        imgAct.addEventListener('keydown', function (e) { e.stopPropagation(); });
        txtAct.addEventListener('keydown', function (e) { e.stopPropagation(); });
        txtAct.addEventListener('click', function (e) {
            e.stopPropagation();
            pcExportSummaryText(sum);
        });
        acts.appendChild(imgAct);
        acts.appendChild(txtAct);

        head.appendChild(title);
        head.appendChild(acts);
        head.appendChild(chev);

        const body = document.createElement('div');
        body.className = 'sum-hist-body';
        const inner = document.createElement('div');
        inner.className = 'sum-hist-inner';
        body.appendChild(inner);

        let rendered = false;
        function toggle(force) {
            const open = typeof force === 'boolean' ? force : !card.classList.contains('open');
            if (open && !rendered) {
                rendered = true;
                pcRenderSummary(sum, inner);
            }
            card.classList.toggle('open', open);
            head.setAttribute('aria-expanded', open ? 'true' : 'false');
        }
        head.addEventListener('click', function () { toggle(); });
        head.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
        });

        card.appendChild(head);
        card.appendChild(body);
        box.appendChild(card);
    });
}

// ==========================================
// 模块 5：沉浸式内嵌设置面板 (Shadow DOM)
// ==========================================
let shadowRootInstance = null; 
let panelRefreshHook = null;   // 设置面板的刷新函数（工坊安装/卸载插件后要重绘锁定状态）

// ==========================================
// 模块 5.5：插件设置租约（claims）
// ------------------------------------------------------------
// 设计原则：**永不改写用户自己的 storage 值**。
// 插件要接管某几项设置时，只往 pickcat_ws_claims 里登记一条租约，
// 读取配置时在内存里按「后装的优先」覆盖。卸载 = 撕掉租约，用户原值天然还在。
// 这样即使浏览器崩溃、扩展被重装，用户的设置也不会丢。
// ==========================================
const CLAIMS_KEY = 'pickcat_ws_claims';
const CLAIM_MAX = 5;          // 单个插件最多接管几项
const CLAIM_MAX_PER_KEY = 3;  // 同一个设置项最多被几个插件争抢
// 允许被接管的键 + 值类型（类型不对直接拒绝，防止往 storage 里塞奇怪的东西）
const CLAIM_KEY_TYPES = {
    pickcatBgUrl: 'text',
    pickcatBgBase64: 'text',
    pickcatLogo: 'text',
    pickcatLogoOn: 'bool',
    pickcatLogoSplit: 'bool',
    pickcatLogoLight: 'text',
    pickcatLogoDark: 'text',
    pickcatMaskEnabled: 'bool',
    pickcatGlassSite: 'bool',
    pickcatGlassStyle: 'enum',
    pickcatBgBlur: 'bool',
    pickcatMotion: 'bool',
    pickcatPostPopup: 'bool',
    pickcatBellPreview: 'bool',
    pickcatCursor: 'cursor',
    pickcatCustomCursor: 'text',
    pickcatHideCat: 'bool',
    pickcatKitten4: 'bool',
    pickcatShortcutSet: 'text',
    pickcatCategoryList: 'bool',
    pickcatCreationGrid: 'bool',
    pickcatWidgets: 'text',
    pickcatWidgetsV: 'text',
    pickcatMuyuCount: 'text'
};
const CURSOR_ENUM = ['default', 'style1', 'style2', 'style3', 'style6', 'custom'];
const GLASS_STYLE_ENUM = ['frosted', 'clear'];

// 官方放在社区清单里的示例条目：这几个 id 允许保留「官方」标识（写死在这里，社区无法冒充）
const TRUSTED_COMMUNITY_IDS = ['theme-neon'];

// 当前主题皮肤声称适配的配色（用于「用户切到不匹配的模式时提示一次」）
let activeThemeMode = 'any';
let activeThemeName = '';
let themeModeWarned = false;

function checkThemeModeHint() {
    if (activeThemeMode === 'any' || themeModeWarned) return;
    const cur = isDarkMode() ? 'dark' : 'light';
    if (cur === activeThemeMode) return;
    themeModeWarned = true;
    try {
        Workshop.toast((activeThemeMode === 'dark' ? '🌙' : '☀️') + '「' + activeThemeName + '」在' +
            (activeThemeMode === 'dark' ? '深色' : '浅色') + '模式下效果更好', 4200);
    } catch (e) { /* 工坊还没挂载，忽略 */ }
    setTimeout(() => { themeModeWarned = false; }, 30000);   // 30 秒内不重复打扰
}

// 校验一条 claim 的值是否符合类型；不合规返回 undefined
function claimValueOk(key, value) {
    const t = CLAIM_KEY_TYPES[key];
    if (!t) return undefined;
    if (t === 'bool') return (value === true || value === false) ? value : undefined;
    if (t === 'cursor') return (typeof value === 'string' && CURSOR_ENUM.indexOf(value) >= 0) ? value : undefined;
    if (t === 'enum') return (typeof value === 'string' && GLASS_STYLE_ENUM.indexOf(value) >= 0) ? value : undefined;
    if (t === 'text') {
        if (typeof value !== 'string' || value.length > 200000) return undefined;
        return value;
    }
    return undefined;
}

// 从 storage 里的 claims 对象取某项的生效值（后装的优先）
function claimedValue(claims, key, fallback) {
    const arr = claims && claims[key];
    if (!Array.isArray(arr) || !arr.length) return fallback;
    const v = arr[arr.length - 1];
    return (v && typeof v === 'object' && 'value' in v) ? v.value : fallback;
}

// 撕掉一条租约（删掉某个插件对某个键的接管），然后立刻重新应用配置
function releaseClaim(key, id, done) {
    chrome.storage.local.get([CLAIMS_KEY], (res) => {
        const claims = (res[CLAIMS_KEY] && typeof res[CLAIMS_KEY] === 'object') ? res[CLAIMS_KEY] : {};
        if (Array.isArray(claims[key])) {
            claims[key] = claims[key].filter((x) => !(x && x.id === id));
            if (!claims[key].length) delete claims[key];
        }
        chrome.storage.local.set({ [CLAIMS_KEY]: claims }, () => {
            loadAllConfigs();
            if (panelRefreshHook) { try { panelRefreshHook(); } catch (e) { /* ignore */ } }
            if (done) done();
        });
    });
}

/* ================= 拓展包（功能包）系统 ================= */
// 主体包只带「下载器 + 渲染器」，功能数据放 packs 目录按需取，装完存 chrome.storage。
// 包只允许数据（字体表等），不执行远程脚本：既省体积，也不踩 MV3 的远程代码限制。

const PACKS_KEY = 'pickcatPacksInstalled';
const FONT_ACTIVE_KEY = 'pickcatFontActive';
const PACK_CDNS = [
    'https://fastly.jsdelivr.net/gh/Helencpu/pickcat-plus-liquid-glass@main/packs/',
    'https://gcore.jsdelivr.net/gh/Helencpu/pickcat-plus-liquid-glass@main/packs/',
    'https://raw.githubusercontent.com/Helencpu/pickcat-plus-liquid-glass/main/packs/'
];
const PACK_ID_RE = /^[a-z0-9][a-z0-9._-]{1,48}$/i;
// 功能型扩展包（内核代码随扩展内置，只能来自这份白名单，不接受任意远程包）
const PACK_PLAYER_IDS = ['kitten-player'];
const PACK_FEATURE_IDS = [];
const PACK_FONT_ID_RE = /^[a-z0-9-]{1,32}$/i;
const PACK_FONT_STYLE_ID = 'pickcat-font-style';
const PACK_FONT_LINK_PREFIX = 'pickcat-font-css-';

let packInstalled = null;
let packIndex = null;
let packIndexAt = 0;
let packUI = null;
let packActiveFont = null;
let packQuery = '';
let packTag = 'all';

function packStore(keys) {
    return new Promise(function (r) {
        try { chrome.storage.local.get(keys, r); } catch (e) { r({}); }
    });
}

function packSave(obj) {
    return new Promise(function (r) {
        try { chrome.storage.local.set(obj, r); } catch (e) { r(); }
    });
}

function packStatus(text) {
    if (packUI && packUI.status) packUI.status.textContent = text;
}

function packEsc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// 多源拉取：jsDelivr 两个边缘节点 → raw；全挂再退回扩展内置副本，离线也能装
async function packFetchJSON(rel) {
    const path = String(rel || '').replace(/^\/+/, '');
    if (!/^[A-Za-z0-9._\/-]+$/.test(path) || path.indexOf('..') >= 0) throw new Error('包路径不合法');
    let lastErr = '网络错误';
    for (let i = 0; i < PACK_CDNS.length; i++) {
        const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const timer = ctl ? setTimeout(function () { ctl.abort(); }, 9000) : 0;
        try {
            const res = await fetch(PACK_CDNS[i] + path, ctl ? { signal: ctl.signal, cache: 'no-store' } : { cache: 'no-store' });
            if (timer) clearTimeout(timer);
            if (!res.ok) { lastErr = 'HTTP ' + res.status; continue; }
            return JSON.parse(await res.text());
        } catch (e) {
            if (timer) clearTimeout(timer);
            lastErr = (e && e.message) || String(e);
        }
    }
    try {
        const local = chrome.runtime.getURL('packs/' + path);
        const res2 = await fetch(local, { cache: 'no-store' });
        if (res2.ok) return await res2.json();
    } catch (e) { /* ignore */ }
    throw new Error(lastErr);
}

// 只读扩展内置副本（功能型扩展包一定在本地，不用等远程）
async function packFetchLocal(rel) {
    const path = String(rel || '').replace(/^\/+/, '');
    if (!/^[A-Za-z0-9._\/-]+$/.test(path) || path.indexOf('..') >= 0) throw new Error('包路径不合法');
    const res = await fetch(chrome.runtime.getURL('packs/' + path), { cache: 'no-store' });
    if (!res.ok) throw new Error('内置包缺失：' + path);
    return await res.json();
}

// 远程内容一律当不可信：字段白名单 + 长度上限 + 字体家族字符校验
function packSanitizePack(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id == null ? '' : raw.id).trim();
    if (!PACK_ID_RE.test(id)) return null;
    if (raw.type === 'player') {
        if (PACK_PLAYER_IDS.indexOf(id) < 0) return null;
        return {
            id: id,
            type: 'player',
            name: String(raw.name == null ? id : raw.name).slice(0, 24),
            version: String(raw.version == null ? '1.0.0' : raw.version).slice(0, 16),
            author: String(raw.author == null ? 'Helencpu' : raw.author).slice(0, 24),
            desc: '',
            entry: 'player.html',
            engine: 'k4',
            builtin: true
        };
    }
    if (raw.type === 'feature') {
        if (PACK_FEATURE_IDS.indexOf(id) < 0) return null;
        return {
            id: id,
            type: 'feature',
            name: String(raw.name == null ? id : raw.name).slice(0, 24),
            version: String(raw.version == null ? '1.0.0' : raw.version).slice(0, 16),
            author: String(raw.author == null ? 'Helencpu' : raw.author).slice(0, 24),
            desc: '',
            entry: String(raw.entry == null ? '' : raw.entry).slice(0, 40),
            builtin: true
        };
    }
    if (raw.type !== 'font') return null;
    const pack = {
        id: id,
        type: 'font',
        name: String(raw.name == null ? id : raw.name).slice(0, 24),
        version: String(raw.version == null ? '1.0.0' : raw.version).slice(0, 16),
        author: String(raw.author == null ? '' : raw.author).slice(0, 24),
        desc: String(raw.desc == null ? '' : raw.desc).slice(0, 160),
        fonts: [],
        webcss: []
    };
    if (Array.isArray(raw.fonts)) {
        raw.fonts.slice(0, 24).forEach(function (f) {
            if (!f || typeof f !== 'object') return;
            const fid = String(f.id == null ? '' : f.id).trim();
            const stack = String(f.stack == null ? '' : f.stack).trim();
            if (!PACK_FONT_ID_RE.test(fid)) return;
            if (!stack || stack.length > 180) return;
            if (/[;{}<>\\]/.test(stack)) return;
            pack.fonts.push({
                id: fid,
                name: String(f.name == null ? fid : f.name).slice(0, 16),
                stack: stack,
                sample: String(f.sample == null ? '' : f.sample).slice(0, 30)
            });
        });
    }
    const cssList = Array.isArray(raw.webcss) ? raw.webcss : (typeof raw.webcss === 'string' ? [raw.webcss] : []);
    cssList.slice(0, 4).forEach(function (u) {
        if (typeof u !== 'string') return;
        if (!/^https:\/\/[^\s"'<>]+$/.test(u)) return;
        pack.webcss.push(u.slice(0, 300));
    });
    if (!pack.fonts.length) return null;
    return pack;
}

function packAllFontOptions() {
    const out = [];
    Object.keys(packInstalled || {}).sort().forEach(function (pid) {
        const p = packInstalled[pid];
        if (!p || !Array.isArray(p.fonts)) return;
        p.fonts.forEach(function (f) {
            out.push({
                key: pid + '::' + f.id,
                name: f.name,
                stack: f.stack,
                packId: pid,
                packName: p.name,
                webcss: Array.isArray(p.webcss) ? p.webcss : []
            });
        });
    });
    return out;
}

function packClearFont() {
    const st = document.getElementById(PACK_FONT_STYLE_ID);
    if (st) st.remove();
    const links = document.querySelectorAll('link[id^="' + PACK_FONT_LINK_PREFIX + '"]');
    for (let i = 0; i < links.length; i++) links[i].remove();
    if (packUI && packUI.shadow) {
        const s = packUI.shadow.getElementById('pickcat-panel-font');
        if (s) s.remove();
    }
}

function packApplyFont(font) {
    packClearFont();
    if (!font || !font.stack) return;
    const head = document.head || document.documentElement;
    (font.webcss || []).forEach(function (href, i) {
        const link = document.createElement('link');
        link.id = PACK_FONT_LINK_PREFIX + i;
        link.rel = 'stylesheet';
        link.href = href;
        link.crossOrigin = 'anonymous';
        head.appendChild(link);
    });
    const st = document.createElement('style');
    st.id = PACK_FONT_STYLE_ID;
    // 只顶字体，不动代码块和 SVG 图标
    st.textContent = 'html,body{font-family:' + font.stack + ' !important;}' +
        'body *:not(svg):not(svg *):not(code):not(pre):not(kbd):not(samp){font-family:inherit !important;}';
    head.appendChild(st);
    if (packUI && packUI.shadow) {
        const s = document.createElement('style');
        s.id = 'pickcat-panel-font';
        s.textContent = ':host{font-family:' + font.stack + ' !important;}';
        packUI.shadow.appendChild(s);
    }
}

async function packLoadInstalled() {
    const res = await packStore([PACKS_KEY]);
    const raw = (res && res[PACKS_KEY]) || {};
    const clean = {};
    Object.keys(raw).forEach(function (k) {
        const p = packSanitizePack(raw[k]);
        if (!p) return;
        p.installedAt = raw[k].installedAt || 0;
        clean[p.id] = p;
    });
    packInstalled = clean;
    return clean;
}

async function packSetFont(key) {
    if (!key) {
        packActiveFont = null;
        packApplyFont(null);
        await packSave({ [FONT_ACTIVE_KEY]: null });
        return;
    }
    const hit = packAllFontOptions().filter(function (f) { return f.key === key; })[0];
    if (!hit) return;
    packActiveFont = hit;
    packApplyFont(hit);
    await packSave({ [FONT_ACTIVE_KEY]: hit });
}

function packSyncFontSelect() {
    if (!packUI || !packUI.select) return;
    const opts = packAllFontOptions();
    const cur = (packActiveFont && packActiveFont.key) || '';
    let html = '<option value="">默认字体（站点原样）</option>';
    opts.forEach(function (f) {
        html += '<option value="' + packEsc(f.key) + '">' + packEsc(f.name) + ' · ' + packEsc(f.packName) + '</option>';
    });
    packUI.select.innerHTML = html;
    packUI.select.value = opts.some(function (f) { return f.key === cur; }) ? cur : '';
    if (packUI.hint) {
        packUI.hint.textContent = opts.length
            ? '已装 ' + Object.keys(packInstalled || {}).length + ' 个拓展包 · 共 ' + opts.length + ' 种字体'
            : '去「扩展包」安装字体包后即可在这里切换';
    }
}

function packMatches(it) {
    if (!it || !it.id) return false;
    if (packTag === 'installed') {
        if (!(packInstalled && packInstalled[it.id])) return false;
    } else if (packTag && packTag !== 'all') {
        if ((it.tags || []).indexOf(packTag) < 0) return false;
    }
    if (!packQuery) return true;
    const hay = ((it.name || '') + ' ' + (it.desc || '') + ' ' + (it.tags || []).join(' ') + ' ' + (it.author || '')).toLowerCase();
    return hay.indexOf(packQuery) >= 0;
}

function packChipsRender() {
    if (!packUI || !packUI.chips) return;
    const tags = [];
    ((packIndex && packIndex.packs) || []).forEach(function (p) {
        (p.tags || []).forEach(function (t) {
            if (t && tags.indexOf(t) < 0) tags.push(t);
        });
    });
    let html = '<div class="ws-chip' + (packTag === 'all' ? ' active' : '') + '" data-tag="all">全部</div>';
    tags.slice(0, 8).forEach(function (t) {
        html += '<div class="ws-chip' + (packTag === t ? ' active' : '') + '" data-tag="' + packEsc(t) + '">' + packEsc(t) + '</div>';
    });
    html += '<div class="ws-chip' + (packTag === 'installed' ? ' active' : '') + '" data-tag="installed">已安装</div>';
    packUI.chips.innerHTML = html;
}

// 卡片沿用创意工坊那套 .ws-card 结构，视觉和交互直接对齐
function packCard(it) {
    const has = !!(packInstalled && packInstalled[it.id]);
    const tags = (it.tags || []).slice(0, 4).map(function (t) {
        return '<span class="pack-tag">' + packEsc(t) + '</span>';
    }).join('');
    return '<div class="ws-card" data-pack="' + packEsc(it.id) + '">' +
        '<div class="ws-card-head">' +
            '<span class="ws-emoji">' + packEsc(it.emoji || '📦') + '</span>' +
            '<span class="ws-name">' + packEsc(it.name || it.id) + '</span>' +
            (has ? '<span class="ws-badge">已安装</span>' : '<span class="ws-badge pack-ver">v' + packEsc(it.version || '1.0.0') + '</span>') +
        '</div>' +
        '<div class="ws-author">by ' + packEsc(it.author || '匿名') + (it.size ? ' · ' + packEsc(it.size) : '') + '</div>' +
        '<div class="pack-desc">' + packEsc(it.desc || '') + '</div>' +
        '<div class="ws-tags">' + tags + '</div>' +
        '<div class="ws-actions">' +
            (has
                ? '<button class="ws-btn" data-act="uninstall" data-pack="' + packEsc(it.id) + '">卸载</button>'
                : '<button class="ws-btn primary" data-act="install" data-pack="' + packEsc(it.id) + '">安装</button>') +
        '</div>' +
    '</div>';
}

function packRender() {
    if (!packUI) return;
    packChipsRender();
    const list = ((packIndex && Array.isArray(packIndex.packs)) ? packIndex.packs : []).filter(packMatches);
    if (!list.length) {
        packUI.storeList.innerHTML = packTag === 'installed'
            ? '<div class="ws-empty">还没有装拓展包<br>回到「全部」挑一个装上</div>'
            : '<div class="ws-empty">没有找到匹配的拓展包<br>换个关键词，或点「🌐 同步」重新拉取清单</div>';
    } else {
        packUI.storeList.innerHTML = list.map(packCard).join('');
    }
    packSyncFontSelect();
}

async function packInstall(meta) {
    if (!meta || !meta.id) throw new Error('缺少包信息');
    packStatus('正在下载 ' + (meta.name || meta.id) + ' …');
    const packFile = meta.file || (meta.id + '.json');
    const raw = (PACK_PLAYER_IDS.indexOf(meta.id) >= 0)
        ? await packFetchLocal(packFile)
        : await packFetchJSON(packFile);
    const pack = packSanitizePack(raw);
    if (!pack) throw new Error('包格式不正确');
    pack.desc = String(meta.desc || '').slice(0, 160);
    pack.installedAt = Date.now();
    packInstalled[pack.id] = pack;
    await packSave({ [PACKS_KEY]: packInstalled });

    // 内核不随扩展打包，安装时按需下载一次并缓存
    if (pack.type === 'player') {
        packStatus('正在下载 ' + pack.name + ' 内核（约 4.8 MB，只需一次）…');
        // 刚重载扩展时后台可能还没跑起来，会回 "No SW"，重试几次再报错
        const resp = await new Promise(function (r) {
            let tries = 0;
            function once() {
                tries++;
                try {
                    chrome.runtime.sendMessage({ type: 'k4p-kernel' }, function (res) {
                        const err = chrome.runtime.lastError;
                        const msg = String((err && err.message) || (res && res.error) || '');
                        if ((err || !res || !res.ok) && tries < 4 && /No SW|Receiving end|message port/i.test(msg)) {
                            setTimeout(once, 700);
                            return;
                        }
                        r({ err: err, res: res, msg: msg });
                    });
                } catch (e) { r({ err: e, res: null, msg: String((e && e.message) || e) }); }
            }
            once();
        });
        if (resp.err || !resp.res || !resp.res.ok) {
            packStatus('内核下载失败：' + (resp.msg || '未知错误') + '，可先卸载再重装重试');
        } else {
            packStatus('已安装 ' + pack.name + '，内核已就绪（' + (resp.res.cached ? '本地缓存' : '刚下载完成') + '）');
        }
        packRender();
        return;
    }
    if (pack.type === 'feature') {
        await packSave({ pickcatAiImage: true });
        packStatus('已安装 ' + pack.name + '，打开任意帖子详情即可看到配图分析');
        packRender();
        return;
    }


    packStatus('已安装 ' + pack.name + '，字体现在可以选了');
    packRender();
}

async function packUninstall(id) {
    const p = packInstalled[id];
    if (!p) return;
    delete packInstalled[id];
    await packSave({ [PACKS_KEY]: packInstalled });
    if (packActiveFont && packActiveFont.packId === id) await packSetFont('');
    if (p.type === 'feature') {
        try { await packSave({ pickcatAiImage: false }); } catch (e) { /* ignore */ }
    }
    packStatus('已卸载 ' + p.name);
    packRender();
}

function packStatusSummary() {
    const total = ((packIndex && packIndex.packs) || []).length;
    const inst = Object.keys(packInstalled || {}).length;
    packStatus('共 ' + total + ' 个拓展包 · 已装 ' + inst + (packIndex && packIndex.updated ? ' · 更新于 ' + packIndex.updated : ''));
}

async function packLoadIndex() {
    packStatus('正在连接拓展包源…');
    // 内置清单永远要参与合并，否则随扩展发布的功能包（如 Kitten4 播放器）永远看不到
    let local = null;
    try { local = await packFetchLocal('index.json'); } catch (e) { local = null; }
    let remote = null;
    try { remote = await packFetchJSON('index.json'); } catch (e) { remote = null; }

    const seen = {};
    const merged = [];
    ((remote && remote.packs) || []).forEach(function (p) {
        if (!p || !p.id || seen[p.id]) return;
        seen[p.id] = 1;
        merged.push(p);
    });
    ((local && local.packs) || []).forEach(function (p) {
        if (!p || !p.id || seen[p.id]) return;
        seen[p.id] = 1;
        merged.push(p);
    });

    if (merged.length) {
        packIndex = {
            schema: (remote && remote.schema) || (local && local.schema) || 1,
            updated: (remote && remote.updated) || (local && local.updated) || '',
            packs: merged
        };
        packIndexAt = Date.now();
        packStatusSummary();
    } else {
        packStatus('连接失败，可稍后点「🌐 同步」重试');
    }
    packRender();
}

function packMount(shadow) {
    const storeList = shadow.getElementById('packStoreList');
    if (!storeList) return;
    packUI = {
        shadow: shadow,
        storeList: storeList,
        chips: shadow.getElementById('packChips'),
        search: shadow.getElementById('packSearch'),
        status: shadow.getElementById('packStatus'),
        select: shadow.getElementById('fontSelect'),
        hint: shadow.getElementById('fontHint')
    };

    packLoadInstalled().then(function () {
        return packStore([FONT_ACTIVE_KEY]);
    }).then(function (res) {
        const a = res && res[FONT_ACTIVE_KEY];
        if (a && a.stack) {
            packActiveFont = a;
            packApplyFont(a);   // 面板刚建好，补上 shadow 内的字体
        } else {
            packActiveFont = null;
        }
        packRender();
        if (packIndex && Date.now() - packIndexAt < 10 * 60 * 1000) {
            packStatusSummary();
        } else {
            packLoadIndex();
        }
    }).catch(function () {
        packRender();
        packLoadIndex();
    });

    shadow.getElementById('packRefreshBtn').addEventListener('click', function () { packLoadIndex(); });

    const fileInput = shadow.getElementById('packFileInput');
    shadow.getElementById('packImportBtn').addEventListener('click', function () { fileInput.click(); });
    fileInput.addEventListener('change', function (e) {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = function (ev) {
            try {
                const pack = packSanitizePack(JSON.parse(String((ev.target && ev.target.result) || '{}')));
                if (!pack) throw new Error('不是有效的拓展包文件');
                pack.installedAt = Date.now();
                packInstalled[pack.id] = pack;
                packSave({ [PACKS_KEY]: packInstalled }).then(function () {
                    packStatus('已从本地安装 ' + pack.name);
                    packRender();
                });
            } catch (err) {
                packStatus('导入失败：' + ((err && err.message) || '文件格式不对'));
            }
        };
        reader.readAsText(file);
        fileInput.value = '';
    });

    storeList.addEventListener('click', function (e) {
        const btn = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
        if (!btn) return;
        const act = btn.getAttribute('data-act');
        const id = btn.getAttribute('data-pack');
        if (act === 'uninstall') { packUninstall(id); return; }
        if (act !== 'install') return;
        const meta = ((packIndex && packIndex.packs) || []).filter(function (x) { return x && x.id === id; })[0];
        if (!meta) return;
        btn.disabled = true;
        btn.textContent = '下载中…';
        packInstall(meta).catch(function (err) {
            packStatus('安装失败：' + ((err && err.message) || '未知错误'));
            btn.disabled = false;
            btn.textContent = '安装';
        });
    });

    // 搜索 + 标签筛选
    if (packUI.search) {
        packUI.search.addEventListener('input', function () {
            packQuery = String(packUI.search.value || '').trim().toLowerCase();
            packRender();
        });
    }
    if (packUI.chips) {
        packUI.chips.addEventListener('click', function (e) {
            const chip = e.target && e.target.closest ? e.target.closest('.ws-chip') : null;
            if (!chip) return;
            packTag = chip.getAttribute('data-tag') || 'all';
            packRender();
        });
    }

    if (packUI.select) {
        packUI.select.addEventListener('change', function () { packSetFont(packUI.select.value); });
    }
}

// 页面一加载就把上次选的字体套回去
(function packBoot() {
    const go = function () {
        packLoadInstalled().then(function () {
            return packStore([FONT_ACTIVE_KEY]);
        }).then(function (res) {
            const a = res && res[FONT_ACTIVE_KEY];
            if (a && a.stack) { packActiveFont = a; packApplyFont(a); }
        }).catch(function () { /* ignore */ });
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', go, { once: true });
    } else {
        go();
    }
})();

function createSettingsPanel() {
    if (document.getElementById('pickcat-settings-host')) return;

    const host = document.createElement('div');
    host.id = 'pickcat-settings-host';
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadowRootInstance = shadow;

    shadow.innerHTML = `
        <style>
                        :host {
                all: initial;
                --primary: #4F46E5;
                /* ---- 液态玻璃令牌（亮色） ---- */
                --glass-frost: rgba(255,255,255,0.46);
                --glass-card: rgba(255,255,255,0.32);
                --glass-sheen: rgba(255,255,255,0.85);
                --glass-border: rgba(255,255,255,0.55);
                --text-main: #1e293b;
                --text-muted: #64748b;
                --border: rgba(255,255,255,0.5);
                --switch-bg: rgba(120,128,150,0.40);
                --input-bg: rgba(255,255,255,0.66);
                --input-border: rgba(30,41,59,0.20);
                --panel-width: 520px;
                --scroll-thumb: rgba(20,26,46,0.20);
                --scroll-thumb-hover: rgba(20,26,46,0.36);
                /* ---- 苹果式动效曲线 ---- */
                --ease-apple: cubic-bezier(0.32, 0.72, 0, 1);
                --ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
                font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Segoe UI", sans-serif;
                -webkit-font-smoothing: antialiased;
                text-rendering: optimizeLegibility;
            }
            :host(.pickcat-dark) {
                --glass-frost: rgba(24,28,42,0.52);
                --glass-card: rgba(255,255,255,0.10);
                --glass-sheen: rgba(255,255,255,0.24);
                --glass-border: rgba(255,255,255,0.18);
                --text-main: #f8fafd;
                --text-muted: #bcc5d8;
                --border: rgba(255,255,255,0.14);
                --switch-bg: rgba(120,128,150,0.42);
                --input-bg: rgba(16,20,32,0.72);
                --input-border: rgba(255,255,255,0.26);
                --scroll-thumb: rgba(255,255,255,0.16);
                --scroll-thumb-hover: rgba(255,255,255,0.32);
            }

            * { box-sizing: border-box; }

            @media (max-width: 560px) {
                :host { --panel-width: 96vw; }
            }

            /* ★ 可拖动悬浮球：整块就是抓手，位置由 JS 写 left/top */
            #hover-zone {
                position: fixed; top: 50%; right: 8px; left: auto;
                width: 56px; height: 56px;
                transform: translateY(-50%);
                z-index: 2147483001;
                display: flex; align-items: center; justify-content: center;
                touch-action: none; user-select: none; -webkit-user-select: none;
            }

            /* ---- 液态玻璃悬浮球：带顶部镜面高光的玻璃球体 ---- */
            #floating-ball {
                width: 56px; height: 56px; border-radius: 50%;
                background:
                    radial-gradient(circle at 30% 24%, rgba(255,255,255,0.98), rgba(255,255,255,0.30) 42%, rgba(255,255,255,0) 62%),
                    linear-gradient(165deg, rgba(255,255,255,0.72), rgba(255,255,255,0.26) 55%, rgba(255,255,255,0.42));
                backdrop-filter: blur(20px) saturate(175%);
                -webkit-backdrop-filter: blur(20px) saturate(175%);
                box-shadow:
                    inset 0 1px 1px rgba(255,255,255,0.95),
                    inset 0 -3px 8px rgba(255,255,255,0.35),
                    0 6px 16px rgba(15,20,40,0.14),
                    0 20px 44px rgba(15,20,40,0.20);
                border: 1px solid var(--glass-border);
                display: flex; align-items: center; justify-content: center;
                cursor: grab;
                transition: transform 0.35s var(--ease-spring), opacity 0.3s var(--ease-apple), box-shadow 0.35s var(--ease-apple);
                opacity: 0.62;
                will-change: transform;
            }
            #floating-ball svg { width: 30px; height: 30px; fill: var(--text-main); transition: transform 0.5s var(--ease-spring); pointer-events: none; }

            /* 悬停：玻璃球浮起放大，图标轻轻弹转 */
            #hover-zone:hover #floating-ball { opacity: 1; transform: scale(1.12); box-shadow: inset 0 1px 1px rgba(255,255,255,0.98), 0 10px 26px rgba(15,20,40,0.18), 0 26px 54px rgba(15,20,40,0.24); }
            #hover-zone:hover #floating-ball svg { transform: rotate(15deg) scale(1.12); }
            /* 拖动中：关掉过渡才能跟手 */
            #hover-zone.dragging { cursor: grabbing; }
            #hover-zone.dragging #floating-ball {
                transition: none; opacity: 1; transform: scale(1.04);
                box-shadow: inset 0 1px 1px rgba(255,255,255,0.95), 0 12px 32px rgba(15,20,40,0.30); cursor: grabbing;
            }

            /* ---- 液态玻璃设置面板：重模糊 + 高饱和 + 顶部镜面高光 ---- */
            #settings-panel {
                --accent: #4F46E5;
                --accent-hi: #6366f1;
                --accent-ring: rgba(79,70,229,0.22);
                --accent-ring-soft: rgba(79,70,229,0.13);
                --accent-shadow: rgba(79,70,229,0.36);
                --accent-shadow-hover: rgba(79,70,229,0.42);
                --switch-on-1: #5b9dff;
                --switch-on-2: #3d7bff;
                position: fixed; top: 0; right: calc(var(--panel-width) * -1);
                width: var(--panel-width); height: 100vh;
                background:
                    linear-gradient(180deg, rgba(255,255,255,0.62) 0%, rgba(255,255,255,0.40) 42%, rgba(255,255,255,0.30) 100%);
                backdrop-filter: blur(46px) saturate(185%);
                -webkit-backdrop-filter: blur(46px) saturate(185%);
                box-shadow:
                    inset 0 1px 0 var(--glass-sheen),
                    inset 0 0 0 1px rgba(255,255,255,0.14),
                    -8px 0 30px rgba(15,20,40,0.12),
                    0 30px 70px rgba(15,20,40,0.20);
                border: none; border-left: 1px solid var(--glass-border);
                border-radius: 30px 0 0 30px;
                z-index: 2147483002; display: flex; flex-direction: column;
                transition: right 0.55s var(--ease-apple), left 0.55s var(--ease-apple), transform 0.55s var(--ease-apple), opacity 0.45s var(--ease-apple);
                transform: translateX(18px); opacity: 0;
                overflow: hidden;
                will-change: transform;
            }
            #settings-panel.open { right: 0; transform: translateX(0); opacity: 1; }

            /* 球被拖到屏幕左半边时，面板改成从左滑出 */
            #settings-panel.panel-left {
                right: auto; left: calc(var(--panel-width) * -1);
                border-left: none; border-right: 1px solid var(--glass-border);
                border-radius: 0 30px 30px 0;
                box-shadow:
                    inset 0 1px 0 var(--glass-sheen),
                    inset 0 0 0 1px rgba(255,255,255,0.14),
                    8px 0 30px rgba(15,20,40,0.12),
                    0 30px 70px rgba(15,20,40,0.20);
                transform: translateX(-18px);
            }
            #settings-panel.panel-left.open { left: 0; right: auto; transform: translateX(0); }

            /* 液态玻璃的顶部镜面反光层 */
            #settings-panel::before {
                content: ""; position: absolute; inset: 0;
                border-radius: inherit; pointer-events: none;
                background:
                    linear-gradient(180deg, rgba(255,255,255,0.22) 0%, rgba(255,255,255,0) 26%),
                    radial-gradient(140% 42% at 100% 0%, rgba(255,255,255,0.28), rgba(255,255,255,0) 60%);
                opacity: 0.9;
            }

            .panel-header {
                display: flex; justify-content: space-between; align-items: center;
                padding: 26px 28px 18px; flex-shrink: 0;
            }
            .panel-header h2 { margin: 0; font-size: 21px; font-weight: 700; letter-spacing: -0.01em; color: var(--text-main); }
            .close-btn {
                background: rgba(255,255,255,0.35); border: 1px solid var(--glass-border); cursor: pointer; padding: 6px;
                border-radius: 50%; display: flex;
                backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
                box-shadow: inset 0 1px 0 rgba(255,255,255,0.6);
                transition: transform 0.3s var(--ease-spring), background 0.25s var(--ease-apple);
            }
            .close-btn:hover { background: rgba(255,255,255,0.5); transform: scale(1.08); }
            .close-btn:active { transform: scale(0.92); }
            .close-btn svg { width: 22px; height: 22px; fill: var(--text-main); }

            .panel-body { display: flex; flex: 1; overflow: hidden; position: relative; }

            .nav-sidebar {
                position: absolute; left: 0; top: 0; bottom: 0; z-index: 6;
                width: 74px; display: flex;
                flex-direction: column; align-items: flex-start; padding: 12px 10px; gap: 8px; flex-shrink: 0;
                overflow: hidden; white-space: nowrap;
                background: transparent;
                border-right: 1px solid transparent;
                transition: width 0.45s var(--ease-apple), background 0.3s var(--ease-apple), box-shadow 0.3s var(--ease-apple), border-color 0.3s var(--ease-apple);
            }
            .nav-sidebar:hover {
                width: 188px;
                background: var(--glass-card);
                -webkit-backdrop-filter: blur(30px) saturate(180%);
                backdrop-filter: blur(30px) saturate(180%);
                border-right: 1px solid var(--glass-border);
                box-shadow: 10px 0 30px rgba(15, 23, 42, 0.12);
            }

            .nav-item {
                display: flex; align-items: center; height: 46px; width: 46px;
                border-radius: 14px; cursor: pointer; transition: all 0.35s var(--ease-apple);
                color: var(--text-main); overflow: hidden;
            }
            .nav-sidebar:hover .nav-item { width: 100%; }
            .nav-item svg { width: 22px; height: 22px; fill: currentColor; flex-shrink: 0; margin-left: 12px; }
            .nav-item .nav-text { margin-left: 12px; font-size: 14px; font-weight: 600; opacity: 0; transition: opacity 0.25s var(--ease-apple); }
            .nav-sidebar:hover .nav-text { opacity: 1; }
            .nav-item:hover { background: rgba(255,255,255,0.35); box-shadow: inset 0 1px 0 rgba(255,255,255,0.5); }
            .nav-item:active { transform: scale(0.94); }
            .nav-item.active {
                background: linear-gradient(180deg, var(--accent-hi), var(--accent));
                color: #fff;
                box-shadow: inset 0 1px 0 rgba(255,255,255,0.4), 0 6px 18px var(--accent-shadow);
            }
            :host(.pickcat-dark) .nav-item:hover { background: rgba(255,255,255,0.12); }

            /* ---- 简约 + 蓝白强调色：回到原来的蓝色体系（仍是平铺材质） ---- */
            #settings-panel.minimal.accent-blue {
                --accent: #4F46E5;
                --accent-hi: #6366f1;
                --accent-ring: rgba(79,70,229,0.16);
                --accent-ring-soft: rgba(79,70,229,0.12);
                --accent-shadow: rgba(79,70,229,0.26);
                --accent-shadow-hover: rgba(79,70,229,0.30);
                --switch-on-1: #5b9dff;
                --switch-on-2: #3d7bff;
                --primary: var(--accent);
            }

            /* ---- 简约主题：选中项的红色滑动竖条 ---- */
            .nav-indicator {
                position: absolute; left: 3px; top: 12px; width: 3px; height: 24px;
                border-radius: 3px; background: var(--accent);
                opacity: 0; transform: scaleY(0.35); transform-origin: center;
                transition: top 0.38s var(--ease-apple), height 0.38s var(--ease-apple),
                            opacity 0.25s var(--ease-apple), transform 0.38s var(--ease-apple);
                pointer-events: none; z-index: 7;
            }
            #settings-panel.minimal .nav-indicator { opacity: 1; transform: scaleY(1); }

            /* ---- 简约主题：红白配色 ---- */
            #settings-panel.minimal {
                --accent: #d81e2c;
                --accent-hi: #f0374c;
                --accent-ring: rgba(224,36,58,0.16);
                --accent-ring-soft: rgba(224,36,58,0.12);
                --accent-shadow: rgba(216,30,44,0.26);
                --accent-shadow-hover: rgba(216,30,44,0.30);
                --switch-on-1: #f0374c;
                --switch-on-2: #d81e2c;
                --primary: var(--accent);
                background: #ffffff;
                backdrop-filter: none; -webkit-backdrop-filter: none;
                border-left: 1px solid #f3e4e6;
                box-shadow: -8px 0 34px rgba(24,24,28,0.08), 0 24px 60px rgba(24,24,28,0.06);
            }
            #settings-panel.minimal::before { display: none; }
            .minimal .panel-header h2 { color: #17181c; }
            .minimal .close-btn {
                background: #fff; border: 1px solid #f1e3e5; backdrop-filter: none; -webkit-backdrop-filter: none;
                box-shadow: none;
            }
            .minimal .close-btn svg { fill: #3a3d45; }
            .minimal .close-btn:hover { background: var(--accent-ring-soft); }
            .minimal .nav-sidebar:hover {
                background: #fff; border-right: 1px solid #f4e8e9;
                backdrop-filter: none; -webkit-backdrop-filter: none;
                box-shadow: 8px 0 26px rgba(24,24,28,0.05);
            }
            .minimal .nav-item { color: #44474f; }
            .minimal .nav-item:hover { background: var(--accent-ring-soft); box-shadow: none; }
            .minimal .nav-item.active {
                background: transparent; color: var(--accent); box-shadow: none;
            }
            .minimal .nav-item.active .nav-text { font-weight: 700; }
            .minimal .section-title { color: #17181c; }
            .minimal .row-card {
                background: #fff; border: 1px solid #f1e3e5;
                backdrop-filter: none; -webkit-backdrop-filter: none;
                box-shadow: 0 2px 10px rgba(24,24,28,0.035);
            }
            .minimal .row-card:hover { box-shadow: 0 10px 24px var(--accent-ring-soft); }
            .minimal .row-title { color: #17181c; }
            .minimal .row-desc { color: #8b8f99; }
            .minimal .input-group input, .minimal input[type="text"], .minimal input[type="number"],
            .minimal select, .minimal textarea {
                background: #fff !important; border: 1px solid #efdfe1 !important;
                box-shadow: none !important; backdrop-filter: none; -webkit-backdrop-filter: none; color: #23252b;
            }
            .minimal .input-group input:focus, .minimal input[type="text"]:focus, .minimal input[type="number"]:focus,
            .minimal select:focus, .minimal textarea:focus {
                border-color: var(--accent) !important; box-shadow: 0 0 0 3px var(--accent-ring) !important;
            }
            .minimal .input-group button {
                background: linear-gradient(180deg, var(--accent-hi), var(--accent));
                box-shadow: 0 6px 18px var(--accent-shadow);
            }
            .minimal .input-group button:hover { box-shadow: 0 10px 24px var(--accent-shadow-hover); }
            .minimal .btn-secondary {
                background: var(--accent-ring-soft); color: var(--accent); border-color: var(--accent-ring);
                backdrop-filter: none; -webkit-backdrop-filter: none;
            }
            .minimal .btn-danger {
                background: var(--accent-ring-soft); color: var(--accent); border-color: var(--accent-ring);
                backdrop-filter: none; -webkit-backdrop-filter: none;
            }
            .minimal .cursor-item { background: #fff; border: 1px solid #f0e3e4; color: #3a3d45; }
            .minimal .cursor-item.active { background: var(--accent); border-color: var(--accent); color: #fff; }

            /* ---- 简约主题：全面去掉磨砂材质，改为普通平铺材质 ---- */
            #settings-panel.minimal *,
            #settings-panel.minimal *::before,
            #settings-panel.minimal *::after {
                backdrop-filter: none !important;
                -webkit-backdrop-filter: none !important;
            }
            .minimal .close-btn,
            .minimal .sc-item,
            .minimal .cursor-item,
            .minimal .ws-btn,
            .minimal .ws-chip,
            .minimal .min-btn,
            .minimal .open-btn,
            .minimal .ws-search,
            .minimal .ws-settings input,
            .minimal .ws-settings select,
            .minimal button {
                background: #ffffff;
                background-image: none;
                border: 1px solid #f0e2e4;
                color: #3a3d45;
                box-shadow: none;
            }
            .minimal .close-btn:hover,
            .minimal .sc-item:hover,
            .minimal .cursor-item:hover,
            .minimal .ws-btn:hover,
            .minimal .ws-chip:hover,
            .minimal .min-btn:hover,
            .minimal .open-btn:hover,
            .minimal button:hover {
                background: var(--accent-ring-soft);
                box-shadow: none;
            }
            .minimal .input-group button,
            .minimal .input-group button:hover {
                background: linear-gradient(180deg, var(--accent-hi), var(--accent));
                background-image: linear-gradient(180deg, var(--accent-hi), var(--accent));
                border: none;
                color: #fff;
            }
            .minimal .input-group button:hover { box-shadow: 0 10px 24px var(--accent-shadow-hover); }
            .minimal .cursor-item.active,
            .minimal .cursor-item.active:hover {
                background: var(--accent); border-color: var(--accent); color: #fff;
            }
            .minimal .ws-chip.active { background: var(--accent); border-color: var(--accent); color: #fff; }

            /* ---- 插件设置：主题选择卡 ---- */
            .theme-picker { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 8px; }
            .theme-opt {
                cursor: pointer; border-radius: 16px; padding: 12px;
                border: 1px solid var(--glass-border);
                background: linear-gradient(180deg, rgba(255,255,255,0.46), rgba(255,255,255,0.20));
                backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
                transition: border-color 0.25s var(--ease-apple), box-shadow 0.25s var(--ease-apple), transform 0.25s var(--ease-apple);
            }
            .theme-opt:hover { transform: translateY(-2px); }
            .theme-opt.active { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-ring); }
            .theme-opt .t-name { font-size: 13px; font-weight: 700; color: var(--text-main); margin-bottom: 8px; }
            .theme-opt .t-prev { height: 52px; border-radius: 10px; margin-bottom: 8px; }
            .theme-opt .t-prev.glass {
                background: linear-gradient(150deg, rgba(255,255,255,0.9), rgba(255,255,255,0.42) 60%, rgba(120,140,180,0.18));
                border: 1px solid rgba(255,255,255,0.85);
                box-shadow: inset 0 1px 0 rgba(255,255,255,0.9), 0 6px 14px rgba(20,30,50,0.10);
            }
            .theme-opt .t-prev.minimal { background: #fff; border: 1px solid #efdfe1; position: relative; }
            .theme-opt .t-prev.minimal::before {
                content: ""; position: absolute; left: 10px; top: 16px; width: 3px; height: 20px;
                border-radius: 3px; background: var(--accent);
            }
            .theme-opt .t-desc { font-size: 11.5px; color: var(--text-muted); line-height: 1.4; }
            .minimal .theme-opt {
                background: #fff; border: 1px solid #f1e3e5;
                backdrop-filter: none; -webkit-backdrop-filter: none;
            }

            /* ---- 简约强调色选择 ---- */
            .accent-picker { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 8px; }
            .theme-opt .t-prev.swatch { height: 26px; border-radius: 8px; }
            .theme-opt .t-prev.swatch-red { background: linear-gradient(135deg, #f0374c, #d81e2c); }
            .theme-opt .t-prev.swatch-blue { background: linear-gradient(135deg, #6366f1, #4F46E5); }
            .theme-opt .t-prev.swatch-gray {
                background: linear-gradient(135deg, rgba(255,255,255,0.9), rgba(180,190,210,0.5));
                border: 1px solid rgba(255,255,255,0.9);
            }

            /* ---- 快捷键 ---- */
            .hk-list { display: flex; flex-direction: column; gap: 8px; }
            .hk-item {
                display: flex; flex-direction: column; gap: 8px; padding: 10px;
                border-radius: 12px; background: rgba(255,255,255,0.34);
                border: 1px solid var(--glass-border); color: var(--text-main);
                box-shadow: inset 0 1px 0 rgba(255,255,255,0.5);
            }
            .hk-line { display: flex; align-items: center; gap: 8px; min-width: 0; }
            .hk-line > .hk-text { flex: 1 1 auto; min-width: 0; }
            .hk-fn.hk-fn-inline {
                width: auto; flex: 0 0 auto; max-width: 116px; min-width: 0;
                padding: 8px 6px; text-overflow: ellipsis; white-space: nowrap;
            }
            .hk-combo {
                flex: none; display: inline-flex; align-items: center; justify-content: center;
                min-width: 104px; padding: 7px 12px; border-radius: 8px; cursor: pointer;
                font-size: 12px; font-weight: 700; white-space: nowrap; line-height: 1.2;
                color: var(--accent); background: var(--accent-ring-soft); border: 1px solid var(--accent-ring);
            }
            .hk-combo.recording { background: var(--accent); color: #fff; }
            .hk-combo-draft {
                min-width: 132px; color: var(--text-muted); background: transparent;
                border-style: dashed; border-color: var(--glass-border); font-weight: 600;
            }
            .hk-combo-draft.recording { border-color: var(--accent); color: var(--accent); background: transparent; }
            .hk-form {
                display: flex; flex-direction: column; gap: 8px; padding: 12px;
                border-radius: 12px; border: 1px dashed var(--glass-border); background: rgba(255,255,255,0.18);
            }
            .hk-ok {
                width: 100%; padding: 10px; border-radius: 10px; cursor: pointer; font: inherit;
                font-size: 13px; font-weight: 700; color: #fff; border: none;
                background: linear-gradient(180deg, var(--accent-hi), var(--accent));
                box-shadow: 0 6px 16px var(--accent-shadow);
            }
            .hk-ok:hover { filter: brightness(1.06); }
            .hk-ok:active { transform: scale(0.98); }
            .minimal .hk-ok, .minimal .hk-ok:hover {
                background: linear-gradient(180deg, var(--accent-hi), var(--accent));
                background-image: linear-gradient(180deg, var(--accent-hi), var(--accent));
                border: none; color: #fff;
            }
            .minimal .hk-del, .minimal .hk-del:hover {
                background: var(--accent-ring-soft); border: 1px solid var(--accent-ring); color: var(--accent);
            }
            .minimal .hk-form { background: #fff; border-color: #eddadd; }
            .hk-sum {
                flex: 1; min-width: 0; font-size: 12.5px; color: var(--text-main);
                overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer;
            }
            .hk-fn-inline { width: auto; flex: none; }
            .hk-del {
                flex: none; padding: 5px 9px; border-radius: 8px; cursor: pointer;
                border: 1px solid rgba(239,68,68,0.32); background: rgba(239,68,68,0.12);
                color: #dc2626; font-size: 11.5px; font-weight: 600;
            }
            .hk-text, .hk-fn {
                width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 10px;
                border: 1px solid var(--input-border); background: var(--input-bg); color: var(--text-main); font-size: 12.5px;
            }
            .hk-empty { font-size: 12px; color: var(--text-muted); padding: 4px 2px; }
            .minimal .hk-item { background: #fff; border: 1px solid #f1e3e5; backdrop-filter: none; -webkit-backdrop-filter: none; }

            .content-area { flex: 1; padding: 20px 24px 28px 98px; overflow-y: auto; display: flex; flex-direction: column; gap: 22px; }
            .tab-content { display: none; flex-direction: column; gap: 12px; animation: pickcat-tab-in 0.4s var(--ease-apple) both; }
            .tab-content.active { display: flex; }
            @keyframes pickcat-tab-in { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }

            /* ★ 面板滚动条：细、圆角、不抢视线，hover 时才变亮 */
            .content-area, .ws-modal-card { scrollbar-gutter: stable; overscroll-behavior: contain; }
            .content-area::-webkit-scrollbar, .ws-modal-card::-webkit-scrollbar { width: 10px; height: 10px; }
            .content-area::-webkit-scrollbar-track, .ws-modal-card::-webkit-scrollbar-track { background: transparent; }
            .content-area::-webkit-scrollbar-thumb, .ws-modal-card::-webkit-scrollbar-thumb {
                background-color: var(--scroll-thumb); border-radius: 999px; border: 3px solid transparent;
                background-clip: content-box; transition: background-color 0.18s ease;
            }
            .content-area:hover::-webkit-scrollbar-thumb, .ws-modal-card:hover::-webkit-scrollbar-thumb { background-color: var(--scroll-thumb-hover); background-clip: content-box; }
            .content-area::-webkit-scrollbar-thumb:active, .ws-modal-card::-webkit-scrollbar-thumb:active { background-color: var(--primary); background-clip: content-box; }
            .content-area::-webkit-scrollbar-corner, .ws-modal-card::-webkit-scrollbar-corner { background: transparent; }

            /* ★ 被插件接管的设置项标签 */
            .ws-lock-tag {
                display: inline-flex; align-items: center; gap: 4px;
                margin-top: 6px; padding: 4px 10px; border-radius: 999px;
                font-size: 11px; line-height: 1.4; cursor: pointer; user-select: none;
                color: #92400e; background: rgba(251, 191, 36, 0.22); border: 1px solid rgba(251, 191, 36, 0.5); white-space: nowrap;
            }
            .ws-lock-tag:hover { background: rgba(251, 191, 36, 0.34); }
            :host(.pickcat-dark) .ws-lock-tag { color: #fcd34d; background: rgba(251, 191, 36, 0.16); border-color: rgba(251, 191, 36, 0.4); }
            .section-title { font-size: 14px; font-weight: 700; color: var(--text-main); margin-bottom: 2px; letter-spacing: -0.01em; }

            /* ---- 液态玻璃卡片 ---- */
            .row-card {
                background: linear-gradient(180deg, rgba(255,255,255,0.46), rgba(255,255,255,0.20));
                border: 1px solid var(--glass-border);
                border-radius: 18px; padding: 16px; display: flex; justify-content: space-between; align-items: center;
                backdrop-filter: blur(20px) saturate(160%); -webkit-backdrop-filter: blur(20px) saturate(160%);
                box-shadow: inset 0 1px 0 var(--glass-sheen), 0 6px 20px rgba(15,20,40,0.06);
                transition: transform 0.35s var(--ease-apple), box-shadow 0.35s var(--ease-apple);
            }
            .row-card:hover { transform: translateY(-2px); box-shadow: inset 0 1px 0 var(--glass-sheen), 0 12px 30px rgba(15,20,40,0.10); }
            .row-info { display: flex; flex-direction: column; gap: 4px; }
            .row-title { font-size: 14px; font-weight: 600; color: var(--text-main); }
            .row-desc { font-size: 12px; color: var(--text-muted); }

            .sc-picker { display: none; flex-wrap: wrap; gap: 8px; padding: 10px 2px 0 2px; }
            .sc-picker.on { display: flex; }
            .sc-item {
                display: inline-flex; align-items: center; gap: 7px; cursor: pointer;
                font-size: 12.5px; font-weight: 600; color: var(--text-main);
                padding: 7px 11px; border-radius: 11px;
                background: linear-gradient(180deg, rgba(255,255,255,0.46), rgba(255,255,255,0.22));
                border: 1px solid var(--glass-border);
                box-shadow: inset 0 1px 0 var(--glass-sheen);
                transition: background 0.25s var(--ease-apple), box-shadow 0.25s var(--ease-apple);
            }
            .sc-item:hover { box-shadow: inset 0 1px 0 var(--glass-sheen), 0 6px 16px rgba(15,20,40,0.08); }
            .sc-item input { width: 14px; height: 14px; margin: 0; accent-color: var(--accent); }

            /* ---- 苹果风开关（弹簧手感） ---- */
            .toggle-switch { position: relative; width: 46px; height: 26px; flex-shrink: 0; }
            .toggle-switch input { opacity: 0; width: 0; height: 0; }
            .toggle-slider {
                position: absolute; cursor: pointer; top: 0; left: 0; right: 0; bottom: 0;
                background-color: var(--switch-bg); transition: background 0.35s var(--ease-spring); border-radius: 999px;
                box-shadow: inset 0 1px 2px rgba(0,0,0,0.12);
            }
            .toggle-slider:before {
                position: absolute; content: ""; height: 20px; width: 20px; left: 3px; bottom: 3px;
                background: linear-gradient(180deg, #ffffff, #f1f3f7); transition: transform 0.35s var(--ease-spring);
                border-radius: 50%; box-shadow: 0 2px 5px rgba(0,0,0,0.24), 0 0 0 0.5px rgba(0,0,0,0.05);
            }
            input:checked + .toggle-slider { background: linear-gradient(180deg, var(--switch-on-1), var(--switch-on-2)); }
            input:checked + .toggle-slider:before { transform: translateX(20px); }

            .input-group { display: flex; gap: 8px; width: 100%; margin-top: 8px; }
            .input-group input {
                flex: 1; padding: 10px 14px; border: 1px solid var(--input-border); border-radius: 12px;
                background: var(--input-bg); color: var(--text-main); font-size: 13px; outline: none;
                backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
                box-shadow: inset 0 1px 2px rgba(15,20,40,0.05);
                transition: border-color 0.25s var(--ease-apple), box-shadow 0.25s var(--ease-apple), background 0.25s;
            }
            .input-group input:focus { border-color: var(--primary); box-shadow: 0 0 0 3px var(--accent-ring), inset 0 1px 2px rgba(15,20,40,0.05); background: var(--input-bg); }
            input[type="text"]:not(.input-group input), input[type="number"]:not(.input-group input), select, textarea {
                background: var(--input-bg); color: var(--text-main); border: 1px solid var(--input-border);
            }
            input[type="text"]:focus, input[type="number"]:focus, select:focus, textarea:focus {
                border-color: var(--primary); box-shadow: 0 0 0 3px var(--accent-ring); outline: none;
            }
            .input-group button {
                padding: 10px 18px; background: linear-gradient(180deg, var(--accent-hi), var(--accent)); color: white; border: none;
                border-radius: 12px; cursor: pointer; font-weight: 600;
                box-shadow: inset 0 1px 0 rgba(255,255,255,0.32), 0 6px 18px var(--accent-shadow);
                transition: transform 0.3s var(--ease-spring), filter 0.25s var(--ease-apple), box-shadow 0.3s var(--ease-apple);
            }
            .input-group button:hover { transform: translateY(-1px) scale(1.02); filter: brightness(1.08); box-shadow: inset 0 1px 0 rgba(255,255,255,0.32), 0 10px 26px var(--accent-shadow-hover); }
            .input-group button:active { transform: scale(0.95); filter: brightness(0.96); }

            .btn-secondary, .btn-danger {
                flex: 1; padding: 9px 12px; border-radius: 12px; cursor: pointer; font-weight: 600; font-size: 13px;
                transition: transform 0.3s var(--ease-spring), background 0.25s var(--ease-apple), box-shadow 0.3s var(--ease-apple); text-align: center;
            }
            .btn-secondary:hover { transform: translateY(-1px); }
            .btn-danger:hover { transform: translateY(-1px); }
            .btn-secondary:active, .btn-danger:active { transform: scale(0.95); }
            .btn-secondary { background: var(--accent-ring-soft); color: var(--accent); border: 1px solid var(--accent-ring); backdrop-filter: blur(10px); }
            .btn-secondary:hover { background: var(--accent-ring); box-shadow: 0 6px 16px var(--accent-ring-soft); }
            .btn-danger { background: rgba(239, 68, 68, 0.12); color: #dc2626; border: 1px solid rgba(239, 68, 68, 0.32); backdrop-filter: blur(10px); }
            .btn-danger:hover { background: rgba(239, 68, 68, 0.2); box-shadow: 0 6px 16px rgba(239,68,68,0.18); }

            
            .cursor-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 8px; }
            .cursor-item {
                padding: 10px; background: linear-gradient(180deg, rgba(255,255,255,0.42), rgba(255,255,255,0.18));
                border: 1px solid var(--glass-border); border-radius: 12px; text-align: center; font-size: 13px; color: var(--text-main); cursor: pointer;
                backdrop-filter: blur(12px); box-shadow: inset 0 1px 0 rgba(255,255,255,0.5);
                transition: transform 0.3s var(--ease-apple), border-color 0.25s, box-shadow 0.3s;
            }
            .cursor-item:hover { transform: translateY(-1px); }
            .glass-grid { grid-template-columns: repeat(2, 1fr); }
            .cursor-item.active { border-color: var(--primary); background: var(--accent-ring-soft); color: var(--primary); font-weight: bold; box-shadow: inset 0 1px 0 rgba(255,255,255,0.5), 0 0 0 3px var(--accent-ring); }

            .suffix-list { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
            .suffix-item { display: flex; justify-content: space-between; padding: 10px; background: rgba(255,255,255,0.34); border: 1px solid var(--glass-border); border-radius: 12px; color: var(--text-main); box-shadow: inset 0 1px 0 rgba(255,255,255,0.5); }

            /* ---------- 拓展包 ---------- */
            /* 工具栏统一 36px 高度：搜索框、同步、导入三个控件一条线 */
            .pack-search { height: 36px; box-sizing: border-box; padding: 0 12px; }
            .ws-btn-top {
                flex: 0 0 auto; height: 36px; box-sizing: border-box; padding: 0 12px;
                display: inline-flex; align-items: center; justify-content: center;
                font-size: 12.5px; white-space: nowrap; border-radius: 12px;
            }
            .pack-tag {
                font-size: 10.5px; padding: 2px 7px; border-radius: 6px;
                background: var(--accent-ring-soft); color: var(--accent); white-space: nowrap;
            }
            .ws-badge.pack-ver { background: rgba(120,130,150,0.16); color: var(--text-muted); }
            .pack-cost { font-size: 10.5px; color: var(--text-muted); }
            .pack-desc { font-size: 11.5px; line-height: 1.5; color: var(--text-muted); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
            .ws-card .pack-btn-row { display: flex; gap: 6px; margin-top: 2px; }
            .pc-select {
                width: 100%; box-sizing: border-box; appearance: none; -webkit-appearance: none;
                padding: 10px 34px 10px 12px; border-radius: 11px; border: 1px solid var(--input-border);
                background: var(--input-bg); color: var(--text-main); font: inherit; font-size: 13px; cursor: pointer; outline: none;
                background-image: linear-gradient(45deg, transparent 50%, var(--accent) 50%), linear-gradient(135deg, var(--accent) 50%, transparent 50%);
                background-position: calc(100% - 18px) 50%, calc(100% - 13px) 50%;
                background-size: 5px 5px, 5px 5px; background-repeat: no-repeat;
                transition: border-color .22s, box-shadow .22s;
            }
            .pc-select:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-ring); }
            .minimal .pc-select { background-color: #fff; }
            .minimal .pack-tag { background: var(--accent-ring-soft); color: var(--accent); }

            .disabled-area { opacity: 0.4; pointer-events: none; filter: grayscale(1); transition: all 0.35s var(--ease-apple); }
            input[type="file"] { display: none; }

            /* ---------- 创意工坊 ---------- */
            .ws-top { display: flex; gap: 8px; align-items: center; margin-bottom: 10px; }
            .ws-search { flex: 1; padding: 9px 12px; border-radius: 12px; border: 1px solid var(--glass-border); background: rgba(255,255,255,0.36); color: var(--text-main); font-size: 13px; outline: none; backdrop-filter: blur(12px); box-shadow: inset 0 1px 2px rgba(15,20,40,0.05); transition: box-shadow 0.25s, border-color 0.25s; }
            .ws-search:focus { border-color: var(--primary); box-shadow: 0 0 0 3px var(--accent-ring); }
            .ws-status { display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: var(--text-muted); margin-bottom: 10px; gap: 8px; }
            .ws-safemode { display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; }
            .ws-safemode input { accent-color: #ef4444; }
            .ws-chips { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
            .ws-chip { padding: 6px 12px; border-radius: 999px; border: 1px solid var(--glass-border); background: rgba(255,255,255,0.30); color: var(--text-muted); font-size: 12px; cursor: pointer; backdrop-filter: blur(10px); transition: all 0.25s var(--ease-apple); }
            .ws-chip:hover { transform: translateY(-1px); background: rgba(255,255,255,0.45); }
            .ws-chip.active { border-color: var(--primary); color: var(--primary); background: var(--accent-ring-soft); font-weight: 600; box-shadow: 0 0 0 2px var(--accent-ring-soft); }
            .ws-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
            .ws-card {
                border: 1px solid var(--glass-border); background: linear-gradient(180deg, rgba(255,255,255,0.42), rgba(255,255,255,0.18));
                border-radius: 16px; padding: 10px; display: flex; flex-direction: column; gap: 6px;
                backdrop-filter: blur(16px) saturate(150%); -webkit-backdrop-filter: blur(16px) saturate(150%);
                box-shadow: inset 0 1px 0 rgba(255,255,255,0.5), 0 4px 14px rgba(15,20,40,0.05);
                transition: transform 0.35s var(--ease-apple), box-shadow 0.35s var(--ease-apple);
            }
            .ws-card:hover { transform: translateY(-2px); box-shadow: inset 0 1px 0 rgba(255,255,255,0.5), 0 10px 26px rgba(15,20,40,0.10); }
            .ws-card-revoked { opacity: .6; border-style: dashed; }
            .ws-card-revoked .ws-name { text-decoration: line-through; }
            .ws-card-head { display: flex; align-items: center; gap: 6px; }
            .ws-emoji { font-size: 16px; line-height: 1; }
            .ws-name { font-size: 13px; font-weight: 600; color: var(--text-main); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
            .ws-badge { font-size: 10px; padding: 2px 6px; border-radius: 5px; background: rgba(34,197,94,0.16); color: #16a34a; white-space: nowrap; }
            .ws-badge.warn { background: rgba(245,158,11,0.16); color: #d97706; }
            .ws-preview { height: 32px; border-radius: 9px; border: 1px solid var(--glass-border); box-shadow: inset 0 1px 0 rgba(255,255,255,0.4); }
            .ws-desc { font-size: 11.5px; line-height: 1.5; color: var(--text-muted); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
            .ws-author { font-size: 10.5px; color: var(--text-muted); opacity: .85; margin: -3px 0 7px 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .ws-tags { display: flex; gap: 4px; flex-wrap: wrap; }
            .ws-tag { font-size: 10px; padding: 2px 6px; border-radius: 5px; background: var(--accent-ring-soft); color: var(--primary); }
            .ws-tag.danger { background: rgba(239,68,68,0.14); color: #ef4444; }
            .ws-tag.claim { background: rgba(245,158,11,0.18); color: #b45309; }
            .ws-tag.warn { background: rgba(239,68,68,0.14); color: #ef4444; }
            :host(.pickcat-dark) .ws-tag.claim { background: rgba(245,158,11,0.18); color: #fbbf24; }
            :host(.pickcat-dark) .ws-tag.warn { background: rgba(239,68,68,0.18); color: #fca5a5; }
            .ws-actions { display: flex; gap: 6px; margin-top: 2px; }
            .ws-btn { flex: 1; padding: 7px 8px; font-size: 12px; border-radius: 10px; border: 1px solid var(--glass-border); background: rgba(255,255,255,0.28); color: var(--text-main); cursor: pointer; transition: transform 0.25s var(--ease-apple), border-color 0.2s, color 0.2s, background 0.2s; backdrop-filter: blur(10px); }
            .ws-btn:hover { border-color: var(--primary); color: var(--primary); background: rgba(255,255,255,0.4); transform: translateY(-1px); }
            .ws-btn:active { transform: scale(0.95); }
            .ws-btn.primary { background: linear-gradient(180deg, var(--accent-hi), var(--accent)); border-color: var(--accent); color: #fff; box-shadow: inset 0 1px 0 rgba(255,255,255,0.3), 0 6px 16px var(--accent-shadow); }
            .ws-btn.primary:hover { opacity: 0.9; color: #fff; transform: translateY(-1px); }
            .ws-btn.danger { background: #ef4444; border-color: rgba(239,68,68,0.5); color: #fff; box-shadow: inset 0 1px 0 rgba(255,255,255,0.3), 0 6px 16px rgba(239,68,68,0.3); }
            .ws-empty { grid-column: 1 / -1; text-align: center; color: var(--text-muted); font-size: 12.5px; padding: 26px 8px; line-height: 1.8; }
            .ws-settings { display: none; flex-direction: column; gap: 6px; padding-top: 8px; border-top: 1px dashed var(--glass-border); margin-top: 2px; }
            .ws-settings.open { display: flex; }
            .ws-settings label { font-size: 11px; color: var(--text-muted); }
            .ws-settings input { padding: 7px 10px; font-size: 12px; border-radius: 9px; border: 1px solid var(--glass-border); background: rgba(255,255,255,0.34); color: var(--text-main); outline: none; backdrop-filter: blur(10px); }
            .ws-settings select { padding: 7px 10px; font-size: 12px; border-radius: 9px; border: 1px solid var(--glass-border); background: rgba(255,255,255,0.34); color: var(--text-main); outline: none; cursor: pointer; backdrop-filter: blur(10px); }
            .ws-settings .ws-switch-row { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--text-main); cursor: pointer; padding: 2px 0; }
            .ws-settings .ws-switch-row input[type="checkbox"] { width: 15px; height: 15px; margin: 0; padding: 0; cursor: pointer; accent-color: var(--primary); }
            .ws-settings .ws-hint { font-size: 10.5px; color: var(--text-muted); line-height: 1.5; }
            .ws-modal { position: fixed; inset: 0; z-index: 2147483003; display: none; align-items: center; justify-content: center; background: rgba(15,20,40,0.38); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); }
            .ws-modal.open { display: flex; }
            .ws-modal-card {
                width: min(400px, 86vw); max-height: 78vh; overflow: auto;
                background: linear-gradient(180deg, rgba(255,255,255,0.68), rgba(255,255,255,0.38));
                border: 1px solid var(--glass-border); border-radius: 26px; padding: 20px;
                backdrop-filter: blur(44px) saturate(180%); -webkit-backdrop-filter: blur(44px) saturate(180%);
                box-shadow: inset 0 1px 0 var(--glass-sheen), inset 0 0 0 1px rgba(255,255,255,0.14), 0 30px 90px rgba(15,20,40,0.35);
                animation: pickcat-modal-in 0.5s var(--ease-spring) both;
            }
            @keyframes pickcat-modal-in { from { opacity: 0; transform: translateY(14px) scale(0.96); } to { opacity: 1; transform: translateY(0) scale(1); } }
            .ws-modal-title { font-size: 15px; font-weight: 700; color: var(--text-main); margin: 0 0 6px; }
            .ws-modal-sub { font-size: 12px; color: var(--text-muted); margin: 0 0 12px; line-height: 1.6; }
            .ws-perm { display: flex; gap: 8px; font-size: 12px; padding: 8px 10px; border-radius: 11px; background: rgba(15,20,40,0.04); margin-bottom: 6px; color: var(--text-main); align-items: flex-start; }
            .ws-perm.high { background: rgba(239,68,68,0.12); }
            .ws-perm.claim { background: rgba(245,158,11,0.16); }
            .ws-perm-txt { flex: 1; line-height: 1.5; }
            .ws-modal-foot { display: flex; gap: 8px; margin-top: 14px; }
            .ws-consent-check { display: flex; gap: 9px; align-items: flex-start; margin-top: 14px; padding: 12px 13px; border-radius: 13px; background: rgba(15,20,40,0.05); border: 1px solid var(--glass-border); cursor: pointer; font-size: 12.5px; line-height: 1.55; color: var(--text-main); }
            .ws-consent-check input { margin: 2px 0 0; width: 15px; height: 15px; flex-shrink: 0; cursor: pointer; accent-color: var(--primary); }
            .ws-btn[disabled] { opacity: 0.45; cursor: not-allowed; }
            .ws-btn[disabled]:hover { background: var(--primary); transform: none; }

            /* 月度总结 */
            .sum-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
            .sum-stat { background: rgba(255,255,255,0.30); border: 1px solid var(--glass-border); border-radius: 12px; padding: 8px 10px; text-align: center; }
            .sum-num { font-size: 20px; font-weight: 700; color: var(--text-main); line-height: 1.2; }
            .sum-label { font-size: 11px; color: var(--text-muted); margin-top: 2px; }
            .sum-table { width: 100%; border-collapse: collapse; font-size: 12px; color: var(--text-main); }
            .sum-table th, .sum-table td { border-bottom: 1px solid var(--glass-border); padding: 6px 6px; text-align: left; vertical-align: top; }
            .sum-table th { color: var(--text-muted); font-weight: 600; font-size: 11px; }
            .sum-chip { display: inline-block; padding: 1px 8px; margin: 2px 4px 2px 0; border-radius: 999px; background: var(--accent-ring-soft); color: var(--text-main); font-size: 11.5px; line-height: 1.6; }
            .sum-chip.badge { background: rgba(245,158,11,0.16); }
            .sum-chip.level { background: rgba(16,185,129,0.14); }
            .sum-link { color: var(--primary); text-decoration: none; }
            .sum-link:hover { text-decoration: underline; }
            .sum-hist-card {
                display: block; padding: 0; border-radius: 14px; overflow: hidden;
                background: linear-gradient(180deg, rgba(255,255,255,0.42), rgba(255,255,255,0.16));
                border: 1px solid var(--glass-border);
                box-shadow: inset 0 1px 0 var(--glass-sheen), 0 4px 14px rgba(15,20,40,0.05);
                transition: border-color 0.22s, box-shadow 0.28s, transform 0.28s var(--ease-apple);
            }
            .sum-hist-card:hover { border-color: var(--accent-ring); box-shadow: inset 0 1px 0 var(--glass-sheen), 0 8px 22px rgba(15,20,40,0.09); }
            .sum-hist-card.open { border-color: var(--accent-ring); box-shadow: inset 0 1px 0 var(--glass-sheen), 0 10px 26px var(--accent-ring-soft); }
            .sum-hist-head {
                display: flex; align-items: center; gap: 10px; padding: 10px 12px 10px 14px;
                cursor: pointer; user-select: none; -webkit-user-select: none; outline: none;
            }
            .sum-hist-head:hover .sum-hist-title { color: var(--primary); }
            .sum-hist-head:focus-visible { box-shadow: inset 0 0 0 2px var(--accent-ring); border-radius: 14px; }
            .sum-hist-title { flex: 1; min-width: 0; display: flex; align-items: center; gap: 7px; font-size: 13.5px; font-weight: 700; color: var(--text-main); transition: color 0.2s; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .sum-hist-tag { font-size: 10.5px; font-weight: 600; color: #b45309; background: rgba(245,158,11,0.16); border-radius: 999px; padding: 1px 7px; }
            .sum-hist-acts { display: flex; align-items: center; gap: 2px; flex: 0 0 auto; }
            .sum-hist-act {
                width: 23px; height: 23px; flex: 0 0 23px; padding: 0; border: none;
                display: flex; align-items: center; justify-content: center;
                border-radius: 7px; background: transparent; color: var(--text-muted);
                cursor: pointer; transition: color 0.2s, background 0.2s;
            }
            .sum-hist-act:hover { color: var(--accent); background: var(--accent-ring-soft); }
            .sum-hist-chev {
                width: 23px; height: 23px; flex: 0 0 23px; border-radius: 8px; display: flex; align-items: center; justify-content: center;
                color: var(--text-muted); background: var(--accent-ring-soft);
                transition: transform 0.3s var(--ease-apple), background 0.22s, color 0.22s;
            }
            .sum-hist-card.open .sum-hist-chev { transform: rotate(180deg); background: var(--accent-ring-soft); color: var(--primary); }
            .sum-hist-body { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows 0.34s var(--ease-apple), opacity 0.24s ease; }
            .sum-hist-body > div { overflow: hidden; }
            .sum-hist-card.open .sum-hist-body { grid-template-rows: 1fr; opacity: 1; }
            .sum-hist-inner {
                display: flex; flex-direction: column; gap: 8px;
                padding: 10px 10px 12px; border-top: 1px dashed var(--glass-border); margin-top: 1px;
            }
            .sum-hist-inner .row-card { padding: 13px; border-radius: 14px; }
            .sum-hist-inner .row-card:hover { transform: none; }
            .sum-hist-empty { padding: 14px 4px; text-align: center; font-size: 12px; line-height: 1.8; }
            :host(.pickcat-dark) .sum-hist-card { background: linear-gradient(180deg, rgba(255,255,255,0.10), rgba(255,255,255,0.04)); }
            :host(.pickcat-dark) .sum-hist-tag { background: rgba(245,158,11,0.18); color: #fbbf24; }
            .sum-sec { margin-top: 10px; }
            .sum-sec-title { font-size: 12px; font-weight: 700; color: var(--text-muted); margin-bottom: 5px; }
        </style>

        <div id="hover-zone">
            <div id="floating-ball">
                <svg viewBox="0 0 24 24"><path d="M12 21c-4.5 0-8.5-3-8.5-7.5 0-2.5 1.5-4.5 3-5.5-.5-1-1-2.5-1-4 0-.5.5-1 1-1 1.5 0 3 1.5 3.5 2.5 1-.3 2-.5 3-.5s2 .2 3 .5c.5-1 2-2.5 3.5-2.5.5 0 1 .5 1 1 0 1.5-.5 3-1 4 1.5 1 3 3 3 5.5 0 4.5-4 7.5-8.5 7.5zM8.5 11a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm7 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z"/><path d="M19 2l.5 1.5h1.5l-1.2 1 .4 1.5-1.2-1-1.2 1 .4-1.5-1.2-1h1.5z"/></svg>
            </div>
        </div>

        <div id="settings-panel">
            <div class="panel-header">
                <h2>pickcat PRO 设置</h2>
                <button class="close-btn" id="close-panel">
                    <svg viewBox="0 0 24 24"><path d="M6.225 4.811a1 1 0 0 0-1.414 1.414L10.586 12l-5.775 5.775a1 1 0 1 0 1.414 1.414L12 13.414l5.775 5.775a1 1 0 0 0 1.414-1.414L13.414 12l5.775-5.775a1 1 0 0 0-1.414-1.414L12 10.586 6.225 4.811z"/></svg>
                </button>
            </div>
            
            <div class="panel-body">
                <div class="nav-sidebar">
                    <div class="nav-indicator"></div>
                    <div class="nav-item active" data-tab="tab-appearance">
                        <svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 0 0 0 18c1.66 0 3-1.34 3-3 0-.55-.45-1-1-1s-1 .45-1 1c0 .55-.45 1-1 1-3.86 0-7-3.14-7-7s3.14-7 7-7 7 3.14 7 7c0 1.1-.9 2-2 2h-1.5c-1.38 0-2.5 1.12-2.5 2.5S14.62 19 16 19h2c1.66 0 3-1.34 3-3a9 9 0 0 0-9-9z"/></svg>
                        <span class="nav-text">外观设置</span>
                    </div>
                    <div class="nav-item" data-tab="tab-features">
                        <svg viewBox="0 0 24 24"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96a7.03 7.03 0 0 0-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84a.48.48 0 0 0-.48.41l-.36 2.54c-.59.24-1.13.56-1.62.94l-2.39-.96a.48.48 0 0 0-.59.22L2.74 8.87a.48.48 0 0 0 .12.61l2.03 1.58c-.05.3-.07.62-.07.94s.02.64.07.94L2.86 14.52a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.48-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.49.49 0 0 0-.12-.61l-2.03-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"/></svg>
                        <span class="nav-text">功能设置</span>
                    </div>
                    <div class="nav-item" data-tab="tab-typing">
                        <svg viewBox="0 0 24 24"><path d="M20 5H4c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 12H4V7h16v10zm-9-2h2V9h-2v6zm-4 0h2v-4H7v4zm8 0h2v-2h-2v2z"/></svg>
                        <span class="nav-text">输入增强</span>
                    </div>
                    <div class="nav-item" data-tab="tab-workshop">
                        <svg viewBox="0 0 24 24"><path d="M20.5 11H19V7c0-1.1-.9-2-2-2h-4V3.5C13 2.12 11.88 1 10.5 1S8 2.12 8 3.5V5H4c-1.1 0-2 .9-2 2v3.8h1.5c1.49 0 2.7 1.21 2.7 2.7s-1.21 2.7-2.7 2.7H2V20c0 1.1.9 2 2 2h3.8v-1.5c0-1.49 1.21-2.7 2.7-2.7s2.7 1.21 2.7 2.7V22H17c1.1 0 2-.9 2-2v-4h1.5c1.38 0 2.5-1.12 2.5-2.5S21.88 11 20.5 11z"/></svg>
                        <span class="nav-text">创意工坊</span>
                    </div>
                    <div class="nav-item" data-tab="tab-summary">
                        <svg viewBox="0 0 24 24"><path d="M4 20h16v2H4zM6 18V9h3v9H6zm4.5 0V5h3v13h-3zm4.5 0v-6h3v6h-3z"/></svg>
                        <span class="nav-text">月度总结</span>
                    </div>
                    <div class="nav-item" data-tab="tab-plugins">
                        <svg viewBox="0 0 24 24"><path d="M3 17v2h6v-2H3zM3 5v2h10V5H3zm10 16v-2h8v-2h-8v-2h-2v6h2zM7 9v2H3v2h4v2h2V9H7zm14 4v-2H11v2h10zm-6-4h2V7h4V5h-4V3h-2v6z"/></svg>
                        <span class="nav-text">插件设置</span>
                    </div>
                    <div class="nav-item" data-tab="tab-packs">
                        <svg viewBox="0 0 24 24"><path d="M20 7h-4V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2zm-6 0h-4V5h4v2z"/></svg>
                        <span class="nav-text">扩展包</span>
                    </div>
                    <div class="nav-item" data-tab="tab-about">
                        <svg viewBox="0 0 24 24"><path d="M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z"/></svg>
                        <span class="nav-text">关于</span>
                    </div>
                </div>

                <div class="content-area">
                    <div class="tab-content active" id="tab-appearance">
                        <div class="section-title">🖼️ 自定义背景图</div>
                        <div class="row-card" style="flex-direction: column; align-items: stretch;">
                            <div class="input-group">
                                <input type="text" id="bgInput" placeholder="图片 ID / 直链 / GIF / 视频链接 / CSS 渐变...">
                                <button id="saveBgBtn">保存</button>
                            </div>
                            <div style="display:flex; gap:8px; margin-top:8px;">
                                <input type="file" id="bgFileUpload" accept="image/*,video/mp4,video/webm,video/ogg">
                                <button id="uploadBgBtn" class="btn-secondary">📁 上传图片 / GIF / 视频</button>
                                <button id="clearBgBtn" class="btn-danger">🗑️ 恢复默认</button>
                            </div>
                            <div class="row-desc" id="bgMediaStatus" style="margin-top: 6px; min-height: 14px;">支持静态图、GIF 和 mp4 / webm 视频；动图与视频会铺满全屏自动循环（视频静音）</div>
                        </div>

                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">开启背景遮罩</div>
                                <div class="row-desc">保护文字清晰度，背景变暗</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="maskToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>

                        <div class="section-title" style="margin-top: 12px;">🖱️ 鼠标指针</div>
                        <div class="cursor-grid" id="cursorGrid">
                            <div class="cursor-item" data-val="default">默认</div>
                            <div class="cursor-item" data-val="style1">款式1</div>
                            <div class="cursor-item" data-val="style2">款式2</div>
                            <div class="cursor-item" data-val="style3">款式3</div>
                            <div class="cursor-item" data-val="style6">万圣</div>
                            <div class="cursor-item" data-val="custom">✨ 自定义</div>
                        </div>
                        <input type="file" id="customCursorFile" accept="image/png">

                        <div class="section-title" style="margin-top: 12px;">🧩 插件功能</div>
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">全站磨砂玻璃</div>
                                <div class="row-desc">整站卡片与头部磨砂化，带入场浮现与悬停上浮动效</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="glassSiteToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                        <div id="glassStyleArea">
                            <div class="row-card" style="flex-direction: column; align-items: stretch;">
                                <div class="row-info">
                                    <div class="row-title">玻璃质感</div>
                                    <div class="row-desc">磨砂玻璃：整片朦胧白雾；通透玻璃：接近液态玻璃，边缘光折射、中间像水珠一样透明</div>
                                </div>
                                <div class="cursor-grid glass-grid" id="glassStyleGrid">
                                    <div class="cursor-item" data-val="frosted">磨砂玻璃</div>
                                    <div class="cursor-item" data-val="clear">通透玻璃</div>
                                </div>
                            </div>
                        </div>
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">背景高斯模糊</div>
                                <div class="row-desc">只把背景图（含 GIF / 视频）糊掉，和磨砂玻璃互相独立，随时可开可关</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="bgBlurToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">灵动动画</div>
                                <div class="row-desc">滚轮停下带一点惯性缓停，卡片像浮在空中；帖子 / 作品互切时先左滑出去，再从上到下从右侧滑进来</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="motionToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">隐藏右下角大猫</div>
                                <div class="row-desc">干掉碍眼的背景装饰</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="hideCatToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">创作快捷入口（K3 / K4 / BoxPlay / VOXA）</div>
                                <div class="row-desc">在创作栏和顶栏「创作」弹层追加入口，关掉即消失</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="kitten4Toggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                        <div class="sc-picker" id="shortcutPicker">
                            <label class="sc-item"><input type="checkbox" data-sc="Kitten4"><span>Kitten4</span></label>
                            <label class="sc-item"><input type="checkbox" data-sc="Kitten3"><span>Kitten3</span></label>
                            <label class="sc-item"><input type="checkbox" data-sc="BoxPlay"><span>BoxPlay</span></label>
                            <label class="sc-item"><input type="checkbox" data-sc="VOXA"><span>VOXA</span></label>
                        </div>
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">倒反天罡：分区改列表</div>
                                <div class="row-desc">让方块分区变成横条</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="categoryListToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">倒反天罡：创作改网格</div>
                                <div class="row-desc">让编辑器列表变成方块</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="creationGridToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                    </div>

                    <div class="tab-content" id="tab-features">
                        <div class="section-title">🪐 站点 Logo 替换</div>
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">启用 Logo 替换</div>
                                <div class="row-desc">关闭后还原站点原始 PICKCAT logo，已填写的图片继续保留</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="logoReplaceToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                        <div class="row-card" id="logoConfigCard" style="flex-direction: column; align-items: stretch;">
                            <div class="input-group">
                                <input type="text" id="logoInput" placeholder="图片 ID / ![图片ID] / 直链...">
                                <button id="saveLogoBtn">保存</button>
                            </div>
                            <div style="display:flex; gap:8px; margin-top:8px;">
                                <input type="file" id="logoFileUpload" accept="image/*">
                                <button id="uploadLogoBtn" class="btn-secondary">📁 上传本地图片</button>
                                <button id="clearLogoBtn" class="btn-danger">🗑️ 恢复默认</button>
                            </div>
                            <div class="row-desc" id="logoState" style="margin-top: 6px;">未设置</div>
                        </div>

                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">明暗分别设置</div>
                                <div class="row-desc">站点亮/暗是两张 logo。打开后可以各传一张；只传一张时两边都用它</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="logoSplitToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>

                        <div id="logoSplitArea" style="display: none; flex-direction: column; gap: 10px;">
                            <div class="row-card" style="flex-direction: column; align-items: stretch;">
                                <div class="row-title" style="margin-bottom: 8px;">☀️ 亮色模式</div>
                                <div class="input-group" style="margin-bottom: 8px;">
                                    <input type="text" id="logoLightInput" placeholder="图片 ID / ![图片ID] / 直链...">
                                    <button id="saveLogoLightBtn">保存</button>
                                </div>
                                <div style="display:flex; gap:8px; align-items:center;">
                                    <input type="file" id="logoLightFile" accept="image/*">
                                    <button id="uploadLogoLightBtn" class="btn-secondary">📁 上传</button>
                                    <button id="clearLogoLightBtn" class="btn-danger">🗑️ 清除</button>
                                </div>
                                <div class="row-desc" id="logoLightState" style="margin-top: 6px;">未设置</div>
                            </div>
                            <div class="row-card" style="flex-direction: column; align-items: stretch;">
                                <div class="row-title" style="margin-bottom: 8px;">🌙 暗色模式</div>
                                <div class="input-group" style="margin-bottom: 8px;">
                                    <input type="text" id="logoDarkInput" placeholder="图片 ID / ![图片ID] / 直链...">
                                    <button id="saveLogoDarkBtn">保存</button>
                                </div>
                                <div style="display:flex; gap:8px; align-items:center;">
                                    <input type="file" id="logoDarkFile" accept="image/*">
                                    <button id="uploadLogoDarkBtn" class="btn-secondary">📁 上传</button>
                                    <button id="clearLogoDarkBtn" class="btn-danger">🗑️ 清除</button>
                                </div>
                                <div class="row-desc" id="logoDarkState" style="margin-top: 6px;">未设置</div>
                            </div>
                        </div>

                        <div class="section-title" style="margin-top: 12px;">🧩 插件功能</div>
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">帖子浮窗</div>
                                <div class="row-desc">点帖子卡片不跳页，原地放大成双栏浮窗：左边正文，右边评论</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="postPopupToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">消息悬浮预览</div>
                                <div class="row-desc">鼠标悬停右上角消息图标时弹出最近消息缩略框，点图标或浮窗直接进入消息中心</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="bellPreviewToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                        <div class="row-card" id="widgetSettingsBtn" style="cursor: pointer;">
                            <div class="row-info">
                                <div class="row-title">顶部栏小组件</div>
                                <div class="row-desc">长按组件拖到顶部栏方格上，松手即可摆放</div>
                            </div>
                            <div style="font-size: 18px;">›</div>
                        </div>
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">AI 文风概率提示</div>
                                <div class="row-desc">在帖子详情和列表卡片上标出「AI 写作概率」，纯本地统计计算，不上传正文</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="aiBadgeToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">配图 AI 生成检测</div>
                                <div class="row-desc">在详情页分析正文配图，按导出尺寸与像素纹理判断是否为 AI 生成；界面截图会自动识别并跳过。纯本地计算，不加载模型文件</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="aiImageToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">AI 内容筛选</div>
                                <div class="row-desc">屏蔽官方标注或本地判定为 AI 的帖子，已移到首页「关注 / 推荐 / 最新」左边的「AI 筛选」按钮里，可按官方标注、本地阈值分别开关</div>
                            </div>
                            <div style="font-size: 16px;">↗</div>
                        </div>
                        <div class="row-card" id="aiClearBlockedBtn" style="cursor: pointer;">
                            <div class="row-info">
                                <div class="row-title">清除屏蔽记录</div>
                                <div class="row-desc" id="aiBlockedState">已屏蔽 0 条帖子 / 0 位作者（点此全部恢复）</div>
                            </div>
                            <div style="font-size: 18px;">↺</div>
                        </div>

                        <div class="section-title" style="margin-top: 12px;">⌨️ 自定义快捷键</div>
                        <div class="row-card" style="flex-direction: column; align-items: stretch; gap: 10px;">
                            <div class="row-desc">按下快捷键即可向当前输入框填充内容，或一键开关某个功能。快捷键必须包含 Ctrl / Alt / Shift / Cmd 中的至少一个。</div>
                            <div id="hotkeyList" class="hk-list"></div>
                            <div class="hk-form">
                                <div class="hk-line">
                                    <span id="hkDraftCombo" class="hk-combo hk-combo-draft" tabindex="0">点击录制快捷键</span>
                                    <select id="hkDraftType" class="hk-fn hk-fn-inline">
                                        <option value="fill">填充内容</option>
                                        <option value="toggle">开关功能</option>
                                    </select>
                                </div>
                                <input id="hkDraftText" class="hk-text" type="text" placeholder="要填充的内容，例如常用签名、邮箱…">
                                <select id="hkDraftFn" class="hk-fn" style="display:none;"></select>
                                <button id="hkDraftOk" class="hk-ok">确定添加</button>
                            </div>
                        </div>
                    </div>

                    <div class="tab-content" id="tab-typing">
                        <div class="row-card">
                            <div class="row-info">
                                <div class="row-title">启用自动加后缀</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="suffixEnableToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>
                        
                        <div id="suffix-settings-area" style="display: flex; flex-direction: column; gap: 12px;">
                            <div class="row-card" style="flex-direction: column; align-items: stretch;">
                                <div class="row-title">当前后缀列表</div>
                                <div class="suffix-list" id="suffixList"></div>
                                <div class="input-group">
                                    <input type="text" id="newSuffixInput" placeholder="输入新后缀 (如: 喵~)">
                                    <button id="addSuffixBtn">添加</button>
                                </div>
                            </div>

                            <div class="row-card">
                                <div class="row-info">
                                    <div class="row-title">加后缀模式</div>
                                </div>
                                <select id="suffixMode" style="padding:6px; border-radius:6px; border:1px solid var(--border); background:var(--bg-card); color:var(--text-main);">
                                    <option value="line">按行加 (换行时)</option>
                                    <option value="sentence">按句加 (标点前)</option>
                                </select>
                            </div>

                            <div class="row-card">
                                <div class="row-info">
                                    <div class="row-title">随机选一个</div>
                                </div>
                                <label class="toggle-switch">
                                    <input type="checkbox" id="randomToggle">
                                    <span class="toggle-slider"></span>
                                </label>
                            </div>
                        </div>

                        <div class="row-card" style="margin-top: 12px;">
                            <div class="row-info">
                                <div class="row-title">启用文字替换</div>
                                <div class="row-desc">把输入里的指定文字换成你设定的文字，支持随机替换</div>
                            </div>
                            <label class="toggle-switch">
                                <input type="checkbox" id="replaceEnableToggle">
                                <span class="toggle-slider"></span>
                            </label>
                        </div>

                        <div id="replace-settings-area" style="display: flex; flex-direction: column; gap: 12px;">
                            <div class="row-card" style="flex-direction: column; align-items: stretch;">
                                <div class="row-title">替换规则</div>
                                <div class="suffix-list" id="replaceList"></div>
                                <div class="input-group">
                                    <input type="text" id="replaceFromInput" placeholder="要替换的文字 (如: 哈哈)">
                                </div>
                                <div class="input-group">
                                    <input type="text" id="replaceToInput" placeholder="替换成 (如: 嘿嘿)">
                                    <button id="addReplaceBtn">添加</button>
                                </div>
                                <div class="row-desc" style="margin-top: 6px;">同一段文字可以加多条规则；开启下面的「随机替换」后，每处命中会从中随机取一条结果。</div>
                            </div>

                            <div class="row-card">
                                <div class="row-info">
                                    <div class="row-title">随机替换</div>
                                    <div class="row-desc">同一段文字有多条结果时，每次随机选一条</div>
                                </div>
                                <label class="toggle-switch">
                                    <input type="checkbox" id="replaceRandomToggle">
                                    <span class="toggle-slider"></span>
                                </label>
                            </div>
                        </div>
                    </div>

                    <div class="tab-content" id="tab-workshop">
                        <div class="ws-top">
                            <input type="text" class="ws-search" id="wsSearch" placeholder="搜索主题 / 插件 / 作者…">
                            <button class="ws-btn" id="wsRefresh" title="从 jsDelivr 重新拉取社区清单"
                                style="flex:0 0 auto; white-space:nowrap; padding:8px 10px; font-size:12px;">🌐 同步</button>
                        </div>
                        <div class="ws-status">
                            <span id="wsStatusText">已安装 0 个 · 运行中 0 个</span>
                            <label class="ws-safemode" title="安全模式：立刻停用所有插件，主题不受影响">
                                <input type="checkbox" id="wsSafeMode">
                                <span>⛑ 安全模式</span>
                            </label>
                        </div>
                        <div class="ws-chips" id="wsChips">
                            <div class="ws-chip active" data-filter="all">全部</div>
                            <div class="ws-chip" data-filter="theme">个性主题</div>
                            <div class="ws-chip" data-filter="plugin">功能增强</div>
                            <div class="ws-chip" data-filter="ai">AI·第三方</div>
                        </div>
                        <div class="ws-grid" id="wsGrid">
                            <div class="ws-empty">正在加载工坊清单…</div>
                        </div>
                    </div>

                    <div class="tab-content" id="tab-summary">
                        <div class="section-title">📊 账号月度总结</div>
                        <div class="row-card" style="flex-direction: column; align-items: stretch; gap: 10px;">
                            <div id="sumTop" class="row-desc">正在读取账号信息…</div>
                            <div style="display: flex; flex-wrap: wrap; gap: 8px;">
                                <button id="sumNowBtn" class="btn-secondary">总结本月（截至今天）</button>
                                <button id="sumLastBtn" class="btn-secondary">总结上个月</button>
                                <button id="sumRefreshBtn" class="btn-secondary">刷新</button>
                            </div>
                            <div id="sumStatus" class="row-desc"></div>
                        </div>
                        <div id="sumDetail"></div>
                        <div class="section-title" style="margin-top: 6px;">历史记录</div>
                        <div id="sumHistory" class="suffix-list"></div>
                    </div>

                    <div class="tab-content" id="tab-plugins">
                        <div class="section-title">🎨 界面主题</div>
                        <div class="row-card" style="flex-direction: column; align-items: stretch; gap: 4px;">
                            <div class="row-info">
                                <div class="row-title">设置页外观</div>
                                <div class="row-desc">只影响扩展设置面板，不改变站点页面</div>
                            </div>
                            <div class="theme-picker">
                                <div class="theme-opt" data-theme="glass">
                                    <div class="t-name">磨砂玻璃</div>
                                    <div class="t-prev glass"></div>
                                    <div class="t-desc">半透明液态玻璃，随背景模糊</div>
                                </div>
                                <div class="theme-opt" data-theme="minimal">
                                    <div class="t-name">简约</div>
                                    <div class="t-prev minimal"></div>
                                    <div class="t-desc">纯白平铺材质，选中项左侧竖条</div>
                                </div>
                            </div>
                        </div>
                        <div class="row-card" id="accentCard" style="flex-direction: column; align-items: stretch; gap: 4px;">
                            <div class="row-info">
                                <div class="row-title">简约强调色</div>
                                <div class="row-desc">仅在简约主题下生效，可自由切换红白 / 蓝白</div>
                            </div>
                            <div class="accent-picker">
                                <div class="theme-opt accent-opt active" data-accent="red">
                                    <div class="t-name">红白配色</div>
                                    <div class="t-prev swatch swatch-red"></div>
                                </div>
                                <div class="theme-opt accent-opt" data-accent="blue">
                                    <div class="t-name">蓝白配色</div>
                                    <div class="t-prev swatch swatch-blue"></div>
                                </div>
                            </div>
                        </div>
                        <div class="row-card" style="flex-direction: column; align-items: stretch; gap: 8px;">
                            <div class="row-info">
                                <div class="row-title">🔤 字体</div>
                                <div class="row-desc" id="fontHint">去「扩展包」安装字体包后即可在这里切换</div>
                            </div>
                            <select id="fontSelect" class="pc-select"></select>
                        </div>
                    </div>
                    <div class="tab-content" id="tab-packs">
                        <div class="ws-top">
                            <input type="text" class="ws-search pack-search" id="packSearch" placeholder="搜索拓展包 / 作者 / 标签…">
                            <button class="ws-btn ws-btn-top" id="packRefreshBtn" title="重新拉取拓展包清单">🌐 同步</button>
                            <button class="ws-btn ws-btn-top" id="packImportBtn" title="从本地 .json 文件安装">📂 导入</button>
                            <input type="file" id="packFileInput" accept=".json,application/json" style="display:none;">
                        </div>
                        <div class="ws-status">
                            <span id="packStatus">正在读取…</span>
                        </div>
                        <div class="ws-chips" id="packChips">
                            <div class="ws-chip active" data-tag="all">全部</div>
                        </div>
                        <div class="ws-grid" id="packStoreList">
                            <div class="ws-empty">正在连接拓展包源…</div>
                        </div>
                        <div class="row-desc" style="margin-top: 6px;">包存在本机扩展里，换电脑或重装扩展后重新下载即可；已装的包可在「已安装」标签里卸载。字体在「插件设置 → 字体」里切换。</div>
                    </div>
                    <div class="tab-content" id="tab-about">
                        <div class="section-title">官方版本</div>
                        <div class="row-card" style="flex-direction: column; align-items: flex-start; gap: 12px;">
                            <h3 style="margin:0; color:var(--text-main);">PICKCAT Plus V.2.99.0 beta1</h3>
                            <p style="margin:0; font-size:13px; color:var(--text-muted); line-height:1.6;">
                                一个由社区开发者手搓的非官方 PICKCAT 增强插件。<br>
                                旨在提供更顺手、更沉浸的社区体验。
                            </p>
                            <div style="display:flex; flex-direction:column; gap:6px;">
                                <a href="https://github.com/lszh2012/Pickcat-Plus" target="_blank" rel="noopener" style="color:var(--primary); font-size:13px; text-decoration:none;">👉 访问 GitHub 仓库</a>
                                <a href="${SITE_ORIGIN}/profile/01a0d3af-d524-7801-a9df-dea9be93072a" target="_blank" rel="noopener" style="color:var(--primary); font-size:13px; text-decoration:none;">🐾 我的 PICKCAT 主页</a>
                            </div>
                        </div>
                        <div class="section-title" style="margin-top:14px;">现有版本</div>
                        <div class="row-card" style="flex-direction: column; align-items: flex-start; gap: 12px;">
                            <h3 style="margin:0; color:var(--text-main);">pickcat PRO V1.4.0.2</h3>
                            <p style="margin:0; font-size:13px; color:var(--text-muted); line-height:1.6;">
                                基于社区版定制的个人增强版：液态玻璃主题、苹果式动效，<br>
                                支持站点 Logo 替换与自定义背景。由 Helencpu 独立维护。
                            </p>
                            <div style="display:flex; flex-direction:column; gap:6px;">
                                <a href="https://github.com/Helencpu/pickcat-plus-liquid-glass" target="_blank" rel="noopener" style="color:var(--primary); font-size:13px; text-decoration:none;">👉 访问 GitHub 仓库</a>
                                <a href="${SITE_ORIGIN}/profile/01a11126-ecda-7e6a-a069-0e077f82f8f5" target="_blank" rel="noopener" style="color:var(--primary); font-size:13px; text-decoration:none;">🐾 我的 PICKCAT 主页</a>
                            </div>
                        </div>
                        <div class="section-title" style="margin-top:14px;">更新检测</div>
                        <div class="row-card" style="flex-direction: column; align-items: stretch; gap: 10px;">
                            <div style="display:flex; align-items:center; gap:10px;">
                                <div class="row-info" style="flex:1; min-width:0;">
                                    <div class="row-title">自动检测更新</div>
                                    <div class="row-desc">读取社区更新帖里的版本号，和当前版本比较（每 6 小时最多一次）</div>
                                </div>
                                <label class="toggle-switch">
                                    <input type="checkbox" id="updateAutoToggle">
                                    <span class="toggle-slider"></span>
                                </label>
                            </div>
                            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                <button id="updateCheckBtn" class="btn-secondary" style="flex:none;">立即检测</button>
                                <button id="updateDownloadBtn" class="btn-secondary" style="display:none; flex:none;">一键下载</button>
                                <span id="updateStatus" class="row-desc" style="flex:1; min-width:120px;">尚未检测</span>
                            </div>
                            <a href="${SITE_ORIGIN}/forum/post/01a114db-5507-7fb6-8fba-471fc74646d0" target="_blank" rel="noopener" style="font-size:12px; color:var(--primary); text-decoration:none;">查看更新帖 →</a>
                        </div>
                        <div class="section-title" style="margin-top:14px;">设置包</div>
                        <div class="row-card" style="flex-direction: column; align-items: stretch; gap: 10px;">
                            <div class="row-info">
                                <div class="row-title">导出 / 导入设置</div>
                                <div class="row-desc">把开关、主题、快捷键、输入增强、字体与扩展包选择、自定义背景和 Logo 图片一起打包成一个 JSON；换电脑时导入即可，不用逐项重开</div>
                            </div>
                            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                <button id="exportSettingsBtn" class="btn-secondary" style="flex:1; min-width:120px;">⬇️ 导出设置</button>
                                <button id="importSettingsBtn" class="btn-secondary" style="flex:1; min-width:120px;">⬆️ 导入设置</button>
                            </div>
                            <input id="importSettingsFile" type="file" accept=".json,application/json" style="display:none;">
                            <span id="settingsPackStatus" class="row-desc" style="min-height:16px;">尚未导出 / 导入</span>
                        </div>
                        <div style="margin-top:16px; width:100%; display:flex; gap:8px;">
                            <button id="resetAllBtn" style="flex:1; padding:10px; background:#ef4444; color:white; border:none; border-radius:8px; cursor:pointer; font:inherit;">🔄 重置所有设置</button>
                            <button id="resetCancelBtn" style="display:none; padding:10px 14px; background:transparent; color:var(--text-muted); border:1px solid var(--border); border-radius:8px; cursor:pointer; font:inherit;">取消</button>
                        </div>
                        <div id="replayOnboardCard" role="button" tabindex="0" style="margin-top:14px; width:100%; box-sizing:border-box; display:flex; align-items:center; gap:14px; padding:14px 16px; border-radius:14px; cursor:pointer; user-select:none;
                             background:linear-gradient(135deg, var(--accent-ring-soft), transparent); border:1px solid var(--accent-ring);
                             box-shadow:0 6px 20px var(--accent-ring-soft), inset 0 1px 0 rgba(255,255,255,0.45);
                             transition:transform .22s cubic-bezier(.32,.72,0,1), box-shadow .22s ease, border-color .22s ease;">
                            <div style="width:38px; height:38px; border-radius:12px; display:flex; align-items:center; justify-content:center; font-size:19px; flex:none;
                                 background:linear-gradient(180deg,var(--accent-hi),var(--accent)); box-shadow:0 6px 16px var(--accent-shadow);">🎓</div>
                            <div style="flex:1; min-width:0; text-align:left;">
                                <div style="font-size:14px; font-weight:700; color:var(--text-main); line-height:1.4;">再看一遍新手引导</div>
                                <div style="font-size:12px; color:var(--text-muted); line-height:1.5; margin-top:2px;">再走一遍功能介绍，结尾有粒子合成动画</div>
                            </div>
                            <div style="flex:none; width:26px; height:26px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:15px; font-weight:700; color:#fff;
                                 background:linear-gradient(180deg,var(--accent-hi),var(--accent)); box-shadow:0 4px 12px var(--accent-shadow);">›</div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `;

    const floatingBall = shadow.getElementById('floating-ball');
    const panel = shadow.getElementById('settings-panel');
    const closeBtn = shadow.getElementById('close-panel');
    const hoverZone = shadow.getElementById('hover-zone');

    /* ---------- 拓展包 ---------- */
    try { packMount(shadow); } catch (e) { /* ignore */ }

    /* ---------- 悬浮球：可拖动 + 位置记忆 ---------- */
    const BALL_KEY = 'pickcatBallPos';
    const BALL_SIZE = 50;
    const BALL_GAP = 8;
    let ballPos = null;
    let dragState = null;

    function clampBall(x, y) {
        const maxX = Math.max(BALL_GAP, window.innerWidth - BALL_SIZE - BALL_GAP);
        const maxY = Math.max(BALL_GAP, window.innerHeight - BALL_SIZE - BALL_GAP);
        return {
            x: Math.min(Math.max(BALL_GAP, Number(x) || 0), maxX),
            y: Math.min(Math.max(BALL_GAP, Number(y) || 0), maxY)
        };
    }

    function updatePanelSide() {
        const cx = (ballPos ? ballPos.x : window.innerWidth) + BALL_SIZE / 2;
        panel.classList.toggle('panel-left', cx < window.innerWidth / 2);
    }

    function applyBallPos(p) {
        hoverZone.style.left = p.x + 'px';
        hoverZone.style.top = p.y + 'px';
        hoverZone.style.right = 'auto';
        hoverZone.style.transform = 'none';
        updatePanelSide();
    }

    function defaultBallPos() {
        return clampBall(window.innerWidth - BALL_SIZE - BALL_GAP, window.innerHeight / 2 - BALL_SIZE / 2);
    }

    function openPanel() {
        updatePanelSide();
        panel.classList.add('open');
        hoverZone.style.display = 'none';
    }

    hoverZone.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const rect = hoverZone.getBoundingClientRect();
        dragState = {
            id: e.pointerId,
            offX: e.clientX - rect.left,
            offY: e.clientY - rect.top,
            startX: e.clientX,
            startY: e.clientY,
            moved: false
        };
        try { hoverZone.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
        e.preventDefault();
    });

    // 移动/抬起挂在 window 上：即使指针飞快跑出球外（甚至没拿到 capture）也不会掉
    window.addEventListener('pointermove', (e) => {
        if (!dragState || dragState.id !== e.pointerId) return;
        if (!dragState.moved) {
            if (Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY) < 4) return;
            dragState.moved = true;
            hoverZone.classList.add('dragging');
        }
        ballPos = clampBall(e.clientX - dragState.offX, e.clientY - dragState.offY);
        applyBallPos(ballPos);
    });

    function endDrag(e) {
        if (!dragState || dragState.id !== e.pointerId) return;
        const moved = dragState.moved;
        dragState = null;
        hoverZone.classList.remove('dragging');
        try { hoverZone.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }

        // 没拖动 = 点击，开面板
        if (!moved) {
            openPanel();
            return;
        }
        // 松手时贴近左右边缘就吸住，避免球半挂在屏幕外
        if (ballPos) {
            if (ballPos.x <= 40) ballPos.x = BALL_GAP;
            else if (ballPos.x >= window.innerWidth - BALL_SIZE - 40) ballPos.x = window.innerWidth - BALL_SIZE - BALL_GAP;
            if (ballPos.y <= 40) ballPos.y = BALL_GAP;
            else if (ballPos.y >= window.innerHeight - BALL_SIZE - 40) ballPos.y = window.innerHeight - BALL_SIZE - BALL_GAP;
            ballPos = clampBall(ballPos.x, ballPos.y);
            applyBallPos(ballPos);
            try { chrome.storage.local.set({ [BALL_KEY]: ballPos }); } catch (err) { /* 忽略 */ }
        }
    }

    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);

    window.addEventListener('resize', () => {
        if (!ballPos) return;
        ballPos = clampBall(ballPos.x, ballPos.y);
        applyBallPos(ballPos);
    });

    // 恢复上次拖到的位置；第一次用就贴右边中间（和以前一样的位置）
    try {
        chrome.storage.local.get([BALL_KEY], (res) => {
            if (dragState) return; // 用户已经开始拖了，别用旧坐标覆盖
            const saved = res && res[BALL_KEY];
            ballPos = (saved && typeof saved.x === 'number' && typeof saved.y === 'number')
                ? clampBall(saved.x, saved.y)
                : defaultBallPos();
            applyBallPos(ballPos);
        });
    } catch (err) {
        ballPos = defaultBallPos();
        applyBallPos(ballPos);
    }

    closeBtn.addEventListener('click', () => {
        panel.classList.remove('open');
        setTimeout(() => { hoverZone.style.display = 'flex'; }, 300); 
    });

    const navItems = shadow.querySelectorAll('.nav-item');
    const tabContents = shadow.querySelectorAll('.tab-content');
    const navIndicator = shadow.querySelector('.nav-indicator');
    const panelThemeOpts = shadow.querySelectorAll('.theme-opt[data-theme]');
    const panelAccentOpts = shadow.querySelectorAll('.accent-opt[data-accent]');
    let panelThemeNow = 'glass';
    let panelAccentNow = 'red';

    function syncNavIndicator() {
        if (!navIndicator) return;
        const active = shadow.querySelector('.nav-item.active');
        if (!active) return;
        const h = 24;
        navIndicator.style.height = h + 'px';
        navIndicator.style.top = (active.offsetTop + (active.offsetHeight - h) / 2) + 'px';
    }

    function applyPanelTheme(theme, accent) {
        const minimal = theme === 'minimal';
        panelThemeNow = minimal ? 'minimal' : 'glass';
        panelAccentNow = accent === 'blue' ? 'blue' : 'red';
        panel.classList.toggle('minimal', minimal);
        panel.classList.toggle('accent-blue', minimal && panelAccentNow === 'blue');
        panelThemeOpts.forEach((o) => {
            o.classList.toggle('active', (o.dataset.theme === 'minimal') === minimal);
        });
        panelAccentOpts.forEach((o) => {
            o.classList.toggle('active', (o.dataset.accent === 'blue') === (panelAccentNow === 'blue'));
        });
        const accentCard = shadow.getElementById('accentCard');
        if (accentCard) accentCard.classList.toggle('disabled-area', !minimal);
        requestAnimationFrame(syncNavIndicator);
    }

    panelThemeOpts.forEach((opt) => {
        opt.addEventListener('click', () => {
            const theme = opt.dataset.theme === 'minimal' ? 'minimal' : 'glass';
            applyPanelTheme(theme, panelAccentNow);
            try { chrome.storage.local.set({ pickcatPanelTheme: theme }); } catch (e) { /* ignore */ }
        });
    });

    panelAccentOpts.forEach((opt) => {
        opt.addEventListener('click', () => {
            const accent = opt.dataset.accent === 'blue' ? 'blue' : 'red';
            applyPanelTheme(panelThemeNow, accent);
            try { chrome.storage.local.set({ pickcatPanelAccent: accent }); } catch (e) { /* ignore */ }
        });
    });

    // ---- 自定义快捷键界面 ----
    const hotkeyListEl = shadow.getElementById('hotkeyList');
    const hkDraftCombo = shadow.getElementById('hkDraftCombo');
    const hkDraftType = shadow.getElementById('hkDraftType');
    const hkDraftText = shadow.getElementById('hkDraftText');
    const hkDraftFn = shadow.getElementById('hkDraftFn');
    const hkDraftOk = shadow.getElementById('hkDraftOk');
    let hotkeyDraft = [];
    let hkSeq = 0;
    let hkPendingCombo = '';

    function hkFnLabel(fnId) {
        const f = HOTKEY_FUNCS.find((x) => x.id === fnId);
        return f ? f.label : '未选择功能';
    }

    function hkPersist() {
        const list = hotkeyDraft.filter((it) => it && it.combo).map((it) => Object.assign({}, it));
        customHotkeys = list;
        try { chrome.storage.local.set({ pickcatHotkeys: list }); } catch (e) { /* ignore */ }
    }

    function hkRecord(el, done) {
        if (el.__recording) return;
        el.__recording = true;
        el.classList.add('recording');
        const prevText = el.textContent;
        el.textContent = '按下组合键…';
        try { el.focus(); } catch (e) { /* ignore */ }
        const stop = () => {
            el.__recording = false;
            el.removeEventListener('keydown', onKey, true);
            el.classList.remove('recording');
            try { el.blur(); } catch (e) { /* ignore */ }
        };
        const onKey = (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Escape') { el.textContent = prevText; stop(); return; }
            if (hotkeyIsModifierOnly(e)) { el.textContent = '再按主键…'; return; }
            const combo = hotkeyComboFromEvent(e);
            if (!combo || combo.indexOf('+') < 0) { el.textContent = '需带 Ctrl/Alt/Shift/Cmd'; return; }
            stop();
            done(combo);
        };
        el.addEventListener('keydown', onKey, true);
    }

    function hkSyncDraftType() {
        const isToggle = hkDraftType && hkDraftType.value === 'toggle';
        if (hkDraftText) hkDraftText.style.display = isToggle ? 'none' : 'block';
        if (hkDraftFn) hkDraftFn.style.display = isToggle ? 'block' : 'none';
        if (isToggle && hkDraftFn && !hkDraftFn.options.length) {
            HOTKEY_FUNCS.forEach((f) => {
                const o = document.createElement('option');
                o.value = f.id;
                o.textContent = f.label;
                hkDraftFn.appendChild(o);
            });
        }
    }

    function hkResetDraft() {
        hkPendingCombo = '';
        if (hkDraftCombo) hkDraftCombo.textContent = '点击录制快捷键';
        if (hkDraftText) hkDraftText.value = '';
        if (hkDraftType) hkDraftType.value = 'fill';
        hkSyncDraftType();
    }

    function hkSummaryText(rule) {
        return rule.type === 'toggle'
            ? ('开关：' + hkFnLabel(rule.fn))
            : ('填充：' + (rule.text ? rule.text : '（内容为空）'));
    }

    function hkEditRule(rule) {
        hkPendingCombo = rule.combo || '';
        if (hkDraftCombo) hkDraftCombo.textContent = rule.combo || '点击录制快捷键';
        if (hkDraftType) hkDraftType.value = rule.type === 'toggle' ? 'toggle' : 'fill';
        hkSyncDraftType();
        if (rule.type === 'toggle') {
            if (hkDraftFn) hkDraftFn.value = rule.fn || HOTKEY_FUNCS[0].id;
        } else if (hkDraftText) {
            hkDraftText.value = rule.text || '';
        }
        hotkeyDraft = hotkeyDraft.filter((it) => it !== rule);
        hkPersist();
        hkRender();
    }

    function hkRender() {
        if (!hotkeyListEl) return;
        hotkeyListEl.innerHTML = '';
        if (!hotkeyDraft.length) {
            const empty = document.createElement('div');
            empty.className = 'hk-empty';
            empty.textContent = '还没有快捷键，在下面设置好后点「确定添加」。';
            hotkeyListEl.appendChild(empty);
            return;
        }
        hotkeyDraft.forEach((rule) => {
            const item = document.createElement('div');
            item.className = 'hk-item';

            const line = document.createElement('div');
            line.className = 'hk-line';

            const chip = document.createElement('span');
            chip.className = 'hk-combo';
            chip.textContent = rule.combo || '未设置';
            chip.title = '点击重新录制这个快捷键';
            chip.tabIndex = 0;
            chip.addEventListener('click', () => hkRecord(chip, (combo) => {
                const dup = hotkeyDraft.find((it) => it !== rule && it.combo === combo);
                if (dup) { showToast('⚠️ 该快捷键已被占用'); hkRender(); return; }
                rule.combo = combo;
                hkPersist();
                hkRender();
                showToast('✅ 已改为 ' + combo);
            }));

            const sum = document.createElement('span');
            sum.className = 'hk-sum';
            sum.textContent = hkSummaryText(rule);
            sum.title = '点击载入编辑';
            sum.addEventListener('click', () => hkEditRule(rule));

            const del = document.createElement('button');
            del.className = 'hk-del';
            del.textContent = '删除';
            del.addEventListener('click', () => {
                hotkeyDraft = hotkeyDraft.filter((it) => it !== rule);
                hkPersist();
                hkRender();
            });

            line.appendChild(chip);
            line.appendChild(sum);
            line.appendChild(del);
            item.appendChild(line);
            hotkeyListEl.appendChild(item);
        });
    }

    if (hkDraftCombo) {
        hkDraftCombo.addEventListener('click', () => hkRecord(hkDraftCombo, (combo) => {
            hkPendingCombo = combo;
            hkDraftCombo.textContent = combo;
        }));
    }
    if (hkDraftType) hkDraftType.addEventListener('change', hkSyncDraftType);

    if (hkDraftOk) {
        hkDraftOk.addEventListener('click', () => {
            if (!hkPendingCombo) { showToast('⚠️ 先点左侧录制一个快捷键'); return; }
            const type = hkDraftType && hkDraftType.value === 'toggle' ? 'toggle' : 'fill';
            if (type === 'fill' && !(hkDraftText && hkDraftText.value.trim())) {
                showToast('⚠️ 请填写要填充的内容');
                return;
            }
            if (hotkeyDraft.some((it) => it.combo === hkPendingCombo)) {
                showToast('⚠️ 该快捷键已被占用');
                return;
            }
            hkSeq += 1;
            hotkeyDraft.push({
                id: 'hk' + Date.now().toString(36) + hkSeq,
                type: type,
                combo: hkPendingCombo,
                text: type === 'fill' ? hkDraftText.value : '',
                fn: type === 'toggle' ? ((hkDraftFn && hkDraftFn.value) || HOTKEY_FUNCS[0].id) : ''
            });
            hkPersist();
            hkRender();
            showToast('✅ 已添加 ' + hkPendingCombo);
            hkResetDraft();
        });
    }

    hkSyncDraftType();
    try {
        chrome.storage.local.get([HOTKEYS_KEY], (res) => {
            const list = res && res[HOTKEYS_KEY];
            hotkeyDraft = Array.isArray(list) ? list.map((it) => Object.assign({}, it)) : [];
            hkRender();
        });
    } catch (e) { hkRender(); }

    navItems.forEach(item => {
        item.addEventListener('click', () => {
            navItems.forEach(i => i.classList.remove('active'));
            tabContents.forEach(c => c.classList.remove('active'));
            item.classList.add('active');
            shadow.getElementById(item.dataset.tab).classList.add('active');
            syncNavIndicator();
            if (item.dataset.tab === 'tab-workshop') {
                try { Workshop.onTabOpen(); } catch (e) { /* 工坊尚未挂载时忽略 */ }
            }
            if (item.dataset.tab === 'tab-summary') sumOnTabOpen();
        });
    });

    const bgInput = shadow.getElementById('bgInput');
    const saveBgBtn = shadow.getElementById('saveBgBtn');
    const bgFileUpload = shadow.getElementById('bgFileUpload');
    const uploadBgBtn = shadow.getElementById('uploadBgBtn');
    const clearBgBtn = shadow.getElementById('clearBgBtn');
    const bgMediaStatus = shadow.getElementById('bgMediaStatus');
    const maskToggle = shadow.getElementById('maskToggle');
    const glassSiteToggle = shadow.getElementById('glassSiteToggle');
    const glassStyleArea = shadow.getElementById('glassStyleArea');
    const glassStyleItems = shadow.querySelectorAll('#glassStyleGrid .cursor-item');
    const bgBlurToggle = shadow.getElementById('bgBlurToggle');
    const motionToggle = shadow.getElementById('motionToggle');
    const postPopupToggle = shadow.getElementById('postPopupToggle');
    const bellPreviewToggle = shadow.getElementById('bellPreviewToggle');
    const aiBadgeToggle = shadow.getElementById('aiBadgeToggle');
    const aiHideToggle = shadow.getElementById('aiHideToggle');
    const aiImageToggle = shadow.getElementById('aiImageToggle');
    const aiThresholdSel = shadow.getElementById('aiThresholdSel');
    const aiClearBlockedBtn = shadow.getElementById('aiClearBlockedBtn');
    const aiBlockedState = shadow.getElementById('aiBlockedState');

    const logoInput = shadow.getElementById('logoInput');
    const saveLogoBtn = shadow.getElementById('saveLogoBtn');
    const logoFileUpload = shadow.getElementById('logoFileUpload');
    const uploadLogoBtn = shadow.getElementById('uploadLogoBtn');
    const clearLogoBtn = shadow.getElementById('clearLogoBtn');
    const logoReplaceToggle = shadow.getElementById('logoReplaceToggle');
    const logoConfigCard = shadow.getElementById('logoConfigCard');
    const logoState = shadow.getElementById('logoState');
    const logoSplitToggle = shadow.getElementById('logoSplitToggle');
    const logoSplitArea = shadow.getElementById('logoSplitArea');
    const logoLightInput = shadow.getElementById('logoLightInput');
    const saveLogoLightBtn = shadow.getElementById('saveLogoLightBtn');
    const logoLightFile = shadow.getElementById('logoLightFile');
    const uploadLogoLightBtn = shadow.getElementById('uploadLogoLightBtn');
    const clearLogoLightBtn = shadow.getElementById('clearLogoLightBtn');
    const logoLightState = shadow.getElementById('logoLightState');
    const logoDarkInput = shadow.getElementById('logoDarkInput');
    const saveLogoDarkBtn = shadow.getElementById('saveLogoDarkBtn');
    const logoDarkFile = shadow.getElementById('logoDarkFile');
    const uploadLogoDarkBtn = shadow.getElementById('uploadLogoDarkBtn');
    const clearLogoDarkBtn = shadow.getElementById('clearLogoDarkBtn');
    const logoDarkState = shadow.getElementById('logoDarkState');
    
    const hideCatToggle = shadow.getElementById('hideCatToggle');
    const kitten4Toggle = shadow.getElementById('kitten4Toggle');
    const shortcutPicker = shadow.getElementById('shortcutPicker');
    const shortcutBoxes = shortcutPicker ? Array.prototype.slice.call(shortcutPicker.querySelectorAll('input[data-sc]')) : [];
    const widgetSettingsBtn = shadow.getElementById('widgetSettingsBtn');
    const categoryListToggle = shadow.getElementById('categoryListToggle');
    const creationGridToggle = shadow.getElementById('creationGridToggle');
    const cursorItems = shadow.querySelectorAll('.cursor-item');
    const customCursorFile = shadow.getElementById('customCursorFile');

    const suffixEnableToggle = shadow.getElementById('suffixEnableToggle');
    const suffixSettingsArea = shadow.getElementById('suffix-settings-area');
    const suffixListEl = shadow.getElementById('suffixList');
    const newSuffixInput = shadow.getElementById('newSuffixInput');
    const addSuffixBtn = shadow.getElementById('addSuffixBtn');
    const suffixMode = shadow.getElementById('suffixMode');
    const randomToggle = shadow.getElementById('randomToggle');
    const replaceEnableToggle = shadow.getElementById('replaceEnableToggle');
    const replaceSettingsArea = shadow.getElementById('replace-settings-area');
    const replaceListEl = shadow.getElementById('replaceList');
    const replaceFromInput = shadow.getElementById('replaceFromInput');
    const replaceToInput = shadow.getElementById('replaceToInput');
    const addReplaceBtn = shadow.getElementById('addReplaceBtn');
    const replaceRandomToggle = shadow.getElementById('replaceRandomToggle');
    const sumTopEl = shadow.getElementById('sumTop');
    const sumStatusEl = shadow.getElementById('sumStatus');
    const sumDetailEl = shadow.getElementById('sumDetail');
    const sumHistoryEl = shadow.getElementById('sumHistory');
    const sumNowBtn = shadow.getElementById('sumNowBtn');
    const sumLastBtn = shadow.getElementById('sumLastBtn');
    const sumRefreshBtn = shadow.getElementById('sumRefreshBtn');
    const resetAllBtn = shadow.getElementById('resetAllBtn');

    // ★ 插件接管设置：置灰 + 「🔒 由 X 接管」标签，点标签当场释放
    function lockTargets() {
        return [
            { key: 'pickcatBgUrl', els: [bgInput, saveBgBtn, uploadBgBtn] },
            { key: 'pickcatBgBase64', els: [bgInput, saveBgBtn, uploadBgBtn], quiet: true },
            { key: 'pickcatBgMedia', els: [bgInput, saveBgBtn, uploadBgBtn, clearBgBtn], quiet: true },
            { key: 'pickcatLogo', els: [logoInput, saveLogoBtn, uploadLogoBtn] },
            { key: 'pickcatMaskEnabled', els: [maskToggle] },
            { key: 'pickcatHideCat', els: [hideCatToggle] },
            { key: 'pickcatKitten4', els: [kitten4Toggle] },
            { key: 'pickcatCategoryList', els: [categoryListToggle] },
            { key: 'pickcatCreationGrid', els: [creationGridToggle] },
            { key: 'pickcatCursor', els: Array.prototype.slice.call(cursorItems) },
            { key: 'pickcatCustomCursor', els: [customCursorFile], quiet: true }
        ];
    }

    // 只还原「被接管置灰」的控件，别把 refreshPanelUI 自己加上的禁用状态一起放开
    const claimDisabled = new Set();

    function applyClaimLocks(claims) {
        const defs = lockTargets();
        defs.forEach((d) => {
            d.els.forEach((el) => {
                if (el && claimDisabled.has(el)) {
                    el.disabled = false;
                    el.removeAttribute('title');
                    claimDisabled.delete(el);
                }
            });
            const row = d.els[0] && d.els[0].closest ? d.els[0].closest('.row-card') : null;
            if (row) { row.style.opacity = ''; row.classList.remove('locked-row'); }
        });
        shadow.querySelectorAll('.ws-lock-tag').forEach((n) => n.remove());

        Object.keys(claims || {}).forEach((key) => {
            const arr = claims[key];
            if (!Array.isArray(arr) || !arr.length) return;
            const rec = arr[arr.length - 1] || {};
            const who = rec.name || rec.id || '插件';
            defs.filter((d) => d.key === key).forEach((d) => {
                d.els.forEach((el) => {
                    if (!el) return;
                    el.disabled = true;
                    el.title = '该项正被「' + who + '」接管，卸载该插件后自动恢复';
                    claimDisabled.add(el);
                });
                const row = d.els[0] && d.els[0].closest ? d.els[0].closest('.row-card') : null;
                if (row) { row.style.opacity = '0.6'; row.classList.add('locked-row'); }
                if (d.quiet) return;
                const anchor = row || (d.els[0] && d.els[0].parentElement);
                if (!anchor || anchor.querySelector('.ws-lock-tag')) return;
                const tag = document.createElement('span');
                tag.className = 'ws-lock-tag';
                tag.textContent = '🔒 由「' + who + '」接管 · 点此释放';
                tag.title = '点击立即释放该设置；插件可能显示异常，可在创意工坊重新安装';
                tag.addEventListener('click', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    releaseClaim(key, rec.id);
                });
                anchor.appendChild(tag);
            });
        });
    }

    function refreshPanelUI() {
        chrome.storage.local.get(null, (res) => {
            applyPanelTheme(res.pickcatPanelTheme === 'minimal' ? 'minimal' : 'glass', res.pickcatPanelAccent === 'blue' ? 'blue' : 'red');
            if (res.pickcatBgBase64) {
                bgInput.value = '已加载本地图片';
                bgInput.disabled = true;
            } else if (res.pickcatBgUrl) {
                bgInput.value = res.pickcatBgUrl;
                bgInput.disabled = false;
            } else {
                bgInput.value = '';
                bgInput.disabled = false;
            }
            const bgMedia = bgMediaParse(res.pickcatBgMedia);
            if (bgMedia) {
                // 动态背景占着背景位：输入框显示它，别再显示静态图的值
                bgInput.value = bgMedia.src === 'idb'
                    ? ('已加载本地' + (bgMedia.kind === 'video' ? '视频' : 'GIF') + (bgMedia.name ? '：' + bgMedia.name : ''))
                    : (bgMedia.url || '');
                bgInput.disabled = bgMedia.src === 'idb';
            }
            if (bgMediaStatus) {
                bgMediaStatus.textContent = !bgMedia
                    ? '当前：静态图片 · 支持静态图、GIF 和 mp4 / webm 视频；动图与视频会铺满全屏自动循环（视频静音）'
                    : '当前：' + (bgMedia.kind === 'video' ? '🎬 视频' : '🎞️ GIF') +
                      (bgMedia.src === 'idb' ? '（本地文件，仅本机可用）' : '（直链）') +
                      (bgMedia.size ? ' · ' + (bgMedia.size / 1048576).toFixed(1) + ' MB' : '') +
                      ' · 全屏循环播放中';
            }
            const fillLogo = (input, stateEl, val) => {
                if (!input) return;
                const isData = String(val || '').startsWith('data:');
                input.value = isData ? '已加载本地图片' : (val || '');
                input.disabled = isData;
                if (stateEl) stateEl.textContent = logoValueText(val);
            };
            fillLogo(logoInput, logoState, res.pickcatLogo);
            fillLogo(logoLightInput, logoLightState, res.pickcatLogoLight);
            fillLogo(logoDarkInput, logoDarkState, res.pickcatLogoDark);
            logoSplitToggle.checked = res.pickcatLogoSplit === true;
            if (logoSplitArea) logoSplitArea.style.display = res.pickcatLogoSplit === true ? 'flex' : 'none';
            logoReplaceToggle.checked = res.pickcatLogoOn !== false;
            if (logoConfigCard) {
                const off = res.pickcatLogoOn === false;
                logoConfigCard.classList.toggle('disabled-area', off);
                logoConfigCard.querySelectorAll('input, button').forEach((el) => { el.disabled = off; });
                if (logoSplitArea) logoSplitArea.classList.toggle('disabled-area', off);
            }
            maskToggle.checked = res.pickcatMaskEnabled === true;
            postPopupToggle.checked = res.pickcatPostPopup !== false;
            bellPreviewToggle.checked = res.pickcatBellPreview === true;
            if (aiBadgeToggle) aiBadgeToggle.checked = res.pickcatAiBadge !== false;
            if (aiHideToggle) aiHideToggle.checked = res.pickcatAiHide === true;
        if (aiImageToggle) {
            aiImageToggle.checked = res.pickcatAiImage !== false;
            aiImageToggle.disabled = false;
        }
            if (aiThresholdSel) aiThresholdSel.value = String(Number(res.pickcatAiThreshold) || 75);
            if (aiBlockedState) {
                const bp = Array.isArray(res.pickcatAiBlockedPosts) ? res.pickcatAiBlockedPosts.length : 0;
                const ba = Array.isArray(res.pickcatAiBlockedAuthors) ? res.pickcatAiBlockedAuthors.length : 0;
                aiBlockedState.textContent = '已屏蔽 ' + bp + ' 条帖子 / ' + ba + ' 位作者（点此全部恢复）';
            }
            hideCatToggle.checked = res.pickcatHideCat === true;


            if (shortcutPicker) {
                shortcutPicker.classList.toggle('on', res.pickcatKitten4 === true);
                let set = CREATION_SHORTCUT_TITLES;
                try {
                    const parsed = JSON.parse(res.pickcatShortcutSet || '[]');
                    if (Array.isArray(parsed)) set = parsed;
                } catch (e) { /* 用默认全选 */ }
                shortcutBoxes.forEach((box) => {
                    box.checked = set.indexOf(box.getAttribute('data-sc')) >= 0;
                    box.disabled = res.pickcatKitten4 !== true;
                });
            }
            categoryListToggle.checked = res.pickcatCategoryList === true;
            creationGridToggle.checked = res.pickcatCreationGrid === true;

            let currentCursor = res.pickcatCursor || 'default';
            cursorItems.forEach(item => {
                if (item.dataset.val === currentCursor) item.classList.add('active');
                else item.classList.remove('active');
            });

            const curGlassStyle = res.pickcatGlassStyle === 'clear' ? 'clear' : 'frosted';
            glassStyleItems.forEach((item) => {
                if (item.dataset.val === curGlassStyle) item.classList.add('active');
                else item.classList.remove('active');
            });
            if (glassSiteToggle) glassSiteToggle.checked = res.pickcatGlassSite === true;
            if (glassStyleArea) glassStyleArea.classList.toggle('disabled-area', res.pickcatGlassSite !== true);
            if (bgBlurToggle) bgBlurToggle.checked = res.pickcatBgBlur === true;
            if (motionToggle) motionToggle.checked = res.pickcatMotion === true;

            const isSuffixOn = res.pickcat_enabled === true;
            suffixEnableToggle.checked = isSuffixOn;
            if (isSuffixOn) {
                suffixSettingsArea.classList.remove('disabled-area');
            } else {
                suffixSettingsArea.classList.add('disabled-area');
            }

            suffixMode.value = res.pickcat_suffix_mode || 'line';
            randomToggle.checked = res.pickcat_random === true;
            
            const suffixes = res.pickcat_suffixes_v2 || [{ text: '喵', enabled: true }];
            suffixListEl.innerHTML = '';
            suffixes.forEach((item, index) => {
                const div = document.createElement('div');
                div.className = 'suffix-item';
                
                const label = document.createElement('label');
                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.checked = item.enabled;
                cb.addEventListener('change', (e) => {
                    const isRandom = randomToggle.checked;
                    const isChecked = e.target.checked;
                    if (isChecked && !isRandom) suffixes.forEach((s, i) => { if (i !== index) s.enabled = false; });
                    else if (!isChecked) {
                        if (!suffixes.some((s, i) => i !== index && s.enabled)) { e.target.checked = true; return alert('请至少保留一个后缀'); }
                    }
                    suffixes[index].enabled = isChecked;
                    chrome.storage.local.set({ [SUFFIXES_KEY]: suffixes });
                    refreshPanelUI();
                });
                
                const span = document.createElement('span');
                span.textContent = item.text;
                label.appendChild(cb);
                label.appendChild(span);
                
                const delBtn = document.createElement('button');
                delBtn.textContent = '×';
                delBtn.style.cssText = 'background:none; border:none; color:#ef4444; font-size:16px; cursor:pointer;';
                delBtn.onclick = () => {
                    const wasEnabled = suffixes[index].enabled;
                    suffixes.splice(index, 1);
                    if (wasEnabled && suffixes.length > 0 && !suffixes.some(s => s.enabled)) suffixes[0].enabled = true;
                    chrome.storage.local.set({ [SUFFIXES_KEY]: suffixes });
                    refreshPanelUI();
                };
                
                div.appendChild(label);
                div.appendChild(delBtn);
                suffixListEl.appendChild(div);
            });

            const rules = res[REPLACE_KEY] || [];
            const isReplaceOn = res[REPLACE_ENABLED_KEY] === true;
            replaceEnableToggle.checked = isReplaceOn;
            replaceSettingsArea.classList.toggle('disabled-area', !isReplaceOn);
            replaceRandomToggle.checked = res[REPLACE_RANDOM_KEY] === true;
            replaceListEl.innerHTML = '';
            if (rules.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'row-desc';
                empty.textContent = '还没有替换规则，添加一条试试';
                replaceListEl.appendChild(empty);
            }
            rules.forEach((item, index) => {
                const div = document.createElement('div');
                div.className = 'suffix-item';

                const label = document.createElement('label');
                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.checked = item.enabled !== false;
                cb.addEventListener('change', (e) => {
                    rules[index].enabled = e.target.checked;
                    chrome.storage.local.set({ [REPLACE_KEY]: rules });
                });

                const span = document.createElement('span');
                span.textContent = (item.from || '') + ' → ' + (item.to || '（删空）');
                span.style.cssText = 'margin-left:6px; word-break:break-all;';
                label.appendChild(cb);
                label.appendChild(span);

                const delBtn = document.createElement('button');
                delBtn.textContent = '×';
                delBtn.style.cssText = 'background:none; border:none; color:#ef4444; font-size:16px; cursor:pointer;';
                delBtn.onclick = () => {
                    rules.splice(index, 1);
                    chrome.storage.local.set({ [REPLACE_KEY]: rules });
                    refreshPanelUI();
                };

                div.appendChild(label);
                div.appendChild(delBtn);
                replaceListEl.appendChild(div);
            });

            applyClaimLocks(res[CLAIMS_KEY] || {});
        });
    }
    panelRefreshHook = refreshPanelUI;

    // ---------- 月度总结面板逻辑 ----------
    let sumHistory = [];
    let sumLoading = false;

    function sumStatus(text, isErr) {
        if (!sumStatusEl) return;
        sumStatusEl.textContent = text || '';
        sumStatusEl.style.color = isErr ? '#dc2626' : '';
    }
    function sumSetBusy(busy) {
        [sumNowBtn, sumLastBtn, sumRefreshBtn].forEach(function (b) {
            if (!b) return;
            b.disabled = busy;
            b.style.opacity = busy ? '0.55' : '';
        });
    }

    async function sumLoadTop() {
        if (!sumTopEl) return;
        try {
            const sess = await pcApiGet('/session');
            const u = (sess && (sess.user || sess)) || {};
            sumTopEl.textContent = '当前账号 @' + (u.username || '（未知）') + ' · 当前 Lv' + ((u.level && u.level.current) || '?') + ' · 数据来自站点接口，生成本月/上月总结不会发帖';
        } catch (e) {
            sumTopEl.textContent = e && e.status === 401
                ? '未登录：请先在站点登录，再回来生成总结'
                : '读取账号失败：' + (e && e.message || e);
        }
    }

    async function sumLoadHistory() {
        const store = await pcStorageGet([SUMMARY_KEY]);
        sumHistory = Array.isArray(store[SUMMARY_KEY]) ? store[SUMMARY_KEY] : [];
        pcRenderHistory(sumHistory, sumHistoryEl);
        return sumHistory;
    }

    async function sumGenerate(monthKey, partial, save) {
        if (sumLoading) return;
        sumLoading = true;
        sumSetBusy(true);
        sumStatus((partial ? '正在汇总本月截至今天的数据…' : '正在汇总 ' + pcMonthLabel(monthKey) + ' 的数据…'));
        try {
            const s = await pcBuildSummary(monthKey, { partial: partial });
            pcRenderSummary(s, sumDetailEl);
            if (save) {
                await pcSaveMonthly(s);
                await sumLoadHistory();
                pcNotifySummary(s);
            }
            const st = s.stats || {};
            sumStatus('已生成 ' + s.label + (partial ? '（截至今天）' : '') + '：被@' + (st.mentions || 0)
                + '、被回复' + (st.replies || 0) + '、被赞' + (st.likes || 0) + '、发帖' + (st.posts || 0)
                + (save ? '，已写入历史记录' : ''));
            if (s.warnings && s.warnings.length) sumStatus('部分数据读取失败：' + s.warnings.join('、'), true);
        } catch (e) {
            sumStatus((e && e.message) || '生成失败，请稍后再试', true);
        } finally {
            sumLoading = false;
            sumSetBusy(false);
        }
    }

    if (sumNowBtn) sumNowBtn.addEventListener('click', function () { sumGenerate(pcMonthKey(new Date()), true, false); });
    if (sumLastBtn) sumLastBtn.addEventListener('click', function () { sumGenerate(pcPrevMonthKey(), false, true); });
    if (sumRefreshBtn) sumRefreshBtn.addEventListener('click', function () {
        sumLoadTop();
        sumLoadHistory();
        sumStatus('已刷新');
    });

    let sumTabLoaded = false;
    function sumOnTabOpen() {
        if (!sumTabLoaded) { sumTabLoaded = true; sumLoadTop(); sumLoadHistory(); }
        else sumLoadHistory();
    }

    function sumShowTab() {
        navItems.forEach(function (i) { i.classList.remove('active'); });
        tabContents.forEach(function (c) { c.classList.remove('active'); });
        const nav = shadow.querySelector('.nav-item[data-tab="tab-summary"]');
        const tab = shadow.getElementById('tab-summary');
        if (nav) nav.classList.add('active');
        if (tab) tab.classList.add('active');
        syncNavIndicator();
    }

    function sumOpenMonth(monthKey, note) {
        panel.classList.add('open');
        sumShowTab();
        sumLoadTop();
        sumLoadHistory().then(function (list) {
            const s = list.find(function (x) { return x && x.month === monthKey; });
            if (s) {
                pcRenderSummary(s, sumDetailEl);
                sumStatus(note || ('正在查看 ' + s.label + ' 的总结'));
            } else {
                sumStatus('历史里没有 ' + pcMonthLabel(monthKey) + ' 的总结，可点「总结上个月」重新生成');
            }
        });
    }

    function sumHandleHash() {
        const m = String(location.hash || '').match(/^#pickcat-summary-(\d{4}-\d{2})/);
        if (!m) return false;
        sumOpenMonth(m[1]);
        return true;
    }
    window.addEventListener('hashchange', function () { sumHandleHash(); });
    try {
        chrome.runtime.onMessage.addListener(function (msg) {
            if (msg && msg.type === 'pickcat-open-summary' && msg.month) {
                sumOpenMonth(String(msg.month), '从消息通知打开 ' + pcMonthLabel(String(msg.month)) + ' 总结');
            }
        });
    } catch (e) { /* 扩展重载期间上下文失效，忽略 */ }

    function saveState(key, val, needsReload = false) {
        chrome.storage.local.set({ [key]: val }, () => {
            if (needsReload) loadAllConfigs();
        });
    }

    maskToggle.addEventListener('change', (e) => saveState('pickcatMaskEnabled', e.target.checked, true));
    logoReplaceToggle.addEventListener('change', (e) => {
        if (logoConfigCard) {
            const off = !e.target.checked;
            logoConfigCard.classList.toggle('disabled-area', off);
            logoConfigCard.querySelectorAll('input, button').forEach((el) => { el.disabled = off; });
            if (logoSplitArea) logoSplitArea.classList.toggle('disabled-area', off);
        }
        saveState('pickcatLogoOn', e.target.checked, true);
    });
    glassSiteToggle.addEventListener('change', (e) => {
        if (glassStyleArea) glassStyleArea.classList.toggle('disabled-area', !e.target.checked);
        config.glassSite = e.target.checked;
        // 立刻重算一次，不等 storage 回调，切开关当场生效
        applyGlassSite(config.glassSite, config.bgUrl, config.bgBase64, config.glassStyle);
        saveState('pickcatGlassSite', e.target.checked, true);
    });
    glassStyleItems.forEach((item) => {
        item.addEventListener('click', () => {
            if (item.classList.contains('active')) return;
            glassStyleItems.forEach((i) => i.classList.remove('active'));
            item.classList.add('active');
            const next = item.dataset.val === 'clear' ? 'clear' : 'frosted';
            config.glassStyle = next;
            applyGlassSite(config.glassSite, config.bgUrl, config.bgBase64, next);
            saveState('pickcatGlassStyle', next, true);
        });
    });
    postPopupToggle.addEventListener('change', (e) => saveState('pickcatPostPopup', e.target.checked, true));
    if (bgBlurToggle) bgBlurToggle.addEventListener('change', (e) => saveState('pickcatBgBlur', e.target.checked, true));
    if (motionToggle) motionToggle.addEventListener('change', (e) => saveState('pickcatMotion', e.target.checked, true));
    bellPreviewToggle.addEventListener('change', (e) => saveState('pickcatBellPreview', e.target.checked, true));
    if (aiBadgeToggle) aiBadgeToggle.addEventListener('change', (e) => saveState('pickcatAiBadge', e.target.checked, false));
    if (aiHideToggle) aiHideToggle.addEventListener('change', (e) => saveState('pickcatAiHide', e.target.checked, false));
    if (aiImageToggle) aiImageToggle.addEventListener('change', (e) => saveState('pickcatAiImage', e.target.checked, false));
    if (aiThresholdSel) aiThresholdSel.addEventListener('change', (e) => saveState('pickcatAiThreshold', Number(e.target.value) || 75, false));
    if (aiClearBlockedBtn) aiClearBlockedBtn.addEventListener('click', () => {
        chrome.storage.local.set({ pickcatAiBlockedPosts: [], pickcatAiBlockedAuthors: [] }, () => {
            if (aiBlockedState) aiBlockedState.textContent = '已屏蔽 0 条帖子 / 0 位作者（点此全部恢复）';
        });
    });
    hideCatToggle.addEventListener('change', (e) => saveState('pickcatHideCat', e.target.checked, true));
    kitten4Toggle.addEventListener('change', (e) => {
        if (shortcutPicker) {
            shortcutPicker.classList.toggle('on', e.target.checked);
            shortcutBoxes.forEach((box) => { box.disabled = !e.target.checked; });
        }
        saveState('pickcatKitten4', e.target.checked, true);
    });
    shortcutBoxes.forEach((box) => {
        box.addEventListener('change', () => {
            const picked = shortcutBoxes.filter((b) => b.checked).map((b) => b.getAttribute('data-sc'));
            saveState('pickcatShortcutSet', JSON.stringify(picked), true);
        });
    });
    categoryListToggle.addEventListener('change', (e) => saveState('pickcatCategoryList', e.target.checked, true));
    creationGridToggle.addEventListener('change', (e) => saveState('pickcatCreationGrid', e.target.checked, true));


    if (widgetSettingsBtn) widgetSettingsBtn.addEventListener('click', () => openWidgetSettings());

    // ===== 更新检测 =====
    const updateAutoToggle = shadow.getElementById('updateAutoToggle');
    const updateCheckBtn = shadow.getElementById('updateCheckBtn');
    const updateDownloadBtn = shadow.getElementById('updateDownloadBtn');
    const updateStatusEl = shadow.getElementById('updateStatus');
    const UPDATE_AUTO_KEY = 'pickcatUpdateAuto';
    const UPDATE_INFO_KEY = 'pickcatUpdateInfo';
    let CUR_VER = '1.4.0.2';
    try { CUR_VER = chrome.runtime.getManifest().version || CUR_VER; } catch (e) { /* ignore */ }

    function updateSay(text, tone) {
        if (!updateStatusEl) return;
        updateStatusEl.textContent = text;
        updateStatusEl.style.color = tone === 'bad' ? '#d7263d' : (tone === 'ok' ? 'var(--accent)' : '');
    }

    async function runUpdateCheck(manual) {
        if (!updateCheckBtn) return;
        updateCheckBtn.disabled = true;
        updateSay('正在读取更新帖…');
        try {
            const info = await pcFetchLatestVersion();
            if (!info.version) {
                updateSay('更新帖里没找到版本号', 'bad');
                return;
            }
            // 远端帖子里可能只写三段（1.3.9）或带前缀，这里统一补成四段再比
            info.version = pcNormVer(info.version);
            const diff = pcCmpVer(info.version, CUR_VER);
            try { chrome.storage.local.set({ [UPDATE_INFO_KEY]: { latest: info.version, at: Date.now() } }); } catch (e) { }
            if (diff > 0) {
                updateSay('发现新版本 v' + info.version + '（当前 v' + CUR_VER + '）', 'bad');
                if (updateDownloadBtn) updateDownloadBtn.style.display = 'inline-block';
                if (manual) showToast('pickcat PRO 有新版本 v' + info.version + '，可在「关于」里一键下载');
            } else {
                updateSay('已是最新 v' + CUR_VER + '（' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + ' 检测）', 'ok');
                if (updateDownloadBtn) updateDownloadBtn.style.display = 'none';
            }
        } catch (e) {
            updateSay('检测失败：' + ((e && e.message) || e), 'bad');
        } finally {
            updateCheckBtn.disabled = false;
        }
    }

    if (updateCheckBtn) updateCheckBtn.addEventListener('click', () => runUpdateCheck(true));
    if (updateDownloadBtn) updateDownloadBtn.addEventListener('click', () => window.open(PC_UPDATE_ZIP, '_blank'));
    if (updateAutoToggle) {
        updateAutoToggle.addEventListener('change', () => {
            try { chrome.storage.local.set({ [UPDATE_AUTO_KEY]: updateAutoToggle.checked }); } catch (e) { }
        });
    }
    try {
        chrome.storage.local.get([UPDATE_AUTO_KEY, UPDATE_INFO_KEY], (res) => {
            const auto = res[UPDATE_AUTO_KEY] !== false;
            if (updateAutoToggle) updateAutoToggle.checked = auto;
            const info = res[UPDATE_INFO_KEY];
            if (info && info.latest && pcCmpVer(info.latest, CUR_VER) > 0) {
                updateSay('发现新版本 v' + pcNormVer(info.latest) + '（当前 v' + pcNormVer(CUR_VER) + '）', 'bad');
                if (updateDownloadBtn) updateDownloadBtn.style.display = 'inline-block';
            }
            const stale = !info || Date.now() - (info.at || 0) > 6 * 60 * 60 * 1000;
            if (auto && stale) runUpdateCheck(false);
        });
    } catch (e) { /* ignore */ }


    
    suffixEnableToggle.addEventListener('change', (e) => {
        const isChecked = e.target.checked;
        if (isChecked) {
            suffixSettingsArea.classList.remove('disabled-area');
        } else {
            suffixSettingsArea.classList.add('disabled-area');
        }
        saveState('pickcat_enabled', isChecked);
    });
    
    randomToggle.addEventListener('change', (e) => saveState('pickcat_random', e.target.checked));
    suffixMode.addEventListener('change', (e) => saveState('pickcat_suffix_mode', e.target.value));

    replaceEnableToggle.addEventListener('change', (e) => {
        replaceSettingsArea.classList.toggle('disabled-area', !e.target.checked);
        saveState(REPLACE_ENABLED_KEY, e.target.checked);
    });
    replaceRandomToggle.addEventListener('change', (e) => saveState(REPLACE_RANDOM_KEY, e.target.checked));

    const addReplace = () => {
        const from = replaceFromInput.value.trim();
        const to = replaceToInput.value;
        if (!from) { replaceFromInput.focus(); return alert('先填写要替换的文字'); }
        chrome.storage.local.get([REPLACE_KEY], (res) => {
            const rules = res[REPLACE_KEY] || [];
            if (rules.some((r) => r.from === from && (r.to || '') === to)) return alert('已存在相同的替换规则');
            rules.push({ from: from, to: to, enabled: true });
            chrome.storage.local.set({ [REPLACE_KEY]: rules }, () => {
                replaceFromInput.value = '';
                replaceToInput.value = '';
                refreshPanelUI();
            });
        });
    };
    addReplaceBtn.addEventListener('click', addReplace);
    [replaceFromInput, replaceToInput].forEach((input) => {
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addReplace(); } });
    });

    // ===== 背景：静态图 / GIF / 视频，统一从这个卡片走 =====
    function saveBgMediaFile(file) {
        if (!file) return;
        const isVideo = /^video\//i.test(file.type) || /\.(mp4|webm|ogv|ogg|m4v|mov)$/i.test(file.name);
        const isGif = /^image\/gif$/i.test(file.type) || /\.gif$/i.test(file.name);
        if (!isVideo && !isGif) { alert('这个入口只收 GIF 或 mp4 / webm / ogg 视频'); return; }
        const LIMIT = 120 * 1024 * 1024;
        if (file.size > LIMIT) {
            alert('文件有 ' + (file.size / 1048576).toFixed(0) + ' MB，太大了（上限 120 MB）。\n建议传到图床后填直链。');
            return;
        }
        const kind = isVideo ? 'video' : 'gif';
        if (bgMediaStatus) bgMediaStatus.textContent = '正在保存本地文件…';
        bgMediaIdb('put', { blob: file, kind, name: file.name, size: file.size, savedAt: Date.now() })
            .then(() => chrome.storage.local.set({
                pickcatBgMedia: JSON.stringify({ kind, src: 'idb', name: file.name, size: file.size }),
                pickcatBgUrl: '',
                pickcatBgBase64: ''
            }, () => {
                loadAllConfigs();
                showToast(kind === 'video' ? '视频背景已保存，正在循环播放' : 'GIF 背景已保存');
            }))
            .catch((err) => {
                const msg = (err && err.message) || '浏览器存储不可用';
                if (bgMediaStatus) bgMediaStatus.textContent = '保存失败：' + msg;
                alert('保存失败：' + msg);
            });
    }

    function saveBgMediaUrl(u, kind) {
        bgMediaIdb('del').catch(() => { /* 换直链时丢掉旧的本地文件 */ });
        chrome.storage.local.set({
            pickcatBgMedia: JSON.stringify({ kind, src: 'url', url: u }),
            pickcatBgUrl: '',
            pickcatBgBase64: ''
        }, () => {
            loadAllConfigs();
            showToast(kind === 'video' ? '视频背景已设置，正在循环播放' : 'GIF 背景已设置');
        });
    }

    saveBgBtn.addEventListener('click', () => {
        if (bgInput.disabled) return alert('当前是本地文件，如需更换请先点「恢复默认」');
        const raw = String(bgInput.value || '').trim();
        if (!raw) return alert('先填一个图片 / GIF / 视频地址');
        const u = normalizeImgInput(raw);
        // 带 .gif / .mp4 / .webm 这类扩展名的走动态背景；剩下的一律当静态图（CSS 渐变也在这里）
        const kind = mediaKindFromUrl(u);
        if (kind) { saveBgMediaUrl(u, kind); return; }
        bgMediaIdb('del').catch(() => { /* 没有旧文件就算了 */ });
        chrome.storage.local.set({ pickcatBgUrl: u, pickcatBgBase64: '', pickcatBgMedia: '' }, () => loadAllConfigs());
    });
    uploadBgBtn.addEventListener('click', () => bgFileUpload.click());
    bgFileUpload.addEventListener('change', (e) => {
        const file = e.target.files[0]; if (!file) return;
        e.target.value = '';
        // GIF 压缩会被拍成静态首帧、视频更没法画到 canvas 上，这两种交给媒体层
        const isVideo = /^video\//i.test(file.type) || /\.(mp4|webm|ogv|ogg|m4v|mov)$/i.test(file.name);
        const isGif = /^image\/gif$/i.test(file.type) || /\.gif$/i.test(file.name);
        if (isVideo || isGif) { saveBgMediaFile(file); return; }
        const reader = new FileReader();
        reader.onload = (ev) => {
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const MAX_WIDTH = 1920;
                let width = img.width, height = img.height;
                if (width > MAX_WIDTH) { height = Math.round((height * MAX_WIDTH) / width); width = MAX_WIDTH; }
                canvas.width = width; canvas.height = height;
                canvas.getContext('2d').drawImage(img, 0, 0, width, height);
                bgMediaIdb('del').catch(() => { /* ignore */ });
                chrome.storage.local.set({ pickcatBgBase64: canvas.toDataURL('image/jpeg', 0.85), pickcatBgUrl: '', pickcatBgMedia: '' }, () => loadAllConfigs());
            };
            img.onerror = () => alert('这张图片读不出来，换一张试试');
            img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
    });
    clearBgBtn.addEventListener('click', () => {
        bgMediaIdb('del').catch(() => { /* ignore */ });
        chrome.storage.local.set({ pickcatBgUrl: '', pickcatBgBase64: '', pickcatBgMedia: '' }, () => loadAllConfigs());
    });

    logoSplitToggle.addEventListener('change', (e) => {
        const on = e.target.checked;
        if (logoSplitArea) logoSplitArea.style.display = on ? 'flex' : 'none';
        saveState('pickcatLogoSplit', on, true);
    });

    const wireLogoSlot = (input, saveBtn, fileEl, uploadBtn, clearBtn, key, stateEl) => {
        saveBtn.addEventListener('click', () => {
            if (input.disabled) return alert('当前为本地图片，如需更换请先清除');
            chrome.storage.local.set({ [key]: normalizeImgInput(input.value) }, () => loadAllConfigs());
        });
        uploadBtn.addEventListener('click', () => fileEl.click());
        fileEl.addEventListener('change', (e) => {
            const file = e.target.files[0]; if (!file) return;
            compressImageFile(file, 512, (data) => {
                if (!data) return alert('这张图片读不出来，换一张试试');
                chrome.storage.local.set({ [key]: data }, () => loadAllConfigs());
            });
        });
        clearBtn.addEventListener('click', () => {
            chrome.storage.local.set({ [key]: '' }, () => loadAllConfigs());
            if (stateEl) stateEl.textContent = '未设置';
        });
    };
    wireLogoSlot(logoInput, saveLogoBtn, logoFileUpload, uploadLogoBtn, clearLogoBtn, 'pickcatLogo', logoState);
    wireLogoSlot(logoLightInput, saveLogoLightBtn, logoLightFile, uploadLogoLightBtn, clearLogoLightBtn, 'pickcatLogoLight', logoLightState);
    wireLogoSlot(logoDarkInput, saveLogoDarkBtn, logoDarkFile, uploadLogoDarkBtn, clearLogoDarkBtn, 'pickcatLogoDark', logoDarkState);

    cursorItems.forEach(item => {
        item.addEventListener('click', () => {
            const val = item.dataset.val;
            if (val === 'custom') {
                customCursorFile.click();
            } else {
                saveState('pickcatCursor', val, true);
                cursorItems.forEach(i => i.classList.remove('active'));
                item.classList.add('active');
            }
        });
    });
    
    customCursorFile.addEventListener('change', (e) => {
        const file = e.target.files[0]; 
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => {
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                canvas.width = 32; canvas.height = 32;
                canvas.getContext('2d').drawImage(img, 0, 0, 32, 32);
                chrome.storage.local.set({ pickcatCustomCursor: canvas.toDataURL('image/png'), pickcatCursor: 'custom' }, () => {
                    loadAllConfigs(); 
                    refreshPanelUI();
                });
            };
            img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
    });

    addSuffixBtn.addEventListener('click', () => {
        const text = newSuffixInput.value.trim();
        if (!text) return;
        chrome.storage.local.get([SUFFIXES_KEY, RANDOM_KEY], (res) => {
            let suffixes = res[SUFFIXES_KEY] || [{ text: '喵', enabled: true }];
            if (suffixes.some(s => s.text === text)) return alert('已存在该后缀');
            if (!res[RANDOM_KEY]) suffixes.forEach(s => s.enabled = false);
            suffixes.push({ text, enabled: true });
            chrome.storage.local.set({ [SUFFIXES_KEY]: suffixes }, () => {
                newSuffixInput.value = '';
                refreshPanelUI();
            });
        });
    });

    // 重置：用面板内二次确认代替原生 confirm（原生对话框被浏览器「阻止此页面创建更多对话框」拦掉后就点不动了）
    let resetTimer = 0;
    const resetCancelBtn = shadow.getElementById('resetCancelBtn');
    const replayOnboardCard = shadow.getElementById('replayOnboardCard');
    if (replayOnboardCard) {
        const startTour = () => {
            const api = window.__pickcatOnboard;
            if (api && api.start) { panel.classList.remove('open'); api.start(true); }
            else alert('新手引导还没加载完，刷新页面后再试一次');
        };
        replayOnboardCard.addEventListener('click', startTour);
        replayOnboardCard.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); startTour(); }
        });
        replayOnboardCard.addEventListener('mouseenter', () => {
            replayOnboardCard.style.transform = 'translateY(-2px)';
            replayOnboardCard.style.boxShadow = '0 12px 30px rgba(79,70,229,0.20), inset 0 1px 0 rgba(255,255,255,0.55)';
            replayOnboardCard.style.borderColor = 'rgba(99,102,241,0.46)';
        });
        replayOnboardCard.addEventListener('mouseleave', () => {
            replayOnboardCard.style.transform = 'none';
            replayOnboardCard.style.boxShadow = '0 6px 20px rgba(79,70,229,0.10), inset 0 1px 0 rgba(255,255,255,0.45)';
            replayOnboardCard.style.borderColor = 'rgba(99,102,241,0.28)';
        });
        replayOnboardCard.addEventListener('mousedown', () => { replayOnboardCard.style.transform = 'scale(0.985)'; });
        replayOnboardCard.addEventListener('mouseup', () => { replayOnboardCard.style.transform = 'translateY(-2px)'; });
    }

    function disarmReset() {
        clearTimeout(resetTimer);
        resetTimer = 0;
        resetAllBtn.textContent = '🔄 重置所有设置';
        resetAllBtn.style.background = '#ef4444';
        if (resetCancelBtn) resetCancelBtn.style.display = 'none';
    }

    resetAllBtn.addEventListener('click', () => {
        if (!resetTimer) {
            // 第一次点：进入待确认状态，5 秒内没确认就自动撤回
            resetAllBtn.textContent = '⚠️ 再点一次，确认清空所有设置';
            resetAllBtn.style.background = '#b91c1c';
            if (resetCancelBtn) resetCancelBtn.style.display = 'inline-block';
            resetTimer = setTimeout(disarmReset, 5000);
            return;
        }

        disarmReset();
        chrome.storage.local.get(null, (items) => {
            const keysToRemove = Object.keys(items).filter(k => k.startsWith('pickcat'));
            chrome.storage.local.remove(keysToRemove, () => {
                refreshPanelUI();
                loadAllConfigs();
                panel.classList.remove('open');
                setTimeout(() => { hoverZone.style.display = 'flex'; }, 300);
            });
        });
    });

    if (resetCancelBtn) {
        resetCancelBtn.addEventListener('click', disarmReset);
    }

    // ===== 设置包：导出 / 导入 =====
    const exportSettingsBtn = shadow.getElementById('exportSettingsBtn');
    const importSettingsBtn = shadow.getElementById('importSettingsBtn');
    const importSettingsFile = shadow.getElementById('importSettingsFile');
    const settingsPackStatus = shadow.getElementById('settingsPackStatus');
    // 只排除纯缓存，别的一律带上（图片本来就是 dataURL，会一起进 JSON）
    const SETTINGS_PACK_SKIP = ['pickcatWeatherCache', 'pickcatUpdateInfo'];

    function settingsPackSay(text, tone) {
        if (!settingsPackStatus) return;
        settingsPackStatus.textContent = text;
        settingsPackStatus.style.color = tone === 'bad' ? '#d7263d' : (tone === 'ok' ? 'var(--accent)' : '');
    }

    function collectSettingsData(cb) {
        chrome.storage.local.get(null, (items) => {
            const data = {};
            Object.keys(items || {}).forEach((k) => {
                if (!/^pickcat/i.test(k)) return;
                if (SETTINGS_PACK_SKIP.indexOf(k) >= 0) return;
                // 本地 GIF / 视频存在 IndexedDB 里，换电脑带不过去，别把一条读不出来的配置导出去
                if (k === 'pickcatBgMedia') {
                    const m = bgMediaParse(items[k]);
                    if (m && m.src === 'idb') return;
                }
                data[k] = items[k];
            });
            cb(data);
        });
    }

    function stampNow() {
        const d = new Date();
        const p = (n) => String(n).padStart(2, '0');
        return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
    }

    if (exportSettingsBtn) {
        exportSettingsBtn.addEventListener('click', () => {
            collectSettingsData((data) => {
                const keys = Object.keys(data);
                if (!keys.length) {
                    settingsPackSay('当前没有可导出的设置', 'bad');
                    return;
                }
                const payload = {
                    app: 'pickcat PRO',
                    type: 'settings-pack',
                    version: CUR_VER,
                    exportedAt: new Date().toISOString(),
                    count: keys.length,
                    data
                };
                let text;
                try {
                    text = JSON.stringify(payload, null, 2);
                } catch (e) {
                    settingsPackSay('导出失败：' + e.message, 'bad');
                    return;
                }
                const blob = new Blob([text], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'pickcat-settings-v' + CUR_VER + '-' + stampNow() + '.json';
                a.style.display = 'none';
                (document.body || document.documentElement).appendChild(a);
                a.click();
                setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 3000);
                const kb = (blob.size / 1024).toFixed(1);
                const hasImg = keys.some((k) => /Base64|Logo|Cursor/i.test(k));
                settingsPackSay('已导出 ' + keys.length + ' 项设置（' + kb + ' KB' + (hasImg ? '，含图片' : '') + '）', 'ok');
                showToast('设置包已导出：' + keys.length + ' 项');
            });
        });
    }

    if (importSettingsBtn && importSettingsFile) {
        importSettingsBtn.addEventListener('click', () => importSettingsFile.click());
        importSettingsFile.addEventListener('change', () => {
            const file = importSettingsFile.files && importSettingsFile.files[0];
            importSettingsFile.value = '';
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                let raw;
                try {
                    raw = JSON.parse(String(reader.result || ''));
                } catch (e) {
                    settingsPackSay('导入失败：不是有效的 JSON 文件', 'bad');
                    showToast('导入失败：JSON 解析出错');
                    return;
                }
                const src = raw && typeof raw === 'object' && raw.data && typeof raw.data === 'object' ? raw.data : raw;
                if (!src || typeof src !== 'object') {
                    settingsPackSay('导入失败：文件里没有设置内容', 'bad');
                    return;
                }
                const clean = {};
                Object.keys(src).forEach((k) => {
                    if (/^pickcat/i.test(k)) clean[k] = src[k];
                });
                const keys = Object.keys(clean);
                if (!keys.length) {
                    settingsPackSay('导入失败：没有 pickcat 设置项', 'bad');
                    return;
                }
                let when = '';
                if (raw && raw.exportedAt) {
                    try { when = new Date(raw.exportedAt).toLocaleString('zh-CN'); } catch (e) { /* ignore */ }
                }
                const ok = window.confirm('将导入 ' + keys.length + ' 项设置，并覆盖当前同名设置' +
                    (when ? '（导出于 ' + when + '）' : '') + '。\n\n继续导入吗？');
                if (!ok) {
                    settingsPackSay('已取消导入');
                    return;
                }
                chrome.storage.local.set(clean, () => {
                    refreshPanelUI();
                    loadAllConfigs();
                    settingsPackSay('已导入 ' + keys.length + ' 项，刷新页面后全部生效', 'ok');
                    showToast('设置已导入：' + keys.length + ' 项');
                    if (window.confirm('已导入 ' + keys.length + ' 项设置。\n\n立即刷新页面让全部功能生效吗？')) {
                        location.reload();
                    }
                });
            };
            reader.onerror = () => {
                settingsPackSay('导入失败：读取文件出错', 'bad');
            };
            reader.readAsText(file);
        });
    }

    refreshPanelUI();

    // 月度总结：打开带 hash 的通知链接时直接跳到对应月份；每月首次访问自动补上上个月
    setTimeout(function () {
        try { sumHandleHash(); } catch (e) { /* ignore */ }
        pcAutoSummaryIfNeeded().then(function () {
            if (sumTabLoaded) sumLoadHistory();
            else if (location.hash.indexOf('#pickcat-summary-') === 0) sumHandleHash();
        }).catch(function () { });
    }, 3000);

    // 创意工坊：挂到侧栏第 4 个标签（延后一帧，等模块常量初始化完）
    setTimeout(() => {
        try {
            Workshop.mount(shadow);
        } catch (e) {
            console.warn('[pickcat] 工坊初始化失败：', e);
        }
    }, 0);
}

// ==========================================
// 主程序：启动与初始化
// ==========================================
function loadAllConfigs(callback) {
    chrome.storage.local.get([
        'pickcatBgUrl', 'pickcatBgBase64', 'pickcatBgMedia', 'pickcatMaskEnabled', 'pickcatCursor', 'pickcatCustomCursor', 'pickcatLogo', 'pickcatLogoOn', 'pickcatLogoSplit', 'pickcatLogoLight', 'pickcatLogoDark', 'pickcatGlassSite', 'pickcatGlassStyle', 'pickcatBgBlur', 'pickcatMotion', 'pickcatPostPopup', 'pickcatBellPreview',
        'pickcatHideCat', 'pickcatKitten4', 'pickcatShortcutSet', 'pickcatCategoryList', 'pickcatCreationGrid',
        'pickcatAiBadge', 'pickcatAiHide', 'pickcatAiThreshold', 'pickcatAiBlockedPosts', 'pickcatAiBlockedAuthors', 'pickcatAiImage', 'pickcatPacksInstalled',
        'pickcatWidgets', 'pickcatWidgetsV', 'pickcatMuyuCount', 'pickcatCountdown', CLAIMS_KEY
    ], (res) => {
        // 插件租约覆盖：只在内存里生效，不碰用户存的原始值
        const claims = (res[CLAIMS_KEY] && typeof res[CLAIMS_KEY] === 'object') ? res[CLAIMS_KEY] : {};
        const pick = (key, fallback) => claimedValue(claims, key, fallback);

        config.hideCat = pick('pickcatHideCat', res.pickcatHideCat === true) === true;
        config.kitten4 = pick('pickcatKitten4', res.pickcatKitten4 === true) === true;
        let shortcutSet = CREATION_SHORTCUT_TITLES.slice();
        try {
            const parsedSet = JSON.parse(pick('pickcatShortcutSet', res.pickcatShortcutSet || '') || '[]');
            if (Array.isArray(parsedSet)) shortcutSet = parsedSet.filter(t => CREATION_SHORTCUT_TITLES.indexOf(t) >= 0);
        } catch (e) { /* 用默认全选 */ }
        config.shortcuts = shortcutSet;
        config.categoryList = pick('pickcatCategoryList', res.pickcatCategoryList === true) === true;
        config.creationGrid = pick('pickcatCreationGrid', res.pickcatCreationGrid === true) === true;

        config.bgUrl = pick('pickcatBgUrl', res.pickcatBgUrl || '');
        config.bgBase64 = pick('pickcatBgBase64', res.pickcatBgBase64 || '');
        config.bgMedia = bgMediaParse(pick('pickcatBgMedia', res.pickcatBgMedia || ''));
        config.maskEnabled = pick('pickcatMaskEnabled', res.pickcatMaskEnabled === true) === true;
        config.logo = pick('pickcatLogo', res.pickcatLogo || '');
        config.logoOn = pick('pickcatLogoOn', res.pickcatLogoOn !== false) === true;
        config.logoSplit = res.pickcatLogoSplit === true;
        config.logoLight = res.pickcatLogoLight || '';
        config.logoDark = res.pickcatLogoDark || '';
        config.glassSite = pick('pickcatGlassSite', res.pickcatGlassSite === true) === true;
        config.glassStyle = pick('pickcatGlassStyle', res.pickcatGlassStyle === 'clear' ? 'clear' : 'frosted') === 'clear' ? 'clear' : 'frosted';
        config.bgBlur = pick('pickcatBgBlur', res.pickcatBgBlur === true) === true;
        config.motion = pick('pickcatMotion', res.pickcatMotion === true) === true;
        config.postPopup = pick('pickcatPostPopup', res.pickcatPostPopup !== false) === true;
        config.bellPreview = pick('pickcatBellPreview', res.pickcatBellPreview === true) === true;
        const widgetsParsed = parseWidgets(pick('pickcatWidgets', res.pickcatWidgets));
        config.widgets = (widgetsParsed || WIDGET_DEFAULT).map((it) => ({ id: it.id, col: it.col, row: it.row }));
        config.widgetsV = res.pickcatWidgetsV || '';
        muyuCount = parseInt(pick('pickcatMuyuCount', res.pickcatMuyuCount || '0'), 10) || 0;
        countdownData = parseCountdown(pick('pickcatCountdown', res.pickcatCountdown));

        applyBackground(config.bgUrl, config.bgBase64, config.maskEnabled);
        applyLogo();
        applyGlassSite(config.glassSite, config.bgUrl, config.bgBase64, config.glassStyle);
        applyBgBlur(config.bgBlur);
        applyMotion(config.motion);
        // 动态背景的本地文件在 IndexedDB 里，取到 Blob 才能造 objectURL，取完再铺一次
        if (config.bgMedia) {
            resolveBgMedia((miss) => {
                if (miss === 'missing' || miss === 'error') {
                    console.warn('[pickcat] 动态背景的本地文件读不出来（' + miss + '），已回退到静态背景');
                }
                applyBackground(config.bgUrl, config.bgBase64, config.maskEnabled);
                applyGlassSite(config.glassSite, config.bgUrl, config.bgBase64, config.glassStyle);
        applyBgBlur(config.bgBlur);
        applyMotion(config.motion);
            });
        }
        applyPostPopup(config.postPopup);
        applyBellPreview(config.bellPreview);
        renderWidgetDock();
        syncWidgetPanelTheme();
        
        let cursorStyle = pick('pickcatCursor', res.pickcatCursor || 'default'); 
        if (['style4', 'style5'].includes(cursorStyle)) cursorStyle = 'default';
        injectCursorStyle(cursorStyle, pick('pickcatCustomCursor', res.pickcatCustomCursor || '')); 

        applyHideCat(config.hideCat);
        if (!config.kitten4) { removeKitten4(); removeKitten3(); }
        injectKitten4();
        injectKitten3();
        if (config.kitten4) { watchCreationPopover(); injectPopoverShortcuts(); }
        transformCreationCards();
        transformCategoriesToList();
        
        syncShadowTheme();
        
        if (callback) callback();
    });
}

function syncShadowTheme() {
    const host = document.getElementById('pickcat-settings-host');
    if (!host) return;
    if (isDarkMode()) {
        host.classList.add('pickcat-dark');
    } else {
        host.classList.remove('pickcat-dark');
    }
    checkThemeModeHint();
}

// ★ 核心修复：判空保护，确保 body 存在才监听
const themeObserver = new MutationObserver(() => {
    syncShadowTheme();
    loadAllConfigs();
});
if (document.documentElement) {
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
}
if (document.body) {
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });
}

/**
 * 站点新版品牌区（猫头标 + PICKCAT 字标）上线后的一次性迁移：
 * 旧版本里「启用 Logo 替换」是默认开启的，升级后会在用户没察觉的情况下盖掉站点新 logo。
 * 这里只在第一次升级时把它关掉（已填写的图片原样保留），让页头先显示站点新版 logo，
 * 想用自己的再手动打开。
 */
function migrateLogoToNewBrand() {
    try {
        chrome.storage.local.get(['pickcatLogoNewBrandMigrated'], (raw) => {
            if (raw && raw.pickcatLogoNewBrandMigrated) return;
            chrome.storage.local.set({ pickcatLogoOn: false, pickcatLogoNewBrandMigrated: true }, () => {
                config.logoOn = false;
                applyLogo();
            });
        });
    } catch (e) { /* 非扩展环境忽略 */ }
}

function startApp() {
    if (!document.body) { setTimeout(startApp, 50); return; }
    
    // 如果之前没监听到 body，这里补上
    if (document.body && !themeObserver._bodyObserved) {
        themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });
        themeObserver._bodyObserved = true;
    }

    initSuffixModule(); 
    processLinks();
    loadAllConfigs();
    migrateLogoToNewBrand();
    createSettingsPanel(); 

    const observer = new MutationObserver(() => { 
        processLinks();
        setTimeout(() => {
            injectKitten4();
            injectKitten3();
            transformCreationCards(); 
            transformCategoriesToList();
            applyLogo();
            ensureWidgetDock();
        }, 100); 
    });
    observer.observe(document.body, { childList: true, subtree: true });

    bootWidgetDock();
}

startApp();

// 系统亮/暗切换时，实时同步遮罩与设置面板配色（网站未显式声明主题时才生效）
try {
    const systemThemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemThemeChange = () => {
        syncShadowTheme();
        applyBackground(config.bgUrl, config.bgBase64, config.maskEnabled);
        applyGlassSite(config.glassSite, config.bgUrl, config.bgBase64, config.glassStyle);
        applyBgBlur(config.bgBlur);
        applyMotion(config.motion);
        applyLogo();   // 亮/暗可能是两张不同的自定义 logo，跟着换
    };
    if (systemThemeQuery.addEventListener) {
        systemThemeQuery.addEventListener('change', onSystemThemeChange);
    } else if (systemThemeQuery.addListener) {
        systemThemeQuery.addListener(onSystemThemeChange);
    }
    // 站点自己切主题（<html class="dark">）时同样换 logo
    let logoThemeTimer = 0;
    new MutationObserver(() => {
        clearTimeout(logoThemeTimer);
        logoThemeTimer = setTimeout(() => { try { applyLogo(); } catch (e) { /* ignore */ } }, 120);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
} catch (e) { /* 环境不支持 matchMedia 时忽略 */ }

chrome.storage.onChanged.addListener((changes) => {
    if (
        changes.pickcatBgUrl || changes.pickcatBgBase64 || changes.pickcatBgMedia || changes.pickcatMaskEnabled || changes.pickcatLogo || changes.pickcatLogoOn || changes.pickcatLogoSplit || changes.pickcatLogoLight || changes.pickcatLogoDark || changes.pickcatGlassSite || changes.pickcatGlassStyle || changes.pickcatBgBlur || changes.pickcatMotion || changes.pickcatPostPopup || changes.pickcatBellPreview ||
        changes.pickcatCursor || changes.pickcatCustomCursor ||
        changes.pickcatHideCat || changes.pickcatKitten4 || changes.pickcatShortcutSet || 
        changes.pickcatCategoryList || changes.pickcatCreationGrid || changes.pickcatWidgets
    ) { 
        loadAllConfigs(); 
    }
});

// ==========================================
// 模块 6：创意工坊（主题 = 纯数据，插件 = 沙盒 code）
// ==========================================
const WS_STATE_KEY = 'pickcat_ws_state';
const WS_DATA_PREFIX = 'pickcat_ws_data_';
// 免责协议的版本号：内容有实质变化时 +1，所有用户会重新签一次
const CONSENT_KEY = 'pickcat_ws_consent';
const CONSENT_VERSION = 1;

const WS_PERM_DEFS = {
    'dom-read': { level: 'low', icon: '👀', label: '读取页面文字', desc: '只读当前页面的可见文字（用来取帖子正文）' },
    'ui-interaction': { level: 'low', icon: '🧩', label: '添加界面元素', desc: '在你页面上加按钮和结果卡片，不会改动站点原有元素' },
    'notify': { level: 'low', icon: '🔔', label: '弹出提示', desc: '右下角小提示，点一下就没' },
    'clipboard-write': { level: 'mid', icon: '📋', label: '写入剪贴板', desc: '只能写，不能读你剪贴板里的其他内容' },
    'storage': { level: 'mid', icon: '💾', label: '保存自己的配置', desc: '只写在插件自己的命名空间，读不到 PICKCAT 的其他设置' },
    'network': { level: 'high', icon: '🌐', label: '联网', desc: '仅限清单里声明的域名，白名单之外的请求会被硬拦' }
};

const Workshop = (function () {
    let shadow = null;
    let els = {};
    let catalog = [];
    let state = { installed: {}, safeMode: false };
    let pluginData = {};
    let filterCat = 'all';
    let keyword = '';
    let pendingConfirm = null;

    let frame = null;
    let frameReady = false;
    let sandboxTries = 0;
    let sandboxRetryTimer = 0;
    const SANDBOX_MAX_TRIES = 3;
    let readyResolvers = [];
    let cardSeq = 0;
    let pageStyleInjected = false;

    /* ---------------- 小工具 ---------------- */

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function get(keys) {
        return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
    }

    function set(obj) {
        return new Promise((resolve) => chrome.storage.local.set(obj, resolve));
    }

    function remove(keys) {
        return new Promise((resolve) => chrome.storage.local.remove(keys, resolve));
    }

    function saveState() {
        return set({ [WS_STATE_KEY]: state });
    }

    function savePluginData(id) {
        return set({ [WS_DATA_PREFIX + id]: pluginData[id] || {} });
    }

    function toast(text, ms) {
        let t = document.getElementById('pickcat-ws-toast');
        if (!t) {
            t = document.createElement('div');
            t.id = 'pickcat-ws-toast';
            t.style.cssText = 'position:fixed;bottom:34px;left:50%;transform:translate(-50%,14px);z-index:999998;' +
                'background:rgba(24,24,32,.92);color:#fff;padding:10px 18px;border-radius:11px;font:600 13px/1.4 system-ui,sans-serif;' +
                'box-shadow:0 10px 30px rgba(0,0,0,.35);border:1px solid rgba(255,255,255,.14);max-width:70vw;' +
                'transition:opacity .25s ease, transform .25s ease;opacity:0;pointer-events:none;';
            (document.body || document.documentElement).appendChild(t);
        }
        t.textContent = text;
        t.style.opacity = '1';
        t.style.transform = 'translate(-50%, 0)';
        clearTimeout(t.__h);
        t.__h = setTimeout(() => {
            t.style.opacity = '0';
            t.style.transform = 'translate(-50%, 14px)';
        }, ms || 2600);
    }

    /* ---------------- 清单（内置 + 社区远程，零服务器：GitHub raw + jsDelivr 兜底） ---------------- */

    // 源顺序很重要：raw.githubusercontent 的缓存只有 5 分钟，推完等一会儿就能拿到新的；
    // jsDelivr 边缘缓存 12 小时（s-maxage=43200）且换 query 串也不刷新，只能靠 purge 工具，
    // 所以它退到最后当兜底 —— raw 被墙的用户照样能用。
    const CDN_BASES = [
        'https://raw.githubusercontent.com/lszh2012/Pickcat-Plus/main/',
        'https://raw.githubusercontent.com/lszh2012/Pickcat-Plus/master/',
        'https://cdn.jsdelivr.net/gh/lszh2012/Pickcat-Plus@main/',
        'https://fastly.jsdelivr.net/gh/lszh2012/Pickcat-Plus@main/',
        'https://gcore.jsdelivr.net/gh/lszh2012/Pickcat-Plus@main/',
        'https://testingcf.jsdelivr.net/gh/lszh2012/Pickcat-Plus@main/'
    ];
    // 手动「同步」时再加两个冷门镜像，尽量把最新内容捞回来
    function cdnBases() {
        return CDN_BASES.slice();
    }
    const CATALOG_CACHE_KEY = 'pickcat_ws_catalog_cache';
    const REVOKED_CACHE_KEY = 'pickcat_ws_revoked';
    const CATALOG_TTL = 24 * 60 * 60 * 1000;
    const CATALOG_SOFT_TTL = 10 * 60 * 1000;
    const CATALOG_LOCAL_TTL = 30 * 60 * 1000;
    const REPO_URL = 'https://github.com/lszh2012/Pickcat-Plus';
    const APPLY_KEYS = ['pickcatBgUrl', 'pickcatBgBase64', 'pickcatMaskEnabled', 'pickcatCursor', 'pickcatCustomCursor', 'pickcatLogo', 'pickcatLogoOn', 'pickcatLogoSplit', 'pickcatLogoLight', 'pickcatLogoDark', 'pickcatGlassSite', 'pickcatGlassStyle', 'pickcatBgBlur', 'pickcatMotion', 'pickcatPostPopup', 'pickcatBellPreview', 'pickcatKitten4', 'pickcatShortcutSet', 'pickcatWidgets', 'pickcatWidgetsV'];
    const ID_RE = /^[a-z0-9][a-z0-9._-]{1,48}$/;
    const PATH_RE = /^[A-Za-z0-9._\/-]+$/;
    const HOST_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
    let remoteMerged = 0;
    let remoteSyncedAt = 0;
    let remoteUpdated = '';
    // 撤回表：id -> { reason, at }。命中即「不再运行 / 不再允许安装」。
    // 这是「维护者只有周末能上电脑」这个约束下唯一的保险：撤一条只要改一行 JSON。
    let revoked = {};
    let revokedAt = 0;

    function str(v, max) {
        return String(v == null ? '' : v).slice(0, max);
    }

    // 解析插件要「接管」的设置项（claims）
    function parseClaims(list) {
        if (!Array.isArray(list)) return undefined;
        const out = [];
        const seen = {};
        for (let i = 0; i < list.length && out.length < CLAIM_MAX; i++) {
            const c = list[i];
            if (!c || typeof c !== 'object') continue;
            const key = str(c.key, 40);
            if (!CLAIM_KEY_TYPES[key] || seen[key]) continue;
            const v = claimValueOk(key, c.value);
            if (v === undefined) continue;
            seen[key] = 1;
            out.push({ key: key, value: v, label: str(c.label, 60) || key, reason: str(c.reason, 80) });
        }
        return out.length ? out : undefined;
    }

    // 远程来的东西一律当不可信输入：字段白名单 + 长度上限 + 路径校验
    function sanitizeItem(raw, base) {
        if (!raw || typeof raw !== 'object') return null;
        const id = str(raw.id, 50);
        if (!ID_RE.test(id)) return null;
        const type = raw.type === 'theme' ? 'theme' : (raw.type === 'plugin' ? 'plugin' : '');
        if (!type) return null;

        const trusted = TRUSTED_COMMUNITY_IDS.indexOf(id) >= 0;
        const item = {
            id: id,
            type: type,
            name: str(raw.name, 40) || id,
            emoji: str(raw.emoji, 8) || '📦',
            category: str(raw.category, 20) || 'other',
            author: str(raw.author, 40) || '匿名',
            version: str(raw.version, 20) || '1.0.0',
            desc: str(raw.desc, 240),
            // hidden：不在工坊列表里展示，只留给开发自测（已装的仍然会跑，
            // 卸载后不会再出现在「已下架」区，因为它本来就没上架）
            hidden: raw.hidden === true,
            mode: (raw.mode === 'dark' || raw.mode === 'light') ? raw.mode : 'any',
            // 社区条目永远不能自称「官方 / 已审核」；白名单里的官方示例除外
            verified: trusted ? 'official' : 'unverified',
            source: 'community',
            trusted: trusted,
            __base: base
        };
        const claims = parseClaims(raw.claims);
        if (claims) item.claims = claims;

        if (type === 'theme') {
            const src = (raw.apply && typeof raw.apply === 'object') ? raw.apply : {};
            const apply = {};
            APPLY_KEYS.forEach((k) => {
                if (src[k] === undefined || src[k] === null) return;
                if (k === 'pickcatMaskEnabled') { apply[k] = src[k] === true; return; }
                const v = str(src[k], k === 'pickcatBgBase64' ? 200000 : 20000);
                if (v) apply[k] = v;
            });
            item.apply = apply;
            if (typeof raw.cssFile === 'string' && raw.cssFile.length <= 200 &&
                PATH_RE.test(raw.cssFile) && /\.css$/i.test(raw.cssFile) && raw.cssFile.indexOf('..') === -1) {
                item.cssFile = raw.cssFile;
            }
            if (typeof raw.css === 'string' && raw.css.length <= 65536) item.css = raw.css;
            // 主题至少要有一样「能看出效果」的东西：样式表，或 apply 里的设置项
            // （官方示例 theme-neon 就是只有 apply、没有 CSS 的最简形态）
            if (!item.cssFile && !item.css && !Object.keys(item.apply).length) return null;
            item.htmlClass = (typeof raw.htmlClass === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(raw.htmlClass))
                ? raw.htmlClass : ('pickcat-theme-' + String(id).replace(/^theme[-_]/i, ''));
            return item;
        }

        // 插件
        const perms = Array.isArray(raw.permissions) ? raw.permissions.filter((p) => WS_PERM_DEFS[p]) : [];
        const hosts = Array.isArray(raw.hosts)
            ? raw.hosts.filter((h) => typeof h === 'string' && HOST_RE.test(h)).slice(0, 12) : [];
        if (perms.indexOf('network') !== -1 && !hosts.length) return null;   // 要联网必须给白名单
        item.permissions = perms;
        item.hosts = hosts;

        const codePath = (typeof raw.entry === 'string' && PATH_RE.test(raw.entry) && /\.js$/i.test(raw.entry)) ? raw.entry
            : (typeof raw.url === 'string' && PATH_RE.test(raw.url) && /\.js$/i.test(raw.url) ? raw.url : '');
        if (!codePath || codePath.indexOf('..') !== -1) return null;
        item.entry = codePath;
        if (typeof raw.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(raw.sha256)) item.sha256 = raw.sha256.toLowerCase();

        if (Array.isArray(raw.settings)) {
            const TYPES = ['text', 'password', 'select', 'number', 'switch'];
            const fields = raw.settings.filter((f) => f && ID_RE.test(str(f.key, 50))).slice(0, 12).map((f) => {
                const type = TYPES.indexOf(f.type) >= 0 ? f.type : 'text';
                const out = {
                    key: str(f.key, 50),
                    label: str(f.label, 40) || str(f.key, 50),
                    type: type,
                    placeholder: str(f.placeholder, 60),
                    hint: str(f.hint, 80)
                };
                if (type === 'switch') {
                    out.default = !!f.default;
                } else if (type === 'number') {
                    out.default = typeof f.default === 'number' ? f.default : 0;
                    if (typeof f.min === 'number') out.min = f.min;
                    if (typeof f.max === 'number') out.max = f.max;
                } else if (type === 'select') {
                    const opts = (Array.isArray(f.options) ? f.options : []).slice(0, 20).map((o) => {
                        if (o && typeof o === 'object') {
                            const value = str(o.value, 60);
                            if (!value) return null;
                            return { value: value, label: str(o.label, 40) || value };
                        }
                        const v = str(o, 60);
                        return v ? v : null;
                    }).filter(Boolean);
                    if (!opts.length) return null;          // 没有可选项的 select 直接丢掉
                    out.options = opts;
                    out.default = str(f.default, 60) || (typeof opts[0] === 'object' ? opts[0].value : opts[0]);
                } else {
                    out.default = str(f.default, 300);
                }
                return out;
            }).filter(Boolean);
            if (fields.length) item.settings = fields;
        }
        return item;
    }

    // 绝对路径拼到条目自己的源上（内置用 chrome-extension://，社区用 jsDelivr）
    function assetUrl(item, rel) {
        if (!rel) return '';
        if (item.__base) return item.__base + String(rel).replace(/^\.?\//, '');
        return chrome.runtime.getURL(rel);
    }

    // 样式表的红线检查：CSS 也能干坏事（外链追踪、老 IE 的 expression 之类）
    function cssProblem(css) {
        if (!css) return '样式为空';
        if (css.length > 65536) return '样式超过 64KB';
        // 先去注释再查，否则注释里提一句 @import 就被误杀了
        const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
        const banned = [/@import/i, /behavior\s*:/i, /expression\s*\(/i, /-moz-binding/i, /javascript\s*:/i, /<\/?script/i];
        for (let i = 0; i < banned.length; i++) {
            if (banned[i].test(body)) return '样式里含有被禁止的写法';
        }
        const urls = body.match(/url\(\s*['"]?[^)'"]*/gi) || [];
        for (let i = 0; i < urls.length; i++) {
            const v = urls[i].replace(/url\(\s*['"]?/i, '').trim();
            if (!/^data:/i.test(v)) return '样式引用了外部资源';
        }
        return '';
    }

    async function fetchJson(url, ms) {
        const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const timer = setTimeout(() => { if (ctrl) { try { ctrl.abort(); } catch (e) { /* ignore */ } } }, ms || 5000);
        // raw.githubusercontent.com 的 max-age 是 300 秒，而且 GB 级代理/运营商可能缓存更久。
        // 光靠 cache:'no-store' 不能 100% 保证拿到新内容，所以再拼一个时间戳把 URL 本身变掉。
        const bust = /^https?:/i.test(url) ? (url + (url.indexOf('?') >= 0 ? '&' : '?') + '_pcb=' + Date.now()) : url;
        try {
            const res = await fetch(bust, ctrl ? { signal: ctrl.signal, cache: 'no-store' } : { cache: 'no-store' });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return await res.json();
        } finally {
            clearTimeout(timer);
        }
    }

    async function fetchCommunity() {
        let lastErr = null;
        const bases = cdnBases();
        for (let i = 0; i < bases.length; i++) {
            const base = bases[i];
            try {
                const json = await fetchJson(base + 'workshop/community.json', 8000);
                const raw = Array.isArray(json && json.items) ? json.items : [];
                return { items: raw.slice(0, 200), base: base, updated: str(json && json.updated, 40), local: 0 };
            } catch (e) {
                lastErr = e;
                // 用 console.info 而不是 warn：源站偶尔抽风/超时属于正常降级，
                // 用 warn 会被 Chrome 记进 chrome://extensions 的「错误」页，吓到用户。
                const why = (e && e.name === 'AbortError') ? '请求超时' : ((e && e.message) || String(e));
                console.info('[pickcat-workshop] 该源暂不可用，换下一个：' + base + '（' + why + '）');
            }
        }
        // 六个源都挂了（或者仓库还没推上去）：退回扩展自带的 community.json，
        // 这样刚装上的用户也能立刻看到社区主题，等 CDN 通了再自动换成最新的
        try {
            const res = await fetch(chrome.runtime.getURL('workshop/community.json'));
            const json = await res.json();
            const raw = Array.isArray(json && json.items) ? json.items : [];
            console.info('[pickcat-workshop] 已回退到本地 community.json（' + raw.length + ' 条）');
            return { items: raw.slice(0, 200), base: '', updated: str(json && json.updated, 40), local: 1 };
        } catch (e) {
            throw lastErr || e;
        }
    }

    /* ---------------- 撤回表（revoked） ---------------- */

    // 维护者把条目 id 写进 workshop/revoked.json，客户端最多 10 分钟就能停用它。
    // 这是「事前审核」的替代品：宁可事后秒撤，也不让作者等一个周末。
    function sanitizeRevoked(json) {
        const out = {};
        const src = (json && json.items && typeof json.items === 'object') ? json.items : {};
        Object.keys(src).slice(0, 500).forEach((id) => {
            if (!ID_RE.test(id)) return;
            const v = src[id] || {};
            out[id] = { reason: str(v.reason, 120) || '维护者已下架该条目', at: str(v.at, 40) };
        });
        return out;
    }

    async function fetchRevoked() {
        const bases = cdnBases();
        for (let i = 0; i < bases.length; i++) {
            try {
                const json = await fetchJson(bases[i] + 'workshop/revoked.json', 6000);
                return { items: sanitizeRevoked(json), base: bases[i] };
            } catch (e) { /* 没这个文件、或者这个源挂了，试下一个 */ }
        }
        try {
            const res = await fetch(chrome.runtime.getURL('workshop/revoked.json'), { cache: 'no-store' });
            if (!res.ok) return null;
            return { items: sanitizeRevoked(await res.json()), base: 'local' };
        } catch (e) {
            return null;
        }
    }

    async function loadRevoked(force) {
        if (!force) {
            try {
                const cached = (await get([REVOKED_CACHE_KEY]))[REVOKED_CACHE_KEY];
                if (cached && cached.items) {
                    revoked = cached.items;
                    revokedAt = cached.at || 0;
                }
                if (cached && Date.now() - (cached.at || 0) < CATALOG_SOFT_TTL) return;
            } catch (e) { /* 缓存坏了就当没有 */ }
        }
        const got = await fetchRevoked();
        if (!got) return;   // 拉不到就沿用已有的，绝不因为网络问题把「下架」当成「恢复」
        revoked = got.items;
        revokedAt = Date.now();
        try {
            await set({ [REVOKED_CACHE_KEY]: { items: revoked, at: revokedAt } });
        } catch (e) { /* ignore */ }
        await enforceRevoked();
    }

    function isRevoked(id) {
        return !!(revoked && revoked[id]);
    }

    // 已装的东西被撤回了：插件停用 + 清 UI，主题还原
    async function enforceRevoked() {
        if (!state.installed) return;
        const hits = Object.keys(revoked || {}).filter((id) => state.installed[id]);
        if (!hits.length) return;
        let changed = false;
        for (let i = 0; i < hits.length; i++) {
            const id = hits[i];
            const rec = state.installed[id] || {};
            const info = revoked[id] || {};
            if (rec.revoked) continue;
            rec.revoked = true;
            rec.revokeReason = info.reason || '维护者已下架该条目';
            delete rec.enabled;
            changed = true;
            if (rec.type === 'plugin') {
                removePluginUi(id);
            }
            toast('⛔「' + (rec.name || id) + '」已被下架：' + rec.revokeReason, 9000);
        }
        if (changed) {
            await saveState();
            render();
        }
    }

    function applyCommunity(payload, builtinIds) {
        const kept = catalog.filter((i) => i.source !== 'community');
        const items = (payload.items || []).filter((i) => i && i.id && !builtinIds[i.id]);
        catalog = kept.concat(items);
        remoteMerged = items.length;
        remoteSyncedAt = payload.at || 0;
        remoteUpdated = payload.updated || '';
    }

    async function refreshCommunity(builtinIds) {
        try {
            const got = await fetchCommunity();
            const builtin = builtinIds || {};
            if (!builtinIds) {
                catalog.forEach((i) => { if (i.source !== 'community') builtin[i.id] = 1; });
            }
            const items = [];
            const seen = {};
            got.items.forEach((raw) => {
                const it = sanitizeItem(raw, got.base);
                if (!it) {
                    // 方便投稿者自查：坏条目会被静默丢掉，但控制台留个线索（info 不进错误页）
                    console.info('[pickcat-workshop] 丢弃不合格的社区条目：', raw && raw.id, raw && (raw.cssFile || raw.entry));
                    return;
                }
                if (seen[it.id] || builtin[it.id]) return;
                seen[it.id] = 1;
                items.push(it);
            });
            const payload = { at: Date.now(), base: got.base, updated: got.updated, local: got.local ? 1 : 0, items: items };
            applyCommunity(payload, builtin);
            await set({ [CATALOG_CACHE_KEY]: payload });
            await loadRevoked(true);
            render();
            console.info('[pickcat-workshop] 社区清单：源=' + got.base + ' updated=' + (got.updated || '-') + ' 条目=' + items.length +
                ' 已下架=' + Object.keys(revoked).length);
            return 'ok';
        } catch (e) {
            console.info('[pickcat-workshop] 社区清单拉取失败：', e && e.message || e);
            return 'fail';
        }
    }

    async function loadCatalog() {
        // 1) 内置清单：永远可用，社区挂了也不影响
        try {
            const res = await fetch(chrome.runtime.getURL('workshop/builtin.json'));
            const json = await res.json();
            catalog = (Array.isArray(json.items) ? json.items : []).map((i) => Object.assign({ source: 'builtin', __base: '' }, i));
        } catch (e) {
            catalog = [];
            toast('工坊清单加载失败：' + (e && e.message || e));
        }
        const builtinIds = {};
        catalog.forEach((i) => { builtinIds[i.id] = 1; });

        // 2) 社区清单：先用缓存，过期再拉（拉失败就静默只有内置）
        try {
            const cached = (await get([CATALOG_CACHE_KEY]))[CATALOG_CACHE_KEY];
            // 本地回退的缓存只信 30 分钟，之后就重试 CDN（万一只是网络抖动）
            const ttl = cached && cached.local ? CATALOG_LOCAL_TTL : CATALOG_TTL;
            if (cached && Array.isArray(cached.items) && Date.now() - (cached.at || 0) < ttl) {
                const stamped = cached.items.map((i) => Object.assign({ at: cached.at }, i));
                applyCommunity({ items: stamped, at: cached.at }, builtinIds);
                loadRevoked(false);   // 撤回表先读缓存，过期了它自己会去拉
                if (Date.now() - (cached.at || 0) > CATALOG_SOFT_TTL) refreshCommunity(builtinIds);
                return;
            }
        } catch (e) { /* 缓存坏了就当没有 */ }

        await refreshCommunity(builtinIds);
    }

    function itemById(id) {
        return catalog.find((i) => i.id === id) || null;
    }

    function isInstalled(id) {
        return !!(state.installed && state.installed[id]);
    }

    function runningCount() {
        if (state.safeMode) return 0;
        return Object.keys(state.installed).filter((id) => {
            const rec = state.installed[id];
            return rec.type === 'plugin' && rec.enabled !== false;
        }).length;
    }

    /* ---------------- 渲染 ---------------- */

    function matchFilter(item) {
        if (filterCat === 'all') return true;
        if (filterCat === 'theme') return item.type === 'theme';
        if (filterCat === 'plugin') return item.type === 'plugin' && item.category !== 'ai';
        if (filterCat === 'ai') return item.category === 'ai';
        return true;
    }

    function matchKeyword(item) {
        if (!keyword) return true;
        const hay = [item.name, item.desc, item.author, item.category, (item.permissions || []).join(' ')].join(' ').toLowerCase();
        return hay.indexOf(keyword.toLowerCase()) !== -1;
    }

    function badgeOf(item) {
        // 注意：这里刻意不出现「官方」二字。pickcat PRO 是第三方扩展，
        // 在 PICKCAT 站内把「官方」等同于点猫官方，容易被读成冒充。
        if (item.verified === 'official') return '<span class="ws-badge">✅ 内置</span>';
        if (item.verified === 'reviewed') return '<span class="ws-badge">✅ 已审核</span>';
        if (item.source === 'community') return '<span class="ws-badge warn">🌐 社区 · 未经审核</span>';
        return '<span class="ws-badge warn">⚠️ 未审核</span>';
    }

    function permsTags(item) {
        if (!item.permissions || !item.permissions.length) return '';
        return item.permissions.map((p) => {
            const d = WS_PERM_DEFS[p];
            const high = d && d.level === 'high' ? ' danger' : '';
            return `<span class="ws-tag${high}">${esc((d && d.icon) || '·')} ${esc(p)}</span>`;
        }).join('');
    }

    function modeTag(item) {
        const m = item.mode || 'any';
        if (m === 'any') return '';
        const cur = isDarkMode() ? 'dark' : 'light';
        const mismatch = cur !== m;
        const label = m === 'dark' ? '🌙 深色专用' : '☀️ 浅色专用';
        const tip = mismatch ? '当前页面是' + (cur === 'dark' ? '深色' : '浅色') + '模式，与该条目推荐的模式不一致'
            : '与当前页面配色匹配';
        return `<span class="ws-tag${mismatch ? ' warn' : ''}" title="${esc(tip)}">${label}${mismatch ? ' · 不匹配' : ''}</span>`;
    }

    function claimTags(item) {
        const n = (item.claims || []).length;
        if (!n) return '';
        return `<span class="ws-tag claim" title="安装后会接管你的 ${n} 项设置；卸载或点面板里的「释放」即恢复原值">🔒 接管 ${n} 项设置</span>`;
    }

    function cardHtml(item) {
        const inst = isInstalled(item.id);
        const rec = state.installed[item.id] || {};
        const rv = revoked[item.id] || null;
        // 没有 preview.bg 时，用主题自带的渐变直接画缩略图（零额外请求）
        const gradBg = /gradient\(/i.test(String((item.apply || {}).pickcatBgUrl || '')) ? item.apply.pickcatBgUrl : '';
        const previewBg = (item.preview && item.preview.bg) || gradBg;
        const preview = previewBg ? `<div class="ws-preview" style="background:${esc(previewBg)}"></div>` : '';
        const reportBtn = (item.source === 'community' && !rv)
            ? `<button class="ws-btn" data-act="report" data-id="${esc(item.id)}" title="内容有问题？点这里去仓库举报（会打开一个预先填好的 Issue）">⚑</button>`
            : '';

        let actions = '';
        if (rv) {
            actions = `<button class="ws-btn" disabled title="维护者已下架该条目：${esc(rv.reason)}">⛔ 已下架</button>` +
                (inst ? `<button class="ws-btn danger" data-act="uninstall" data-id="${esc(item.id)}">卸载</button>` : '');
        } else if (item.__broken) {
            actions = `<button class="ws-btn" disabled title="这个条目的文件已经被作者删除或改名，装不了；可以等作者修复或让作者重新投稿">⚠️ 资源缺失</button>`;
        } else if (!inst) {
            actions = `<button class="ws-btn primary" data-act="install" data-id="${esc(item.id)}">安装</button>` + reportBtn;
        } else if (item.type === 'theme') {
            actions = `<button class="ws-btn danger" data-act="uninstall" data-id="${esc(item.id)}">卸载</button>`;
        } else {
            const on = rec.enabled !== false;
            if (rec.crashed) {
                actions = `<button class="ws-btn primary" data-act="revive" data-id="${esc(item.id)}" title="它上次因为死循环或无响应被强制停用了；确认没问题的话点这里重启">⚡ 已停用 · 重试</button>` +
                    `<button class="ws-btn danger" data-act="uninstall" data-id="${esc(item.id)}">卸载</button>`;
            } else if (rec.needsConfirm) {
                actions = `<button class="ws-btn primary" data-act="reconfirm" data-id="${esc(item.id)}" title="作者更新了代码，需要你重新确认它申请的权限">🔐 代码已更新 · 重新确认</button>` +
                    `<button class="ws-btn danger" data-act="uninstall" data-id="${esc(item.id)}">卸载</button>`;
            } else {
                actions =
                    `<button class="ws-btn" data-act="toggle" data-id="${esc(item.id)}">${on ? '停用' : '启用'}</button>` +
                    (item.settings ? `<button class="ws-btn" data-act="gear" data-id="${esc(item.id)}">⚙</button>` : '') +
                    reportBtn +
                    `<button class="ws-btn danger" data-act="uninstall" data-id="${esc(item.id)}">卸载</button>`;
            }
        }

        let settings = '';
        if (inst && item.type === 'plugin' && item.settings) {
            settings = `<div class="ws-settings" data-settings="${esc(item.id)}">` +
                item.settings.map((f) => {
                    const val = ((pluginData[item.id] || {}).settings || {})[f.key];
                    const v = val !== undefined ? val : (f.default !== undefined ? f.default : '');
                    const label = `<label>${esc(f.label || f.key)}</label>`;
                    const hint = f.hint ? `<div class="ws-hint">${esc(f.hint)}</div>` : '';
                    if (f.type === 'switch') {
                        return `<label class="ws-switch-row"><input type="checkbox" data-field="${esc(f.key)}" data-kind="bool" ${v ? 'checked' : ''}><span>${esc(f.label || f.key)}</span></label>` + hint;
                    }
                    if (f.type === 'select') {
                        const opts = (f.options || []).map((o) => {
                            const ov = typeof o === 'object' ? o.value : o;
                            const ol = typeof o === 'object' ? (o.label || o.value) : o;
                            return `<option value="${esc(ov)}" ${String(v) === String(ov) ? 'selected' : ''}>${esc(ol)}</option>`;
                        }).join('');
                        return label + `<select data-field="${esc(f.key)}">${opts}</select>` + hint;
                    }
                    if (f.type === 'number') {
                        return label + `<input type="number" data-field="${esc(f.key)}" value="${esc(v)}" ` +
                            `min="${f.min !== undefined ? esc(f.min) : ''}" max="${f.max !== undefined ? esc(f.max) : ''}" ` +
                            `placeholder="${esc(f.placeholder || '')}">` + hint;
                    }
                    return label + `<input type="${f.type === 'password' ? 'password' : 'text'}" data-field="${esc(f.key)}" ` +
                        `value="${esc(v)}" placeholder="${esc(f.placeholder || '')}">` + hint;
                }).join('') +
                `<div class="ws-hint">填入后自动保存。Key 只存在本机 chrome.storage，不会上传到任何服务器。</div>` +
                `</div>`;
        }

        return `<div class="ws-card${rv ? ' ws-card-revoked' : ''}" data-card="${esc(item.id)}">
            <div class="ws-card-head">
                <span class="ws-emoji">${esc(item.emoji || '📦')}</span>
                <span class="ws-name">${esc(item.name)}</span>
                ${rv ? '<span class="ws-badge warn">⛔ 已下架</span>' : badgeOf(item)}
            </div>
            <div class="ws-author">by ${esc(item.author || '匿名')}</div>
            ${preview}
            <div class="ws-desc">${esc(item.desc || '')}${rv ? '<br><strong>下架原因：' + esc(rv.reason) + '</strong>' : ''}</div>
            <div class="ws-tags">${permsTags(item)}${modeTag(item)}${claimTags(item)}</div>
            <div class="ws-actions">${actions}</div>
            ${settings}
        </div>`;
    }

    // 已安装但清单里已经没有的条目（作者下架 / 目录被删），留一张卡片让它能被卸载
    function ghostHtml(id) {
        const rec = state.installed[id] || {};
        const kind = rec.type === 'plugin' ? '插件' : '主题';
        return `<div class="ws-card" data-card="${esc(id)}">
            <div class="ws-card-head">
                <span class="ws-emoji">🗂</span>
                <span class="ws-name">${esc(rec.name || id)}</span>
                <span class="ws-badge warn">已下架</span>
            </div>
            <div class="ws-author">${esc(id)}</div>
            <div class="ws-desc">这个${kind}已经不在清单里了，但本机还留着它写过的设置。卸载会把它们还原。</div>
            <div class="ws-actions"><button class="ws-btn danger" data-act="uninstall" data-id="${esc(id)}">卸载</button></div>
        </div>`;
    }

    function render() {
        if (!els.grid) return;
        const kw = keyword;
        // hidden 的条目不在列表里露出（留作开发自测；已装的照常运行，卸载后也不会变成「已下架」）
        const list = catalog.filter((i) => !i.hidden && matchFilter(i) && matchKeyword(i));
        const ghosts = [];
        if (!kw) {
            const known = {};
            catalog.forEach((i) => { known[i.id] = true; });
            Object.keys(state.installed).forEach((id) => { if (!known[id]) ghosts.push(id); });
        }
        els.grid.innerHTML = (list.length || ghosts.length)
            ? list.map(cardHtml).join('') + ghosts.map(ghostHtml).join('')
            : '<div class="ws-empty">没找到匹配的条目<br>换个关键词试试？</div>';

        const total = Object.keys(state.installed).length;
        let line = `已安装 ${total} 个 · 运行中 ${runningCount()} 个`;
        if (remoteMerged) {
            const mins = remoteSyncedAt ? Math.max(0, Math.round((Date.now() - remoteSyncedAt) / 60000)) : -1;
            line += ` · 🌐 社区 ${remoteMerged} 个` + (mins >= 0 ? `（${mins} 分钟前同步）` : '');
            if (remoteUpdated) line += ` · 清单 ${String(remoteUpdated).slice(0, 16).replace('T', ' ')}`;
        }
        els.status.textContent = line;
        els.safeMode.checked = !!state.safeMode;
        const claimIds = catalog.filter((i) => i.claims && i.claims.length).map((i) => i.id).join(',') || '(无)';
        console.info('[pickcat-workshop] 渲染：条目 ' + catalog.length + ' 个 · 带接管声明 ' + claimIds);

        Array.prototype.forEach.call(els.chips.children, (c) => {
            c.classList.toggle('active', c.dataset.filter === filterCat);
        });
    }

    /* ---------------- 权限确认 ---------------- */

    /* ---------- 免责协议（首次进工坊 / 首次装插件必须签） ---------- */
    let consentPromise = null;
    let consentModal = null;

    function readConsent() {
        return new Promise((resolve) => {
            try {
                chrome.storage.local.get([CONSENT_KEY], (res) => {
                    if (chrome.runtime.lastError) return resolve(false);
                    const c = (res && res[CONSENT_KEY]) || null;
                    resolve(!!(c && c.v >= CONSENT_VERSION));
                });
            } catch (e) { resolve(false); }
        });
    }

    function ensureConsent() {
        // 同一次会话里多次调用只问一次
        if (consentPromise) return consentPromise;
        consentPromise = readConsent().then((ok) => {
            if (ok) return true;
            return new Promise((resolve) => showConsent(resolve));
        }).then((ok) => {
            consentPromise = null;
            return ok;
        });
        return consentPromise;
    }

    function showConsent(done) {
        if (consentModal) {
            consentModal.__done = done;
            consentModal.classList.add('open');
            return;
        }
        const wrap = document.createElement('div');
        wrap.className = 'ws-modal ws-consent';
        wrap.innerHTML = `<div class="ws-modal-card" style="max-width:520px">
            <h3 class="ws-modal-title">⚠️ 用之前，请先看一眼</h3>
            <p class="ws-modal-sub">创意工坊里的主题和插件，来自<b>第三方作者</b>，不是点猫官方出品，也不是 pickcat PRO 官方审核过的。请在理解下面几条之后再用。</p>
            <div class="ws-perm-list">
                <div class="ws-perm"><span>📦</span><span class="ws-perm-txt"><b>主题是纯数据</b><br>只是背景图和几条设置，不执行任何代码，风险极低。</span></div>
                <div class="ws-perm"><span>📜</span><span class="ws-perm-txt"><b>插件是会跑的代码</b><br>它跑在隔离开的沙盒里，看不到你的账号、Cookie 和输入框内容，也读不到网页。</span></div>
                <div class="ws-perm"><span>🛡</span><span class="ws-perm-txt"><b>我们挡得住什么</b><br>沙盒物理断网（联网只能走我们代发，且必须申报域名）；死循环 12 秒被强制掐掉；代码一改就要你重新确认；任意时刻可卸载，也能一键「安全模式」全停。</span></div>
                <div class="ws-perm high"><span>⚠️</span><span class="ws-perm-txt"><b>我们挡不住什么</b><br>我们没有能力逐行人工审核。插件可以在<b>它申报的域名</b>范围内把内容发出去（比如你填的 API Key）。所以：只装你愿意相信的作者，别填你输不起的东西。</span></div>
            </div>
            <label class="ws-consent-check">
                <input type="checkbox" id="wsConsentBox">
                <span>我已阅读并理解以上内容，自愿承担使用第三方插件的风险。</span>
            </label>
            <div class="ws-modal-foot">
                <button class="ws-btn" data-consent="no">先不用了</button>
                <button class="ws-btn primary" data-consent="yes" id="wsConsentOk" disabled>同意并继续</button>
            </div>
        </div>`;
        shadow.appendChild(wrap);
        const box = wrap.querySelector('#wsConsentBox');
        const okBtn = wrap.querySelector('#wsConsentOk');
        box.addEventListener('change', () => { okBtn.disabled = !box.checked; });
        wrap.addEventListener('click', (ev) => {
            const act = ev.target && ev.target.dataset && ev.target.dataset.consent;
            if (act !== 'yes' && act !== 'no') return;
            if (act === 'yes' && !box.checked) return;
            wrap.classList.remove('open');
            box.checked = false;
            okBtn.disabled = true;
            if (act === 'yes') {
                try {
                    chrome.storage.local.set({ [CONSENT_KEY]: { v: CONSENT_VERSION, at: Date.now() } });
                } catch (e) { /* 记不住就下次再问，不阻断使用 */ }
            }
            const fn = wrap.__done;
            wrap.__done = null;
            if (fn) fn(act === 'yes');
        });
        wrap.__done = done;
        consentModal = wrap;
        wrap.classList.add('open');
    }

    function ensureModal() {
        if (els.modal) return els.modal;
        const wrap = document.createElement('div');
        wrap.className = 'ws-modal';
        wrap.innerHTML = `<div class="ws-modal-card">
            <h3 class="ws-modal-title"></h3>
            <p class="ws-modal-sub"></p>
            <div class="ws-perm-list"></div>
            <div class="ws-modal-foot">
                <button class="ws-btn" data-modal="cancel">取消</button>
                <button class="ws-btn primary" data-modal="ok">信任并安装</button>
            </div>
        </div>`;
        shadow.appendChild(wrap);
        wrap.addEventListener('click', (ev) => {
            const act = ev.target && ev.target.dataset && ev.target.dataset.modal;
            if (!act) return;
            wrap.classList.remove('open');
            if (pendingConfirm) {
                const fn = pendingConfirm;
                pendingConfirm = null;
                fn(act === 'ok');
            }
        });
        els.modal = wrap;
        els.modalTitle = wrap.querySelector('.ws-modal-title');
        els.modalSub = wrap.querySelector('.ws-modal-sub');
        els.modalList = wrap.querySelector('.ws-perm-list');
        return wrap;
    }

    function confirmInstall(item) {
        return ensureConsent().then((agree) => {
            if (!agree) return false;
            return new Promise((resolve) => {
            const modal = ensureModal();
            els.modalTitle.textContent = `安装「${item.name}」`;
            els.modalSub.textContent = item.type === 'theme'
                ? '这是一个主题包，纯数据、不含代码，会覆盖你当前的背景/指针设置（卸载时会还原）。'
                : '这是一个功能插件，代码将运行在受限沙盒里。它申请了以下能力：';

            const communityWarn = (item.source === 'community' && !item.trusted)
                ? `<div class="ws-perm high"><span>🌐</span><span class="ws-perm-txt"><b>社区内容，非官方</b><br>来自社区作者「${esc(item.author)}」，我们只做了自动检查，没有人工逐行审核。出问题请在工坊里卸载。</span></div>`
                : '';

            // 非社区条目也把作者写出来（社区块里已经带了作者，不重复）
            const authorBlock = ((item.source !== 'community' || item.trusted) && item.author)
                ? `<div class="ws-perm"><span>✍️</span><span class="ws-perm-txt">作者：${esc(item.author)}</span></div>`
                : '';

            // 明暗模式不匹配提醒
            let modeWarn = '';
            if (item.mode === 'dark' || item.mode === 'light') {
                const cur = isDarkMode() ? 'dark' : 'light';
                if (cur !== item.mode) {
                    modeWarn = `<div class="ws-perm high"><span>${item.mode === 'dark' ? '🌙' : '☀️'}</span>` +
                        `<span class="ws-perm-txt"><b>配色可能不搭</b><br>你当前是${cur === 'dark' ? '深色' : '浅色'}模式，` +
                        `这个条目是给${item.mode === 'dark' ? '深色' : '浅色'}模式做的。装上去可能看不清文字，照样能装。</span></div>`;
                }
            }

            // 安装后会接管的设置项
            const claimBlock = (item.claims || []).length
                ? `<div class="ws-perm claim"><span>🔒</span><span class="ws-perm-txt"><b>安装后会被接管的设置（${item.claims.length} 项）</b><br>` +
                  item.claims.map((c) => '· ' + esc(c.label) + (c.reason ? '（' + esc(c.reason) + '）' : '')).join('<br>') +
                  '<br>原值不会被覆盖，卸载后自动恢复。</span></div>'
                : '';

            if (item.type === 'theme') {
                els.modalList.innerHTML = authorBlock + communityWarn + modeWarn + claimBlock + '<div class="ws-perm"><span class="ws-perm-txt">🎨 修改背景图 / 遮罩 / 鼠标指针</span></div>';
            } else {
                const perms = (item.permissions || []).map((p) => {
                    const d = WS_PERM_DEFS[p] || { level: 'low', icon: '·', label: p, desc: '' };
                    const cls = d.level === 'high' ? ' high' : '';
                    return `<div class="ws-perm${cls}"><span>${esc(d.icon)}</span>` +
                        `<span class="ws-perm-txt"><b>${esc(d.label)}</b><br>${esc(d.desc)}</span></div>`;
                }).join('');
                const hosts = (item.hosts || []).length
                    ? `<div class="ws-perm high"><span>🌐</span><span class="ws-perm-txt"><b>可访问的域名</b><br>${esc(item.hosts.join('、'))}</span></div>`
                    : '';
                els.modalList.innerHTML = authorBlock + communityWarn + modeWarn + claimBlock + perms + hosts;
            }

                    pendingConfirm = resolve;
                    modal.classList.add('open');
                });
        });
    }

    /* ---------------- 主题皮肤（纯 CSS 皮肤包） ---------------- */

    const SKIN_STYLE_ID = 'pickcat-ws-theme-style';
    let skinCssCache = null;

    function skinClassOf(item) {
        return item && item.htmlClass ? item.htmlClass : 'pickcat-theme-' + String(item ? item.id : '').replace(/^theme[-_]/i, '');
    }

    function removeSkin() {
        const styleTag = document.getElementById(SKIN_STYLE_ID);
        if (styleTag) styleTag.remove();
        const active = state.skin;
        if (active && active.cls) document.documentElement.classList.remove(active.cls);
        state.skin = null;
        activeThemeMode = 'any';
        activeThemeName = '';
    }

    async function fetchSkinCss(item) {
        if (item.css) return String(item.css);
        if (!item.cssFile) return '';
        if (skinCssCache && skinCssCache.id === item.id) return skinCssCache.css;
        const url = assetUrl(item, item.cssFile);
        const res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const raw = await res.text();
        const bad = cssProblem(raw);
        if (bad) throw new Error(bad);
        // 防止样式表里塞 </style> 提前闭合标签
        skinCssCache = { id: item.id, css: raw.replace(/<\/style/gi, '<\\/style') };
        return skinCssCache.css;
    }

    async function applySkin(item) {
        if (!item) return true;
        // 只改设置、没有样式表的主题（如官方示例）也要记下配色倾向
        activeThemeMode = item.mode || 'any';
        activeThemeName = item.name || '';
        themeModeWarned = false;
        if (!item.css && !item.cssFile) return true;
        let css = '';
        try {
            css = await fetchSkinCss(item);
        } catch (e) {
            console.warn('[pickcat] 主题样式加载失败：', e);
            toast('「' + item.name + '」的样式表加载失败');
            return false;
        }
        if (!css) return true;
        removeSkin();
        const styleTag = document.createElement('style');
        styleTag.id = SKIN_STYLE_ID;
        styleTag.textContent = css;
        (document.head || document.documentElement).appendChild(styleTag);
        const cls = skinClassOf(item);
        document.documentElement.classList.add(cls);
        state.skin = { id: item.id, cls: cls };
        // 记住这套皮肤的配色倾向，供 syncShadowTheme 做「模式不搭」提醒
        activeThemeMode = item.mode || 'any';
        activeThemeName = item.name || '';
        themeModeWarned = false;
        return true;
    }

    /* ---------------- 安装 / 卸载 ---------------- */

    // 把插件的 claims 登记进租约栈（后装的优先），不覆盖用户原值
    async function pushClaims(item) {
        if (!item.claims || !item.claims.length) return;
        const res = await get([CLAIMS_KEY]);
        const claims = (res[CLAIMS_KEY] && typeof res[CLAIMS_KEY] === 'object') ? res[CLAIMS_KEY] : {};
        item.claims.forEach((c) => {
            const arr = Array.isArray(claims[c.key]) ? claims[c.key].filter((x) => x && x.id !== item.id) : [];
            if (arr.length >= CLAIM_MAX_PER_KEY) return;   // 抢的插件太多，这一项就不接了
            arr.push({ id: item.id, name: item.name, value: c.value, label: c.label, at: Date.now() });
            claims[c.key] = arr;
        });
        await set({ [CLAIMS_KEY]: claims });
    }

    // 撕掉某个插件的全部租约
    async function dropClaims(id) {
        const res = await get([CLAIMS_KEY]);
        const claims = (res[CLAIMS_KEY] && typeof res[CLAIMS_KEY] === 'object') ? res[CLAIMS_KEY] : {};
        let changed = false;
        Object.keys(claims).forEach((k) => {
            const arr = Array.isArray(claims[k]) ? claims[k] : [];
            const next = arr.filter((x) => !(x && x.id === id));
            if (next.length !== arr.length) {
                changed = true;
                if (next.length) claims[k] = next; else delete claims[k];
            }
        });
        if (changed) await set({ [CLAIMS_KEY]: claims });
    }

    async function install(item) {
        const ok = await confirmInstall(item);
        if (!ok) return;

        if (item.type === 'theme') {
            const keys = Object.keys(item.apply || {});
            const prevRes = await get(keys);
            const prev = {};
            keys.forEach((k) => { prev[k] = prevRes[k]; });
            await set(item.apply || {});
            const skinOk = await applySkin(item);
            if (!skinOk) {
                // 样式表 404 / 被删：标成「资源缺失」，卡片上直接提示，别让人反复点
                item.__broken = true;
                render();
                // 样式表没加载 / 没过审：别把设置改到半截状态
                const back = {};
                Object.keys(prev).forEach((k) => { back[k] = prev[k] === undefined ? '' : prev[k]; });
                if (Object.keys(back).length) await set(back);
                loadAllConfigs();
                return;
            }
            state.installed[item.id] = { type: 'theme', version: item.version, name: item.name, prev: prev, claimVer: item.version, at: Date.now() };
        } else {
            state.installed[item.id] = {
                type: 'plugin',
                version: item.version,
                name: item.name,
                enabled: true,
                permissions: item.permissions || [],
                hosts: item.hosts || [],
                claimVer: item.version,
                at: Date.now()
            };
            if (!pluginData[item.id]) {
                const defaults = {};
                (item.settings || []).forEach((f) => { if (f.default !== undefined) defaults[f.key] = f.default; });
                pluginData[item.id] = { settings: defaults };
                await savePluginData(item.id);
            }
        }

        await pushClaims(item);
        await saveState();
        render();
        loadAllConfigs();
        if (panelRefreshHook) { try { panelRefreshHook(); } catch (e) { /* ignore */ } }
        if (item.type === 'theme') {
            toast(`已应用主题「${item.name}」`);
        } else {
            toast(`已安装「${item.name}」`);
            await runPlugins();
        }
    }

    // 作者更新了代码：重新走一遍「权限确认」，确认后放行新指纹
    async function reconfirm(item) {
        const ok = await confirmInstall(item);
        if (!ok) return;
        const rec = state.installed[item.id];
        if (!rec) return;
        rec.needsConfirm = false;
        if (rec.newHash) { rec.codeHash = rec.newHash; delete rec.newHash; }
        await saveState();
        render();
        toast('已确认「' + item.name + '」的新版本，插件马上就绪');
        runPlugins();
    }

    async function uninstall(id) {
        const item = itemById(id);
        const rec = state.installed[id];
        if (!rec) return;

        if (rec.type === 'theme') {
            const prev = rec.prev || {};
            const patch = {};
            Object.keys(prev).forEach((k) => { patch[k] = prev[k] === undefined ? '' : prev[k]; });
            if (Object.keys(patch).length) await set(patch);
            if (state.skin && state.skin.id === id) removeSkin();
            loadAllConfigs();
        } else {
            sendToSandbox({ type: 'stop', payload: { id: id } });
            removePluginUi(id);
            await remove([WS_DATA_PREFIX + id]);
            delete pluginData[id];
        }

        await dropClaims(id);
        delete state.installed[id];
        await saveState();
        render();
        loadAllConfigs();
        if (panelRefreshHook) { try { panelRefreshHook(); } catch (e) { /* ignore */ } }
        toast(`已卸载「${item ? item.name : id}」`);
    }

    async function togglePlugin(id) {
        const rec = state.installed[id];
        if (!rec) return;
        rec.enabled = rec.enabled === false;
        await saveState();
        render();
        if (rec.enabled === false) {
            sendToSandbox({ type: 'stop', payload: { id: id } });
            removePluginUi(id);
            toast('已停用，刷新页面后彻底消失');
        } else {
            await runPlugins();
            toast('已启用');
        }
    }

    async function setSafeMode(on) {
        state.safeMode = !!on;
        await saveState();
        if (state.safeMode) {
            Object.keys(state.installed).forEach((id) => {
                if (state.installed[id].type === 'plugin') {
                    sendToSandbox({ type: 'stop', payload: { id: id } });
                    removePluginUi(id);
                }
            });
            toast('⛑ 安全模式已开启，所有插件已停用');
            // 安全模式 = 一键把所有权还给你：撕掉全部设置租约
            await set({ [CLAIMS_KEY]: {} });
            loadAllConfigs();
            if (panelRefreshHook) { try { panelRefreshHook(); } catch (e) { /* ignore */ } }
        } else {
            toast('安全模式已关闭');
            await runPlugins();
        }
        render();
    }

    /* ---------------- 沙盒通信 ---------------- */

    function ensureSandbox() {
        // iframe 有可能被页面的重渲染弄掉（body 被换掉 / 别的扩展开清节点），
        // 这时它还在变量里，但已经脱离文档、永远不会再发 ready。
        if (frame && (!frame.isConnected || !frame.contentWindow)) {
            try { frame.remove(); } catch (e) { /* ignore */ }
            frame = null;
            frameReady = false;
        }
        if (frame && frameReady) return Promise.resolve();
        if (!frame) {
            frame = document.createElement('iframe');
            frame.id = 'pickcat-sandbox-frame';
            frame.src = chrome.runtime.getURL('sandbox.html');
            frame.setAttribute('aria-hidden', 'true');
            frame.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;border:0;opacity:0;pointer-events:none;';
            (document.body || document.documentElement).appendChild(frame);
        }
        return new Promise((resolve) => {
            readyResolvers.push(resolve);
            setTimeout(() => {
                if (!frameReady) {
                    const i = readyResolvers.indexOf(resolve);
                    if (i !== -1) readyResolvers.splice(i, 1);
                    try {
                        if (frame && frame.parentNode) frame.parentNode.removeChild(frame);
                    } catch (e) { /* ignore */ }
                    frame = null;
                    frameReady = false;
                    resolve();
                }
            }, 6000);
        });
    }

    function sendToSandbox(msg) {
        if (!frame || !frame.contentWindow) return;
        try {
            frame.contentWindow.postMessage(Object.assign({ __pickcat: 1 }, msg), '*');
        } catch (e) { /* 忽略 */ }
    }

    function replyCall(id, ok, data) {
        sendToSandbox({ type: 'call-reply', id: id, ok: ok, data: data });
    }

    window.addEventListener('message', (ev) => {
        const d = ev.data;
        if (!d || d.__pickcat !== 1) return;
        // 只接受我们自己那个 iframe 发来的消息，防止页面脚本伪造信封调用宿主能力
        if (!frame || !frame.contentWindow || ev.source !== frame.contentWindow) return;

        if (d.type === 'ready') {
            const self = d.self || {};
            console.log('[pickcat] 沙盒就绪：origin=' + self.origin + ' canEval=' + self.canEval + ' 已拦截网络 API=' + JSON.stringify(self.stubbedNet || []));
            if (self.netLeaked && self.netLeaked.length) {
                console.warn('[pickcat] 以下网络 API 的隔离桩未生效：' + self.netLeaked.join(', '));
            }
            frameReady = true;
            readyResolvers.splice(0).forEach((fn) => fn());
            return;
        }
        if (d.type === 'call') {
            try {
                const result = handleCall(d.method, d.args || {}, d.pluginId);
                if (result && typeof result.then === 'function') {
                    result.then((r) => replyCall(d.id, true, r)).catch((e) => replyCall(d.id, false, { error: String(e && e.message || e) }));
                } else {
                    replyCall(d.id, true, result);
                }
            } catch (e) {
                replyCall(d.id, false, { error: String(e && e.message || e) });
            }
            return;
        }
        if (d.type === 'log') {
            const p = d.payload || {};
            if (p.level === 'error') console.error('[pickcat-plugin:' + p.pluginId + ']', p.text);
            else console.log('[pickcat-plugin:' + p.pluginId + ']', p.text);
            return;
        }
        if (d.type === 'plugin-unloaded') {
            removePluginUi((d.payload || {}).id);
            return;
        }

        if (d.type === 'crashed') {
            const p = d.payload || {};
            const ids = (p.ids && p.ids.length) ? p.ids : (p.id ? [p.id] : []);
            let touched = false;
            ids.forEach(function (id) {
                const rec = state.installed[id];
                if (!rec) return;
                rec.crashed = true;
                rec.crashReason = p.reason || '无响应';
                delete rec.enabled;
                touched = true;
                const item = itemById(id);
                toast('⚡「' + (item ? item.name : id) + '」无响应，已强制停用：' + (rec.crashReason || '') +
                    '。页面没事，可以在这儿点「重试」。', 9000);
                removePluginUi(id);
            });
            if (!touched) return;
            saveState();
            render();
            return;
        }

        if (d.type === 'worker-failed') {
            console.warn('[pickcat-workshop] 插件运行时启动失败：' + ((d.payload || {}).error || ''));
            return;
        }
    });

    // 用户点「重试」：清掉卡死标记，重建 Worker，重新跑一遍
    async function revivePlugin(id) {
        const rec = state.installed[id];
        if (!rec) return;
        delete rec.crashed;
        delete rec.crashReason;
        await saveState();
        sendToSandbox({ type: 'revive' });
        render();
        toast('正在重启「' + (itemById(id) ? itemById(id).name : id) + '」…');
        setTimeout(function () { runPlugins(); }, 300);
    }

    // 举报：不搞自己的服务器，直接开一个预填好的 GitHub Issue。
    // 好处是「举报」这件事本身也是公开、可追溯的，谁都能看见。
    function reportItem(item) {
        const title = '[举报] ' + item.id;
        const body = [
            '### 举报的条目',
            '',
            '`' + item.id + '`　（' + (item.name || '') + ' · ' + (item.type === 'theme' ? '主题' : '插件') + ' · by ' + (item.author || '匿名') + '）',
            '',
            '### 问题类型',
            '',
            '- [ ] 看起来在骗人（诱导输入密码 / Key 等）',
            '- [ ] 页面显示异常 / 挡不住内容',
            '- [ ] 内容不适合出现在这里',
            '- [ ] 其他',
            '',
            '### 具体描述',
            '',
            '（在这里写清楚你看到了什么；有截图的话可以直接把图拖进来）',
            '',
            '### 你的浏览器',
            '',
            navigator.userAgent
        ].join('\n');
        const url = REPO_URL + '/issues/new?labels=report&title=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(body);
        try {
            window.open(url, '_blank', 'noopener');
        } catch (e) {
            copyText(url);
            toast('已复制举报链接，粘贴到浏览器打开就行');
        }
    }

    const NEED_PERM = {
        getPostContent: 'dom-read',
        addInteractionButton: 'ui-interaction',
        showCard: 'ui-interaction',
        updateCard: 'ui-interaction',
        closeCard: 'ui-interaction',
        showToast: 'notify',
        copy: 'clipboard-write',
        'storage.set': 'storage',
        fetch: 'network'
    };

    // 插件消息配额：单插件每秒最多 60 条，防止恶意插件刷爆宿主
    const MSG_QUOTA = 60;
    const msgBuckets = new Map();   // pluginId -> { t, n }
    function checkQuota(pluginId) {
        const now = Date.now();
        let b = msgBuckets.get(pluginId);
        if (!b || now - b.t > 1000) { b = { t: now, n: 0 }; msgBuckets.set(pluginId, b); }
        b.n++;
        if (b.n > MSG_QUOTA) {
            throw new Error('调用太频繁（超过 ' + MSG_QUOTA + ' 次/秒），已限流');
        }
    }

    // 宿主侧再判一遍 hosts 白名单：沙盒里的判断不能当安全依据
    function hostAllowed(hosts, url) {
        let u;
        try { u = new URL(String(url)); } catch (e) { return false; }
        if (u.protocol !== 'https:') return false;
        const host = u.hostname.toLowerCase();
        return (hosts || []).some((h) => {
            h = String(h).toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\*\./, '');
            return host === h || host.slice(-(h.length + 1)) === '.' + h;
        });
    }

    // 唯一的网络出口：交给 background service worker
    function proxyFetch(pluginId, args) {
        const rec = state.installed[pluginId];
        if (!hostAllowed(rec.hosts, args && args.url)) {
            return Promise.reject(new Error('域名不在该插件的 hosts 白名单内，请求已被拦截'));
        }
        return new Promise((resolve, reject) => {
            let done = false;
            const timer = setTimeout(() => {
                if (done) return;
                done = true;
                reject(new Error('网络请求超时'));
            }, 32000);
            try {
                chrome.runtime.sendMessage({
                    type: 'pickcat-net',
                    payload: {
                        url: args.url,
                        method: args.method || 'GET',
                        headers: args.headers || {},
                        body: args.body
                    }
                }, (res) => {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    const err = chrome.runtime.lastError;
                    if (err) { reject(new Error('网络通道不可用：' + err.message)); return; }
                    resolve(res || { ok: false, error: '没有拿到响应' });
                });
            } catch (e) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                reject(new Error('网络通道不可用：' + ((e && e.message) || e)));
            }
        });
    }

    function handleCall(method, args, pluginId) {
        const rec = state.installed[pluginId];
        if (!rec || rec.type !== 'plugin') throw new Error('插件 ' + pluginId + ' 未安装或已停用');
        checkQuota(pluginId);
        const need = NEED_PERM[method];
        if (need && (rec.permissions || []).indexOf(need) === -1) {
            throw new Error('插件没有申请「' + need + '」权限，调用被拒绝');
        }

        switch (method) {
            case 'fetch': return proxyFetch(pluginId, args || {});
            case 'getPostContent': return getPostContent();
            case 'addInteractionButton': return addButton(pluginId, args);
            case 'removeInteractionButton': removeButton(args.buttonId); return true;
            case 'showCard': return showCard(args, pluginId);
            case 'updateCard': updateCard(args.cardId, args.text); return true;
            case 'closeCard': closeCard(args.cardId); return true;
            case 'showToast': toast(args.text); return true;
            case 'copy': return copyText(args.text);
            case 'storage.set': return saveStorage(pluginId, args.key, args.value);
            default: throw new Error('未知的调用：' + method);
        }
    }

    /* ---------------- 插件能用到的能力实现 ---------------- */

    function getPostContent() {
        const pick = (sels) => {
            for (const s of sels) {
                const el = document.querySelector(s);
                if (el && el.innerText && el.innerText.trim().length > 60) return el;
            }
            return null;
        };
        const h1 = document.querySelector('h1');
        let title = (h1 && h1.innerText ? h1.innerText : '').trim();
        if (!title) title = (document.title || '').replace(/\s*[-|｜—].*$/, '').trim();

        const box = pick(['article', 'main', '[class*="prose"]', '[class*="markdown"]', '[class*="post-content"]', '[class*="postContent"]', '[class*="detail"]']);
        const raw = box ? box.innerText : (document.body ? document.body.innerText : '');
        const text = String(raw || '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
        return { title: title, text: text.slice(0, 12000), url: location.href };
    }

    function ensurePageStyle() {
        if (pageStyleInjected) return;
        pageStyleInjected = true;
        const st = document.createElement('style');
        st.id = 'pickcat-ws-style';
        st.textContent = `
            #pickcat-plugin-bar { position: fixed; left: 18px; bottom: 96px; z-index: 999990; display: flex; flex-direction: column; gap: 8px; }
            #pickcat-plugin-bar .ws-pbtn { display: flex; align-items: center; gap: 6px; padding: 10px 16px; border-radius: 999px;
                border: 1px solid rgba(255,255,255,.45); background: linear-gradient(180deg, rgba(255,255,255,0.42), rgba(255,255,255,0.20));
                color: #22304a; font: 600 13px/1 -apple-system, system-ui, sans-serif;
                cursor: pointer; box-shadow: inset 0 1px 0 rgba(255,255,255,0.7), 0 10px 28px rgba(15,20,40,0.22);
                backdrop-filter: blur(22px) saturate(170%); -webkit-backdrop-filter: blur(22px) saturate(170%);
                transition: transform .3s cubic-bezier(0.34,1.56,0.64,1), background .25s, box-shadow .3s; }
            #pickcat-plugin-bar .ws-pbtn:hover { transform: translateY(-2px) scale(1.03); background: linear-gradient(180deg, rgba(99,102,241,0.85), rgba(79,70,229,0.9)); color: #fff; box-shadow: inset 0 1px 0 rgba(255,255,255,0.4), 0 14px 34px rgba(79,70,229,0.4); }
            .pickcat-ws-card { position: fixed; right: 22px; bottom: 90px; z-index: 999991; width: 340px; max-height: 68vh;
                display: flex; flex-direction: column; background: linear-gradient(180deg, rgba(255,255,255,0.62), rgba(255,255,255,0.36));
                color: #1f2937; border: 1px solid rgba(255,255,255,0.5);
                border-radius: 22px; box-shadow: inset 0 1px 0 rgba(255,255,255,0.7), inset 0 0 0 1px rgba(255,255,255,0.14), 0 24px 60px rgba(15,20,40,0.3);
                backdrop-filter: blur(30px) saturate(175%); -webkit-backdrop-filter: blur(30px) saturate(175%);
                font: 13px/1.6 -apple-system, system-ui, sans-serif; overflow: hidden; }
            .pickcat-ws-card .ws-ch { display: flex; align-items: center; gap: 8px; padding: 11px 12px; border-bottom: 1px solid rgba(15,20,40,.08); }
            .pickcat-ws-card .ws-ct { flex: 1; font-weight: 700; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .pickcat-ws-card .ws-cx { border: 0; background: transparent; color: #64748b; font-size: 18px; line-height: 1; cursor: pointer; padding: 0 4px; }
            .pickcat-ws-card .ws-cb { padding: 12px; overflow: auto; white-space: pre-wrap; word-break: break-word; font-size: 13px; }
            .pickcat-ws-card .ws-cb::-webkit-scrollbar { width: 10px; }
            .pickcat-ws-card .ws-cb::-webkit-scrollbar-track { background: transparent; }
            .pickcat-ws-card .ws-cb::-webkit-scrollbar-thumb { background-color: rgba(15,20,40,.18);
                border-radius: 999px; border: 3px solid transparent; background-clip: content-box; }
            .pickcat-ws-card .ws-cb:hover::-webkit-scrollbar-thumb { background-color: rgba(15,20,40,.34); background-clip: content-box; }
            .pickcat-ws-card .ws-cf { display: flex; gap: 8px; padding: 8px 12px 12px; }
            .pickcat-ws-card .ws-cf button { flex: 1; padding: 8px; border-radius: 9px; border: 1px solid rgba(15,20,40,.14);
                background: rgba(255,255,255,0.28); color: #374151; font: 600 12px -apple-system, system-ui, sans-serif; cursor: pointer;
                box-shadow: inset 0 1px 0 rgba(255,255,255,0.5); backdrop-filter: blur(10px);
                transition: transform .25s cubic-bezier(0.34,1.56,0.64,1), border-color .2s, color .2s, background .2s; }
            .pickcat-ws-card .ws-cf button:hover { border-color: #6366f1; color: #4F46E5; background: rgba(255,255,255,0.45); transform: translateY(-1px); }
            .pickcat-ws-card.loading .ws-cb::after { content: ''; display: inline-block; width: 9px; height: 9px; margin-left: 6px;
                border-radius: 50%; border: 2px solid rgba(79,70,229,.3); border-top-color: #4F46E5; animation: pickcat-spin .8s linear infinite; }
            @keyframes pickcat-spin { to { transform: rotate(360deg); } }
        `;
        (document.head || document.documentElement).appendChild(st);
    }

    function ensureBar() {
        let bar = document.getElementById('pickcat-plugin-bar');
        if (!bar) {
            ensurePageStyle();
            bar = document.createElement('div');
            bar.id = 'pickcat-plugin-bar';
            (document.body || document.documentElement).appendChild(bar);
        }
        return bar;
    }

    function addButton(pluginId, args) {
        const bar = ensureBar();
        if (bar.querySelector(`[data-btn="${CSS.escape(args.buttonId)}"]`)) return true;
        const b = document.createElement('button');
        b.className = 'ws-pbtn';
        b.dataset.btn = args.buttonId;
        b.dataset.plugin = pluginId;
        const icon = document.createElement('span');
        icon.textContent = args.icon || '✨';
        const label = document.createElement('span');
        label.textContent = args.label || '插件';
        b.appendChild(icon);
        b.appendChild(label);
        b.addEventListener('click', () => {
            sendToSandbox({ type: 'event', payload: { name: 'button-click', buttonId: args.buttonId } });
        });
        bar.appendChild(b);
        return true;
    }

    function removeButton(buttonId) {
        const el = document.querySelector(`#pickcat-plugin-bar [data-btn="${CSS.escape(buttonId)}"]`);
        if (el) el.remove();
        const bar = document.getElementById('pickcat-plugin-bar');
        if (bar && !bar.children.length) bar.remove();
    }

    function removePluginUi(pluginId) {
        const bar = document.getElementById('pickcat-plugin-bar');
        if (bar) {
            Array.prototype.slice.call(bar.querySelectorAll('[data-plugin]')).forEach((b) => {
                if (b.dataset.plugin === pluginId) b.remove();
            });
            if (!bar.children.length) bar.remove();
        }
        Array.prototype.slice.call(document.querySelectorAll('.pickcat-ws-card[data-plugin="' + CSS.escape(pluginId) + '"]')).forEach((c) => c.remove());
    }

    function showCard(args, pluginId) {
        ensurePageStyle();
        const id = 'pickcat-ws-card-' + (++cardSeq);
        const el = document.createElement('div');
        el.className = 'pickcat-ws-card' + (args.loading ? ' loading' : '');
        el.id = id;
        if (pluginId) el.dataset.plugin = pluginId;
        el.innerHTML = '<div class="ws-ch"><span class="ws-ct"></span><button class="ws-cx" title="关闭">×</button></div>' +
            '<div class="ws-cb"></div><div class="ws-cf"><button class="ws-copy">复制</button></div>';
        el.querySelector('.ws-ct').textContent = args.title || '插件输出';
        el.querySelector('.ws-cb').textContent = args.text || '';
        el.querySelector('.ws-cx').addEventListener('click', () => el.remove());
        el.querySelector('.ws-copy').addEventListener('click', () => {
            copyText(el.querySelector('.ws-cb').textContent || '').then(() => toast('已复制'));
        });
        (document.body || document.documentElement).appendChild(el);
        return id;
    }

    function updateCard(cardId, text) {
        const el = document.getElementById(cardId);
        if (!el) return;
        el.classList.remove('loading');
        el.querySelector('.ws-cb').textContent = text;
    }

    function closeCard(cardId) {
        const el = document.getElementById(cardId);
        if (el) el.remove();
    }

    function copyText(text) {
        const done = () => toast('已复制到剪贴板');
        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
        }
        return Promise.resolve(fallbackCopy(text, done));
    }

    function fallbackCopy(text, done) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); done(); } catch (e) { toast('复制失败，请手动选中复制'); }
        ta.remove();
    }

    function saveStorage(pluginId, key, value) {
        if (!pluginData[pluginId]) pluginData[pluginId] = {};
        pluginData[pluginId][key] = value;
        return savePluginData(pluginId).then(() => true);
    }

    /* ---------------- 启动插件 ---------------- */

    async function sha256Hex(text) {
        try {
            if (!(window.crypto && window.crypto.subtle && window.TextEncoder)) return '';
            const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
            return Array.prototype.map.call(new Uint8Array(buf), (b) => ('00' + b.toString(16)).slice(-2)).join('');
        } catch (e) {
            return '';
        }
    }

    async function loadPluginCode(item) {
        let url = '';
        if (item.entry) url = assetUrl(item, item.entry);
        else if (item.url) url = assetUrl(item, item.url);
        if (!url) throw new Error('该插件没有代码入口');

        const res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok) throw new Error('读取插件代码失败：' + res.status);
        const code = await res.text();
        if (!code || code.length > 200 * 1024) throw new Error('插件代码为空或超过 200KB');

        // 社区插件带 sha256 时必须对得上，防止 CDN 上的内容被换掉
        if (item.sha256) {
            const got = await sha256Hex(code);
            if (!got) throw new Error('本环境不支持指纹校验，已拒绝运行');
            if (got !== item.sha256) throw new Error('代码指纹不匹配（清单写的是 ' + item.sha256.slice(0, 8) + '…，实际 ' + got.slice(0, 8) + '…）');
        } else if (item.source === 'community') {
            throw new Error('社区插件必须在清单里提供 sha256');
        }
        return code;
    }

    function scheduleSandboxRetry() {
        if (sandboxRetryTimer) clearTimeout(sandboxRetryTimer);
        sandboxRetryTimer = setTimeout(() => {
            sandboxRetryTimer = 0;
            try { runPlugins(); } catch (e) { /* ignore */ }
        }, sandboxTries * 1200);
    }

    async function runPlugins() {
        if (state.safeMode) return;
        const targets = Object.keys(state.installed).filter((id) => {
            const rec = state.installed[id];
            if (rec.revoked || isRevoked(id)) return false;   // 被下架的插件永不再启动
            return rec.type === 'plugin' && rec.enabled !== false;
        });
        if (!targets.length) return;

        await ensureSandbox();
        if (!frameReady) {
            // 冷启动时 iframe 偶尔慢一拍，以前直接放弃并打红字；现在重试 3 次（累计 1.2s / 2.4s / 3.6s）
            if (sandboxTries < SANDBOX_MAX_TRIES) {
                sandboxTries += 1;
                console.log('[pickcat-workshop] 沙盒还没就绪，' + (sandboxTries * 1200) + 'ms 后重试（第 ' + sandboxTries + '/' + SANDBOX_MAX_TRIES + ' 次）');
                scheduleSandboxRetry();
            } else {
                console.warn('[pickcat-workshop] 沙盒尝试 ' + SANDBOX_MAX_TRIES + ' 次仍未就绪，本次不启动插件（刷新页面即可重试）');
                sandboxTries = 0;
            }
            return;
        }
        sandboxTries = 0;

        for (const id of targets) {
            const rec = state.installed[id];
            const item = itemById(id);
            if (!item) continue;
            // 上次卡死过的插件不自动启动，等用户在卡片上点「重试」
            if (rec.crashed) continue;
            try {
                const code = await loadPluginCode(item);

                // 代码指纹变了 = 作者换了内容，必须让用户重新确认一次，
                // 不能因为「已经装过了」就静默升级权限。
                const hash = await sha256Hex(code);
                if (hash && rec.codeHash && rec.codeHash !== hash) {
                    rec.needsConfirm = true;
                    rec.newHash = hash;
                    await saveState();
                    toast('「' + item.name + '」代码已更新，请到创意工坊重新确认');
                    render();
                    continue;
                }
                if (rec.needsConfirm) continue;      // 等用户确认
                if (hash && !rec.codeHash) { rec.codeHash = hash; await saveState(); }

                sendToSandbox({
                    type: 'run',
                    payload: {
                        id: id,
                        code: code,
                        data: pluginData[id] || {},
                        meta: {
                            id: item.id,
                            name: item.name,
                            version: item.version,
                            author: item.author,
                            hosts: rec.hosts || [],
                            granted: rec.permissions || []
                        }
                    }
                });
            } catch (e) {
                console.warn('[pickcat-workshop] 启动 ' + id + ' 失败：' + (e && e.message || e));
                toast('插件「' + item.name + '」启动失败');
            }
        }
    }

    /* ---------------- 事件绑定 ---------------- */

    function bind() {
        els.chips.addEventListener('click', (ev) => {
            const chip = ev.target.closest ? ev.target.closest('.ws-chip') : null;
            if (!chip) return;
            filterCat = chip.dataset.filter;
            render();
        });

        els.search.addEventListener('input', () => {
            keyword = els.search.value.trim();
            render();
        });

        els.safeMode.addEventListener('change', () => setSafeMode(els.safeMode.checked));

        if (els.refresh) {
            els.refresh.addEventListener('click', async () => {
                els.refresh.disabled = true;
                els.refresh.textContent = '同步中…';
                // 手动同步 = 不听缓存，先把旧缓存删掉，免得又被它顶回来
                try { await remove([CATALOG_CACHE_KEY]); } catch (e) { /* ignore */ }
                const r = await refreshCommunity(null);
                els.refresh.disabled = false;
                els.refresh.textContent = '🌐 同步';
                toast(r === 'ok'
                    ? `社区清单已同步：${remoteMerged} 个条目` + (remoteUpdated ? `（清单 ${String(remoteUpdated).slice(0, 16).replace('T', ' ')}）` : '')
                    : '社区清单同步失败，先用内置内容');
            });
        }

        els.grid.addEventListener('click', (ev) => {
            const btn = ev.target.closest ? ev.target.closest('button[data-act]') : null;
            if (!btn) return;
            const id = btn.dataset.id;
            const act = btn.dataset.act;
            const item = itemById(id);
            if (act === 'install' && item) install(item);
            else if (act === 'uninstall') uninstall(id);
            else if (act === 'toggle') togglePlugin(id);
            else if (act === 'reconfirm' && item) reconfirm(item);
            else if (act === 'revive') revivePlugin(id);
            else if (act === 'report' && item) reportItem(item);
            else if (act === 'gear') {
                const box = els.grid.querySelector(`[data-settings="${CSS.escape(id)}"]`);
                if (box) box.classList.toggle('open');
            }
        });

        els.grid.addEventListener('change', (ev) => {
            const input = ev.target;
            if (!input || !input.dataset || !input.dataset.field) return;
            const card = input.closest('[data-card]');
            if (!card) return;
            const id = card.dataset.card;
            if (!pluginData[id]) pluginData[id] = {};
            if (!pluginData[id].settings) pluginData[id].settings = {};
            // switch 存 boolean，number 存数字，其余存字符串
            let val = input.value;
            if (input.dataset.kind === 'bool' || input.type === 'checkbox') val = !!input.checked;
            else if (input.type === 'number') val = input.value === '' ? '' : Number(input.value);
            pluginData[id].settings[input.dataset.field] = val;
            savePluginData(id).then(() => {
                sendToSandbox({ type: 'storage-sync', payload: { id: id, data: pluginData[id] } });
                toast('已保存设置');
            });
        });
    }

    /* ---------------- 对外接口 ---------------- */

    // 老用户补登记：清单里新加了 claims（比如万圣夜惊魂）时，不用卸载重装也能生效。
    // 只在「已安装版本」和「清单版本」不一致时补一次，这样用户手动点过「释放」不会被反复抢回去。
    async function syncClaimsFromCatalog() {
        let touched = false;
        for (const id of Object.keys(state.installed)) {
            const item = itemById(id);
            const rec = state.installed[id];
            if (!item || !rec || !item.claims || !item.claims.length) continue;
            if (rec.claimVer === item.version) continue;
            await pushClaims(item);
            rec.claimVer = item.version;
            touched = true;
            console.info('[pickcat-workshop] 已补登记接管项：', id, item.claims.map((c) => c.key).join(', '));
        }
        if (touched) {
            await saveState();
            loadAllConfigs();
            if (panelRefreshHook) { try { panelRefreshHook(); } catch (e) { /* ignore */ } }
        }
    }

    async function mount(root) {
        shadow = root;
        els.grid = root.getElementById('wsGrid');
        els.chips = root.getElementById('wsChips');
        els.search = root.getElementById('wsSearch');
        els.safeMode = root.getElementById('wsSafeMode');
        els.status = root.getElementById('wsStatusText');
        els.refresh = root.getElementById('wsRefresh');
        if (!els.grid) return;

        bind();

        const res = await get([WS_STATE_KEY]);
        state = res[WS_STATE_KEY] && typeof res[WS_STATE_KEY] === 'object'
            ? Object.assign({ installed: {}, safeMode: false }, res[WS_STATE_KEY])
            : { installed: {}, safeMode: false };
        if (!state.installed) state.installed = {};

        const dataKeys = Object.keys(state.installed).map((id) => WS_DATA_PREFIX + id);
        const dataRes = dataKeys.length ? await get(dataKeys) : {};
        dataKeys.forEach((k) => { pluginData[k.replace(WS_DATA_PREFIX, '')] = dataRes[k] || {}; });

        await loadCatalog();
        render();
        await syncClaimsFromCatalog();

        // 刷新页面后把皮肤重新贴回去（纯 CSS，不依赖插件沙盒）
        if (state.skin && state.skin.id) {
            const skinItem = itemById(state.skin.id);
            if (skinItem && (skinItem.css || skinItem.cssFile)) {
                await applySkin(skinItem);
            } else if (state.skin.cls) {
                document.documentElement.classList.add(state.skin.cls);
            }
        }

        if (runningCount() > 0) runPlugins();
    }

    function onTabOpen() {
        if (!els.grid) return;
        render();
        // 第一次进工坊就把话说清楚，别等用户装完才发现有风险
        ensureConsent().then((agree) => {
            if (!agree) {
                toast('没同意也没关系，工坊随时可以再来喵～', 4000);
            }
        }).catch(() => {});
    }

    return { mount: mount, onTabOpen: onTabOpen, run: runPlugins, toast: toast };
})();

/* ==========================================================================
   模块 7：版本升级提示（只弹一次）
   说明：content script 拿不到 chrome.runtime.onInstalled，
        所以自己存一个「上次运行的版本号」来判断是升级还是首次安装。
   ========================================================================== */
(function initVersionNotice() {
    const VER_KEY = 'pickcat_app_version';
    // 旧版本（没有版本号标记）留下的痕迹，用来区分「升级」和「全新安装」
    const LEGACY_KEYS = ['pickcatBgUrl', 'pickcatMaskEnabled', 'pickcatCursor', 'pickcatCustomCursor'];

    // 升级提示用：同样按四段（主.中.小.补丁）比，缺的位当 0
    function cmpVer(a, b) {
        function parts(v) {
            const raw = String(v == null ? '' : v).trim().replace(/^v/i, '').split(/[^0-9]+/);
            const out = [];
            for (let i = 0; i < 4; i++) {
                const n = parseInt(raw[i], 10);
                out.push(isFinite(n) && n > 0 ? n : 0);
            }
            return out;
        }
        const pa = parts(a);
        const pb = parts(b);
        for (let i = 0; i < 4; i++) {
            if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
        }
        return 0;
    }

    function currentVersion() {
        try {
            if (chrome.runtime && chrome.runtime.getManifest) {
                return chrome.runtime.getManifest().version;
            }
        } catch (e) { /* 扩展被重载后旧上下文会抛错，忽略 */ }
        return '';
    }

    function show(text) {
        try {
            if (typeof Workshop !== 'undefined' && Workshop && Workshop.toast) {
                Workshop.toast(text, 9000);
            }
        } catch (e) { /* 面板还没建好就静默跳过 */ }
    }

    setTimeout(function () {
        const ver = currentVersion();
        if (!ver) return;
        try {
            chrome.storage.local.get([VER_KEY].concat(LEGACY_KEYS), function (res) {
                if (chrome.runtime.lastError) return;
                res = res || {};
                const prev = res[VER_KEY];
                const hasLegacy = LEGACY_KEYS.some(function (k) {
                    return res[k] !== undefined && res[k] !== '' && res[k] !== null;
                });

                if (prev && cmpVer(prev, ver) >= 0) return;   // 同版本或更旧，不打扰

                if (prev || hasLegacy) {
                    // 老用户升级：只说版本变化和新增了什么，不要吓唬人
                    // （以前这里写「加喵后缀需要重填」，但旧版 Pickcat-Plus 的键和新版同名同义，
                    //   背景/遮罩/指针全部自动继承；真正要重填的只有「独立的加喵插件」用户，
                    //   而那种用户是全新安装、storage 是空的，根本走不到这个分支，所以文案放在 README 里就好）
                    show('⚡ pickcat PRO 已更新到 v' + ver + '：原来的设置都还在。新的「创意工坊」在侧栏第 4 个标签喵～');
                } else {
                    // 全新安装：欢迎一下
                    show('🐾 欢迎使用 pickcat PRO v' + ver + '，点右边的小球开始折腾喵～');
                }

                try {
                    chrome.storage.local.set({ [VER_KEY]: ver });
                } catch (e) { /* 忽略 */ }
            });
        } catch (e) { /* 上下文失效，忽略 */ }
    }, 3000);
})();
/* ===== 搜索页：关键词命中占比（饼图小窗） ===== */
(function pickcatSearchStat() {
    const BASE_KEY = 'pickcatSearchBase';
    const BASE_TTL = 7 * 24 * 60 * 60 * 1000;
    const COLOR = { topics: '#d7263d', works: '#2f6fed', users: '#eba234' };
    const NAME = { topics: '帖子', works: '作品', users: '用户' };

    let btnHost = null, btnRoot = null, btn = null;
    let popHost = null, pop = null;
    let open = false, inputEl = null, state = null, runId = 0, tickTimer = null;
    let lastRect = null;

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
        });
    }

    function api(path) {
        return fetch('/api/v1' + path, {
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
            cache: 'no-store'
        }).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
        });
    }

    function readCount(j) {
        const rc = j && j.resultCount;
        if (!rc || typeof rc.value !== 'number') return { value: (j && j.items ? j.items.length : 0), exact: false };
        return { value: rc.value, exact: rc.relation !== 'gte' };
    }

    async function countKeyword(q) {
        const enc = encodeURIComponent(q);
        const out = {
            topics: { value: 0, exact: true },
            works: { value: 0, exact: true },
            users: { value: 0, exact: true }
        };
        await Promise.all([
            api('/topics?limit=1&q=' + enc).then(function (j) { out.topics = readCount(j); }).catch(function () { out.topics = { value: 0, exact: false }; }),
            api('/search/works?limit=1&q=' + enc).then(function (j) { out.works = readCount(j); }).catch(function () { out.works = { value: 0, exact: false }; }),
            api('/search/users?limit=1&q=' + enc).then(function (j) { out.users = readCount(j); }).catch(function () { out.users = { value: 0, exact: false }; })
        ]);
        return out;
    }

    async function countSite(kind, onTick) {
        const base = kind === 'works' ? '/works?limit=50' : '/topics?limit=50';
        let cursor = null, total = 0, pages = 0;
        for (;;) {
            const path = base + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
            const j = await api(path);
            total += (j.items || []).length;
            pages++;
            if (onTick) onTick(kind, total, pages);
            if (!j.pageInfo || !j.pageInfo.hasNextPage || !j.pageInfo.nextCursor) break;
            cursor = j.pageInfo.nextCursor;
            if (pages > 800) break;
        }
        return total;
    }

    function storageGet(key) {
        return new Promise(function (res) {
            try { chrome.storage.local.get([key], function (o) { res(o || {}); }); } catch (e) { res({}); }
        });
    }
    function storageSet(obj) {
        return new Promise(function (res) {
            try { chrome.storage.local.set(obj, res); } catch (e) { res(); }
        });
    }

    async function loadBase(kinds, onTick) {
        const store = await storageGet(BASE_KEY);
        const cache = store[BASE_KEY] || {};
        const now = Date.now();
        const out = { topics: 0, works: 0, at: 0 };
        for (let i = 0; i < kinds.length; i++) {
            const kind = kinds[i];
            const fresh = cache[kind] && now - (cache[kind + 'At'] || 0) < BASE_TTL;
            if (fresh) { out[kind] = cache[kind]; continue; }
            const n = await countSite(kind, onTick);
            cache[kind] = n;
            cache[kind + 'At'] = Date.now();
            await storageSet({ [BASE_KEY]: cache });
            out[kind] = n;
        }
        out.topics = out.topics || cache.topics || 0;
        out.works = out.works || cache.works || 0;
        out.at = Math.max(cache.topicsAt || 0, cache.worksAt || 0);
        return out;
    }

    function pct(n, d) {
        if (!d) return '—';
        const v = (n / d) * 100;
        if (v > 0 && v < 0.01) return '<0.01%';
        if (v >= 10) return v.toFixed(1) + '%';
        return v.toFixed(2) + '%';
    }

    function pieSvg(items) {
        const total = items.reduce(function (a, b) { return a + b.value; }, 0);
        const R = 52, C = 2 * Math.PI * R;
        let off = 0;
        let arcs = '';
        items.forEach(function (it) {
            if (!it.value || !total) return;
            const len = C * it.value / total;
            arcs += '<circle cx="60" cy="60" r="' + R + '" fill="none" stroke="' + it.color + '" stroke-width="18" '
                + 'stroke-dasharray="' + len + ' ' + (C - len) + '" stroke-dashoffset="' + (-off) + '" '
                + 'transform="rotate(-90 60 60)"></circle>';
            off += len;
        });
        if (!total) arcs = '<circle cx="60" cy="60" r="52" fill="none" stroke="rgba(140,145,155,0.22)" stroke-width="18"></circle>';
        return '<svg viewBox="0 0 120 120" width="112" height="112">' + arcs
            + '<text x="60" y="58" text-anchor="middle" font-size="22" font-weight="700" fill="currentColor">'
            + (total || 0) + '</text>'
            + '<text x="60" y="76" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.55">条命中</text>'
            + '</svg>';
    }

    function render() {
        if (!pop || !state) return;
        const s = state;
        pop.classList.toggle('dark', isDarkSite());
        if (s.error) {
            pop.innerHTML = '<div class="body"><div class="err">' + esc(s.error) + '</div></div>';
            placePop();
            return;
        }
        if (s.loading) {
            pop.innerHTML = '<div class="body"><div class="loading">正在统计「' + esc(s.q) + '」…</div></div>';
            placePop();
            return;
        }
        const c = s.counts;
        const items = [
            { key: 'topics', value: c.topics.value, color: COLOR.topics },
            { key: 'works', value: c.works.value, color: COLOR.works },
            { key: 'users', value: c.users.value, color: COLOR.users }
        ];
        const total = items.reduce(function (a, b) { return a + b.value; }, 0);
        const legend = items.map(function (it) {
            return '<div class="lg"><span class="dot" style="background:' + it.color + '"></span>'
                + '<span class="nm">' + NAME[it.key] + '</span>'
                + '<span class="vl">' + it.value + '</span>'
                + '<span class="pc">' + pct(it.value, total) + '</span></div>';
        }).join('');

        const base = s.base || {};
        const rows = ['topics', 'works'].map(function (k) {
            const num = c[k].value;
            const den = base[k] || 0;
            const w = den ? Math.min(100, (num / den) * 100) : 0;
            return '<div class="br-row"><div class="br-top"><span>' + NAME[k] + '命中 ' + num + ' / 全站 '
                + (den ? den.toLocaleString() : '统计中') + '</span><b>' + (den ? pct(num, den) : '…') + '</b></div>'
                + '<div class="br"><i style="width:' + w.toFixed(2) + '%;background:' + COLOR[k] + '"></i></div></div>';
        }).join('');

        const userRow = '<div class="br-row"><div class="br-top"><span>用户命中 ' + c.users.value + ' / 全站 —</span><b>—</b></div>'
            + '<div class="br"><i style="width:0"></i></div>'
            + '<div class="note">站点未公开用户总量，用户命中只计入构成饼图</div></div>';

        const progress = s.progress ? '<div class="note">' + esc(s.progress) + '</div>' : '';
        const at = base.at ? new Date(base.at) : null;
        const stamp = at ? ('全站基数更新于 ' + (at.getMonth() + 1) + '月' + at.getDate() + '日') : '';

        pop.innerHTML = ''
            + '<div class="hd"><span class="kw">「' + esc(s.q) + '」</span>'
            + '<button class="x" type="button" aria-label="关闭">×</button></div>'
            + '<div class="sub">全站共命中 <b>' + total + '</b> 条' + (s.exactAll ? '' : '（部分为下限）') + '</div>'
            + '<div class="pie">' + pieSvg(items) + '<div class="lg-wrap">' + legend + '</div></div>'
            + '<div class="hr"></div>'
            + '<div class="sec">占全站比例</div>'
            + rows + userRow + progress
            + '<div class="foot">' + stamp + '<button class="re" type="button">重新统计</button></div>';

        const x = pop.querySelector('.x');
        if (x) x.addEventListener('click', function () { toggle(false); });
        const re = pop.querySelector('.re');
        if (re) re.addEventListener('click', function () {
            chrome.storage.local.remove(BASE_KEY, function () { start(s.q); });
        });
        pop.style.display = 'block';
        placePop();
    }

    async function start(q) {
        const my = ++runId;
        state = { q: q, loading: true };
        render();
        let counts;
        try {
            counts = await countKeyword(q);
        } catch (e) {
            if (my !== runId) return;
            state = { q: q, error: '统计失败：' + (e && e.message || e) };
            render();
            return;
        }
        if (my !== runId) return;
        const exactAll = counts.topics.exact && counts.works.exact && counts.users.exact;
        state = { q: q, counts: counts, exactAll: exactAll, base: {} };
        render();

        const kinds = [];
        if (counts.topics.value > 0) kinds.push('topics');
        if (counts.works.value > 0) kinds.push('works');
        if (!kinds.length) return;
        let lastPaint = 0;
        try {
            const base = await loadBase(kinds, function (kind, n, pages) {
                if (my !== runId || !state) return;
                const now = Date.now();
                if (now - lastPaint < 700) return;
                lastPaint = now;
                state.progress = '正在统计全站基数：' + NAME[kind] + '已扫描 ' + pages + ' 页 / ' + n + ' 条';
                render();
            });
            if (my !== runId || !state) return;
            state.base = base;
            state.progress = '';
            render();
        } catch (e) {
            if (my !== runId) return;
            state.progress = '全站基数统计失败：' + (e && e.message || e);
            render();
        }
    }

    function currentKeyword() {
        const fromUrl = new URLSearchParams(location.search).get('q');
        if (fromUrl && fromUrl.trim()) return fromUrl.trim();
        if (inputEl && inputEl.value && inputEl.value.trim()) return inputEl.value.trim();
        return '';
    }

    function isDarkSite() {
        const de = document.documentElement;
        const flag = (de.getAttribute('data-color-mode') || de.getAttribute('data-theme') || '').toLowerCase();
        if (flag === 'dark') return true;
        if (flag === 'light') return false;
        return de.classList.contains('dark');
    }

    function placePop() {
        if (!pop || !popHost) return;
        let r = null;
        if (btn && btnHost && btnHost.style.display !== 'none') {
            const b = btn.getBoundingClientRect();
            if (b.width) r = { right: b.right, top: b.top, bottom: b.bottom };
        }
        if (!r) r = lastRect;
        if (!r) return;
        const w = 320;
        let left = r.right - w;
        if (left < 10) left = 10;
        if (left + w > window.innerWidth - 10) left = window.innerWidth - w - 10;
        pop.style.left = Math.round(left) + 'px';
        pop.style.top = Math.round(r.bottom + 10) + 'px';
        pop.style.width = w + 'px';
        if (pop.offsetHeight && r.bottom + 10 + pop.offsetHeight > window.innerHeight - 10) {
            pop.style.top = Math.max(10, Math.round(r.top - pop.offsetHeight - 10)) + 'px';
        }
    }

    function toggle(force) {
        const next = typeof force === 'boolean' ? force : !open;
        open = next;
        if (!pop) buildPop();
        pop.style.display = open ? 'block' : 'none';
        if (open) {
            const q = currentKeyword();
            if (!q) {
                pop.innerHTML = '<div class="body"><div class="err">搜索框是空的，先搜点什么吧</div></div>';
                placePop();
                return;
            }
            if (!state || state.q !== q) start(q);
            else render();
            placePop();
        }
    }

    function buildButton() {
        btnHost = document.createElement('span');
        btnHost.id = 'pickcat-search-stat';
        btnHost.style.cssText = 'display:none;margin-left:10px;align-self:center;line-height:0;';
        btnRoot = btnHost.attachShadow({ mode: 'open' });
        btnRoot.innerHTML = ''
            + '<style>'
            + ':host{all:initial}'
            + '*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}'
            + '.btn{width:26px;height:26px;border-radius:8px;border:1px solid rgba(140,145,155,0.26);'
            + 'background:rgba(255,255,255,0.72);color:#6b7078;display:flex;align-items:center;justify-content:center;'
            + 'cursor:pointer;padding:0;backdrop-filter:blur(6px);transition:background .18s,color .18s,border-color .18s}'
            + '.btn:hover{color:#d7263d;border-color:rgba(215,38,61,0.4);background:rgba(255,255,255,0.92)}'
            + '</style>'
            + '<button class="btn" type="button" aria-label="关键词命中占比" title="关键词命中占比">'
            + '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9">'
            + '<path d="M12 3a9 9 0 1 0 9 9h-9z"/><path d="M12 3v9h9" stroke-linejoin="round"/></svg>'
            + '</button>';
        btn = btnRoot.querySelector('.btn');
        btn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            toggle();
        });
        // 只拦捕获阶段的下压事件，避免站点「点击外部收起」；click 在冒泡阶段拦，别挡住按钮自己的监听
        ['pointerdown', 'mousedown', 'mouseup'].forEach(function (t) {
            btnHost.addEventListener(t, function (e) { e.stopPropagation(); }, true);
            btnHost.addEventListener(t, function (e) { e.stopPropagation(); });
        });
        btnHost.addEventListener('mousedown', function (e) { e.preventDefault(); }, true);
        btnHost.addEventListener('click', function (e) { e.stopPropagation(); });
    }

    function buildPop() {
        if (popHost) return;
        popHost = document.createElement('div');
        popHost.id = 'pickcat-search-stat-pop';
        popHost.style.cssText = 'position:fixed;left:0;top:0;z-index:2147482000;';
        const sh = popHost.attachShadow({ mode: 'open' });
        sh.innerHTML = ''
            + '<style>'
            + ':host{all:initial}'
            + '*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}'
            + '.pop{position:fixed;display:none;width:320px;padding:14px 14px 10px;border-radius:14px;'
            + 'background:rgba(255,255,255,0.96);border:1px solid rgba(140,145,155,0.22);'
            + 'box-shadow:0 18px 44px rgba(15,20,40,0.18);color:#17181c;backdrop-filter:blur(18px);}'
            + '.hd{display:flex;align-items:center;justify-content:space-between;gap:8px}'
            + '.kw{font-size:14px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
            + '.x{border:none;background:transparent;font-size:17px;line-height:1;color:#9aa0a8;cursor:pointer;padding:0 4px}'
            + '.x:hover{color:#d7263d}'
            + '.sub{font-size:11.5px;color:#8b8f99;margin-top:4px}'
            + '.sub b{color:#17181c}'
            + '.pie{display:flex;align-items:center;gap:12px;margin:10px 0 4px;color:#17181c}'
            + '.lg-wrap{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}'
            + '.lg{display:flex;align-items:center;gap:6px;font-size:11.5px}'
            + '.dot{width:8px;height:8px;border-radius:2px;flex:none}'
            + '.nm{color:#5a5f68}'
            + '.vl{margin-left:auto;font-weight:700}'
            + '.pc{width:52px;text-align:right;color:#8b8f99}'
            + '.hr{height:1px;background:rgba(140,145,155,0.18);margin:10px 0}'
            + '.sec{font-size:11px;font-weight:700;color:#8b8f99;letter-spacing:.5px;margin-bottom:8px}'
            + '.br-row{margin-bottom:9px}'
            + '.br-top{display:flex;justify-content:space-between;align-items:baseline;font-size:11.5px;color:#5a5f68;margin-bottom:4px}'
            + '.br-top b{font-size:12.5px;color:#17181c}'
            + '.br{height:5px;border-radius:3px;background:rgba(140,145,155,0.16);overflow:hidden}'
            + '.br i{display:block;height:100%;border-radius:3px}'
            + '.note{font-size:10.5px;color:#9aa0a8;line-height:1.5;margin-top:3px}'
            + '.foot{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10.5px;color:#9aa0a8;'
            + 'margin-top:6px;padding-top:8px;border-top:1px solid rgba(140,145,155,0.14)}'
            + '.re{border:none;background:transparent;color:#d7263d;font-size:10.5px;cursor:pointer;padding:0}'
            + '.loading,.err{font-size:12px;color:#5a5f68;padding:10px 2px}'
            + '.err{color:#c62828}'
            + '.body{padding:2px 0}'
            + '.pop.dark{background:rgba(24,26,32,0.96);border-color:rgba(255,255,255,0.12);color:#f2f3f5;'
            + 'box-shadow:0 18px 44px rgba(0,0,0,0.5)}'
            + '.pop.dark .kw,.pop.dark .sub b,.pop.dark .vl,.pop.dark .br-top b{color:#f2f3f5}'
            + '.pop.dark .sub,.pop.dark .nm,.pop.dark .pc,.pop.dark .br-top,.pop.dark .sec,.pop.dark .foot,.pop.dark .note{color:#9aa0a8}'
            + '.pop.dark .hr{background:rgba(255,255,255,0.12)}'
            + '.pop.dark .foot{border-top-color:rgba(255,255,255,0.12)}'
            + '.pop.dark .br{background:rgba(255,255,255,0.14)}'
            + '</style>'
            + '<div class="pop"></div>';
        pop = sh.querySelector('.pop');
        document.documentElement.appendChild(popHost);
        popHost.addEventListener('click', function (e) { e.stopPropagation(); });
        popHost.addEventListener('mousedown', function (e) { e.preventDefault(); });
        document.addEventListener('click', function (e) {
            if (!open) return;
            const path = e.composedPath ? e.composedPath() : [];
            if (path.indexOf(popHost) >= 0 || (btnHost && path.indexOf(btnHost) >= 0)) return;
            toggle(false);
        }, true);
        document.addEventListener('keydown', function (e) {
            if (open && e.key === 'Escape') toggle(false);
        }, true);
        window.addEventListener('resize', function () { if (open) placePop(); });
        window.addEventListener('scroll', function () { if (open) placePop(); }, true);
    }

    function findInput() {
        const list = Array.prototype.slice.call(document.querySelectorAll('input'));
        const main = document.querySelector('main,[role="main"],#main-content');
        const hit = list.filter(function (el) {
            if (el.disabled || el.readOnly) return false;
            const r = el.getBoundingClientRect();
            if (r.width < 60 || r.height < 16) return false;
            if (el.type === 'search') return true;
            if (/搜索|search/i.test(el.getAttribute('placeholder') || '')) return true;
            const p = el.parentElement;
            return !!(p && /search/i.test((p.className || '') + ' ' + (p.id || '')));
        }).map(function (el) {
            const r = el.getBoundingClientRect();
            let score = r.width;
            if (main && main.contains(el)) score += 4000;
            return { el: el, score: score };
        });
        hit.sort(function (a, b) { return b.score - a.score; });
        return hit.length ? hit[0].el : null;
    }

    function findKeywordHeading(q) {
        if (!q) return null;
        let list = Array.prototype.slice.call(document.querySelectorAll('h1,h2,h3,h4'));
        if (!list.length) {
            list = Array.prototype.slice.call(document.querySelectorAll('[class*="title"],[class*="heading"]')).slice(0, 200);
        }
        const cand = list.filter(function (el) {
            if (el.offsetParent === null) return false;
            if (el.querySelector('h1,h2,h3,h4')) return false;
            const t = (el.textContent || '').trim();
            if (!t || t.length > q.length + 12) return false;
            if (t === q) return true;
            return t.indexOf(q) >= 0 && t.replace(q, '').replace(/[「」“”"'：:·\s]|搜索|结果|关键词/g, '') === '';
        });
        const scored = cand.map(function (el) {
            let s = 0;
            if (/^h[1-4]$/i.test(el.tagName)) s += 10;
            if (/搜索|结果/.test(el.textContent)) s += 4;
            if (el.textContent.trim() === q) s += 6;
            return { el: el, s: s };
        }).sort(function (a, b) { return b.s - a.s; });
        return scored.length ? scored[0].el : null;
    }

    function mountButton() {
        if (!btnHost) buildButton();
        const q = currentKeyword();
        const head = findKeywordHeading(q);
        if (!head) {
            btnHost.style.display = 'none';
            return;
        }
        if (btnHost.parentElement !== head) head.appendChild(btnHost);
        const r = head.getBoundingClientRect();
        if (r.width) lastRect = { right: r.right, top: r.top, bottom: r.bottom, height: r.height };
        btnHost.style.display = 'inline-flex';
    }

    function cleanup() {
        runId++;
        if (btnHost) { btnHost.remove(); btnHost = null; btnRoot = null; btn = null; }
        if (popHost) { popHost.remove(); popHost = null; pop = null; }
        open = false;
        inputEl = null;
        state = null;
        lastRect = null;
    }

    function tick() {
        if (location.pathname.indexOf('/search') !== 0) {
            if (btnHost || popHost) cleanup();
            return;
        }
        const el = findInput();
        if (el) inputEl = el;
        if (!currentKeyword()) { if (btnHost) btnHost.style.display = 'none'; return; }
        mountButton();
        if (open) placePop();
    }

    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(tick, 400);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tick);
    else tick();
})();
