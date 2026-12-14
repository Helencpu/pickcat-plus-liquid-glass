/* pickcat PRO — 帖子 AI 文风概率（本地启发式算法，纯前端计算，不联网、不上传任何文本）
 * 得分是「文风统计倾向」，不是事实判定；误判必然存在，请以提示为参考。 */
(function () {
    'use strict';
    if (window.__pkAiDetect) return;
    window.__pkAiDetect = 1;

    var CFG = { badge: true, hide: false, hideOfficial: false, threshold: 85, image: false };
    var PACK_IMAGE = false;   // 是否安装了「AI 配图检测」拓展包
    var PACK_IMAGE_VER = '1.1.0';
    var BLOCKED_POSTS = [];
    var BLOCKED_AUTHORS = [];
    var hiddenCount = 0;
    // 算法版本：每次改动判别逻辑都要改这里，旧版本算出的分数会在页面加载时被彻底清掉
    var ALGO_VER = 'v4.3';
    var feedScores = {};
    var OFFICIAL_CACHE = {};
    var cache = new Map();
    var TOPIC_DB = {}, dbTimer = 0;  // 按帖子 id 保存的「全文分」，列表与详情共用同一份真值
    var CACHE_MAX = 400;

    /* ============================ 算法 ============================ */

    /* ---------- 特征词表（参考 lmscan 的 slop/transition/标点熵，及中文论文的标点密度、句长方差） ---------- */
    var RE_STRONG = /(综上所述|总而言之|总的来说|值得注意的是|需要注意的是|值得一提的是|不难看出|不难发现|由此可见|换句话说|换言之|在当今|随着[^。！？\n]{0,12}(发展|进步|普及|到来)|首先|其次|再次|最后|第一[，、]|第二[，、]|不仅[^。！？\n]{0,24}而且|无论[^。！？\n]{0,20}还是|一方面[^。！？\n]{0,24}另一方面|希望对你有帮助|希望这份|以上就是|以下是一些|让我们一起|快来试试|不容错过|旨在|致力于|赋能|助力|打造|全方位|多维度|至关重要|不可或缺)/g;
    // 生活计量词（散文体 AI 最爱用它们伪造“真实感”：三十秒、一斤八两、二十三站）
    var RE_LIFE = /[0-9一二三四五六七八九十百千万两半]{1,6}\s*(斤|两|钱|克|毫升|升|秒|分钟|小时|天|年|度|站|块|毛|元|片|条|根|把|颗|粒|勺|碗|盘|层|毫米|厘米|米|公里|步|口|下|遍|次|档)/g;
    var RE_SENSE = /(香|味|甜|咸|酸|苦|辣|涩|鲜|脆|软|硬|黏|烫|凉|暖|热|冷|光|亮|暗|影|声|响|静|吵|焦|稠|稀|浑|清|细密)/g;
    var RE_SIMILE = /(像|仿佛|如同|好似|似的|好比|像是)/g;
    var RE_EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;
    var RE_TECH = /(adb|apk|http|github|npm|python|json|api\b|接口|报错|蓝屏|虚拟机|驱动|固件|刷机|注册表|命令行|端口|编译|运行库|[0-9]+\.[0-9]+\.[0-9]+)/i;
    var RE_FORMAL = /(进一步|显著|有效|提升|优化|实现|确保|从而|进而|以便|有助于|日益|多元|核心|关键|基础|覆盖|支持|具备|基于|通过|借助|结合|针对|围绕|采用|满足|提供|构建|完善|推动|促进|维度|层面|体系|机制|逻辑|价值|意义|趋势|格局|生态|链路|闭环)/g;
    var RE_SLANG = /(啥|咋|嘛|呗|啦|呀|喔|诶|欸|俺|咱|吧|呢|吗|啊|哦|咯|嗯|唉|整了|搞定|贼|超级|巨|真的|好像|感觉|觉得|反正|其实|就是|然后|所以|不过|emmm|哈哈哈|哈哈|嘿嘿|呜呜|嘤|草|离谱|救命|好家伙|绝了|绝赞|麻了|绷不住|蚌埠住了|好耶|乐|xs|awsl|卧槽|我去|哎呦|唉呀|嘿|咋整)/g;
    var RE_KAO = /(=[ω=]{1,3}=|=w=|\(つ|qwq|QAQ|orz|hhh+|233+|xswl|yyds|555|T_T|>_<|_(:з」∠)_|｡ﾟ|✧|◕|ω|￣|▽)/gi;
    /* 中文 AI 高频"空话词"，比通用套话更判别 */
    var RE_SLOP = /(赋能|助力|打造|全方位|多维度|闭环|抓手|痛点|落地|深度融合|场景化|生态|链路|至关重要|不可或缺|毋庸置疑|众所周知|值得注意|不难发现|深度解析|一文读懂|建议收藏|干货满满|层层递进|环环相扣|内外兼修)/g;
    /* 出处括注：AI 写资讯稿最爱「（来源，12月10日）」 */
    var RE_CITE = /[（(][^）)\n]{0,40}(20\d{2}年|[0-9]{1,2}月[0-9]{1,2}日|公告|报道|数据显示|来源|转引)[^）)\n]{0,40}[）)]/g;
    /* 结尾互动式反问：AI 稿的固定收尾模板 */
    var RE_ENDQ = /(你怎么看|你觉得呢|你怎么认为|欢迎[^。！？\n]{0,10}评论区|评论区[^。！？\n]{0,8}(聊聊|说说|见|留言)|说说你的|不妨说说|一起聊聊|你最(喜欢|想|缺|需要)|希望(以上|这份|本文|这篇))/g;
    /* 分点编号 / 序列标记 */
    var RE_NUMSEQ = /(^|\n)\s*([一二三四五六七八九十]、|[1-9][.、)）]\s|第[一二三四五六七八九十][点条个]|首先[，,、])/g;
    /* AI 常见总述开局 */
    var RE_AI_OPEN = /^(在当今|随着|近年来|如今|当前|近些年来|不得不说|提起|说到|今天(我们)?(来)?(聊|说|谈))/;
    /* 真人打字痕迹：连用标点、错别字式重复、语气词堆叠 */
    var RE_TYPO_HUMAN = /(。。+|！！！+|？？+|\.\.\.+|！？|？！|啊啊+|呜呜+|哈+|草|艹|233|orz|xswl)/g;

    function clamp01(x) { return x < 0 ? 0 : (x > 1 ? 1 : x); }
    function mean(a) { if (!a.length) return 0; var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s / a.length; }
    function stdev(a) {
        if (a.length < 2) return 0;
        var m = mean(a), s = 0;
        for (var i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
        return Math.sqrt(s / a.length);
    }
    function count(re, t) { var m = t.match(re); return m ? m.length : 0; }

    /* ---------- 标题判别：AI 标题常见「精确数字堆叠 + 冒号解析 + 超长 + 套路词」 ---------- */
    function analyzeTitle(raw) {
        var t = String(raw || '').replace(/\s+/g, ' ').trim();
        if (t.length < 4) return null;
        var n = t.length, f = [];
        function add(label, v, w) { f.push({ label: label, ai: clamp01(v), w: w }); }

        var nums = (t.match(/[0-9]+(\.[0-9]+)?\s*(万亿|亿|万|%|元|倍|个|家|天|小时|年|人|岁)/g) || []).length;
        add('标题堆精确数字', clamp01(nums / 2.4), 0.22);

        var seps = count(/[、，,]/g, t);
        add('标题逗号顿号并列', clamp01((seps - 1) / 1.6), 0.13);
        var decimals = (t.match(/[0-9]+\.[0-9]+/g) || []).length;
        add('标题含精确小数', clamp01(decimals / 2), 0.12);

        var colonAI = /[：:]\s*(如何|怎么|为什么|一文|全面|深度|详解|盘点|指南|解析|揭秘|浅谈|试论)/.test(t) ? 1 : 0;
        add('标题“冒号+解析式”', colonAI, 0.15);

        add('标题过长', clamp01((n - 15) / 16), 0.13);
        add('标题含 AI 套路词', count(RE_SLOP, t) || /(全解析|必看|干货|避坑|保姆级|手把手)/.test(t) ? 1 : 0, 0.17);
        add('标题为书面总述句', /^(浅谈|试论|关于|论|从.{2,10}看|.{2,12}的(思考|启示|探索|实践))/.test(t) ? 1 : 0, 0.10);

        var sw = 0, sv = 0;
        f.forEach(function (x) { sw += x.w; sv += x.w * x.ai; });
        var aiEv = sw ? sv / sw : 0.5;

        // 人类标题信号（表情、口语、第一人称、"？"追问、超短标题、梗）
        var hu = 0;
        if (/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(t)) hu += 0.5;
        if (/[!！~～]{1,}.*[!！~～]/.test(t)) hu += 0.2;
        if (/(我|俺|咱)/.test(t)) hu += 0.25;
        if (count(RE_SLANG, t) > 0) hu += 0.3;
        if (/(qwq|orz|233|xswl|hhh|草|乐)/i.test(t)) hu += 0.3;
        if (n <= 8) hu += 0.25;
        if (/[?？]$/.test(t) && n <= 14 && !/如何|怎么|为什么/.test(t)) hu += 0.2;
        hu = clamp01(hu);

        var p = clamp01(aiEv * 0.9 + 0.08 - hu * 0.45);
        return { p: p, len: n, top: f.sort(function (a, b) { return b.w * Math.abs(b.ai - 0.4) - a.w * Math.abs(a.ai - 0.4); }).slice(0, 2) };
    }

    /* ---------- 正文判别 ---------- */
    function analyze(raw, title, hints) {
        var text = String(raw || '').replace(/\r/g, '').replace(/[ \t\u00a0]+/g, ' ').trim();
        var n = text.length;
        var tp = analyzeTitle(title);
        if (n < 24) {
            if (tp && tp.p >= 0.55 && String(title || '').length >= 8) {
                var s0 = Math.round(Math.min(88, 40 + tp.p * 55));
                return {
                    score: s0, titleScore: Math.round(tp.p * 100), conf: 0.12,
                    level: s0 >= 70 ? 'likely' : 'mixed', label: '正文太短，仅看标题',
                    reasons: ['仅有标题可分析：' + tp.top.map(function (x) { return x.label; }).join(' / ')], len: n
                };
            }
            return { score: null, titleScore: tp ? Math.round(tp.p * 100) : null, conf: 0, level: 'na', label: '样本太短', reasons: ['可分析的文字不足 24 字'], len: n };
        }

        var parts = text.split(/[。！？!?…]+|\n+/).map(function (s) { return s.trim(); })
            .filter(function (s) { return s.length >= 2; });
        var lens = parts.map(function (s) { return s.length; });
        var m = mean(lens) || 1;
        var cv = stdev(lens) / m;
        var shortRatio = lens.filter(function (l) { return l < 12; }).length / Math.max(1, lens.length);

        var feats = [];
        function add(k, label, aiLike, w) { feats.push({ k: k, label: label, ai: clamp01(aiLike), w: w, dir: 'ai' }); }
        function addH(k, label, humanLike, w, aiLabel) { feats.push({ k: k, label: label, aiLabel: aiLabel || label, ai: 1 - clamp01(humanLike), w: w, dir: 'hu' }); }

        /* ===== AI 证据 ===== */
        // 句长均匀 + 缺短句（burstiness，lmscan 首要特征）
        add('cv', '句子长短过于整齐', (0.58 - cv) / 0.30, 0.15);
        add('short', '几乎没有短句与断句', 1 - shortRatio / 0.32, 0.11);

        // 套话 / 空话 / 书面连接词（slop word density + transition ratio）
        var strong = count(RE_STRONG, text);
        var slop = count(RE_SLOP, text);
        add('phrase', 'AI 套话与连接词偏多', (strong / n * 100) / 1.1 + (slop / n * 100) / 1.8, 0.22);
        add('formal', '书面空泛词偏密', (count(RE_FORMAL, text) / n * 100) / 9, 0.07);

        var parasAll = text.split(/\n+/).map(function (x) { return x.trim(); }).filter(function (x) { return x.length > 20; });
        // 分点编号 / 并列排版
        var lines = text.split('\n').filter(function (s) { return s.trim(); });
        var bullet = lines.filter(function (s) { return /^\s*(\d+[.、)]|[①②③④⑤⑥]|[-*•·]|[一二三四五六七八九十]、)\s*/.test(s); }).length;
        var semis = count(/[；;]/g, text);
        var colonList = count(/[：:][^。！？\n]{6,}[、，][^。！？\n]{4,}/g, text);
        var seqMarks = count(RE_NUMSEQ, text) + count(/(第一|第二|第三|第四|第五|第六|第七)[，,、：:]|[①②③④⑤⑥]/g, text);
        var structScore = lines.length > 2 ? (bullet / lines.length) : (bullet ? 0.6 : 0);
        add('struct', '排版过于规整（分点/编号）',
            Math.max(structScore * 1.2, colonList * 0.4, semis >= 2 ? 0.5 + Math.min(0.35, (semis - 2) * 0.08) : 0, (hints && hints.rich >= 8 ? 0.6 : 1) * Math.min(0.85, seqMarks * 0.28)), 0.09);

        // 数字密度 + 出处括注（财经/资讯类 AI 稿的强特征）
        var digits = count(/[0-9]/g, text);
        var numWords = (text.match(/[0-9]+(\.[0-9]+)?\s*(万亿|亿|万|%|元|倍|个|家|人|天|年)/g) || []).length;
        var numDensity = (numWords * 100) / n;            // 每百字里有单位的数字个数
        var cite = count(RE_CITE, text);
        var citeDensity = (cite * 100) / n;
        if (n >= 100) {
            var pCiteEnd = parasAll.length ? parasAll.filter(function (p) { return /[）)]\s*$/.test(p) && /[0-9]/.test(p); }).length / parasAll.length : 0;
            add('numcite', '数字与出处括注密集',
                clamp01(numDensity / 2.0) * 0.40 + clamp01(citeDensity / 0.5) * 0.35 + clamp01(pCiteEnd / 0.45) * 0.25, 0.22);
        }

        // 标点单调（punctuation entropy）：AI 几乎只用逗号句号
        var pm = text.match(/[，,。.、；;：:！!？?…—\-（）()"“”'‘’《》【】]/g) || [];
        var pmCount = {};
        pm.forEach(function (c) { pmCount[c] = (pmCount[c] || 0) + 1; });
        var kinds = Object.keys(pmCount).length;
        var H = 0;
        if (pm.length) {
            Object.keys(pmCount).forEach(function (c) { var p = pmCount[c] / pm.length; H -= p * Math.log(p); });
        }
        var punctAI = pm.length >= 12 ? (1.55 - H) / 0.9 : 0.5;   // H 常见区间 0.6~2.0
        add('punct', '标点单调（几乎只有逗号句号）', punctAI, 0.08);
        add('punctFewKinds', '标点种类少', pm.length >= 12 ? (4.2 - kinds) / 2.6 : 0.5, 0.05);

        // 开场总述 / 结尾反问
        var first = parts[0] || '';
        add('opening', '开场为总述/定义句', RE_AI_OPEN.test(first) ? 0.9 : 0.15, 0.06);
        var tail = text.slice(-280);
        add('ending', '结尾为反问/号召式收束', count(RE_ENDQ, tail) ? 0.85 : 0.15, 0.06);

        // 词汇重复（2-gram 去重率）
        var cjkRatio = (text.match(/[\u4e00-\u9fa5]/g) || []).length / n;
        if (n >= 260 && cjkRatio >= 0.6) {
            var seen = {}, tot = 0, uniq = 0;
            for (var i = 0; i < n - 1; i++) {
                var k2 = text.substr(i, 2);
                if (/\s/.test(k2)) continue;
                tot++;
                if (!seen[k2]) { seen[k2] = 1; uniq++; }
            }
            var ttr = uniq / Math.max(1, tot);
            add('ttr', '用词重复度偏高', (0.80 - ttr) / 0.30, 0.06);
        }

        // 排版节奏：多段 + 每段一两句 + 小节式问句 + 第二人称（AI 口语教学稿的强指纹）
        var paraLines = text.split(/\n+/).map(function (x) { return x.trim(); }).filter(function (x) { return x.length > 2; });
        if (paraLines.length >= 8) {
            var listParas = paraLines.filter(function (p) { return /^\s*([-*•]|\d+[.、)])\s/.test(p); }).length;
            var shortP = paraLines.filter(function (p) { return p.length < 45 && !/^\s*([-*•]|\d+[.、)])\s/.test(p); }).length / paraLines.length;
            var qPratio = paraLines.filter(function (p) { return /[？?]\s*$/.test(p); }).length / paraLines.length;
            var youPerK = (count(/你/g, text) * 1000) / n;
            var quotePerK = (count(/[“"][^”"\n]{2,}[”"]/g, text) * 1000) / n;
            var snack = 0;
            if (paraLines.length >= 12 && shortP >= 0.6 && listParas / paraLines.length < 0.25) {
                snack = 0.45;
                if (quotePerK >= 6) {
                    if (qPratio >= 0.05) snack += 0.2;
                    if (youPerK >= 4) snack += 0.2;
                    snack += 0.15;
                }
            }
            if (hints && hints.rich >= 8) snack *= 0.4;
            add('snack', '短段成段＋小节问句＋第二人称（AI 口播稿样板）', snack, 0.28);

            // 引号里的“示例对话/示范台词”密度：AI 教学体最爱写“你说……它答……”
            var dialog = 0;
            if (quotePerK >= 12) dialog = 1;
            else if (quotePerK >= 8) dialog = 0.8;
            else if (quotePerK >= 5) dialog = 0.45;
            if (hints && hints.rich >= 8) dialog *= 0.4;
            add('dialog', '成对引号里的示例对话（你说…它答…）', dialog, 0.16);

            // 正文里自己截图/贴代码 = 真人写作痕迹（纯 AI 文本不会自己插图）
            if (hints && typeof hints.media === 'number') {
                addH('media', '正文内嵌图片（作者自己截图）', clamp01(hints.media / 5), 0.26, '没有任何配图');
            }
            if (hints && hints.code) {
                addH('code', '含代码块/命令', 1, 0.06, '没有代码块');
            }
        }

        // 段落一致性 / 加粗标题密度
        var paras = text.split(/\n{2,}/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 10; });
        var pcv = 0;
        if (paras.length >= 3) {
            var plens = paras.map(function (s) { return s.length; });
            pcv = stdev(plens) / (mean(plens) || 1);
            add('para', '每段字数几乎一样', (0.58 - pcv) / 0.34, 0.06);
        }
        if (hints && typeof hints.bold === 'number' && n >= 150) {
            add('bold', '加粗小标题密集', clamp01(hints.bold / (n / 260)), 0.06);
        }

        // 散文体 AI 指纹：AI 写生活散文时会同时具备「生活计量词密度高 + 感官描写密 + 明确比喻 +
        // 段长均匀 + 短金句收尾 + 零表情」，而真人写技术帖/吐槽帖几乎不会六项齐全
        var lifePerK = count(RE_LIFE, text) / n * 1000;
        var sensePerK = count(RE_SENSE, text) / n * 1000;
        var similePerK = count(RE_SIMILE, text) / n * 1000;
        var emojiN = (text.match(RE_EMOJI) || []).length;
        var techMark = RE_TECH.test(text) || !!(hints && hints.code);
        var proseHits = 0;
        if (lifePerK >= 6) proseHits++;
        if (sensePerK >= 16) proseHits++;
        if (similePerK >= 1.0) proseHits++;
        if (paras.length >= 5 && pcv <= 0.55) proseHits++;
        if (paras.length >= 4 && paras[paras.length - 1].length <= 60) proseHits++;
        if (!emojiN) proseHits++;
        var prose = 0;
        if (!techMark && n >= 180 && proseHits >= 4) prose = Math.min(1, 0.35 + (proseHits - 3) * 0.22);
        add('prose', '散文体 AI 指纹（生活量词＋感官描写＋比喻＋短句收尾）', prose, 0.26);

        // 新闻通稿体：AI 写时事稿固定套路——堆日期与媒体引述、数字密集、没有个人视角
        var dateN = count(/[0-9]{1,2}\s*月\s*[0-9]{1,2}\s*日/g, text);
        var citeN = count(/(报道|宣布|消息|据悉|记者|发布会|公告|通报|数据显示|印发|通知|文件|方案|行动)/g, text);
        var numUnitPerK = (count(/[0-9]+(\.[0-9]+)?\s*(万亿|亿|万|%|元|倍|个|家|天|小时|年|人|岁|公里|米|吨|度|项|列)/g, text)) / n * 1000;
        var newsHits = 0;
        if (dateN >= 2) newsHits++;
        if (citeN >= 2) newsHits++;
        if (numUnitPerK >= 10) newsHits++;
        if (count(/[""][^""]{6,40}[""]/g, text) >= 1) newsHits++;
        var news = 0;
        if (!techMark && n >= 200 && newsHits >= 3) news = Math.min(1, 0.35 + (newsHits - 2) * 0.2);
        add('news', '新闻通稿体（日期与媒体引述密集、数字堆叠、无个人视角）', news, 0.22);

        // 文言论说体：AI 写“论证类”内容时会掉进“之/其/者/也 + 四字并列 + 层层递进”的腔调
        var classicPerK = count(/(之|其|此|凡|须|欲|矣|故|乃|者|也|遂|盖|焉|耶|哉)/g, text) / n * 1000;
        var classicMark = count(/(看似|实则|所谓|并非|方能|如是|凡属|逐一|而后|由此)/g, text);
        var classic = 0;
        if (!techMark && n >= 200 && classicPerK >= 24 && classicMark >= 2) classic = Math.min(1, 0.5 + (classicPerK - 24) / 40);
        add('classic', '文言论说腔（之/其/者/也 密度高、四字并列递进）', classic, 0.24);

        /* ===== 人类证据 ===== */
        addH('slang', '口语与网络用语', (count(RE_SLANG, text) / n * 100) / 2.2, 0.07, '几乎没有口语与网络用语');
        var emoji = (text.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}]/gu) || []).length;
        var funPer100 = (emoji * 3 + count(RE_KAO, text) * 2.5 + count(RE_TYPO_HUMAN, text) * 1.5) / n * 100;
        addH('fun', '表情/颜文字/连用标点', funPer100 / 2.0, 0.06, '完全没有表情/颜文字/连用标点');
        addH('first', '第一人称叙事', (count(/(我|俺|咱)/g, text) / n * 100) / 1.6, 0.05, '没有第一人称叙事');
        if (hints && typeof hints.rich === 'number' && hints.rich > 0) {
            addH('rich', '多级小标题与引用块（手写排版）', clamp01(hints.rich / 8), 0.12, '没有任何小标题/引用块排版');
        }
        if (pcv) addH('para_irr', '段落长短悬殊', (pcv - 0.32) / 0.45, 0.05, '段落长度过于整齐');

        /* ===== 合成 ===== */
        // AI 证据用 noisy-OR 合并：任一强特征命中即可推高，弱特征需叠加
        var STRONG_FEATS = { snack: 1, numcite: 1, phrase: 1, ending: 1, opening: 1, dialog: 1, prose: 1, news: 1, classic: 1 };
        var pmiss = 1;
        var hw = 0, hv = 0;
        feats.forEach(function (f) {
            if (f.dir === 'ai') {
                var kk = f.w * (STRONG_FEATS[f.k] ? 2.6 : 1.2) * f.ai;
                if (kk > 0.85) kk = 0.85;
                pmiss *= (1 - kk);
            } else {
                hw += f.w; hv += f.w * f.ai;
            }
        });
        var aiEv = 1 - pmiss;
        var huEv = hw ? 1 - hv / hw : 0.35;     // 0=无人类信号 1=人类信号很强

        // 自己动手截图/贴图写作的人（AI 纯文本帖不会插图）→ 整体降权
        var mediaGuard = (hints && hints.media >= 5) ? 0.6 : 1;
        var raw01 = clamp01(aiEv * 0.90 * mediaGuard + 0.10 - huEv * 0.26);

        // 标题并入（标题是强判别信号）
        var titleP = tp ? tp.p : null;
        var prob = 1 / (1 + Math.exp(-(raw01 - 0.5) * 10));
        if (titleP != null) prob = prob * 0.82 + titleP * 0.18;

        var conf = clamp01((n - 40) / 220);
        var k = 0.7 + 0.3 * conf;
        var score = Math.round(50 + (prob * 100 - 50) * k);
        score = Math.max(0, Math.min(100, score));

        var level = score >= 75 ? 'ai' : score >= 55 ? 'likely' : score >= 36 ? 'mixed' : 'human';
        var label = { ai: '很像 AI 生成', likely: '偏 AI 文风', mixed: '难以判断', human: '像真人手写' }[level];

        // 依据：取偏离最明显的 3 项，标注方向
        var sorted = feats.slice().sort(function (a, b) { return b.w * Math.abs(b.ai - 0.42) - a.w * Math.abs(a.ai - 0.42); });
        var reasons = [];
        sorted.slice(0, 3).forEach(function (f) {
            var hitAI = f.dir === 'ai' ? f.ai >= 0.5 : f.ai >= 0.55;
            var la = f.dir === 'hu' ? (hitAI ? f.aiLabel : f.label) : f.label;
            reasons.push(la + (hitAI ? ' ✔' : ' ✘'));
        });
        if (titleP != null && titleP >= 0.6 && reasons.length < 3) reasons.push('标题像 AI 拟的 ✔');

        return {
            score: score, titleScore: titleP == null ? null : Math.round(titleP * 100),
            conf: conf, level: level, label: label, reasons: reasons, len: n,
            dbg: (hints && hints.debug) ? { aiEv: +aiEv.toFixed(2), huEv: +huEv.toFixed(2), raw: +raw01.toFixed(2), t: +titleP?.toFixed(2), f: feats.map(function (x) { return x.k + ':' + x.ai.toFixed(2); }).join(' ') } : undefined
        };
    }

    function hintsOf(root) {
        if (!root || !root.querySelectorAll) return {};
        return {
            bold: root.querySelectorAll('strong,b').length,
            rich: root.querySelectorAll('h1,h2,h3,h4,blockquote').length,
            media: root.querySelectorAll('img,picture,figure').length,
            code: root.querySelectorAll('pre,code').length > 0
        };
    }
    // 把上一版算法留下的所有痕迹（内存缓存、已渲染的徽章/详情条、卡片上的分数标记）全部清掉
    function dbPut(id, obj) {
        if (!id) return;
        TOPIC_DB[id] = obj;
        if (dbTimer) return;
        dbTimer = setTimeout(function () {
            dbTimer = 0;
            try { chrome.storage.local.set({ pkaiTopicDb: TOPIC_DB }); } catch (e) { /* ignore */ }
        }, 600);
    }
    function dbRes(db) {
        return {
            score: db.s, level: db.lv || 'mixed', label: db.lb || '',
            titleScore: (db.ts == null ? null : db.ts), len: db.n,
            reasons: ['按全文 ' + (db.n || '?') + ' 字计算'], fromDb: true
        };
    }
    function purgeStaleAlgo() {
        try { cache.clear(); } catch (e) { /* ignore */ }
        feedScores = {};
        TOPIC_DB = {};
        try { detailKey = ''; } catch (e) { /* ignore */ }
        try { hiddenCount = 0; } catch (e) { /* ignore */ }
        try { enrichQueue.length = 0; enriching = false; enrichDone = 0; } catch (e) { /* ignore */ }
        try {
            Array.prototype.forEach.call(document.querySelectorAll('.pkai-badge, #pkai-detail-bar, .pkai-home-tip'), function (el) { el.remove(); });
        } catch (e) { /* ignore */ }
        try {
            Array.prototype.forEach.call(document.querySelectorAll('article[data-pkai-score],article[data-pkai-full],article[data-pkai-auto]'), function (el) {
                delete el.dataset.pkaiScore;
                delete el.dataset.pkaiFull;
                delete el.dataset.pkaiAuto;
                el.classList.remove('pkai-hidden');
                el.style.display = '';
            });
        } catch (e) { /* ignore */ }
        try {
            chrome.storage.local.remove(['pkaiFeedScores', 'pkaiScoreCache', 'pickcatAiScores', 'pkaiListScores', 'pkaiTopicDb']);
            chrome.storage.local.set({ pkaiAlgoVer: ALGO_VER });
        } catch (e) { /* ignore */ }
        try { document.documentElement.setAttribute('data-pkai-algo', ALGO_VER); } catch (e) { /* ignore */ }
    }

    function analyzeCached(text, title, hints) {
        var key = ALGO_VER + '|' + text.length + '|' + String(title || '').slice(0, 60) + '|' + text.slice(0, 96);
        var hit = cache.get(key);
        if (hit) return hit;
        var res = analyze(text, title, hints);
        if (cache.size > CACHE_MAX) cache.clear();
        cache.set(key, res);
        return res;
    }

    /* ============ 唯一真值：同一帖子的「全文」口径 ============
       首页卡片、详情页、浮窗预览都必须吃这一份：接口的 cookedHtml → 纯文本，
       标题也取接口标题（卡片上的 h2 可能被截断）。只有这样才能保证三处数字一致。 */
    var topicRec = {};          // id -> Promise<rec|null>
    function htmlToText(d) {
        var full = String(d.innerText || '').trim();
        if (full.indexOf('\n') < 0) {
            full = String(d.innerHTML
                .replace(/<br[^>]*>/gi, '\n')
                .replace(/<\/(p|div|h[1-6]|li|blockquote|tr)>/gi, '\n')
                .replace(/<[^>]+>/g, '')
                .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
                .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim());
        }
        return full;
    }
    function textHash(t) {
        var h = 5381, i;
        for (i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
        return h.toString(36) + '.' + t.length;
    }
    function fetchTopic(id) {
        return fetch('/api/v1/topics/' + encodeURIComponent(id), { credentials: 'same-origin', signal: AbortSignal.timeout(8000) })
            .then(function (r) { return r.ok ? r.json() : null; });
    }
    function canonicalTopic(id, fallbackTitle) {
        if (!id) return Promise.resolve(null);
        if (topicRec[id]) return topicRec[id];
        var p = fetchTopic(id).then(function (j) {
            var html = j && j.firstPost && j.firstPost.cookedHtml;
            if (!html) return null;
            var d = document.createElement('div');
            d.innerHTML = html;
            var text = htmlToText(d);
            if (text.length < 24) return null;
            var title = String((j && j.title) || fallbackTitle || '').trim();
            var res = analyzeCached(text, title, hintsOf(d));
            return {
                score: res.score, level: res.level, label: res.label, titleScore: res.titleScore,
                reasons: res.reasons, conf: res.conf, len: text.length, hash: textHash(text),
                title: title, off: !!(j && j.aiNotice)
            };
        }).catch(function () { return null; });
        topicRec[id] = p;
        p.then(function (rec) { if (!rec) delete topicRec[id]; });
        return p;
    }
    // 把一份全文结果写进按 id 的库，并记住算法版本与文本指纹（版本一变整库作废）
    function saveTopicRec(id, rec) {
        dbPut(id, { s: rec.score, lv: rec.level, lb: rec.label, ts: rec.titleScore, n: rec.len, h: rec.hash, v: ALGO_VER, off: !!rec.off, t: Date.now() });
        feedScores[id] = rec.score;
    }
    function isLiveDb(db) { return !!(db && db.s != null && db.v === ALGO_VER); }

    /* ============================ 样式 ============================ */

    var COLOR = {
        ai: { fg: '#fff', bg: '#e5484d', soft: 'rgba(229,72,77,.12)' },
        likely: { fg: '#fff', bg: '#f5a524', soft: 'rgba(245,165,36,.14)' },
        mixed: { fg: '#fff', bg: '#8a8f98', soft: 'rgba(138,143,152,.14)' },
        human: { fg: '#fff', bg: '#30a46c', soft: 'rgba(48,164,108,.13)' },
        na: { fg: '#fff', bg: '#9aa0aa', soft: 'rgba(154,160,170,.12)' }
    };

    function ensureStyle() {
        if (document.getElementById('pkai-style')) return;
        var s = document.createElement('style');
        s.id = 'pkai-style';
        s.textContent = [
            '.pkai-badge{display:inline-flex;align-items:center;gap:3px;height:19px;padding:0 7px;border-radius:999px;',
            'font:600 11px/19px -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;letter-spacing:.2px;',
            'cursor:pointer;user-select:none;flex:0 0 auto;white-space:nowrap;transition:transform .18s,filter .18s;box-shadow:0 2px 8px rgba(10,20,40,.16)}',
            '.pkai-badge:hover{transform:translateY(-1px);filter:brightness(1.06)}',
            '.pkai-badge[data-lv="ai"]{background:#e5484d;color:#fff}',
            '.pkai-badge[data-lv="likely"]{background:#f5a524;color:#fff}',
            '.pkai-badge[data-lv="mixed"]{background:#8a8f98;color:#fff}',
            '.pkai-badge[data-lv="human"]{background:#30a46c;color:#fff}',
            '.pkai-badge[data-lv="na"]{background:#b6bac2;color:#fff}',

            '.pkai-bar{display:flex;align-items:center;gap:8px;margin:10px 0 2px;padding:9px 12px;border-radius:12px;',
            'font:500 12.5px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;',
            'border:1px solid rgba(140,150,170,.26);background:rgba(140,150,170,.08);color:inherit;flex-wrap:wrap}',
            '.pkai-bar[data-lv="ai"]{border-color:rgba(229,72,77,.38);background:rgba(229,72,77,.10)}',
            '.pkai-bar[data-lv="likely"]{border-color:rgba(245,165,36,.4);background:rgba(245,165,36,.11)}',
            '.pkai-bar[data-lv="human"]{border-color:rgba(48,164,108,.34);background:rgba(48,164,108,.09)}',
            '.pkai-bar b{font-weight:800;letter-spacing:.3px}',
            '.pkai-bar .pkai-sep{opacity:.4}',
            '.pkai-btn{border:1px solid rgba(140,150,170,.35);background:transparent;color:inherit;border-radius:8px;',
            'padding:2px 8px;font:600 11.5px/1.7 inherit;cursor:pointer;opacity:.85}',
            '.pkai-btn:hover{opacity:1;background:rgba(140,150,170,.14)}',
            '.pkai-reasons{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 2px}',
            '.pkai-chip{font:500 11px/1.7 -apple-system,"Segoe UI",system-ui,sans-serif;padding:1px 8px;border-radius:6px;',
            'border:1px dashed rgba(140,150,170,.4);opacity:.85}',
            '.pkai-note{font:400 10.5px/1.6 -apple-system,"Segoe UI",system-ui,sans-serif;opacity:.55;margin-top:4px}',
            '.pkai-t{font-size:11.5px;opacity:.7}',
            '.pkai-offai{display:inline-flex;align-items:center;gap:3px;height:19px;padding:0 7px;border-radius:999px;',
            'font:700 10.5px/19px -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;letter-spacing:.3px;',
            'background:#5b4bd6;color:#fff;margin-left:4px;flex:0 0 auto;box-shadow:0 2px 8px rgba(91,75,214,.28)}',
            '.pkai-offai.pkai-inline{height:18px;line-height:18px;margin-left:6px;vertical-align:middle}',
            '.pkai-imgbox{margin:8px 0 2px;border:1px solid rgba(140,150,170,.24);border-radius:12px;padding:8px 10px;',
            'font:500 11.5px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}',
            '.pkai-imghead{cursor:pointer;display:flex;align-items:center;gap:6px;opacity:.85;user-select:none}',
            '.pkai-imghead:hover{opacity:1}',
            '.pkai-imghead b{font-weight:800}',
            '.pkai-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(84px,1fr));gap:6px;margin-top:8px;display:none}',
            '.pkai-grid.pkai-open{display:grid}',
            '.pkai-thumb{position:relative;border-radius:8px;overflow:hidden;background:rgba(140,150,170,.14);aspect-ratio:4/3}',
            '.pkai-thumb img{width:100%;height:100%;object-fit:cover;display:block}',
            '.pkai-thumb .sc{position:absolute;right:3px;bottom:3px;padding:0 5px;border-radius:5px;color:#fff;',
            'font:700 10px/15px -apple-system,system-ui,sans-serif;letter-spacing:.2px}',
            '.pkai-thumb .sc[data-k="ai"]{background:#e5484d}',
            '.pkai-thumb .sc[data-k="suspect"]{background:#f5a524}',
            '.pkai-thumb .sc[data-k="photo"]{background:#30a46c}',
            '.pkai-thumb .sc[data-k="shot"]{background:#8a8f98}',
            '.pkai-thumb .sc[data-k="fail"]{background:#b6bac2}',

            '#pkai-menu{position:fixed;z-index:2147483600;min-width:172px;padding:6px;border-radius:12px;',
            'background:rgba(255,255,255,.96);backdrop-filter:blur(24px) saturate(180%);-webkit-backdrop-filter:blur(24px) saturate(180%);',
            'border:1px solid rgba(0,0,0,.1);box-shadow:0 14px 36px rgba(10,20,40,.24);',
            'font:500 12.5px/1.4 -apple-system,"Segoe UI",system-ui,sans-serif;color:#16213a}',
            '#pkai-menu.pkai-dark{background:rgba(32,38,52,.96);border-color:rgba(255,255,255,.14);color:#eef2fa}',
            '#pkai-menu .mi{display:block;width:100%;text-align:left;border:0;background:transparent;color:inherit;',
            'padding:8px 10px;border-radius:8px;cursor:pointer;font:inherit}',
            '#pkai-menu .mi:hover{background:rgba(120,130,150,.16)}',
            '#pkai-menu .mi.danger{color:#e5484d}',
            '#pkai-menu .mh{padding:6px 10px 4px;font-size:10.5px;opacity:.5;letter-spacing:.4px}',

            '#pkai-hidebar{position:fixed;left:16px;bottom:16px;z-index:2147482000;display:flex;align-items:center;gap:8px;',
            'padding:8px 12px;border-radius:999px;background:rgba(28,34,48,.9);color:#fff;cursor:pointer;',
            'font:600 12px/1.4 -apple-system,"Segoe UI",system-ui,sans-serif;box-shadow:0 12px 30px rgba(0,0,0,.28)}',
            '#pkai-hidebar:hover{filter:brightness(1.12)}',

            '#pkai-home-note{display:flex;align-items:flex-start;gap:8px;margin:12px 0;padding:10px 12px;border-radius:12px;',
            'border:1px solid rgba(140,150,170,.28);background:rgba(140,150,170,.08);color:inherit;',
            'font:500 12.5px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}',
            '#pkai-home-note .pkai-home-ico{font-size:14px;line-height:1.5}',
            '#pkai-home-note .pkai-home-txt{flex:1;opacity:.88}',
            '#pkai-home-note a{color:inherit;text-decoration:underline;text-underline-offset:2px;opacity:.9}',
            '#pkai-home-note .pkai-home-x{cursor:pointer;opacity:.5;padding:0 2px;font-size:14px;line-height:1.4}',
            '#pkai-home-note .pkai-home-x:hover{opacity:1}',

            '#pkai-filter-btn{display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 12px;margin-right:8px;',
            'border-radius:999px;border:1px solid rgba(140,150,170,.32);background:transparent;color:inherit;',
            'font:600 13px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;cursor:pointer;transition:all .15s;flex:0 0 auto}',
            '#pkai-filter-btn:hover{background:rgba(140,150,170,.12)}',
            '#pkai-filter-btn.on{border-color:#fa322d;color:#fa322d;background:rgba(250,50,45,.08)}',
            '#pkai-filter-btn .pkai-fdot{width:6px;height:6px;border-radius:50%;background:#fa322d;display:none}',
            '#pkai-filter-btn.on .pkai-fdot{display:inline-block}',

            '#pkai-filter-panel{position:fixed;z-index:2147483500;width:296px;padding:12px 13px;border-radius:14px;',
            'background:#fff;color:#1b2230;border:1px solid rgba(20,30,50,.10);box-shadow:0 18px 48px rgba(15,23,42,.2);',
            'font:500 12.5px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}',
            '#pkai-filter-panel.pkai-dark{background:#1d222c;color:#e9eef7;border-color:rgba(255,255,255,.12)}',
            '#pkai-filter-panel .fh{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px}',
            '#pkai-filter-panel .fh b{font-size:13.5px;font-weight:800}',
            '#pkai-filter-panel .fx{cursor:pointer;opacity:.45;font-size:15px;line-height:1}',
            '#pkai-filter-panel .fx:hover{opacity:1}',
            '#pkai-filter-panel .fr{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0}',
            '#pkai-filter-panel .fr + .fr{border-top:1px solid rgba(130,140,160,.18)}',
            '#pkai-filter-panel .ft{font-weight:700;font-size:12.5px}',
            '#pkai-filter-panel .fd{font-size:11px;opacity:.58;margin-top:3px;line-height:1.45}',
            '#pkai-filter-panel .fsw{flex:0 0 auto;width:38px;height:22px;border-radius:11px;background:rgba(130,140,160,.38);',
            'position:relative;cursor:pointer;transition:background .18s}',
            '#pkai-filter-panel .fsw:after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;',
            'background:#fff;transition:transform .18s;box-shadow:0 1px 3px rgba(0,0,0,.25)}',
            '#pkai-filter-panel .fsw.on{background:#fa322d}',
            '#pkai-filter-panel .fsw.on:after{transform:translateX(16px)}',
            '#pkai-filter-panel select{background:transparent;border:1px solid rgba(130,140,160,.4);border-radius:8px;',
            'padding:4px 8px;color:inherit;font-size:12.5px;outline:none}',
            '#pkai-filter-panel select:disabled{opacity:.45}',
            '#pkai-filter-panel .fnote{font-size:11px;opacity:.55;margin-top:9px;line-height:1.55}',
            '#pkai-filter-panel .fcount{font-size:11px;opacity:.7;margin-top:2px}',

            '.pkai-hidden{display:none !important}',
            '.pkai-blocked{display:none !important}'
        ].join('');
        (document.head || document.documentElement).appendChild(s);
    }

    function isDark() {
        try {
            if (document.documentElement.classList.contains('dark')) return true;
            var bg = getComputedStyle(document.body).backgroundColor || '';
            var m = bg.match(/\d+/g);
            if (m && m.length >= 3) return (Number(m[0]) + Number(m[1]) + Number(m[2])) / 3 < 110;
        } catch (e) { /* ignore */ }
        return false;
    }

    /* ============================ 首页筛选面板 ============================ */

    var filterPanel = null;

    function feedTabsGroup() {
        var gs = document.querySelectorAll('[role="group"]');
        for (var i = 0; i < gs.length; i++) {
            var t = String(gs[i].innerText || '');
            if (t.indexOf('关注') >= 0 && t.indexOf('推荐') >= 0 && t.indexOf('最新') >= 0) return gs[i];
        }
        return null;
    }

    function closeFilterPanel() {
        if (filterPanel && filterPanel.parentNode) filterPanel.parentNode.removeChild(filterPanel);
        filterPanel = null;
    }

    document.addEventListener('click', function (ev) {
        if (!filterPanel) return;
        if (filterPanel.contains(ev.target)) return;
        var b = document.getElementById('pkai-filter-btn');
        if (b && b.contains(ev.target)) return;
        closeFilterPanel();
    }, true);

    function updateFilterButton() {
        var b = document.getElementById('pkai-filter-btn');
        if (b) b.classList.toggle('on', !!(CFG.hide || CFG.hideOfficial));
    }

    function ensureFilterButton() {
        var group = feedTabsGroup();
        var btn = document.getElementById('pkai-filter-btn');
        if (!group) { if (btn) btn.remove(); closeFilterPanel(); return; }
        var firstTab = null;
        var ts = group.querySelectorAll('[role="tab"], button');
        for (var i = 0; i < ts.length; i++) {
            var tx = String(ts[i].innerText || '').trim();
            if (tx === '关注' || tx === '推荐' || tx === '最新') { firstTab = ts[i]; break; }
        }
        var host = firstTab && firstTab.parentElement ? firstTab.parentElement : group;
        if (btn && btn.isConnected) {
            if (firstTab && btn.nextElementSibling !== firstTab) host.insertBefore(btn, firstTab);
            updateFilterButton();
            return;
        }
        if (btn) btn.remove();
        btn = document.createElement('button');
        btn.id = 'pkai-filter-btn';
        btn.type = 'button';
        btn.title = 'AI 内容筛选';
        btn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h18l-7 8v6l-4 2v-8z"/></svg><span>AI 筛选</span><i class="pkai-fdot"></i>';
        btn.addEventListener('click', function (ev) {
            ev.preventDefault(); ev.stopPropagation();
            if (filterPanel) { closeFilterPanel(); return; }
            openFilterPanel(btn);
        });
        btn.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
        if (firstTab) host.insertBefore(btn, firstTab);
        else host.insertBefore(btn, host.firstChild);
        updateFilterButton();
    }

    function isSiteDark() {
        var de = document.documentElement;
        if (de.classList.contains('dark')) return true;
        if (de.classList.contains('light')) return false;
        var t = String(de.getAttribute('data-theme') || '').toLowerCase();
        if (t === 'dark') return true;
        if (t === 'light') return false;
        return isDark();
    }

    function buildFilterPanel(panel) {
        panel.textContent = '';
        var head = document.createElement('div');
        head.className = 'fh';
        head.innerHTML = '<b>AI 内容筛选</b><span class="fx" title="关闭">×</span>';
        panel.appendChild(head);
        head.querySelector('.fx').addEventListener('click', function (ev) { ev.stopPropagation(); closeFilterPanel(); });

        function addRow(title, desc, control) {
            var r = document.createElement('div');
            r.className = 'fr';
            var info = document.createElement('div');
            var t = document.createElement('div');
            t.className = 'ft';
            t.textContent = title;
            var d = document.createElement('div');
            d.className = 'fd';
            d.textContent = desc;
            info.appendChild(t);
            info.appendChild(d);
            r.appendChild(info);
            r.appendChild(control);
            panel.appendChild(r);
            return r;
        }

        function switchEl(on, fn) {
            var s = document.createElement('div');
            s.className = 'fsw' + (on ? ' on' : '');
            s.addEventListener('click', function (ev) {
                ev.stopPropagation();
                fn(!on);
            });
            return s;
        }

        addRow('屏蔽官方标注的 AI', '站方在详情里标了「疑似 AI 生成」的帖子，列表里直接收起',
            switchEl(CFG.hideOfficial, function (v) {
                CFG.hideOfficial = v;
                save('pickcatAiHideOfficial', v);
                refreshAll();
                updateFilterButton();
                buildFilterPanel(panel);
            }));

        addRow('屏蔽我们标注的 AI', '按本地算法算出的 AI 文风概率，达到阈值才收起',
            switchEl(CFG.hide, function (v) {
                CFG.hide = v;
                save('pickcatAiHide', v);
                refreshAll();
                updateFilterButton();
                buildFilterPanel(panel);
            }));

        var sel = document.createElement('select');
        [70, 75, 80, 85, 90].forEach(function (v) {
            var o = document.createElement('option');
            o.value = String(v);
            o.textContent = v + '%';
            if (Number(CFG.threshold) === v) o.selected = true;
            sel.appendChild(o);
        });
        if ([70, 75, 80, 85, 90].indexOf(Number(CFG.threshold)) < 0) {
            var oc = document.createElement('option');
            oc.value = String(CFG.threshold);
            oc.textContent = CFG.threshold + '%';
            oc.selected = true;
            sel.appendChild(oc);
        }
        sel.disabled = !CFG.hide;
        sel.title = CFG.hide ? '超过该概率的帖子会被收起' : '先打开「屏蔽我们标注的 AI」';
        sel.addEventListener('click', function (ev) { ev.stopPropagation(); });
        sel.addEventListener('change', function (ev) {
            ev.stopPropagation();
            CFG.threshold = Number(sel.value) || 85;
            save('pickcatAiThreshold', CFG.threshold);
            refreshAll();
        });
        addRow('判定阈值', '概率达到该值才算高疑，默认 85%', sel);

        var cnt = document.createElement('div');
        cnt.className = 'fcount';
        var n = document.querySelectorAll('article[data-pkai-auto="1"]').length;
        cnt.textContent = n ? ('当前已收起 ' + n + ' 条') : '当前列表没有符合条件的帖子';
        panel.appendChild(cnt);

        var note = document.createElement('div');
        note.className = 'fnote';
        note.textContent = '只影响首页/板块列表。被收起的帖子会出现在左下角「已隐藏 N 条」，点一下可临时全部展开。';
        panel.appendChild(note);
    }

    function openFilterPanel(anchor) {
        closeFilterPanel();
        var p = document.createElement('div');
        p.id = 'pkai-filter-panel';
        if (isSiteDark()) p.classList.add('pkai-dark');
        document.documentElement.appendChild(p);
        buildFilterPanel(p);
        var r = anchor.getBoundingClientRect();
        var w = p.offsetWidth || 296;
        var h = p.offsetHeight || 240;
        var x = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
        var y = r.bottom + 8;
        if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 8);
        p.style.left = Math.round(x) + 'px';
        p.style.top = Math.round(y) + 'px';
        filterPanel = p;
    }

    /* ============================ 菜单 ============================ */

    var menuEl = null;
    function closeMenu() {
        if (menuEl && menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
        menuEl = null;
    }
    document.addEventListener('click', function () { closeMenu(); }, true);

    function openMenu(anchor, res, ctx) {
        closeMenu();
        var m = document.createElement('div');
        m.id = 'pkai-menu';
        if (isDark()) m.classList.add('pkai-dark');
        var head = document.createElement('div');
        head.className = 'mh';
        head.textContent = res.score == null ? '样本太短，无法估计' : ('AI 文风概率 ' + res.score + '% · ' + res.label);
        m.appendChild(head);

        function item(text, cls, fn) {
            var b = document.createElement('button');
            b.className = 'mi' + (cls ? ' ' + cls : '');
            b.textContent = text;
            b.addEventListener('click', function (ev) { ev.stopPropagation(); closeMenu(); fn(); });
            m.appendChild(b);
        }
        if (ctx.topicId) item('屏蔽这条帖子', 'danger', function () { blockPost(ctx.topicId); });
        if (ctx.author) item('屏蔽作者 @' + ctx.author, 'danger', function () { blockAuthor(ctx.author); });
        item('屏蔽高疑作者（>=' + CFG.threshold + '% 自动隐藏）', '', function () { toggleAutoHide(true); });
        item('了解算法与可信度', '', function () { showAbout(); });

        document.documentElement.appendChild(m);
        var r = anchor.getBoundingClientRect();
        var w = m.offsetWidth, h = m.offsetHeight;
        var x = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
        var y = r.bottom + 6;
        if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 6);
        m.style.left = x + 'px';
        m.style.top = y + 'px';
        menuEl = m;
    }

    function showAbout() {
        alert('AI 文风概率怎么算的？\n\n' +
            '完全在本地做统计，不联网、不上传任何文字。综合 9 项特征：\n' +
            '· 句子长短是否过于整齐\n· AI 套话/连接词密度\n· 分点排版与并列结构\n· 开场是否总述句式\n· 用词重复度\n' +
            '· 表情/颜文字/连读感叹号（真人信号）\n· 口语与网络用语（真人信号）\n· 第一人称叙事（真人信号）\n· 段落字数是否高度一致\n\n' +
            '得分是「文风倾向」，不是事实判定：写作老练的人、通稿、翻译腔都可能被误判为 AI。\n' +
            '90% 以上建议先自行判断再决定是否屏蔽。');
    }

    /* ============================ 存储 ============================ */

    function save(key, val) { try { chrome.storage.local.set({ [key]: val }); } catch (e) { /* ignore */ } }

    function blockPost(id) {
        if (!id) return;
        if (BLOCKED_POSTS.indexOf(id) < 0) BLOCKED_POSTS.push(id);
        save('pickcatAiBlockedPosts', BLOCKED_POSTS);
        refreshAll();
    }
    function blockAuthor(name) {
        if (!name) return;
        var k = String(name).toLowerCase();
        if (BLOCKED_AUTHORS.indexOf(k) < 0) BLOCKED_AUTHORS.push(k);
        save('pickcatAiBlockedAuthors', BLOCKED_AUTHORS);
        refreshAll();
    }
    function toggleAutoHide(on) {
        CFG.hide = !!on;
        save('pickcatAiHide', CFG.hide);
        refreshAll();
    }

    /* ============================ 首页卡片 ============================ */

    function topicIdOf(a) {
        var mm = String(a.getAttribute('href') || '').match(/\/forum\/post\/([0-9a-zA-Z-]+)/);
        return mm ? mm[1] : '';
    }

    function cardAuthor(art) {
        var a = art.querySelector('a[href*="/profile/"]');
        return a ? String(a.innerText || '').trim() : '';
    }

    function scanHome() {
        if (!CFG.badge) { var old = document.getElementById('pkai-home-note'); if (old) old.remove(); return; }
        if (!/^\/forum\/?$/.test(location.pathname)) return;
        if (document.getElementById('pkai-home-note')) return;
        var host = document.querySelector('main') || document.body;
        var anchor = host.querySelector('h1') || host.firstElementChild;
        if (!anchor) return;
        var box = document.createElement('div');
        box.id = 'pkai-home-note';
        box.className = 'pkai-home-note';
        box.innerHTML = '<span class="pkai-home-ico">🤖</span>' +
            '<span class="pkai-home-txt">AI 文风检测已开启：进入任一板块后，每张帖子卡片右上角会显示「AI 写作概率」，点击可屏蔽本帖/作者。' +
            ' <a href="javascript:void(0)" id="pkai-home-about">算法说明</a></span>' +
            '<span class="pkai-home-x" title="关闭">×</span>';
        anchor.parentElement.insertBefore(box, anchor.nextSibling);
        var ab = box.querySelector('#pkai-home-about');
        if (ab) ab.addEventListener('click', function (e) { e.preventDefault(); showAbout(); });
        var x = box.querySelector('.pkai-home-x');
        if (x) x.addEventListener('click', function () { box.remove(); });
    }

    /* 列表卡片只用约 200 字摘要，和详情页全文不是一个量级。
       这里对每张卡片后台拉一次全文重算，把徽章刷新成与详情页一致的数字。 */
    var enrichQueue = [], enriching = false, enrichDone = 0;
    function enqueueEnrich(art, id) {
        if (!id || art.dataset.pkaiFull) return;
        if (enrichDone > 200) return;
        art.dataset.pkaiFull = 'q';
        enrichQueue.push({ art: art, id: id });
        pumpEnrich();
    }
    function pumpEnrich() {
        if (enriching || !enrichQueue.length) return;
        enriching = true;
        var job = enrichQueue.shift();
        function done() { enrichDone++; enriching = false; setTimeout(pumpEnrich, 100); }
        try {
            if (!job.art || !job.art.isConnected) { job.art = null; return done(); }
            var h2 = job.art ? job.art.querySelector('h2') : null;
            var cardTitle = h2 ? String(h2.innerText || '').trim() : '';
            canonicalTopic(job.id, cardTitle)
                .then(function (rec) {
                    if (!rec) {
                        if (job.art && job.art.isConnected) {
                            var bb0 = job.art.querySelector('.pkai-badge');
                            if (bb0 && bb0.textContent === 'AI …') {
                                bb0.dataset.lv = 'na';
                                bb0.textContent = 'AI ?';
                                bb0.title = '全文没取到（网络或接口失败），刷新页面可重试';
                            }
                        }
                        return;
                    }
                    if (rec.off) OFFICIAL_CACHE[job.id] = true;
                    saveTopicRec(job.id, rec);
                    if (!job.art || !job.art.isConnected) return;
                    var link = job.art.querySelector('a[href*="/forum/post/"]');
                    var href = link ? String(link.getAttribute('href') || '') : '';
                    if (href && href.indexOf(job.id) < 0) { job.art = null; return; }
                    job.art.dataset.pkaiFull = '1';
                    if (rec.off) attachOfficialTag(job.art);
                    job.art.dataset.pkaiScore = rec.score == null ? '' : String(rec.score);
                    var badge = job.art.querySelector('.pkai-badge');
                    if (badge && rec.score != null) {
                        badge.dataset.lv = rec.level;
                        badge.textContent = 'AI ' + rec.score + '%';
                        badge.title = 'AI 文风概率 ' + rec.score + '%（' + rec.label + '）\n按全文 ' + rec.len + ' 字计算\n' +
                            rec.reasons.join('\n') + '\n点击查看更多';
                    } else if (badge && rec.score == null) {
                        badge.dataset.lv = 'na';
                        badge.textContent = 'AI ?';
                    }
                    if (applyHide(job.art, rec.score, rec.off)) {
                        updateHideBar();
                    }
                })
                .catch(function () { /* canonicalTopic 内部已兜底 */ })
                .then(done);
        } catch (e) { done(); }
    }

    function scanFeed() {
        if (!CFG.badge && !CFG.hide && !CFG.hideOfficial) return;
        var arts = document.querySelectorAll('article');
        for (var i = 0; i < arts.length; i++) {
            var art = arts[i];
            var link = art.querySelector('a[href*="/forum/post/"]');
            if (!link) continue;
            var id = topicIdOf(link);
            var author = cardAuthor(art);

            if (id && BLOCKED_POSTS.indexOf(id) >= 0) { art.classList.add('pkai-blocked'); continue; }
            if (author && BLOCKED_AUTHORS.indexOf(author.toLowerCase()) >= 0) { art.classList.add('pkai-blocked'); continue; }
            if (CFG.hideOfficial && id && OFFICIAL_CACHE[id] && applyHide(art, null, true)) { updateHideBar(); continue; }

            if (art.dataset.pkai === '1') {
                // 已经画过：如果库里的全文分变了（详情页/另一个标签页刚算完），就地同步成同一个数字
                var dbs = id ? TOPIC_DB[id] : null;
                if (isLiveDb(dbs)) {
                    var hid1 = applyHide(art, dbs.s, dbs.off);
                    if (art.dataset.pkaiScore !== String(dbs.s)) {
                        art.dataset.pkaiScore = String(dbs.s);
                        var bb1 = art.querySelector('.pkai-badge');
                        if (bb1) {
                            var rr = dbRes(dbs);
                            bb1.dataset.lv = rr.level;
                            bb1.textContent = 'AI ' + rr.score + '%';
                            bb1.title = 'AI 文风概率 ' + rr.score + '%（' + rr.label + '）\n按全文 ' + (dbs.n || '?') + ' 字计算\n' + rr.reasons.join('\n') + '\n点击查看更多';
                        }
                        if (dbs.off) attachOfficialTag(art);
                    }
                    if (hid1) { updateHideBar(); continue; }
                } else if (art.dataset.pkaiAuto === '1') {
                    applyHide(art, null, false);
                }
                continue;
            }

            var h2 = art.querySelector('h2');
            var p = art.querySelector('p.line-clamp-2') || art.querySelector('p');
            var titleText = h2 ? String(h2.innerText || '').trim() : '';
            var text = p ? String(p.innerText || '').trim() : '';
            if (text.length < 12 && titleText.length < 8) continue;

            var db = id ? TOPIC_DB[id] : null;
            if (isLiveDb(db)) {
                // 已经有全文分：两边共用同一个数字，不再用摘要估算
                art.dataset.pkai = '1';
                art.dataset.pkaiScore = String(db.s);
                if (applyHide(art, db.s, db.off)) {
                    hiddenCount++;
                    updateHideBar();
                    continue;
                }
                if (CFG.badge) attachBadge(art, dbRes(db), { topicId: id, author: author });
                if (db.off) attachOfficialTag(art);
                continue;
            }

            art.dataset.pkai = '1';
            art.dataset.pkaiScore = '';
            // 全文还没到：先挂「核对中」，避免摘要分虚高和详情页打架
            if (CFG.badge) attachBadge(art, { score: null, level: 'na', label: '', reasons: [], pending: true }, { topicId: id, author: author });
            if (id) enqueueEnrich(art, id);
        }
    }

    // 站方自带的「疑似 AI 生成」标注（帖子详情的 aiNotice 字段），只在官方标记为 AI 时才显示
    function attachOfficialTag(art) {
        if (!art || art.querySelector('.pkai-offai')) return;
        var h2 = art.querySelector('h2');
        if (!h2) return;
        var t = document.createElement('span');
        t.className = 'pkai-offai';
        t.textContent = '官方AI';
        t.title = '站方已标注：该内容疑似 AI 生成';
        var badge = art.querySelector('.pkai-badge');
        if (badge && badge.parentNode) badge.parentNode.insertBefore(t, badge.nextSibling);
        else h2.parentNode.insertBefore(t, h2.nextSibling);
    }

    function attachBadge(art, res, ctx) {
        if (art.querySelector('.pkai-badge')) return;
        var h2 = art.querySelector('h2');
        if (!h2) return;
        // 标题行：从 h2 往上找 justify-between 容器，让它贴右对齐
        var row = h2.parentElement;
        for (var i = 0; i < 4 && row && row !== art; i++) {
            var cls = String(row.getAttribute('class') || '');
            if (cls.indexOf('justify-between') >= 0 || cls.indexOf('items-start') >= 0) break;
            row = row.parentElement;
        }
        var badge = document.createElement('span');
        badge.className = 'pkai-badge';
        badge.dataset.lv = res.score == null ? 'na' : res.level;
        badge.textContent = res.pending ? 'AI …' : (res.score == null ? 'AI ?' : ('AI ' + res.score + '%'));
        badge.title = res.pending
            ? '正在按全文核对 AI 概率…'
            : (res.score == null
                ? '文字太少，无法估计'
                : ('AI 文风概率 ' + res.score + '%（' + res.label + '）\n' +
                    (res.titleScore != null ? '其中标题像 AI 的程度 ' + res.titleScore + '%\n' : '') +
                    res.reasons.join('\n') + '\n点击查看更多'));
        badge.addEventListener('click', function (ev) {
            ev.preventDefault(); ev.stopPropagation();
            openMenu(badge, res, ctx);
        });
        badge.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
        if (row && row !== art && row.parentElement) {
            row.parentElement.insertBefore(badge, row.nextSibling);
        } else if (h2.parentElement) {
            h2.parentElement.appendChild(badge);
        }
    }

    /* ============================ 隐藏提示条 ============================ */

    /* 统一判定一条卡片该不该收起：官方标注 or 本地分数超阈值；不该收的要把旧的收起状态撤掉 */
    function applyHide(art, score, official) {
        if (!art) return false;
        var want = (CFG.hide && score != null && score >= CFG.threshold) || (CFG.hideOfficial && !!official);
        if (want) {
            if (!art.classList.contains('pkai-hidden')) {
                art.classList.add('pkai-hidden');
                art.dataset.pkaiAuto = '1';
            }
            return true;
        }
        if (art.dataset.pkaiAuto === '1') {
            art.classList.remove('pkai-hidden');
            delete art.dataset.pkaiAuto;
        }
        return false;
    }

    function updateHideBar() {
        var bar = document.getElementById('pkai-hidebar');
        var n = document.querySelectorAll('article[data-pkai-auto="1"]').length;
        if (!n) { if (bar) bar.remove(); return; }
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'pkai-hidebar';
            bar.title = '按当前筛选设置收起了这些帖子，点击全部展开';
            bar.addEventListener('click', function (ev) {
                ev.stopPropagation();
                document.querySelectorAll('article[data-pkai-auto="1"]').forEach(function (a) {
                    a.classList.remove('pkai-hidden');
                    delete a.dataset.pkaiAuto;
                });
                var b2 = document.getElementById('pkai-hidebar');
                if (b2) b2.remove();
                if (filterPanel) buildFilterPanel(filterPanel);
            });
            document.documentElement.appendChild(bar);
        }
        bar.textContent = '🤖 已隐藏 ' + n + ' 条 AI 帖 · 点击显示';
    }

    /* ============================ 详情页 ============================ */

    function detailId() {
        var mm = String(location.pathname).match(/^\/forum\/post\/([0-9a-zA-Z-]+)/);
        return mm ? mm[1] : '';
    }

    // 作者名：优先取有文字的 profile 链接，否则从 aria-label「查看 X 的个人主页」解析
    function detailAuthor() {
        var as = document.querySelectorAll('a[href*="/profile/"]');
        var i, a, t;
        for (i = 0; i < as.length; i++) {
            a = as[i];
            t = String(a.innerText || '').trim();
            if (!t) {
                var lb = String(a.getAttribute('aria-label') || a.getAttribute('title') || '');
                var m = lb.match(/查看\s*(.+?)\s*的(个人)?主页/);
                if (m) t = m[1].trim();
            }
            if (t && t.indexOf('查看') !== 0) return t;
        }
        return '';
    }

    var detailKey = '';
    // 正文容器：优先 .markdown-body；站点改版后正文也可能是标题所在 article 里的第二个 section
    function findPostBody() {
        var mb = document.querySelector('.markdown-body');
        if (mb && String(mb.innerText || '').trim().length > 24) return mb;
        var h1 = document.querySelector('h1');
        var arts = Array.prototype.slice.call(document.querySelectorAll('article'));
        var host = null;
        if (h1) {
            for (var i = 0; i < arts.length; i++) {
                if (arts[i].contains(h1)) { host = arts[i]; break; }
            }
        }
        if (!host) host = arts[0];
        if (!host) return mb || null;
        var secs = Array.prototype.slice.call(host.querySelectorAll('section'));
        var best = null, bestLen = 0;
        secs.forEach(function (s) {
            var t = String(s.innerText || '');
            if (/全部评论|加载更多回复|请先登录后再回复/.test(t)) return;
            if (s.querySelector('h1')) return;
            if (t.trim().length > bestLen) { bestLen = t.trim().length; best = s; }
        });
        if (best && bestLen > 24) return best;
        // 兜底：article 自身文本去掉评论
        return mb || null;
    }

    // 详情页的官方标注：取话题详情里的 aiNotice
    function flushOfficialTag(bar, h1) {
        var id = detailId();
        if (!id) return;
        var seen = function (j) {
            if (!j || j.aiNotice !== true) return;
            if (!bar.isConnected || detailKey !== id) return;
            if (bar.querySelector('.pkai-offai')) return;
            var t = document.createElement('span');
            t.className = 'pkai-offai pkai-inline';
            t.textContent = '官方已标注 AI';
            t.title = '站方已标注：该内容疑似 AI 生成';
            bar.appendChild(t);
        };
        if (OFFICIAL_CACHE[id] !== undefined) { if (OFFICIAL_CACHE[id]) seen({ aiNotice: true }); return; }
        fetch('/api/v1/topics/' + encodeURIComponent(id), { credentials: 'same-origin', signal: AbortSignal.timeout(8000) })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (j) {
                OFFICIAL_CACHE[id] = !!(j && j.aiNotice);
                if (OFFICIAL_CACHE[id]) seen(j);
            })
            .catch(function () { /* ignore */ });
    }

