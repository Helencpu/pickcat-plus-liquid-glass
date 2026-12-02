// PICKCAT Plus PRO：把站点顶栏收成一条独立的玻璃横条
// 收起 64px，鼠标悬浮向下展开到 128px；小组件同步长高显示详情。
(function initProTopBar() {
    'use strict';

    const BAR_ID = 'pickcat-pro-bar';
    const WIDGET_ID = 'pickcat-widget-host';
    const MIN_WIDTH = 1024;
    let currentHeader = null;
    let syncTimer = 0;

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
                width: min(1280px, calc(100vw - 20px));
                height: 64px;
                z-index: 1200;
                border-radius: 22px;
                box-sizing: border-box;
                overflow: hidden;
                background:
                    linear-gradient(165deg, rgba(255,255,255,.92), rgba(255,255,255,.60)) padding-box,
                    linear-gradient(165deg, rgba(255,255,255,.98), rgba(190,205,255,.45) 55%, rgba(255,214,214,.55)) border-box;
                border: 1px solid transparent;
                box-shadow: inset 0 1px 0 rgba(255,255,255,.98), 0 16px 40px rgba(15,20,40,.16), 0 3px 10px rgba(15,20,40,.06);
                -webkit-backdrop-filter: blur(30px) saturate(185%);
                backdrop-filter: blur(30px) saturate(185%);
                font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Segoe UI", sans-serif;
                transition: height .42s cubic-bezier(.2,.8,.2,1), box-shadow .3s ease, background .3s ease;
            }
            #${BAR_ID}:hover, html.pickcat-bar-hover #${BAR_ID} {
                height: 128px;
                overflow: visible;
                box-shadow: inset 0 1px 0 rgba(255,255,255,1), 0 26px 64px rgba(15,20,40,.24), 0 6px 18px rgba(15,20,40,.10);
            }
            #${BAR_ID}:hover .pcb-brand, html.pickcat-bar-hover #${BAR_ID} .pcb-brand,
            #${BAR_ID}:hover .pcb-nav, html.pickcat-bar-hover #${BAR_ID} .pcb-nav,
            #${BAR_ID}:hover .pcb-actions, html.pickcat-bar-hover #${BAR_ID} .pcb-actions {
                margin-top: 28px;
            }
            #${BAR_ID}:hover .pcb-sep, html.pickcat-bar-hover #${BAR_ID} .pcb-sep {
                margin-top: 33px;
            }
            html.dark #${BAR_ID} {
                background:
                    linear-gradient(160deg, rgba(24,28,40,.92), rgba(16,20,30,.66)) padding-box,
                    linear-gradient(160deg, rgba(255,255,255,.16), rgba(130,155,220,.18)) border-box;
                box-shadow: inset 0 1px 0 rgba(255,255,255,.15), 0 18px 48px rgba(0,0,0,.46);
                color: #eef3ff;
            }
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
                width: auto !important; min-width: 0 !important; max-width: 132px !important;
                height: 40px !important; padding: 0 !important; margin: 0 !important;
                display: flex !important; align-items: center !important; justify-content: flex-start !important;
                border-radius: 12px !important; overflow: visible !important;
            }
            #${BAR_ID} .pcb-brand img {
                max-width: 120px !important; max-height: 32px !important;
                width: auto !important; height: auto !important; object-fit: contain !important;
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
                height: 96px; display: flex; align-items: flex-start; margin: 0 6px;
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
        bar.setAttribute('aria-label', 'PICKCAT Plus PRO 顶部栏');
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
        bar.addEventListener('mouseenter', () => {
            document.documentElement.classList.add('pickcat-bar-hover');
            window.dispatchEvent(new CustomEvent('pickcat-pro-bar-hover'));
        });
        bar.addEventListener('mouseleave', () => {
            document.documentElement.classList.remove('pickcat-bar-hover');
            window.dispatchEvent(new CustomEvent('pickcat-pro-bar-hover'));
        });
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
            const brandNow = header.querySelector('a[aria-label="PICKCAT 首页"]');
            const navInBar = bar.querySelector('.pcb-nav > nav');
            const navNow = header.querySelector('nav[aria-label="内容导航"]');
            const actionsInBar = bar.querySelector('#pickcat-pro-bar-actions');
            const actionsNow = header.querySelector('.ml-auto');
            if ((brandNow && brandNow !== brandInBar) || (navNow && navNow !== navInBar)) {
                fillBar(header, bar);
                window.dispatchEvent(new CustomEvent('pickcat-pro-bar-ready'));
            }
        }
    }

    function teardown() {
        const bar = document.getElementById(BAR_ID);
        if (!bar) {
            document.documentElement.classList.remove('pickcat-pro-bar-on', 'pickcat-bar-hover');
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
        document.documentElement.classList.remove('pickcat-pro-bar-on', 'pickcat-bar-hover');
        currentHeader = null;
        try { if (typeof window.renderWidgetDock === 'function') window.renderWidgetDock(); } catch (e) { /* ignore */ }
    }

    function schedule() {
        clearTimeout(syncTimer);
        syncTimer = setTimeout(() => { try { apply(); } catch (e) { /* ignore */ } }, 120);
    }

    apply();
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', schedule);
})();
