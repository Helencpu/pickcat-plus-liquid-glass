(function () {
    if (window.__pickcatOnboardLoaded) return;
    window.__pickcatOnboardLoaded = true;

    const KEY = 'pickcat_onboard_v1';
    const HOST_ID = 'pickcat-onboard-host';

    function readState() {
        try {
            const raw = localStorage.getItem(KEY);
            const obj = raw ? JSON.parse(raw) : null;
            if (obj && typeof obj === 'object') return { step: obj.step || 0, done: obj.done === true };
        } catch (e) { /* 忽略 */ }
        return { step: 0, done: false };
    }
    function writeState(patch) {
        try {
            const cur = readState();
            localStorage.setItem(KEY, JSON.stringify({ step: patch.step === undefined ? cur.step : patch.step, done: patch.done === undefined ? cur.done : patch.done }));
        } catch (e) { /* 忽略 */ }
    }

    function darkNow() {
        try {
            const de = document.documentElement;
            if (de.classList.contains('dark')) return true;
            const dt = (de.getAttribute('data-theme') || '').toLowerCase();
            if (dt === 'dark') return true;
            if (dt === 'light') return false;
            if (document.body && document.body.classList.contains('dark')) return true;
            return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
        } catch (e) { return false; }
    }

    const settingsHost = () => document.getElementById('pickcat-settings-host');
    const settingsRoot = () => { const h = settingsHost(); return h && h.shadowRoot ? h.shadowRoot : null; };
    const panelEl = () => { const sr = settingsRoot(); return sr ? sr.getElementById('settings-panel') : null; };
    const panelOpen = () => { const p = panelEl(); return !!(p && p.classList.contains('open')); };

    function openPanel() {
        const sr = settingsRoot();
        if (!sr || panelOpen()) return;
        const ball = sr.getElementById('hover-zone');
        if (!ball) return;
        const r = ball.getBoundingClientRect();
        const opt = { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
        ball.dispatchEvent(new PointerEvent('pointerdown', opt));
        window.dispatchEvent(new PointerEvent('pointerup', opt));
    }
    function closePanel() {
        const sr = settingsRoot();
        if (!sr || !panelOpen()) return;
        const btn = sr.getElementById('close-panel');
        if (btn) btn.click();
        else { const p = panelEl(); if (p) p.classList.remove('open'); }
    }
    function showTab(tab) {
        const sr = settingsRoot();
        if (!sr) return;
        const nav = sr.querySelector('.nav-item[data-tab="' + tab + '"]');
        if (nav) nav.click();
    }

    const STEPS = [
        {
            title: '扩展安装成功！欢迎使用 pickcat plus PRO 喵~',
            body: '这是一个非官方的社区增强扩展：液态玻璃界面、顶部栏小组件、帖子浮窗、站点 Logo 替换都在里面。整段引导大约 1 分钟，随时可以跳过。',
            center: true
        },
        {
            title: '设置入口在这颗球',
            body: '页面右侧的悬浮小球就是总入口，点一下打开设置面板；按住它还能拖到你顺手的位置。',
            target: () => { const sr = settingsRoot(); return sr ? sr.getElementById('floating-ball') : null; },
            before: () => closePanel()
        },
        {
            title: '外观设置：先把界面变成你的',
            body: '背景图支持直链、站内图片 ID 和本地上传，还能叠一层磨砂遮罩。下面还有鼠标指针，以及磨砂玻璃、隐藏装饰图、创作快捷入口这些整站级开关。',
            target: () => { const sr = settingsRoot(); return sr ? sr.getElementById('bgInput') : null; },
            before: () => { openPanel(); setTimeout(() => showTab('tab-appearance'), 80); }
        },
        {
            title: '功能设置：Logo、浮窗、消息预览',
            body: '站点 Logo 可以换成自己的图：支持明暗两套、站内图床，随时恢复默认。帖子浮窗、消息悬停预览和顶部栏小组件入口也都在这一页。',
            target: () => { const sr = settingsRoot(); return sr ? sr.getElementById('logoReplaceToggle') : null; },
            before: () => { openPanel(); setTimeout(() => showTab('tab-features'), 80); }
        },
        {
            title: '顶部栏小组件：拖到空位就放下',
            body: '点顶栏的小组件会从底部滑出一个组件抽屉，把卡片拖到顶栏右侧的空位就能放上去；拖动时抽屉自动收起。天气是联网定位的，木鱼点一下记一次。',
            target: () => document.getElementById('pickcat-widget-host'),
            before: () => closePanel()
        },
        {
            title: '输入增强：说话自带「喵」',
            body: '聊天框会自动补上后缀，默认就是「喵」。可以自己加好多条，选按行轮换或者随机；下面还能做文字替换，把常打错或想避开的词换成别的。',
            target: () => { const sr = settingsRoot(); return sr ? sr.getElementById('suffixEnableToggle') : null; },
            before: () => { openPanel(); setTimeout(() => showTab('tab-typing'), 80); }
        },
        {
            title: '创意工坊：主题和插件',
            body: '这里能装主题包和小插件。插件跑在沙盒里，联网要单独授权，装错了随时停用或卸载。',
            target: () => { const sr = settingsRoot(); return sr ? sr.querySelector('.nav-item[data-tab="tab-workshop"]') : null; },
            before: () => { openPanel(); setTimeout(() => showTab('tab-workshop'), 80); }
        },
        {
            final: true,
            title: '新手引导结束',
            body: '请尽情享受你的「新社区」',
            before: () => closePanel()
        }
    ];

    const overlay = document.createElement('div');
    overlay.id = HOST_ID;
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483600;pointer-events:none;';
    const root = overlay.attachShadow({ mode: 'open' });

    root.innerHTML = `
<style>
  :host, :root { all: initial; }
  .wrap { position: fixed; inset: 0; pointer-events: none; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
  .hole-ring { position: fixed; border-radius: 14px; pointer-events: none; border: 2px solid rgba(79,70,229,0.95); opacity: 0;
              box-shadow: 0 0 0 1px rgba(255,255,255,0.35), 0 0 18px rgba(79,70,229,0.35);
              transition: all .3s cubic-bezier(.32,.72,0,1); }
  .glow { position: fixed; border-radius: 18px; pointer-events: none; opacity: 0; box-shadow: 0 0 26px 6px rgba(79,70,229,0.22); transition: all .3s cubic-bezier(.32,.72,0,1); }
  .card { position: fixed; width: 356px; box-sizing: border-box; padding: 20px 22px 16px; border-radius: 22px; pointer-events: auto;
          background: linear-gradient(180deg, rgba(255,255,255,0.90), rgba(255,255,255,0.78));
          border: 1px solid rgba(255,255,255,0.62); color: #14182a;
          box-shadow: 0 24px 70px rgba(6,10,26,0.32), inset 0 1px 0 rgba(255,255,255,0.9);
          -webkit-backdrop-filter: blur(30px) saturate(190%); backdrop-filter: blur(30px) saturate(190%);
          transition: opacity .22s ease, transform .3s cubic-bezier(.32,.72,0,1), width .3s cubic-bezier(.32,.72,0,1); }
  .card.dark { background: linear-gradient(180deg, rgba(22,25,38,0.92), rgba(14,17,28,0.87)); border-color: rgba(255,255,255,0.16); color: #f4f7ff;
                box-shadow: 0 24px 70px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.10); }
  .card.out { opacity: 0; transform: translateY(7px) scale(.985); }
  .card.final-mode { width: 442px; background: linear-gradient(180deg, #ffffff, #f6f7fb); color: #14182a;
                     box-shadow: 0 30px 80px rgba(6,10,26,0.30), inset 0 1px 0 #ffffff; }
  .kicker { font-size: 11px; letter-spacing: .14em; text-transform: uppercase; opacity: .5; margin-bottom: 6px; }
  .title { font-size: 17px; font-weight: 700; line-height: 1.35; margin: 0 0 8px; }
  .body { font-size: 13px; line-height: 1.72; opacity: .82; margin: 0; }
  .body.dark { opacity: .78; }
  .stage-wrap { display: none; margin: 10px 0 2px; }
  .card.final-mode .stage-wrap { display: block; }
  .stage { position: relative; width: 100%; height: 288px; border-radius: 18px; overflow: hidden; }
  .stage canvas { display: block; width: 100%; height: 100%; }
  .finish-text { font-size: 19px; font-weight: 700; letter-spacing: .18em; text-align: center; color: #14182a;
                 opacity: 0; transform: translateY(8px); transition: opacity .5s ease, transform .6s cubic-bezier(.32,.72,0,1); }
  .finish-text.on { opacity: 1; transform: none; }
  .foot { display: flex; align-items: center; gap: 10px; margin-top: 16px; }
  .dots { display: flex; gap: 5px; flex: 1; }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: rgba(20,24,42,0.24); transition: all .2s ease; }
  .dot.on { background: #4F46E5; transform: scale(1.25); }
  .dot.dark-off { background: rgba(255,255,255,0.26); }
  .btn { border: 0; outline: 0; cursor: pointer; font: inherit; font-size: 13px; border-radius: 999px; padding: 8px 16px;
         transition: transform .18s ease, filter .2s ease, background .2s ease, opacity .2s ease; -webkit-appearance: none; appearance: none; }
  .btn:active { transform: scale(0.96); }
  .primary { background: linear-gradient(180deg,#6366f1,#4F46E5); color: #fff; box-shadow: 0 8px 24px rgba(79,70,229,0.4), inset 0 1px 0 rgba(255,255,255,0.35); }
  .ghost { background: transparent; background-image: none; color: inherit; opacity: .55; padding: 8px 8px; font-weight: 500; box-shadow: none; }
  .ghost:hover { opacity: .95; background: transparent; }
  .skip { position: fixed; right: 22px; bottom: 22px; pointer-events: auto; background: rgba(255,255,255,0.14); color: #fff; border: 1px solid rgba(255,255,255,0.22);
          -webkit-backdrop-filter: blur(18px); backdrop-filter: blur(18px); border-radius: 999px; padding: 9px 16px; font: inherit; font-size: 13px; cursor: pointer; }
  .skip:active { transform: scale(0.97); }
  .card.final-mode .foot { justify-content: center; }
  .final-foot-btn { display: none; }
  .card.final-mode .final-foot-btn { display: inline-flex; }
</style>
<div class="wrap">
  <div class="glow" id="obGlow"></div>
  <div class="hole-ring" id="obRing"></div>
  <div class="card" id="obCard">
    <div class="kicker" id="obKicker">PICKCAT PLUS PRO</div>
    <h3 class="title" id="obTitle"></h3>
    <p class="body" id="obBody"></p>
    <div class="stage-wrap" id="obStageWrap"><div class="stage"><canvas id="obCanvas"></canvas></div></div>
    <div class="finish-text" id="obFinishText">完成</div>
    <div class="foot">
      <div class="dots" id="obDots"></div>
      <button class="btn ghost" id="obPrev">上一步</button>
      <button class="btn primary" id="obNext">下一步</button>
      <button class="btn primary final-foot-btn" id="obDone">进入社区</button>
    </div>
  </div>
  <button class="skip" id="obSkip">跳过引导</button>
</div>`;

    const el = {
        glow: root.getElementById('obGlow'),
        ring: root.getElementById('obRing'),
        card: root.getElementById('obCard'),
        title: root.getElementById('obTitle'),
        body: root.getElementById('obBody'),
        dots: root.getElementById('obDots'),
        prev: root.getElementById('obPrev'),
        next: root.getElementById('obNext'),
        done: root.getElementById('obDone'),
        skip: root.getElementById('obSkip'),
        stageWrap: root.getElementById('obStageWrap'),
        finishText: root.getElementById('obFinishText')
    };

    let state = readState();
    let running = false;
    let switching = false;
    let finaleRaf = 0;

    function ensureMounted() {
        if (!document.body) return false;
        if (!overlay.isConnected) document.body.appendChild(overlay);
        return true;
    }

    // 卡片固定在视口正中，不再跟着目标移动
    function placeCard() {
        const vw = window.innerWidth, vh = window.innerHeight;
        const cw = el.card.offsetWidth || 356;
        const ch = el.card.offsetHeight || 190;
        el.card.style.left = Math.round(Math.max(12, (vw - cw) / 2)) + 'px';
        el.card.style.top = Math.round(Math.max(12, (vh - ch) / 2)) + 'px';
    }

    function targetRect(step) {
        if (!step.target) return null;
        let node = null;
        try { node = step.target(); } catch (e) { node = null; }
        if (!node || !node.getBoundingClientRect) return null;
        const r = node.getBoundingClientRect();
        if (!r || r.width < 2 || r.height < 2) return null;
        return r;
    }

    function paint(step) {
        const rect = targetRect(step);
        if (rect) {
            const box = { left: Math.max(0, rect.left - 8), top: Math.max(0, rect.top - 8), width: rect.width + 16, height: rect.height + 16 };
            el.ring.style.left = box.left + 'px'; el.ring.style.top = box.top + 'px';
            el.ring.style.width = box.width + 'px'; el.ring.style.height = box.height + 'px';
            el.glow.style.left = box.left + 'px'; el.glow.style.top = box.top + 'px';
            el.glow.style.width = box.width + 'px'; el.glow.style.height = box.height + 'px';
            el.ring.style.opacity = '1'; el.glow.style.opacity = '1';
        } else {
            el.ring.style.opacity = '0'; el.glow.style.opacity = '0';
        }
        placeCard();
        return !!rect;
    }

    // 目标可能还没渲染出来（切 tab / 面板动画 / 站点重渲染），
    // 之前只重试一次，慢了就永远没有蓝框 —— 这里持续跟 4 秒，直到框住为止
    let trackTimer = null;
    let trackScroll = null;
    function trackTarget(step) {
        if (trackTimer) { clearInterval(trackTimer); trackTimer = null; }
        if (trackScroll) { window.removeEventListener('scroll', trackScroll, true); trackScroll = null; }
        if (!step) return;
        const idx = state.step;
        let tries = 0;
        const found = paint(step);
        if (!step.target || found) return;
        trackTimer = setInterval(() => {
            if (!running || state.step !== idx) { clearInterval(trackTimer); trackTimer = null; return; }
            tries += 1;
            const ok = paint(step);
            if (ok || tries > 20) { clearInterval(trackTimer); trackTimer = null; }
        }, 180);
        // 目标在面板里滚动/展开时也保持贴合
        trackScroll = () => {
            if (!running || state.step !== idx) {
                window.removeEventListener('scroll', trackScroll, true);
                trackScroll = null;
                return;
            }
            paint(step);
        };
        window.addEventListener('scroll', trackScroll, { passive: true, capture: true });
    }

    function renderDots() {
        el.dots.innerHTML = '';
        const dark = darkNow();
        STEPS.forEach((s, i) => {
            const d = document.createElement('div');
            d.className = 'dot' + (i === state.step ? ' on' : '') + ((dark && i !== state.step) ? ' dark-off' : '');
            el.dots.appendChild(d);
        });
    }

    function clearStage() {
        if (finaleRaf) { cancelAnimationFrame(finaleRaf); finaleRaf = 0; }
        el.finishText.classList.remove('on');
        el.stageWrap.innerHTML = '<div class="stage"><canvas id="obCanvas"></canvas></div>';
        el.done.style.display = '';
    }

    function render() {
        const step = STEPS[state.step];
        if (!step) return stop();
        if (!ensureMounted()) return;
        const dark = darkNow();
        el.card.classList.toggle('dark', dark && !step.final);
        el.body.classList.toggle('dark', dark && !step.final);
        clearStage();
        el.card.classList.toggle('final-mode', !!step.final);
        el.dots.style.display = step.final ? 'none' : '';
        el.prev.style.display = (state.step === 0 || step.final) ? 'none' : '';
        el.next.style.display = step.final ? 'none' : '';
        el.next.textContent = state.step === STEPS.length - 2 ? '开始使用' : '下一步';
        el.done.style.display = step.final ? '' : 'none';
        el.title.textContent = step.title;
        el.body.textContent = step.body;
        renderDots();
        writeState({ step: state.step, done: false });
        if (step.before) { try { step.before(); } catch (e) { /* 忽略 */ } }
        trackTarget(step);

        if (step.final) {
            const idx = state.step;
            requestAnimationFrame(() => { el.card.style.opacity = '1'; el.card.style.transform = 'none'; });
            setTimeout(() => {
                if (running && state.step === idx && STEPS[idx] && STEPS[idx].final) startFinale();
            }, 400);
        } else {
            requestAnimationFrame(() => {
                el.card.style.opacity = '1';
                el.card.style.transform = 'none';
            });
        }
    }

    function startFinale() {
        const canvas = el.stageWrap.querySelector('#obCanvas');
        if (!canvas) return;
        el.done.style.opacity = '0';
        el.done.style.pointerEvents = 'none';
        runConsensus(canvas, () => {
            el.finishText.classList.add('on');
            el.done.style.transition = 'opacity .45s ease';
            el.done.style.opacity = '1';
            el.done.style.pointerEvents = 'auto';
        });
    }

    function swapTo(targetStep) {
        if (switching) return;
        switching = true;
        el.card.classList.add('out');
        setTimeout(() => {
            state.step = targetStep;
            render();
            el.card.classList.remove('out');
            setTimeout(() => { switching = false; }, 260);
        }, 190);
    }

    function next() {
        if (!running || switching) return;
        if (state.step >= STEPS.length - 1) return;
        swapTo(state.step + 1);
    }
    function prev() {
        if (!running || switching) return;
        if (state.step <= 0) return;
        swapTo(state.step - 1);
    }

    function finish() {
        writeState({ step: 0, done: true });
        stop();
    }

    function stop() {
        running = false;
        switching = false;
        if (trackTimer) { clearInterval(trackTimer); trackTimer = null; }
        if (trackScroll) { window.removeEventListener('scroll', trackScroll, true); trackScroll = null; }
        if (finaleRaf) { cancelAnimationFrame(finaleRaf); finaleRaf = 0; }
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        closePanel();
    }

    function start(force) {
        if (force) state = { step: 0, done: false };
        else state = readState();
        if (state.done) return false;
        if (!document.body) return false;
        if (running && overlay.isConnected) return true;
        running = true;
        state.step = Math.max(0, Math.min(state.step, STEPS.length - 1));
        ensureMounted();
        el.card.style.opacity = '0';
        el.card.style.transform = 'translateY(10px)';
        render();
        return true;
    }

    // ---------- 收尾动画：灰色圆点由外向内贴近、落到圆周上，堆成一个密实的圆（白卡黑粒子） ----------
    function runConsensus(canvas, onDone) {
        const reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const W = canvas.clientWidth || 396;
        const H = canvas.clientHeight || 288;
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        const ctx = canvas.getContext('2d');
        if (!ctx) { onDone(); return; }
        ctx.scale(dpr, dpr);
        const cx = W / 2;
        const cy = H / 2 + 2;
        const R = Math.min(W * 0.20, H * 0.28, 82);
        const rgb = [18, 20, 28];
        // 比原来更密：300 点均分周长，间距约 2πR/300 ≈ 1.7px，重叠后看不出断口
        const N = reduced ? 0 : 300;

        const parts = [];
        for (let i = 0; i < N; i++) {
            // 落点均分圆周（带极小抖动），所有点最终都压在半径 R 的圆周路径上
            const finalAng = -Math.PI / 2 + (Math.PI * 2 * i) / N + (Math.random() - 0.5) * 0.008;
            const startAng = Math.random() * Math.PI * 2;
            let d = finalAng - startAng;
            while (d > Math.PI) d -= Math.PI * 2;
            while (d < -Math.PI) d += Math.PI * 2;
            parts.push({
                startAng: startAng,
                dAng: d,
                startDist: R + 46 + Math.random() * Math.min(W, H) * 0.66,
                tx: cx + Math.cos(finalAng) * R,
                ty: cy + Math.sin(finalAng) * R,
                size: 1.3 + Math.random() * 0.9,
                delay: Math.random() * 400,
                dur: 1150 + Math.random() * 750,
                spin: (Math.random() - 0.5) * 0.6,
                seed: Math.random() * 1000,
                alpha: 0.22 + Math.random() * 0.34,
                solid: 0.58 + Math.random() * 0.22
            });
        }

        const t0 = performance.now();
        const CHECK_START = 2300;
        const CHECK_DUR = 850;
        const END = 3450;

        const easeOut = (x) => 1 - Math.pow(1 - x, 3);
        const easeInOut = (x) => x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;

        function dot(x, y, size, alpha) {
            ctx.fillStyle = 'rgba(' + rgb.join(',') + ',' + alpha + ')';
            ctx.beginPath();
            ctx.arc(x, y, size, 0, Math.PI * 2);
            ctx.fill();
        }

        function drawCheck(progress) {
            if (progress <= 0) return;
            const A = { x: cx - R * 0.46, y: cy + R * 0.02 };
            const B = { x: cx - R * 0.12, y: cy + R * 0.36 };
            const C = { x: cx + R * 0.52, y: cy - R * 0.34 };
            const p = easeInOut(progress);
            const seg1 = Math.min(1, p * 2);
            const seg2 = Math.max(0, p * 2 - 1);
            ctx.save();
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.strokeStyle = 'rgba(' + rgb.join(',') + ',0.14)';
            ctx.lineWidth = 13;
            ctx.beginPath();
            ctx.moveTo(A.x, A.y);
            if (seg1 < 1) { ctx.lineTo(A.x + (B.x - A.x) * seg1, A.y + (B.y - A.y) * seg1); }
            else { ctx.lineTo(B.x, B.y); if (seg2 > 0) ctx.lineTo(B.x + (C.x - B.x) * seg2, B.y + (C.y - B.y) * seg2); }
            ctx.stroke();
            ctx.strokeStyle = 'rgba(' + rgb.join(',') + ',0.94)';
            ctx.lineWidth = 5.2;
            ctx.beginPath();
            ctx.moveTo(A.x, A.y);
            if (seg1 < 1) { ctx.lineTo(A.x + (B.x - A.x) * seg1, A.y + (B.y - A.y) * seg1); }
            else { ctx.lineTo(B.x, B.y); if (seg2 > 0) ctx.lineTo(B.x + (C.x - B.x) * seg2, B.y + (C.y - B.y) * seg2); }
            ctx.stroke();
            ctx.restore();
        }

        if (reduced) {
            // 静态：直接沿圆周铺满一圈
            const n = 320;
            for (let i = 0; i < n; i++) {
                const ang = -Math.PI / 2 + (Math.PI * 2 * i) / n;
                dot(cx + Math.cos(ang) * (R + (i % 2 ? 0.7 : -0.7)), cy + Math.sin(ang) * (R + (i % 2 ? 0.7 : -0.7)), 1.6, 0.82);
            }
            drawCheck(1);
            onDone();
            return;
        }

        function frame(now) {
            const t = now - t0;
            ctx.clearRect(0, 0, W, H);

            // 极淡的底光，只做氛围，不描任何圆
            const pre = Math.min(1, t / 900);
            if (pre > 0) {
                const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.7);
                g.addColorStop(0, 'rgba(' + rgb.join(',') + ',' + (0.045 * pre) + ')');
                g.addColorStop(1, 'rgba(' + rgb.join(',') + ',0)');
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(cx, cy, R * 1.7, 0, Math.PI * 2);
                ctx.fill();
            }

            parts.forEach((p) => {
                const local = t - p.delay;
                if (local <= 0) return;
                const k = easeOut(Math.min(1, local / p.dur));
                if (k >= 1) { dot(p.tx, p.ty, p.size, p.solid); return; }
                // 原来的“贴近”动效：从外圈绕进来，边转边收，最后压到圆周上
                const ang = p.startAng + p.dAng * k + p.spin * k * (1 - k);
                const dist = p.startDist + (R - p.startDist) * k;
                const wob = Math.sin(t / 260 + p.seed) * (1 - k) * 7;
                const x = cx + Math.cos(ang) * dist + wob;
                const y = cy + Math.sin(ang) * dist + wob * 0.6;
                const fade = p.alpha * (0.45 + 0.55 * k);
                const rg = ctx.createRadialGradient(x, y, 0, x, y, p.size * 2.6);
                rg.addColorStop(0, 'rgba(' + rgb.join(',') + ',' + fade + ')');
                rg.addColorStop(1, 'rgba(' + rgb.join(',') + ',0)');
                ctx.fillStyle = rg;
                ctx.beginPath();
                ctx.arc(x, y, p.size * 2.6, 0, Math.PI * 2);
                ctx.fill();
            });

            const checkP = (t - CHECK_START) / CHECK_DUR;
            if (checkP > 0) drawCheck(Math.min(1, checkP));

            if (t < END) {
                finaleRaf = requestAnimationFrame(frame);
                return;
            }
            onDone();
        }

        finaleRaf = requestAnimationFrame(frame);
    }

    el.next.addEventListener('click', next);
    el.prev.addEventListener('click', prev);
    el.done.addEventListener('click', () => finish());
    el.skip.addEventListener('click', () => finish());
    window.addEventListener('keydown', (e) => {
        if (!running) return;
        if (e.key === 'Escape') { e.preventDefault(); finish(); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
    }, true);
    window.addEventListener('resize', () => {
        if (!running) return;
        const step = STEPS[state.step];
        if (step && !step.final) paint(step);
    });

    window.__pickcatOnboard = {
        start: function (force) { return start(force); },
        reset: function () { writeState({ step: 0, done: false }); return true; },
        finale: function (canvas, cb) { runConsensus(canvas, cb || function () {}); }
    };

    function boot() {
        const st = readState();
        if (st.done) return;
        setTimeout(() => {
            if (!panelOpen() && !running) start(false);
        }, 1400);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
    setTimeout(boot, 3600);
})();
