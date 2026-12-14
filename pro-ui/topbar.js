// pickcat PRO：把站点顶栏收成一条独立的玻璃横条
// 收起 64px，鼠标悬浮向下展开到 128px；小组件同步长高显示详情。
(function initProTopBar() {
    'use strict';

    const BAR_ID = 'pickcat-pro-bar';
    const WIDGET_ID = 'pickcat-widget-host';
    const MIN_WIDTH = 1024;
    let currentHeader = null;
    let scheduleTimer = 0;
    let lastApplyAt = 0;
    let topBarFilled = false;
    let emptyTries = 0;

    function getHeader() {
        return document.querySelector('header[role="banner"]') || document.querySelector('header[class*="h-16"]');
    }

    function injectStyle() {
        if (document.getElementById(BAR_ID + '-style')) return;
        const style = document.createElement('style');
        style.id = BAR_ID + '-style';
        style.textContent = `
            #${BAR_ID} {
                position: fixed;
                top: 10px;
                left: 50%;
                transform: translateX(-50%);
                width: min(1480px, calc(100vw - 20px));
                height: 64px;
                z-index: 45;
                border-radius: 22px;
                box-sizing: border-box;
                overflow: visible;
                background:
                    linear-gradient(165deg, rgba(255,255,255,.92), rgba(255,255,255,.60)) padding-box,
                    linear-gradient(165deg, rgba(255,255,255,.98), rgba(190,205,255,.45) 55%, rgba(255,214,214,.55)) border-box;
                border: 1px solid transparent;
                box-shadow: inset 0 1px 0 rgba(255,255,255,.98), 0 16px 40px rgba(15,20,40,.16), 0 3px 10px rgba(15,20,40,.06);
                -webkit-backdrop-filter: blur(30px) saturate(185%);
                backdrop-filter: blur(30px) saturate(185%);
                font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Segoe UI", sans-serif;
                transition: box-shadow .3s ease, background .3s ease, height .42s cubic-bezier(.2,.8,.2,1);
            }
            /* 小组件悬停展开时让横条一起长高，否则卡片详情会被横条边界裁掉 */
            #${BAR_ID}:has(#${WIDGET_ID}.expanded) {
                height: 118px;
            }
            html.dark #${BAR_ID} {
                background:
                    linear-gradient(160deg, rgba(24,28,40,.92), rgba(16,20,30,.66)) padding-box,
                    linear-gradient(160deg, rgba(255,255,255,.16), rgba(130,155,220,.18)) border-box;
                box-shadow: inset 0 1px 0 rgba(255,255,255,.15), 0 18px 48px rgba(0,0,0,.46);
                color: #eef3ff;
            }
            /* 全屏播放作品时把横条整体收起来，别挡住画面 */
            html.pickcat-pro-fs #${BAR_ID},
            html.pickcat-pro-fs #${WIDGET_ID} { display: none !important; }
            #${BAR_ID} .pcb-shell {
                height: 100%;
                display: flex;
                align-items: flex-start;
                gap: 10px;
                padding: 10px 14px;
                box-sizing: border-box;
                min-width: 0;
            }
            #${BAR_ID} .pcb-brand { flex: 0 0 auto; height: 44px; display: flex; align-items: center; transition: margin-top .42s cubic-bezier(.2,.8,.2,1); }
            #${BAR_ID} .pcb-brand > a[aria-label="PICKCAT 首页"] {
                width: auto !important; min-width: 0 !important; max-width: 180px !important;
                height: 40px !important; padding: 0 !important; margin: 0 !important;
                display: flex !important; align-items: center !important; justify-content: flex-start !important;
                border-radius: 12px !important; overflow: visible !important;
            }
            #${BAR_ID} .pcb-brand img {
                max-width: 168px !important; max-height: 32px !important;
                width: auto !important; height: auto !important; object-fit: contain !important;
            }
            /* 自定义 logo：整块替换后只留一张图，别被 32px 高度限制压扁 */
            #${BAR_ID} .pcb-brand img[data-pickcat-logo] {
                height: 32px !important; max-width: 168px !important; object-fit: contain !important;
            }
            #${BAR_ID} .pcb-sep {
                flex: none; width: 1px; height: 34px; margin: 5px 2px 0;
                background: rgba(15,20,40,.10); transition: margin-top .42s cubic-bezier(.2,.8,.2,1);
            }
            html.dark #${BAR_ID} .pcb-sep { background: rgba(255,255,255,.14); }
            #${BAR_ID} .pcb-nav { flex: 0 0 auto; height: 44px; display: flex; align-items: center; transition: margin-top .42s cubic-bezier(.2,.8,.2,1); }
            #${BAR_ID} .pcb-nav > nav {
                display: flex !important; flex-direction: row !important;
                align-items: center !important; gap: 4px !important;
            }
            #${BAR_ID} .pcb-nav > nav > a {
                height: 36px !important; padding: 0 12px !important; margin: 0 !important;
                display: inline-flex !important; align-items: center !important; justify-content: center !important;
                border-radius: 11px !important; font-size: 13px !important; line-height: 1 !important;
                white-space: nowrap !important;
            }
            #${BAR_ID} .pcb-nav > nav > a:hover { background: rgba(15,20,40,.06) !important; }
            html.dark #${BAR_ID} .pcb-nav > nav > a:hover { background: rgba(255,255,255,.10) !important; }
            #${BAR_ID} .pcb-widgets {
                flex: 1 1 auto; min-width: 0; max-width: none;
                height: 44px; display: flex; align-items: flex-start; margin: 0 6px;
            }
            #${BAR_ID} .pcb-widgets > div { width: 100%; align-self: flex-start; }
            #${BAR_ID} .pcb-actions {
                flex: 0 0 auto; min-width: 0; margin-left: auto;
                height: 44px; display: flex; align-items: center; gap: 8px;
                transition: margin-top .42s cubic-bezier(.2,.8,.2,1);
            }
            #${BAR_ID} .pcb-actions > * { flex: none !important; }
            #${BAR_ID} .pcb-actions > form[role="search"] {
                position: relative !important;
                display: block !important;
                width: 44px !important; min-width: 44px !important; height: 44px !important;
                flex: none !important; margin: 0 !important; padding: 0 !important;
                z-index: 2;
            }
            #${BAR_ID} .pcb-actions > form[role="search"] > div {
                position: absolute !important; right: 0 !important; top: 0 !important; left: auto !important;
                width: 44px !important; height: 44px !important; min-width: 0 !important;
                padding: 0 !important; overflow: hidden !important;
                border-radius: 15px !important;
                background-color: rgba(15,20,40,.055) !important;
                background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 24 24'%3E%3Cg fill='none' stroke='%236b7280' stroke-width='2' stroke-linecap='round'%3E%3Ccircle cx='11' cy='11' r='7'/%3E%3Cpath d='M20 20l-4.2-4.2'/%3E%3C/g%3E%3C/svg%3E") !important;
                background-repeat: no-repeat !important;
                background-position: center center !important;
                background-size: 18px 18px !important;
                box-shadow: inset 0 0 0 1px rgba(15,20,40,.08) !important;
                transition: width .32s cubic-bezier(.2,.8,.2,1), box-shadow .2s ease !important;
            }
            #${BAR_ID} .pcb-actions > form[role="search"]:hover > div,
            #${BAR_ID} .pcb-actions > form[role="search"]:focus-within > div {
                width: 252px !important;
                background-color: #fff !important;
                background-position: 15px center !important;
                box-shadow: 0 14px 36px rgba(15,20,40,.18), inset 0 0 0 1px rgba(15,20,40,.08) !important;
            }
            #${BAR_ID} .pcb-actions > form[role="search"] > div > *:not(input) { display: none !important; }
            #${BAR_ID} .pcb-actions > form[role="search"] input {
                width: 100% !important; height: 44px !important;
                background: transparent !important; border-radius: 15px !important;
                font-size: 13px !important; color: transparent !important;
                padding-left: 38px !important; padding-right: 10px !important;
            }
            #${BAR_ID} .pcb-actions > form[role="search"]:hover input,
            #${BAR_ID} .pcb-actions > form[role="search"]:focus-within input { color: var(--ui-text-highlighted, #18181b) !important; }
            #${BAR_ID} .pcb-actions > form[role="search"] input::placeholder { color: transparent !important; }
            #${BAR_ID} .pcb-actions > form[role="search"]:hover input::placeholder,
            #${BAR_ID} .pcb-actions > form[role="search"]:focus-within input::placeholder { color: var(--ui-text-dimmed, #9ca3af) !important; }
            html.dark #${BAR_ID} .pcb-actions > form[role="search"] > div {
                background-color: rgba(255,255,255,.10) !important;
                background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 24 24'%3E%3Cg fill='none' stroke='%23a1a1aa' stroke-width='2' stroke-linecap='round'%3E%3Ccircle cx='11' cy='11' r='7'/%3E%3Cpath d='M20 20l-4.2-4.2'/%3E%3C/g%3E%3C/svg%3E") !important;
                box-shadow: inset 0 0 0 1px rgba(255,255,255,.14) !important;
            }
            html.dark #${BAR_ID} .pcb-actions > form[role="search"]:hover > div,
            html.dark #${BAR_ID} .pcb-actions > form[role="search"]:focus-within > div {
                background-color: #26272b !important;
                box-shadow: 0 14px 36px rgba(0,0,0,.5), inset 0 0 0 1px rgba(255,255,255,.14) !important;
            }
            #${BAR_ID} .pcb-actions > * > span[class*="absolute"] { top: 2px !important; right: 2px !important; }
            html.pickcat-pro-bar-on header[role="banner"] { display: none !important; }
            html.pickcat-pro-bar-on main { padding-top: 82px !important; }
            @media (max-width: 1120px) {
                #${BAR_ID} .pcb-widgets { max-width: 320px; }
            }
        `;
        document.documentElement.appendChild(style);
    }

    function createBar() {
        let bar = document.getElementById(BAR_ID);
        if (bar) return bar;
        bar = document.createElement('div');
        bar.id = BAR_ID;
        bar.setAttribute('role', 'navigation');
        bar.setAttribute('aria-label', 'pickcat PRO 顶部栏');
        bar.innerHTML = `
            <div class="pcb-shell">
                <div class="pcb-brand"></div>
                <div class="pcb-sep"></div>
                <div class="pcb-nav"></div>
                <div class="pcb-sep"></div>
                <div class="pcb-widgets" id="pickcat-pro-bar-widgets"></div>
                <div class="pcb-actions" id="pickcat-pro-bar-actions"></div>
            </div>
        `;
        document.body.appendChild(bar);
        return bar;
    }

    function clearGroup(group) {
        while (group && group.firstChild) group.removeChild(group.firstChild);
    }

    function fillBar(header, bar) {
        const brandGroup = bar.querySelector('.pcb-brand');
        const navGroup = bar.querySelector('.pcb-nav');
        const actionsGroup = bar.querySelector('#pickcat-pro-bar-actions');
        const widgetGroup = bar.querySelector('#pickcat-pro-bar-widgets');

        const brand = header.querySelector('a[aria-label="PICKCAT 首页"]');
        const nav = header.querySelector('nav[aria-label="内容导航"]');
        const actions = header.querySelector('.ml-auto');
        const widgetHost = document.getElementById(WIDGET_ID);

        clearGroup(brandGroup);
        clearGroup(navGroup);
        clearGroup(actionsGroup);
        if (brand) brandGroup.appendChild(brand);
        if (nav) navGroup.appendChild(nav);
        if (actions) {
            Array.from(actions.children).forEach((child) => actionsGroup.appendChild(child));
        }
        if (widgetHost && widgetHost.parentElement !== widgetGroup) widgetGroup.appendChild(widgetHost);

        // 让站点自己的头像/通知弹层别被横条裁掉
        const actionsBox = actionsGroup;
        if (actionsBox) actionsBox.style.position = 'relative';
    }

    function apply() {
        const header = getHeader();
        if (!header) return;
        if (window.innerWidth < MIN_WIDTH) {
            teardown();
            return;
        }
        // 站点是客户端渲染：刷新后 header 先是个空壳，等它真的长出 logo 再动手，
        // 否则会把 html 打上 pickcat-pro-bar-on（站点顶栏被 display:none），用户只看到一条空白
        const brandNow = header.querySelector('a[aria-label="PICKCAT 首页"]');
        const actionsNow = header.querySelector('.ml-auto');
        if (!brandNow && !actionsNow) {
            // 空壳：先别隐藏站点顶栏，等下一拍（最多等 ~10 秒，别无限空转）
            if (emptyTries++ < 40) schedule(260);
            return;
        }
        emptyTries = 0;
        injectStyle();
        const bar = createBar();
        if (currentHeader !== header || !document.documentElement.classList.contains('pickcat-pro-bar-on')) {
            currentHeader = header;
            document.documentElement.classList.add('pickcat-pro-bar-on');
            fillBar(header, bar);
            window.dispatchEvent(new CustomEvent('pickcat-pro-bar-ready'));
            try { if (typeof window.renderWidgetDock === 'function') window.renderWidgetDock(); } catch (e) { /* ignore */ }
        } else {
            // 站点重渲染头栏后，把新节点重新收进横条
            const brandInBar = bar.querySelector('.pcb-brand > a[aria-label="PICKCAT 首页"]');
            const navInBar = bar.querySelector('.pcb-nav > nav');
            const navNow = header.querySelector('nav[aria-label="内容导航"]');
            const actionsInBar = bar.querySelector('#pickcat-pro-bar-actions');
            if ((brandNow && brandNow !== brandInBar) || (navNow && navNow !== navInBar) || (actionsNow && actionsNow.childElementCount && actionsNow.parentElement === header)) {
                fillBar(header, bar);
                window.dispatchEvent(new CustomEvent('pickcat-pro-bar-ready'));
            }
            // html 上的类被站点的主题切换写掉时补回来（否则站点顶栏重新出现、盖住横条）
            if (!document.documentElement.classList.contains('pickcat-pro-bar-on')) {
                document.documentElement.classList.add('pickcat-pro-bar-on');
            }
        }
        if (bar.querySelector('.pcb-brand').firstElementChild) topBarFilled = true;
    }

    function teardown() {
        const bar = document.getElementById(BAR_ID);
        if (!bar) {
            document.documentElement.classList.remove('pickcat-pro-bar-on');
            return;
        }
        const header = getHeader();
        const brand = bar.querySelector('.pcb-brand > a');
        const nav = bar.querySelector('.pcb-nav > nav');
        const actionsGroup = bar.querySelector('#pickcat-pro-bar-actions');
        const widgetHost = document.getElementById(WIDGET_ID);
        if (header) {
            if (brand) header.insertBefore(brand, header.firstChild);
            if (nav && nav.parentElement !== header) header.insertBefore(nav, brand ? brand.nextSibling : header.firstChild);
            const actions = header.querySelector('.ml-auto');
            if (actions) Array.from(actionsGroup.children).forEach((child) => actions.appendChild(child));
            if (widgetHost && widgetHost.parentElement !== header) {
                const right = header.querySelector('.ml-auto');
                if (right && right.parentElement === header) header.insertBefore(widgetHost, right);
                else header.appendChild(widgetHost);
            }
        }
        bar.remove();
        document.documentElement.classList.remove('pickcat-pro-bar-on');
        currentHeader = null;
        try { if (typeof window.renderWidgetDock === 'function') window.renderWidgetDock(); } catch (e) { /* ignore */ }
    }

    /**
 * 节流而不是防抖。
 * 站点页面上几乎每一帧都有 DOM 变动（未读数、相对时间、轮播…），
 * 之前用 debounce，120ms 的定时器会被无穷无尽的变更反复重置，
 * 结果 apply() 一直轮不到执行 —— 表现出来就是「刷新后很久都不出顶部栏」。
 */
function schedule(delay) {
        if (scheduleTimer) return;                       // 已经排队了，等它跑
        const wait = delay != null ? delay : Math.max(0, 150 - (Date.now() - lastApplyAt));
        scheduleTimer = setTimeout(() => {
            scheduleTimer = 0;
            lastApplyAt = Date.now();
            try { apply(); } catch (e) { /* ignore */ }
        }, wait);
    }

    apply();
    new MutationObserver(() => schedule()).observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener('resize', () => schedule(0));

    /**
     * 判断是不是「正在全屏看作品」。
     * 站点的全屏有两种：浏览器 Fullscreen API，和页面内自己铺满全屏的浮层（作品播放器多走这种，
     * 因为它是在 iframe 里调的，顶页面收不到 fullscreenchange）。后者监听不到事件，只能量尺寸。
     */
    function isImmersive() {
        const fs = document.fullscreenElement || document.webkitFullscreenElement || document.webkitCurrentFullScreenElement || null;
        if (fs) return true;
        const vw = window.innerWidth || 0;
        const vh = window.innerHeight || 0;
        if (!vw || !vh) return false;
        let el = null;
        try { el = document.elementFromPoint(vw / 2, vh / 2); } catch (e) { el = null; }
        let guard = 0;
        while (el && el !== document.documentElement && guard++ < 8) {
            if (el.id === BAR_ID || el.id === WIDGET_ID) return false;   // 点到的是自己，说明没被盖住
            const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
            if (r && r.width >= vw * 0.94 && r.height >= vh * 0.94) {
                const cs = getComputedStyle(el);
                const pos = cs.position;
                const z = parseInt(cs.zIndex, 10);
                if ((pos === 'fixed' || pos === 'absolute' || pos === 'sticky') && (isNaN(z) || z >= 30)) return true;
            }
            el = el.parentElement;
        }
        return false;
    }

    let immersiveOn = false;
    function syncImmersive() {
        let on = false;
        try { on = isImmersive(); } catch (e) { on = false; }
        if (on === immersiveOn) return;
        immersiveOn = on;
        document.documentElement.classList.toggle('pickcat-pro-fs', on);
    }
    window.__pickcatSyncImmersive = syncImmersive;

    ['fullscreenchange', 'webkitfullscreenchange'].forEach((ev) => {
        document.addEventListener(ev, () => setTimeout(syncImmersive, 0), true);
        window.addEventListener(ev, () => setTimeout(syncImmersive, 0), true);
    });
    // 浮层全屏不会发事件，靠滚动/尺寸变化/轮询兜住
    window.addEventListener('scroll', () => setTimeout(syncImmersive, 120), true);
    setInterval(syncImmersive, 700);
    syncImmersive();

    // 兜底：横条没填上内容之前每秒补一次，填好就停（防止极端情况下 observer 漏事件）
    const bootTimer = setInterval(() => {
        if (topBarFilled) { clearInterval(bootTimer); return; }
        try { apply(); } catch (e) { /* ignore */ }
    }, 1000);
})();