function scanDetail() {
        if (!CFG.badge) return;
        var id = detailId();
        if (!id) return;
        var h1 = document.querySelector('h1');
        if (!h1) return;
        var body = findPostBody();
        var domText = body ? String(body.innerText || '') : '';
        var cached = TOPIC_DB[id];
        if (domText.trim().length < 24 && !isLiveDb(cached)) return;
        if (detailKey === id) return;
        detailKey = id;

        var old = document.getElementById('pkai-detail-bar');
        if (old) old.remove();
        var oldChips = document.getElementById('pkai-detail-extra');
        if (oldChips) oldChips.remove();

        var wrap = document.createElement('div');
        wrap.id = 'pkai-detail-extra';

        var bar = document.createElement('div');
        bar.id = 'pkai-detail-bar';
        bar.className = 'pkai-bar';
        bar.dataset.lv = 'na';
        bar.innerHTML = '<span>🤖</span><span class="pkai-main">AI 写作概率 核对中…' +
            '<span class="pkai-sep"> · </span><span class="pkai-t">正按接口全文计算，与首页同一口径</span></span>';
        var main = bar.querySelector('.pkai-main');

        var moreBtn = document.createElement('button');
        moreBtn.className = 'pkai-btn';
        moreBtn.textContent = '依据';
        bar.appendChild(moreBtn);

        var blockBtn = document.createElement('button');
        blockBtn.className = 'pkai-btn';
        blockBtn.textContent = '屏蔽本帖';
        blockBtn.addEventListener('click', function () { blockPost(id); blockBtn.textContent = '已加入屏蔽'; blockBtn.disabled = true; });
        bar.appendChild(blockBtn);

        var au = detailAuthor();
        if (au) {
            var authorBtn = document.createElement('button');
            authorBtn.className = 'pkai-btn';
            authorBtn.textContent = '屏蔽 @' + au;
            authorBtn.addEventListener('click', function () { blockAuthor(au); authorBtn.textContent = '已屏蔽'; authorBtn.disabled = true; });
            bar.appendChild(authorBtn);
        }

        if (window.__pkAiOfficial !== false) {
            flushOfficialTag(bar, h1);
        }

        var note = document.createElement('div');
        note.className = 'pkai-note';
        bar.appendChild(note);

        var chips = document.createElement('div');
        chips.className = 'pkai-reasons';
        chips.style.display = 'none';
        moreBtn.addEventListener('click', function () {
            chips.style.display = chips.style.display === 'none' ? 'flex' : 'none';
        });

        wrap.appendChild(bar);
        wrap.appendChild(chips);

        var currentRes = null;

        // 三处（首页卡片 / 详情页 / 浮窗）共用同一份「接口全文」分数
        function paint(res, mode) {
            currentRes = res;
            bar.dataset.lv = res.score == null ? 'na' : res.level;
            if (res.score == null) {
                main.innerHTML = 'AI 文风概率：样本太短，无法估计';
            } else {
                main.innerHTML = 'AI 写作概率 <b>' + res.score + '%</b><span class="pkai-sep"> · </span>' + res.label +
                    (res.titleScore != null ? '<span class="pkai-sep"> · </span><span class="pkai-t">标题像 AI 的程度 ' + res.titleScore + '%</span>' : '');
            }
            chips.innerHTML = '';
            (res.reasons || []).forEach(function (s) {
                var c = document.createElement('span');
                c.className = 'pkai-chip';
                c.textContent = s;
                chips.appendChild(c);
            });
            note.textContent = '算法 ' + ALGO_VER + ' · ' +
                (mode === 'db'
                    ? '全文分，与首页卡片同一份'
                    : mode === 'dom'
                        ? '接口没取到，按当前页面文字估算，可能与首页不同'
                        : '按接口全文 ' + (res.len || '?') + ' 字计算') +
                '；本地统计估计，误判很正常；' + (res.conf != null && res.conf < 0.45 ? '本文字数偏少，置信度低。' : '字数足够，结果相对稳定。');
        }

        // 配图 AI 概率（纯本地像素统计，见 ai-image.js）
        if (CFG.image && window.__pkAiImage && body) {
            var imgs = body.querySelectorAll('img');
            if (imgs.length) {
                var box = document.createElement('div');
                box.className = 'pkai-imgbox';
                box.innerHTML = '<div class="pkai-imghead">🖼 配图 ' + imgs.length + ' 张 · <span class="pkai-imgstat">正在分析…</span></div>' +
                    '<div class="pkai-grid"></div>';
                wrap.appendChild(box);
                var head = box.querySelector('.pkai-imghead');
                var stat = box.querySelector('.pkai-imgstat');
                var grid = box.querySelector('.pkai-grid');
                head.addEventListener('click', function () { grid.classList.toggle('pkai-open'); });
                window.__pkAiImage.scan(imgs).then(function (arr) {
                    if (!box.isConnected) return;
                    var scored = arr.filter(function (r) { return r.score != null && r.kind !== 'shot'; });
                    var aiN = scored.filter(function (r) { return r.kind === 'ai'; }).length;
                    var maxS = scored.reduce(function (m, r) { return Math.max(m, r.score); }, 0);
                    var shotN = arr.filter(function (r) { return r.kind === 'shot'; }).length;
                    var txt;
                    if (!scored.length) {
                        txt = shotN ? '都是截图，无法从像素判断是否 AI' : '未能读取图片';
                    } else if (aiN) {
                        txt = '<b>' + aiN + ' 张疑似 AI 生成</b>（最高 ' + maxS + '%）' + (shotN ? ' · ' + shotN + ' 张截图跳过' : '');
                    } else if (maxS >= 40) {
                        txt = '最高 ' + maxS + '%，有些可疑' + (shotN ? ' · ' + shotN + ' 张截图跳过' : '');
                    } else {
                        txt = '未见 AI 出图特征' + (shotN ? ' · ' + shotN + ' 张截图跳过' : '');
                    }
                    stat.innerHTML = txt;
                    arr.slice(0, 8).forEach(function (r) {
                        var cell = document.createElement('div');
                        cell.className = 'pkai-thumb';
                        var im = document.createElement('img');
                        im.src = r.el ? (r.el.currentSrc || r.el.src) : '';
                        im.loading = 'lazy';
                        im.alt = '';
                        cell.appendChild(im);
                        var tag = document.createElement('span');
                        tag.className = 'sc';
                        tag.dataset.k = r.kind;
                        tag.textContent = r.score == null ? (r.kind === 'shot' ? '截图' : '—') : r.score + '%';
                        tag.title = (r.w ? r.w + '×' + r.h + ' ' : '') + r.label + (r.reasons.length ? '\n' + r.reasons.join('\n') : '');
                        cell.appendChild(tag);
                        grid.appendChild(cell);
                    });
                    if (aiN >= 2 && currentRes && currentRes.score != null && currentRes.score < 40) {
                        stat.innerHTML += '<br><span class="pkai-t">文字像人写，但配图有 AI 迹象，注意核对</span>';
                    }
                }).catch(function () { stat.textContent = '分析失败'; });
            }
        }

        var par = h1.parentElement || h1;
        par.insertBefore(wrap, h1.nextSibling);

        // 先用库里已有的全文分渲染（立刻和首页一致），再向接口要同一份全文校准
        if (isLiveDb(cached)) paint(dbRes(cached), 'db');

        canonicalTopic(id, String(h1.innerText || '').trim()).then(function (rec) {
            if (!bar.isConnected || detailKey !== id) return;
            if (!rec) {
                if (isLiveDb(cached)) return;  // 已有全文分时不要退化成页面文字，避免又出现两个数字
                var domRes = analyzeCached(domText, h1 ? String(h1.innerText || '').trim() : '', hintsOf(body));
                if (!bar.isConnected || detailKey !== id) return;
                paint(domRes, 'dom');
                return;
            }
            if (rec.off) OFFICIAL_CACHE[id] = true;
            saveTopicRec(id, rec);
            if (!bar.isConnected || detailKey !== id) return;
            paint(rec, 'full');
            if (rec.off) flushOfficialTag(bar, h1);
        });
    }

    /* ============================ 浮窗（shadow DOM） ============================ */

    function scanPopup() {
        if (!CFG.badge) return;
        var host = document.getElementById('pickcat-post-popup-host');
        if (!host || !host.shadowRoot) return;
        var post = host.shadowRoot.querySelector('.post');
        var sub = host.shadowRoot.querySelector('.sub');
        var titleEl = host.shadowRoot.querySelector('.title');
        if (!post || !sub) return;
        var text = String(post.innerText || '').trim();
        if (text.length < 24) return;
        var key = (titleEl ? titleEl.textContent : '') + '|' + text.length;
        if (sub.dataset.pkaiKey === key) return;

        var oldBar = host.shadowRoot.querySelector('.pkai-bar');
        if (oldBar) oldBar.remove();

        var res = analyzeCached(text, titleEl ? String(titleEl.textContent || '') : '', { bold: host.shadowRoot.querySelectorAll('strong,b').length });
        sub.dataset.pkaiKey = key;

        var popId = '';
        try { popId = (typeof postPopupCurrentId === 'string') ? postPopupCurrentId : ''; } catch (e) { popId = ''; }
        var popDb = popId ? TOPIC_DB[popId] : null;

        var bar = document.createElement('div');
        bar.className = 'pkai-bar';
        bar.dataset.lv = res.score == null ? 'na' : res.level;
        bar.style.margin = '6px 0 0';
        bar.innerHTML = '<span>🤖</span><span class="pkai-pmain">AI 写作概率 <b>' + (res.score == null ? '—' : res.score + '%') +
            '</b><span class="pkai-sep"> · </span>' + res.label + '</span>';
        var chip = document.createElement('span');
        chip.className = 'pkai-chip';
        chip.textContent = res.reasons[0] || '';
        if (res.reasons[0]) bar.appendChild(chip);
        sub.parentElement.insertBefore(bar, sub.nextSibling);
        ensureStyleInShadow(host.shadowRoot);

        // 浮窗预览默认按截断文字估算，数字会和首页不同；能拿到帖子 id 就换成同一份全文分
        if (popId && bar.isConnected) {
            var pmain = bar.querySelector('.pkai-pmain');
            if (isLiveDb(popDb)) {
                bar.dataset.lv = popDb.lv || 'mixed';
                pmain.innerHTML = 'AI 写作概率 <b>' + popDb.s + '%</b><span class="pkai-sep"> · </span>' + (popDb.lb || '');
            }
            canonicalTopic(popId, titleEl ? String(titleEl.textContent || '') : '').then(function (rec) {
                if (!rec || !bar.isConnected) return;
                saveTopicRec(popId, rec);
                bar.dataset.lv = rec.score == null ? 'na' : rec.level;
                pmain.innerHTML = 'AI 写作概率 <b>' + (rec.score == null ? '—' : rec.score + '%') + '</b>' +
                    '<span class="pkai-sep"> · </span>' + rec.label +
                    '<span class="pkai-sep"> · </span><span class="pkai-t">全文</span>';
                chip.textContent = rec.reasons[0] || '';
            });
        }
    }

    function ensureStyleInShadow(root) {
        if (root.getElementById && root.getElementById('pkai-style-shadow')) return;
        var probe = root.querySelector('#pkai-style-shadow');
        if (probe) return;
        var s = document.createElement('style');
        s.id = 'pkai-style-shadow';
        var css = document.getElementById('pkai-style');
        s.textContent = (css ? css.textContent : '') +
            '.pkai-bar{margin:6px 0 0}.pkai-chip{font:500 11px/1.7 inherit;opacity:.8}';
        root.appendChild(s);
    }

    /* ============================ 调度 ============================ */

    function refreshAll() {
        hiddenCount = 0;
        document.querySelectorAll('article[data-pkai="1"]').forEach(function (a) {
            a.removeAttribute('data-pkai');
            var b = a.querySelector('.pkai-badge');
            if (b) b.remove();
        });
        updateHideBar();
        scanHome();
        scanFeed();
        scanDetail();
        scanPopup();
    }

    var timer = 0;
    function schedule() {
        if (timer) return;
        timer = setTimeout(function () { timer = 0; safeTick(); }, 350);
    }

    var lastHref = location.href;
    function safeTick() {
        try {
            ensureStyle();
            ensureFilterButton();
            if (location.href !== lastHref) {
                lastHref = location.href;
                detailKey = '';
                var ob = document.getElementById('pkai-detail-extra');
                if (ob) ob.remove();
            }
            scanHome();
            scanFeed();
            scanDetail();
            scanPopup();
        } catch (e) { /* 静默，不影响站点 */ }
    }

    function boot() {
        ensureStyle();
        safeTick();
        try {
            new MutationObserver(schedule).observe(document.body || document.documentElement, {
                childList: true, subtree: true
            });
        } catch (e) { /* ignore */ }
        setInterval(safeTick, 1400);
        setInterval(function () {
            if (document.documentElement.getAttribute('data-pkai-algo') !== ALGO_VER) {
                purgeStaleAlgo();
                refreshAll();
            }
        }, 3000);
    }

    try {
        chrome.storage.local.get(['pickcatAiBadge', 'pickcatAiHide', 'pickcatAiHideOfficial', 'pickcatAiThreshold', 'pickcatAiBlockedPosts', 'pickcatAiBlockedAuthors', 'pkaiAlgoVer', 'pickcatAiImage', 'pickcatPacksInstalled', 'pkaiTopicDb'], function (r) {
            CFG.badge = r.pickcatAiBadge !== false;
            CFG.hide = r.pickcatAiHide === true;
            CFG.hideOfficial = r.pickcatAiHideOfficial === true;
            CFG.threshold = Number(r.pickcatAiThreshold) || 85;
            TOPIC_DB = (r.pkaiTopicDb && typeof r.pkaiTopicDb === 'object') ? r.pkaiTopicDb : {};
            var pk = r.pickcatPacksInstalled || {};
    if (!r.pkaiImageMigrated) {
        var patch = { pkaiImageMigrated: true };
        if (r.pickcatAiImage === false) patch.pickcatAiImage = true;
        try { chrome.storage.local.set(patch); } catch (e) { /* ignore */ }
        r.pickcatAiImage = true;
    }
            PACK_IMAGE = !!(pk['ai-image'] || pk['ai-image'] === 0);
            if (pk['ai-image'] && pk['ai-image'].version) PACK_IMAGE_VER = String(pk['ai-image'].version);
            CFG.image = r.pickcatAiImage !== false;
            BLOCKED_POSTS = Array.isArray(r.pickcatAiBlockedPosts) ? r.pickcatAiBlockedPosts : [];
            BLOCKED_AUTHORS = (Array.isArray(r.pickcatAiBlockedAuthors) ? r.pickcatAiBlockedAuthors : []).map(function (s) { return String(s).toLowerCase(); });
            if (String(r.pkaiAlgoVer || '') !== ALGO_VER) purgeStaleAlgo(); else document.documentElement.setAttribute('data-pkai-algo', ALGO_VER);
            boot();
        });
        chrome.storage.onChanged.addListener(function (ch) {
            var touched = false;
            if (ch.pickcatAiBadge) { CFG.badge = ch.pickcatAiBadge.newValue !== false; touched = true; }
            if (ch.pickcatAiHide) { CFG.hide = ch.pickcatAiHide.newValue === true; touched = true; }
            if (ch.pickcatAiHideOfficial) { CFG.hideOfficial = ch.pickcatAiHideOfficial.newValue === true; touched = true; }
            if (ch.pickcatAiThreshold) { CFG.threshold = Number(ch.pickcatAiThreshold.newValue) || 85; touched = true; }
            if (ch.pickcatAiImage) { CFG.image = ch.pickcatAiImage.newValue !== false; detailKey = ''; refreshAll(); }
            if (ch.pickcatPacksInstalled) {
                var pk2 = ch.pickcatPacksInstalled.newValue || {};
                PACK_IMAGE = !!(pk2['ai-image']);
                if (pk2['ai-image'] && pk2['ai-image'].version) PACK_IMAGE_VER = String(pk2['ai-image'].version);
                detailKey = '';
                refreshAll();
            }
            if (ch.pickcatAiBlockedPosts) { BLOCKED_POSTS = ch.pickcatAiBlockedPosts.newValue || []; touched = true; }
            if (ch.pickcatAiBlockedAuthors) { BLOCKED_AUTHORS = (ch.pickcatAiBlockedAuthors.newValue || []).map(String); touched = true; }
            if (touched) { detailKey = ''; refreshAll(); updateFilterButton(); }
        });
    } catch (e) {
        boot();
    }
})();

