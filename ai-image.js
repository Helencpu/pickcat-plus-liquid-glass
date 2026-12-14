/* pickcat PRO — 配图 AI 生成概率（纯本地像素统计，不联网、不上传图片、不加载任何模型文件）
 *
 * 思路：AI 出图的破绽不在"画得像不像"，而在它交出来的东西有固定习惯：
 *   1) 导出尺寸几乎总是 1024/1536/2048 这一档的整数倍，而真人截图是屏幕分辨率
 *   2) 平坦区域过于干净（扩散模型不留传感器噪点），纹理能量偏低
 *   3) 渐变色带化（8bit 量化后过渡带明显）
 *   4) 色数结构异常：要么极少（扁平插画），要么极多但重复度高
 * 这些都能在缩略图上用几十行统计算出来，所以整套算法就是这一份 JS，不占额外空间。
 * 得分只是"像 AI 出图"，不能当证据；截图类（含 UI 文字）会被识别出来并跳过判定。
 */
(function () {
    'use strict';
    if (window.__pkAiImage) return;

    var VER = 'img v1.0';
    var CACHE = {};

    // AI 常见导出尺寸（含 16:9 / 3:2 / 4:3 / 1:1 主流档位）
    var AI_SIZES = [
        [1024, 1024], [1024, 1536], [1536, 1024], [1024, 1792], [1792, 1024],
        [864, 1152], [1152, 864], [768, 768], [512, 512], [2048, 2048],
        [1344, 768], [768, 1344], [1248, 832], [832, 1248], [1024, 768], [768, 1024],
        [1024, 576], [576, 1024], [1536, 864], [864, 1536], [1328, 1328],
        [1440, 1440], [1024, 1280], [1280, 1024], [1440, 1800], [1800, 1440]
    ];
    // 常见屏幕 / 手机截图分辨率
    var SHOT_SIZES = [
        [1920, 1080], [1080, 1920], [2560, 1440], [1440, 2560], [3840, 2160], [2160, 3840],
        [1366, 768], [768, 1366], [1280, 720], [720, 1280], [1600, 900], [900, 1600],
        [1170, 2532], [2532, 1170], [1179, 2556], [2556, 1179], [1284, 2778], [2778, 1284],
        [1125, 2436], [2436, 1125], [1080, 2340], [2340, 1080], [1440, 3200], [3200, 1440],
        [3024, 4032], [4032, 3024], [1080, 2400], [2400, 1080], [750, 1334], [1334, 750]
    ];

    function near(list, w, h, tol) {
        for (var i = 0; i < list.length; i++) {
            if (Math.abs(w - list[i][0]) <= tol && Math.abs(h - list[i][1]) <= tol) return true;
        }
        return false;
    }

    function clamp01(x) { return x < 0 ? 0 : (x > 1 ? 1 : x); }

    function loadImage(url) {
        return new Promise(function (resolve) {
            var img = new Image();
            var done = false;
            function fin(v) { if (!done) { done = true; resolve(v); } }
            img.crossOrigin = 'anonymous';
            img.decoding = 'async';
            img.onload = function () { fin(img); };
            img.onerror = function () { fin(null); };
            setTimeout(function () { fin(null); }, 12000);
            img.src = url;
        });
    }

    // 在 96px 缩略图上做统计
    function statsOf(img) {
        var W = 256;
        var H = Math.max(8, Math.round(W * img.naturalHeight / Math.max(1, img.naturalWidth)));
        var cv = document.createElement('canvas');
        cv.width = W; cv.height = H;
        var ctx = cv.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        try { ctx.drawImage(img, 0, 0, W, H); } catch (e) { return null; }
        var data;
        try { data = ctx.getImageData(0, 0, W, H).data; } catch (e) { return null; }

        var uniq = {}, uniqN = 0;
        var lumHist = new Float64Array(64);
        var satSum = 0, lumSum = 0, satSq = 0;
        var lum = new Float32Array(W * H);
        for (var i = 0, p = 0; i < data.length; i += 4, p++) {
            var r = data[i], g = data[i + 1], b = data[i + 2];
            var mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
            var mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
            var sat = mx === 0 ? 0 : (mx - mn) / mx;
            var l = 0.299 * r + 0.587 * g + 0.114 * b;
            lum[p] = l;
            satSum += sat; satSq += sat * sat; lumSum += l;
            lumHist[Math.min(63, Math.max(0, Math.round(l / 4)))]++;
            var key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
            if (!uniq[key]) { uniq[key] = 1; uniqN++; }
        }
        var px = W * H;
        var satMean = satSum / px;
        var satStd = Math.sqrt(Math.max(0, satSq / px - satMean * satMean));
        var lumMean = lumSum / px;

        // 直方图熵（64 bins）
        var ent = 0;
        for (var k = 0; k < 64; k++) {
            if (lumHist[k] > 0) {
                var q = lumHist[k] / px;
                ent -= q * Math.log(q) / Math.LN2;
            }
        }
        // 空 bin 比例 = 色阶断层
        var empty = 0;
        for (var k2 = 0; k2 < 64; k2++) if (lumHist[k2] === 0) empty++;

        // 拉普拉斯 |L| 均值（纹理能量）与 8x8 块平坦率
        var lapSum = 0, lapN = 0, flat = 0, blocks = 0;
        for (var y = 1; y < H - 1; y++) {
            for (var x = 1; x < W - 1; x++) {
                var idx = y * W + x;
                var v = 4 * lum[idx] - lum[idx - 1] - lum[idx + 1] - lum[idx - W] - lum[idx + W];
                lapSum += Math.abs(v); lapN++;
            }
        }
        for (var by = 0; by + 8 <= H; by += 8) {
            for (var bx = 0; bx + 8 <= W; bx += 8) {
                var s = 0, s2 = 0;
                for (var yy = 0; yy < 8; yy++) {
                    for (var xx = 0; xx < 8; xx++) {
                        var lv = lum[(by + yy) * W + bx + xx];
                        s += lv; s2 += lv * lv;
                    }
                }
                var m = s / 64;
                var varr = s2 / 64 - m * m;
                if (varr < 6) flat++;
                blocks++;
            }
        }
        var vars = [];
        for (var by2 = 0; by2 + 8 <= H; by2 += 8) {
            for (var bx2 = 0; bx2 + 8 <= W; bx2 += 8) {
                var s2 = 0, ss = 0;
                for (var y2 = 0; y2 < 8; y2++) {
                    for (var x2 = 0; x2 < 8; x2++) {
                        var lv2 = lum[(by2 + y2) * W + bx2 + x2];
                        s2 += lv2; ss += lv2 * lv2;
                    }
                }
                var mm = s2 / 64;
                vars.push(ss / 64 - mm * mm);
            }
        }
        vars.sort(function (a2, b2) { return a2 - b2; });
        var p10 = vars.length ? vars[Math.floor(vars.length * 0.1)] : 0;

        return {
            p10: p10,
            uniqN: uniqN,
            satMean: satMean, satStd: satStd, lumMean: lumMean,
            ent: ent, empty: empty / 64,
            lap: lapSum / Math.max(1, lapN),
            flat: flat / Math.max(1, blocks)
        };
    }

    function judge(img, st) {
        var w = img.naturalWidth, h = img.naturalHeight;
        var reasons = [];
        var score = 0;

        var isShotSize = near(SHOT_SIZES, w, h, 3);
        var isAISize = near(AI_SIZES, w, h, 2);
        var ratio = w / Math.max(1, h);

        // ---- 截图判定（优先，命中就给定性，不打 AI 分）----
        var shotLike = false;
        if (isShotSize) { shotLike = true; reasons.push('屏幕分辨率截图 ' + w + '×' + h); }
        else if (st.satMean < 0.13 && st.lap > 5 && st.uniqN < 4500) {
            shotLike = true; reasons.push('低饱和 + 锐利文字边缘（界面/聊天截图）');
        }
        else if (st.flat > 0.55 && st.uniqN < 7000 && st.lap > 2.2) {
            shotLike = true; reasons.push('大片纯色 + 锐利文字边缘（界面截图）');
        }
        if (shotLike) {
            return { score: null, kind: 'shot', label: '截图', w: w, h: h, reasons: reasons };
        }

        // ---- 尺寸信号 ----
        if (isAISize) { score += 42; reasons.push('尺寸 ' + w + '×' + h + '，落在 AI 常见导出档位'); }
        else {
            var stdW = [512, 768, 864, 1024, 1152, 1248, 1280, 1344, 1440, 1536, 1792, 2048];
            var stdH = stdW;
            if (stdW.indexOf(w) >= 0 && stdH.indexOf(h) >= 0) { score += 22; reasons.push('宽高都是 1024/1536 一档的整数值'); }
        }

        // ---- 像素统计 ----
        if (st.lap < 0.9) { score += 20; reasons.push('纹理过于干净，几乎没有自然噪点'); }
        else if (st.lap < 1.6) { score += 10; }
        if (st.flat > 0.5 && st.uniqN < 4000) { score += 20; reasons.push('大面积平滑色块 + 色数偏少（生成式插画特征）'); }
        if (st.empty > 0.42 && st.satStd > 0.1) { score += 14; reasons.push('亮度分布有断层（渐变色带化）'); }
        // AI 摄影图：色相高度统一（暖调铺满）、亮度色阶几乎无断层、锐度集中在焦内
        if (st.satStd >= 0.16 && st.ent >= 5.0 && st.empty <= 0.06 && st.uniqN <= 3200 && st.lap >= 9 && st.flat < 0.25) {
            score += 70; reasons.push('整体色调高度统一、几乎没有色阶断层、锐度只集中在焦内——AI 摄影/美食图常见特征');
        }
        if (st.uniqN > 26000 && st.lap > 3.2) { score -= 26; reasons.push('色数与纹理密度像真实拍摄'); }
        if (st.satMean > 0.42 && st.uniqN < 9000) { score += 10; reasons.push('高饱和 + 低色数（典型的 AI 插画配色）'); }
        if (st.uniqN < 900 && st.flat > 0.55) { score -= 18; reasons.push('色数极少的纯色图形（图标/矢量图）'); }

        score = Math.max(0, Math.min(96, Math.round(score)));
        var kind = score >= 65 ? 'ai' : (score >= 40 ? 'suspect' : 'photo');
        return {
            score: score, kind: kind,
            label: kind === 'ai' ? '很像 AI 生成' : (kind === 'suspect' ? '有些可疑' : '未见明显 AI 特征'),
            w: w, h: h, reasons: reasons
        };
    }

    function probe(url) {
        if (CACHE[url]) return CACHE[url];
        var p = loadImage(url).then(function (img) {
            if (!img || !img.naturalWidth) return { score: null, kind: 'fail', label: '读取失败', reasons: [] };
            var st = statsOf(img);
            if (!st) return { score: null, kind: 'fail', label: '画布读取被拒', reasons: [] };
            var rr = judge(img, st); rr.st = st; return rr;
        }).catch(function () {
            return { score: null, kind: 'fail', label: '读取失败', reasons: [] };
        });
        CACHE[url] = p;
        return p;
    }

    window.__pkAiImage = {
        ver: VER,
        probe: probe,
        // 批量：过滤掉头像/图标等小图，最多 8 张
        scan: function (imgs) {
            var list = Array.prototype.slice.call(imgs || []).filter(function (im) {
                var w = im.naturalWidth || im.width || 0;
                var h = im.naturalHeight || im.height || 0;
                if (w && h && (w < 160 || h < 100)) return false;
                var url = im.currentSrc || im.src || '';
                return /^https?:|^\//.test(url);
            }).slice(0, 8);
            return Promise.all(list.map(function (im) {
                return probe(im.currentSrc || im.src).then(function (r) {
                    r.el = im;
                    return r;
                });
            }));
        }
    };
})();

