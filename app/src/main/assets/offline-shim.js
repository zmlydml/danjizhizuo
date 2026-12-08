/* =========================================================================
 * offline-shim.js —— 蛊仙传 · 纯离线单机公测驱动层（offline/selftest 分支）
 *
 * 长连接 / 热更 / 第三方登录 / 埋点 / 重连脚本已整体删除，不创建任何连接替身。
 * 本层只做纯本地的事：
 *   ① QM_OFFLINE.intent()：client.html 的 send() 指向它，意图只记日志、刷本地快照；
 *   ② QM_OFFLINE.start()：送本地快照进 window.QM_RENDER_FRAME()，沿用既有 UI；
 *   ③ 存档 / 导出导入 / 三条反馈 / 调参表 / 152 张立绘索引；
 *   ④ 公测向：本机 Bug 缓冲（window.onerror、资源失败、未处理 Promise）+
 *      「导出 Bug 报告」——**只有用户主动点击才生成文件，绝不自动发送**。
 *
 *   ⑤ offline-0.4 修复：移动意图真正改本地快照（出生点改到地形丰富的青茅山）、
 *      空对象 guRefine 不再误弹炼化浮层、反馈面板可收缩可拖动、Bug 报告带诊断字段。
 *   ⑥ offline-0.5 修复：登录/主界面明确视图切换、删重复登录横幅、人物面板按钮可见、
 *      工具条冷启动强制折叠、本地玩法内容（NPC/悬赏/战斗/开窍）全部走 intent()、
 *      移动不再渲染屏中日志（window.onerror / 资源失败 / animHistory 采集照旧）。
 *   ⑦ offline-0.6 修复（A 类）：原战斗容器与渲染函数全在，只是没有帧序列喂进去。
 *      删掉临时简版 modal，补 QM_OFFLINE.emitBattleFrame() 本地帧发生器，把回合结算
 *      拆成 6 类事件（回合开始/出手/伤害/对手血量/技能可用态/结算），以与联机版
 *      type:'snapshot' + player.fight 同形的对象逐帧喂回 renderFight / renderBattleStage /
 *      actPanelBuild / btFloat；220ms rAF 窗口内跑、空闲停帧；字段契约 / playerBase /
 *      playerNow / lastSettlement(battleRounds + frameSummary) 同源。不恢复任何网络帧。
 *
 *   ⚠ 本地快照是「自测桩」，不是线上裁决复刻：战斗结果 / 掉落 / 境界推进
 *     不按线上规则运算。数值结论须在正式工程复验，回流时只回结论不搬代码。
 * ========================================================================= */
(function () {
  'use strict';
  /* ============ v0.1.8 基准：本地内容层字段契约 ============
     规则层 engine.js 整份以 golden 为准；下面只定义【本地填充值】，
     字段名 / 数组形态 / 上限与 v0.1.8 服务端帧同形，绝不自行造一套。
     立绘资源 art/ 属 APK 内置，不进热更、不进差量包。 */
  var MAX_TASKS = 3;
  var LOCAL_GIFT_POOL = ['月光蛊', '溪流蛊', '熊力蛊', '灵涎蛊',
                         '石皮蛊', '草傀蛊', '火苗蛊', '水箭蛊'];
  function giftPoolLocal() { return LOCAL_GIFT_POOL.slice(); }
  /* 版本标识单一真源：优先读原生 BuildConfig（QMApp.getVersionName），
     不再把 offline-0.x 写死在应用信息页 / 字段契约 / Bug 报告里。
     联机 main 动一次、跑一次 align_golden.py --bump-version，前端自动跟着变。 */
  function appVersionLocal() {
    try {
      if (window.QMApp && typeof window.QMApp.getVersionName === 'function') {
        var v = window.QMApp.getVersionName();
        if (v) return String(v);
      }
    } catch (e) { }
    return 'offline-0.17';
  }
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  var NAT = null;
  try { NAT = (window.QMApp && typeof window.QMApp === 'object') ? window.QMApp : null; } catch (e) { }
  function call(name, def) {
    try { return NAT && typeof NAT[name] === 'function' ? NAT[name]() : def; } catch (e) { return def; }
  }
  function call1(name, a) {
    try { return NAT && typeof NAT[name] === 'function' ? NAT[name](a) : null; } catch (e) { return null; }
  }
  function call2(name, a, b) {
    try { return NAT && typeof NAT[name] === 'function' ? NAT[name](a, b) : null; } catch (e) { return null; }
  }
  function callVoid(name) {
    try { if (NAT && typeof NAT[name] === 'function') NAT[name](); } catch (e) { }
  }

  var isAsset = /^file:/.test(window.location.protocol)
             && /\/android_asset\//.test(window.location.pathname || '');
  var OFFLINE = (call('isOffline', false) === true) || isAsset;
  if (!OFFLINE) return;          // 非本包环境（例如直接浏览器打开）整段不生效
  window.QM_OFFLINE_READY = true;

  /* ---------- 诊断可观测性（纯本地计算，不采集、不上报） ----------
     client.html 的 QM_RENDER_FRAME 每收一帧调一次 QM_DIAG.frame()；
     Bug 报告导出时 QM_DIAG.snapshot() 把帧数 / readyState / 容器尺寸 /
     canvas 尺寸 / 资源失败清单写进 meta，避免下一份报告仍是盲的。 */
  var D = window.QM_DIAG = {
    renderFrameCount: 0,
    lastFrameTs: 0,
    lastFrameType: '',
    /* offline-0.17：脱敏帧样本通道（用户第 4 轮「顺带」）。
       此前 frame() 只在注释里出现、emitFrame 从未调用，所以报告恒
       renderFrameCount 0 / lastFrameTs 0。现在每帧记一条仅含
       type / ts / phase / tile 的样本，不含账号、IP、昵称、存档正文。 */
    frameSamples: [],
    frame: function (m) {
      D.renderFrameCount++;
      D.lastFrameTs = Date.now();
      D.lastFrameType = (m && m.type) || '';
      try {
        var st = S.state, pl = st && st.player, ti = st && st.tile;
        /* offline-0.17 R3：按业务 phase 分桶各留 N 帧。
           旧实现是单一队列「留最后 12 帧」，真机 12 帧全是 world/8ms 移动动画，
           craft / refine / battle / kai 的业务帧全被挤掉 → frameSummaryCount 0。
           phase 取业务态（craft/refine/battle/kai/world），authorityPhase 留权威值。 */
        var _ph = (pl && pl.phase) || 'world', _biz = 'world';
        if (_ph === 'kaiqiao') _biz = 'kai';
        else if (Array.isArray(pl && pl.craftJobs) && pl.craftJobs.length) _biz = 'craft';
        else if (pl && pl.guRefine) _biz = 'refine';
        else if (pl && pl.fight && pl.fight.running) _biz = 'battle';
        D.frameSamples.push({
          seq: D.renderFrameCount, type: D.lastFrameType, ts: D.lastFrameTs,
          phase: _biz, authorityPhase: _ph, tile: (ti && ti.name) || '',
          r: ti ? ti.r : null, c: ti ? ti.c : null
        });
        var _bk = {}, _N = 6;
        D.frameSamples.forEach(function (x) {
          var k = x.phase || 'world'; (_bk[k] = _bk[k] || []).push(x);
        });
        var _mg = [];
        for (var _b in _bk) {
          var _a = _bk[_b]; if (_a.length > _N) _a = _a.slice(-_N);
          _mg = _mg.concat(_a);
        }
        _mg.sort(function (a, b) { return a.seq - b.seq; });
        D.frameSamples = _mg;
      } catch (e) { }
    },
    containers: function () {
      var ids = ['login','world','kai','mapGrid','panel','tilebar','miniWrap',
                 'qmOfflineBar','refineBar','cxDetail','modal','log','mapTitle',
                 'tbName','tbDesc','status','bigMap','btnBag','btnCodex','btnStone',
                 'btnKaiLocal','btnLoginReport','fightCard','btStage','btTrack',
                 'btEnemyRow','btAllyRow','btLog','actPanel','fightStat','btnFight',
                 'btnFightLeave','btnBattleReport'];
      return ids.map(function (id) {
        var e = null; try { e = document.getElementById(id); } catch (x) { }
        if (!e) return { id: id, exists: false, display: 'missing', w: 0, h: 0 };
        var cs = {}; try { cs = window.getComputedStyle ? window.getComputedStyle(e) : {}; } catch (x) { }
        var rc = {}; try { rc = e.getBoundingClientRect ? e.getBoundingClientRect() : {}; } catch (x) { }
        return {
          id: id, exists: true,
          display: cs.display || e.style.display || '',
          w: Math.round(rc.width || e.clientWidth || 0),
          h: Math.round(rc.height || e.clientHeight || 0),
          x: Math.round(rc.left || 0), y: Math.round(rc.top || 0),
          children: e.children ? e.children.length : 0,
          hidden: !!e.hidden
        };
      });
    },
    canvases: function () {
      return ['miniMap', 'bmCanvas'].map(function (id) {
        var e = null; try { e = document.getElementById(id); } catch (x) { }
        if (!e) return { id: id, exists: false };
        var cs = {}; try { cs = window.getComputedStyle ? window.getComputedStyle(e) : {}; } catch (x) { }
        var rc = {}; try { rc = e.getBoundingClientRect ? e.getBoundingClientRect() : {}; } catch (x) { }
        var big = (id === 'bmCanvas' && window.QM_BIG_CANVAS) ? window.QM_BIG_CANVAS : null;
        return { id: id, exists: true, width: e.width || 0, height: e.height || 0,
                 clientWidth: e.clientWidth || 0, clientHeight: e.clientHeight || 0,
                 rectW: Math.round(rc.width || 0), rectH: Math.round(rc.height || 0),
                 cssWidth: e.style.width || '', cssHeight: e.style.height || '',
                 /* offline-0.5：隐藏态 clientWidth/Height 为 0 属正常；
                    这里附「上次显示时按容器重算」的尺寸，报告可直接核验。 */
                 lastResize: big ? { W: big.W, H: big.H, clientWidth: big.clientWidth,
                                     clientHeight: big.clientHeight, ts: big.ts } : null,
                 display: cs.display || '' };
      });
    },
    resourceFailures: function () {
      var out = [], seen = {}, add = function (tag, src, t) {
        var k = tag + '|' + src; if (seen[k]) return; seen[k] = 1;
        out.push({ tag: tag, src: src, t: t || 0 });
      };
      var e = window.__QM_EARLY;
      if (e && e.resFailures) e.resFailures.forEach(function (x) { add(x.tag, x.src, x.t); });
      (window.QM_OFFLINE_BUGS || []).forEach(function (b) {
        if (b && b.kind === 'resource') add(b.tag || '', b.src || '', b.earlyTs || b.t);
      });
      return out;
    },
    anim: function () {
      /* 运行时才访问 A（QM_ANIM 在本对象之后定义），避免初始化顺序问题 */
      var a = window.QM_ANIM;
      if (!a) return null;
      return {
        running: a.running, privacyOk: a.privacyOk, hidden: a.hidden,
        animFrames: a.animFrames, posFrom: a.from, posTo: a.to, posNow: a.posNow,
        pathLen: a.path.length, durationMs: a.duration,
        frameIntervalMs: a.last ? a.last.frameIntervalMs : 0,
        last: a.last, history: a.history.slice(), fx: {
          flashMs: a.fx.flashMs, shakeMs: a.fx.shakeMs, windupMs: a.fx.windupMs
        }
      };
    },
    snapshot: function () {
      var e = window.__QM_EARLY;
      return {
        renderFrameCount: D.renderFrameCount,
        lastFrameTs: D.lastFrameTs,
        lastFrameType: D.lastFrameType,
        readyState: document.readyState,
        /* offline-0.5：一眼区分「登录态」与「主界面态」两份报告 */
        viewState: document.body ? document.body.className : '',
        phase: (window.me && window.me.phase) || 'login',
        kaiActive: !!window.QM_LOCAL_KAI_ACTIVE,
        /* offline-0.6：战斗态报告能直接证明原面板被复用 */
        battle: (function () {
          var ba = window.QM_BATTLE_ANIM || {}, fc = null;
          try { fc = document.getElementById('fightCard'); } catch (x) { }
          return { running: !!ba.running, stoppedIdle: ba.stoppedIdle !== false,
                   animFrames: ba.animFrames || 0, frameIntervalMs: ba.frameIntervalMs || 0,
                   durationMs: ba.durationMs || 0, history: (ba.history || []).slice(),
                   fightCardOn: !!(fc && fc.classList.contains('on')),
                   qmBattle: !!(document.body && document.body.classList.contains('qm-battle')),
                   playerFight: !!(window.me && window.me.fight) };
        })(),
        earlyStartedAt: e ? e.startedAt : 0,
        earlyErrors: e ? (e.errors || []).slice() : [],
        earlyRejections: e ? (e.rejections || []).slice() : [],
        earlyReadyStates: e ? (e.readyStates || []).slice() : [],
        containers: D.containers(),
        canvases: D.canvases(),
        resourceFailures: D.resourceFailures(),
        anim: D.anim(),
        toolbar: window.QM_BAR_STATE ? window.QM_BAR_STATE() : null
      };
    }
  };

  /* ---------- 兼容 stub：删掉版本契约 / 原生信息脚本后，别让残留调用抛错 ---------- */
  window.QM_BUILD_SEEN = true;
  window.qmBuildCheck = function () { };
  window.qmBuildWarn = function () { };
  window.QM_VSYNC_INFO = window.QM_VSYNC_INFO || { fps: 0, slow: 0, ts: 0, updates: 0 };
  window.QM_VSYNC = function (d) {
    try {
      window.QM_VSYNC_INFO.fps = Number(d.fps) || 0;
      window.QM_VSYNC_INFO.slow = Number(d.slow) || 0;
      window.QM_VSYNC_INFO.ts = Number(d.ts) || 0;
      window.QM_VSYNC_INFO.updates++;
      /* native 每秒汇总一次仅作观测；动画主驱动是 requestAnimationFrame，
         它本身由系统 Choreographer / VSYNC 对齐，不重复驱动、不常驻耗电。 */
      window.QM_VSYNC_INFO.lastNativeTs = Number(d.ts) || 0;
    } catch (e) { }
  };

  /* ---------- 自测调参表：所有「想改的数值」先在这里试，结论再回流 ---------- */
  var T = window.QM_OFFLINE_TUNING = {
    hitFlashMs:      120,   // 命中闪（沿用联机基准）
    cameraShakeMs:   180,   // 镜头轻震（沿用联机基准）
    moveAnimMs:      220,   // 旧整段时长字段：保留兼容，0.7 起移动改按格计算
    moveStepMs:      150,   // 0.15 秒 / 格；总时长 = 格数 × 150ms，逐格插值
    battleRoundMs:   1400,  // 每回合窗口：7 个事件帧摊开到可看清，不再一回合闪完
    floatTextMs:     1100,  // 伤害飘字可读停留（与 CSS 动画时长同源）
    attackWindupMs:  260,   // 出手前摇（联机基准值；0.7 起真正喂进战斗层）
    comboWindowMs:   420,   // 连击判定窗口
    dropCurve:       [1.00, 0.72, 0.50, 0.34],  // 掉落曲线（结论项）
    artBase:         'art/',
    logLimit:        200
  };
  window.QM_OFFLINE_TUNE = function (k, v) {
    if (!(k in T)) return false;
    T[k] = v;
    try { saveState(); } catch (e) { }
    return true;
  };

  /* ---------- 存档：优先原生 SharedPreferences，无桥时退 localStorage ---------- */
  var store = {
    get: function (k) {
      if (NAT && NAT.loadLocal) {
        try { var s = NAT.loadLocal(k); if (s) return String(s); } catch (e) { }
      }
      try { return localStorage.getItem('qm_offline_' + k) || ''; } catch (e) { return ''; }
    },
    set: function (k, v) {
      if (NAT && NAT.saveLocal) { try { NAT.saveLocal(k, v); } catch (e) { } }
      try { localStorage.setItem('qm_offline_' + k, v); } catch (e) { }
    },
    feedback: function (one) {
      if (NAT && NAT.appendFeedback) { call1('appendFeedback', JSON.stringify(one)); return; }
      var arr = [];
      try { arr = JSON.parse(store.get('feedback') || '[]') || []; } catch (e) { arr = []; }
      arr.push(one);
      if (arr.length > 200) arr = arr.slice(-200);
      store.set('feedback', JSON.stringify(arr));
    },
    dump: function () {
      var st = null, fb = [];
      try { st = JSON.parse(store.get('state_v1') || 'null'); } catch (e) { }
      /* offline-0.5：原生桥 / localStorage 不可用时退回内存快照，
         保证导出的存档一定带当前玩法进度（悬赏完成态 / 开窍 / 移动轨迹）。 */
      if (!st || !st.player) st = S.state;
      try { fb = JSON.parse(store.get('feedback') || '[]') || []; } catch (e) { }
      return JSON.stringify({
        state: st || {},
        feedback: fb,
        log: S.log.slice(-100),
        tuning: T,
        meta: { edition: 'offline-beta', exported_at: Date.now(),
                note: '本机导出；不含账号凭证 / 地址 / 签名信息' }
      }, null, 2);
    }
  };

  /* ---------- 本地快照（沿用起点快照的字段结构，供既有 render() 直接消费） ---------- */
  var S = window.QM_OFFLINE_STATE = { state: null, log: [] };

  function defaultState() {
    /* offline-0.9：联机初始档静态常量表单一真源（assets/initial_stats.js）。
       不抄后期存档值；缺表时逐字段兜底到同一组常量，绝不静默变 0/NaN。 */
    var I = (typeof window !== 'undefined' && window.QM_INITIAL_STATS) || {};
    var pick = function (k, d) { return (I[k] != null) ? I[k] : d; };
    /* 出生点从 (30,30) 改到青茅山寨 (80,120)。
       (30,30) 用 ENGINE.viewportOf 取到的是 15×15 全「草地」，地图当然一片空；
       (80,120) 有寨墙 / 竹林 / 路 / 草地 / 竹林深处 / 青茅山 / 醉肆 共 7 种地形。
       只改离线桩数据，engine.js 同源规则一行不动。 */
    var E = window.ENGINE;
    var r = 80, c = 120, vp = null, tileName = '青茅山';
    try {
      if (E && typeof E.viewportOf === 'function') vp = E.viewportOf(r, c);
      if (E && typeof E.tileWorld === 'function') tileName = E.tileWorld(r, c) || '青茅山';
    } catch (e) { }
    if (!vp || !Array.isArray(vp.grid)) {
      vp = { r0: Math.max(0, r - 7), c0: Math.max(0, c - 7), grid: [] };
    }
    var cols = (E && E.WORLD && E.WORLD.cols) || 400;
    var rows = (E && E.WORLD && E.WORLD.rows) || 300;
    /* 已探索位图：mmExplored 按 (r*cols+c) 索引，每 int 存 32 格。
       点亮出生点周围一片，小地图不再是纯黑雾。 */
    var words = Math.ceil(rows * cols / 32), expl = new Array(words);
    for (var wi = 0; wi < words; wi++) expl[wi] = 0;
    for (var rr = r - 15; rr <= r + 15; rr++) {
      for (var cc = c - 20; cc <= c + 20; cc++) {
        if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
        var idx = rr * cols + cc, w = idx >>> 5, bit = idx & 31;
        expl[w] = (expl[w] || 0) | (1 << bit);
      }
    }
    return {
      player: {
        accountId: 'offline-1', nick: '公测蛊师', phase: 'world',
        realm: pick('realm','一转·初窍'), aptitude: pick('aptitude','乙等'), power: pick('power',12), speed: pick('speed',10),
        talentRate: pick('talentRate',0.012), expBuffDays: pick('expBuffDays',0), wineActive: pick('wineActive',false),
        gender: pick('gender','男'), village: pick('village','青茅山'), lp: (I.lp||['凡人','蛊师']).slice(),
         hp: pick('hp',100), hpMax: pick('hpMax',100), zhenyuan: pick('zhenyuan',50), zhenyuanMax: pick('zhenyuanMax',50),
        /* offline-0.6：原战斗面板 actPanelBuild / btCardHTML 需要的契约字段 */
        zhuan: pick('zhuan',1), equipped: (I.equipped||['月光蛊','溪流蛊','熊力蛊','灵涎蛊']).slice(),
        fight: null, waitingAction: false, skillCd: {},
        exp: pick('exp',0), expNeed: pick('expNeed',100), stones: pick('stones',0), merit: pick('merit',0), leftYears: pick('leftYears',60),
        seaRatio: pick('seaRatio',0.12), qiaoCap: pick('qiaoCap',1),
        /* M6 / M1：开窍状态写回 player.kai（golden 的 renderKai() 直接读 me.kai），
           与 localState().kai 由 kaiState() 单一真源同步，不再只放在 local 里。 */
        kai: { round:0, step:0, results:[], picked:-1, done:false, holding:false, settled:false },
        taskCap: MAX_TASKS, craftJobs: [], lastCraftResult: null,
        boarCd: 0, boarMiss: 0,
        dead: pick('dead',false), canLevel: pick('canLevel',false),
        bag: (I.bag||[]).slice(), inventory: {}, guStock: {}, codexSeen: (I.codexSeen||[]).slice(),
        /* 关键：null 而不是 {}。空对象是 truthy，会让 renderRefineBar()
           误判「炼化中」并弹出 z-index 13200 的假进度条盖住整个界面。 */
        guRefine: null, refineJobs: [], refining: [],
        viewport: vp, explored: expl,
        marks: [
          { r: r - 2, c: c + 1, kind: '资源', text: '本地标记 · 资源' },
          { r: r + 2, c: c - 2, kind: '任务', text: '本地标记 · 委托' },
          { r: r - 3, c: c - 3, kind: '其他', text: '本地标记' }
        ],
        /* offline-0.5：占位 task 会让 openBounty() 走「已有任务」分支而不列榜；
           置 null，8 张本地任务由 boardFrame() 随快照下发。 */
        task: null,
        /* v0.1.8：tasks 数组字段（最多 MAX_TASKS 条），老档 p.task 由迁移逻辑补进 */
        tasks: [],
        logs: [
          '单机公测包 ' + appVersionLocal() + ' 已就绪（本地玩法内容已接上）',
          '点地图格可移动；工具条可收缩、可拖动',
          '图鉴含 152 张蛊虫立绘；所有数据仅存本机'
        ],
        benming: null,
        spar: null, regionFaction: '青茅山 · 单机公测',
        /* player.board 必须为 falsy：QM_RENDER_FRAME 里
           board=(m.player&&m.player.board)||m.board||null，空对象会挡住本地榜 */
        board: null, giftPool: giftPoolLocal(), giftItem: '开窍礼盒', local: defaultLocal()
      },
      world: { onlineCount: 1, date: '单机 · 第 1 天', moon: '新月',
               refreshKey: 'offline', days: 1, currentMerit: 0 },
      tile: { r: r, c: c, name: tileName, players: [] },
      cfg: { columnsGuSell: [0, 10, 20, 30],
             encounterRates: { normal: 0.40, boss: 0.15, bamboo: { '竹林': 0.25 } },
             kaiDotAdvanceMax: 1, kaiDotAdvancePerStep: 1,
             markColors: { '资源': '#e8c46a', '危险': '#e0685f', '任务': '#6fa8dc', '其他': '#9aa39b' },
              mobPlaces: {}, placeTileMap: {}, places: {}, shopItems: {},
             guSkills: guSkillsLocal(), worldCols: cols, worldRows: rows },
      board: {}, viewport: vp
    };
  }
  function loadState() {
    var raw = store.get('state_v1');
    if (raw) {
      try {
        var o = JSON.parse(raw);
        if (o && o.player && o.world && o.tile && o.cfg) {
          S.state = o;
          /* offline-0.5 存档迁移：旧版 player.board={} 是 truthy，会让 openBounty
             拿到空榜；没有 id 的占位 task 也会挡住任务列表。 */
          if (o.player.board && typeof o.player.board === 'object' &&
              !Array.isArray(o.player.board.items)) o.player.board = null;
          if (o.player.task && !o.player.task.id) o.player.task = null;
          /* v0.1.8：老档 p.task（单对象）迁移进 p.tasks 数组，最多 3 条 */
          if (!Array.isArray(o.player.tasks)) {
            o.player.tasks = [];
            if (o.player.task && o.player.task.id) o.player.tasks.push(o.player.task);
          }
          if (o.player.tasks.length > MAX_TASKS) o.player.tasks = o.player.tasks.slice(0, MAX_TASKS);
          if (!o.local) o.local = defaultLocal();
          /* offline-0.6 迁移：旧存档没有战斗契约字段，补齐后原面板才画得出技能位 */
          if (!Array.isArray(o.player.equipped) || !o.player.equipped.length)
            o.player.equipped = ['月光蛊','溪流蛊','熊力蛊','灵涎蛊'];
          if (typeof o.player.zhuan !== 'number') o.player.zhuan = 1;
          if (!('fight' in o.player)) o.player.fight = null;
          if (!('waitingAction' in o.player)) o.player.waitingAction = false;
          if (!o.player.skillCd || typeof o.player.skillCd !== 'object') o.player.skillCd = {};
          if (!o.cfg.guSkills || !o.cfg.guSkills.length) o.cfg.guSkills = guSkillsLocal();
          if (o.tuning) for (var k in o.tuning) if (k in T) T[k] = o.tuning[k];
          return;
        }
      } catch (e) { }
    }
    S.state = defaultState();
  }
  function saveState() {
    if (!S.state) return;
    S.state.tuning = T;                 // 调参随存档一起导出，便于写「数值结论」
    /* offline-0.16 / B5：本地榜挂到联机 openBounty() 预留的钩子，
       并让 player.tasks 与 player.task 保持同形（「在身 0/3」才读得到）。 */
    try { syncBoardOverride(); } catch (e) { }
    try { store.set('state_v1', JSON.stringify(S.state)); } catch (e) { }
  }
  function logIntent(o) {
    var keep = {};
    ['type', 'r', 'c', 'target', 'skill', 'gu', 'num', 'dir'].forEach(function (k) {
      if (o[k] !== undefined) keep[k] = o[k];
    });
    keep.t = Date.now();
    S.log.push(keep);
    if (S.log.length > T.logLimit) S.log.shift();
  }
  /* 真源 index.js L1464：kaiqiao_hold 校验 p.phase === 'kaiqiao'；
     client.html L7698-7705 syncPhase() 每 120ms 按 window.me.phase 生成 body class。
     此前 shim 只置 'kai'，且每次 renderFrame() 把 snapshot 推给主干后 window.me
     被重建，120ms 后 class 回 qm-phase-world → 真机 viewState 全程 world、
     body.qm-phase-kai #tilebar{display:none} 永远不命中（CSS 与选择器都没问题）。
     每次下发前断言权威 phase，把「class 没切」这一支补上；不动 z-index / 浮层 /
     主干 / CSS。 */
  function syncKaiPhase(pl) {
    var k = null; try { k = kaiState(); } catch (e) { }
    var active = !!window.QM_LOCAL_KAI_ACTIVE;
    var want = (active && k && !k.done && k.picked < 0) ? 'kaiqiao' : 'world';
    if (pl && pl.phase !== want) pl.phase = want;
    try { if (window.me && window.me.phase !== want) window.me.phase = want; } catch (e) { }
    return want;
  }
  window.QM_SYNC_KAI_PHASE = syncKaiPhase;   /* 验收探针 */

  function snapshotFrame() {
    var st = S.state, pl = st.player, L = localState();
    syncKaiPhase(pl);
    /* M6 §6.1：snapshot 里 tile.boarCd / boarMiss 就是冷却对外口径，前端不自己算。 */
    var ti = { r: st.tile.r, c: st.tile.c, name: st.tile.name, players: [],
               boarCd: +(pl.boarCd || 0), boarMiss: +(pl.boarMiss || 0) };
    pl.taskCap = MAX_TASKS;
    if (!Array.isArray(pl.craftJobs)) pl.craftJobs = [];
    if (pl.lastCraftResult === undefined) pl.lastCraftResult = null;
    /* M5：视口恒由 engine.viewportOf(r,c) 出 15×15 切片；迷雾位图随 player 下发 */
    return {
      type: 'snapshot',
      player: pl, world: st.world, tile: ti,
      cfg: st.cfg, board: boardFrame(),
      viewport: st.viewport, offline: true
    };
  }
  function emitFrame(frame, retry) {
    try { if (window.QM_DIAG && window.QM_DIAG.frame) window.QM_DIAG.frame(frame); } catch (e) { }
    if (typeof window.QM_RENDER_FRAME === 'function') {
      try { window.QM_RENDER_FRAME(frame); } catch (e) {
        try { console.warn('[offline] 渲染帧失败：' + e); } catch (x) { }
      }
      return;
    }
    if (retry < 5) setTimeout(function () { emitFrame(frame, retry + 1); }, 80);
  }
  function renderFrame(retry) {
    try { syncBarSuppression(); } catch (e) { }
    emitFrame(snapshotFrame(), retry);
  }

  /* ================= offline-0.4：本地补间动画（rAF / VSYNC 对齐） =================
     修复前：一次 move_path 意图只画 1 帧（直接赋值新位置），角色「瞬移」；
     T.moveAnimMs / hitFlashMs / cameraShakeMs / attackWindupMs 只有数值、
     没有任何逐帧消费。用户判据：renderFrameCount ≈ 意图数 + 首帧。

     现在：
       · posFrom→posTo 先用 Bresenham 展开成**逐格路径**（绝不一步跨 9 格）；
       · 在 moveAnimMs 窗口内用 requestAnimationFrame 做 ease 插值，
         每帧重算 viewport / tile 并调 renderFrame() → render() 真正重绘；
       · 窗口结束 cancel 掉 rAF，空闲零帧；页面隐藏或隐私未同意不启动；
       · hitFlashMs / cameraShakeMs / attackWindupMs 也各自在窗口内被消费。
     WebView 的 rAF 由系统 Choreographer 驱动，等价于 native VSYNC 逐帧，
     因此不需要改动 MainActivity 的每秒汇总观测逻辑。 */
  var A = window.QM_ANIM = {
    running: false,
    privacyOk: false,          // 只有 QM_OFFLINE.start()（隐私同意后）才置 true
    hidden: false,
    from: null, to: null, posNow: null,
    path: [],                  // 逐格路径（含起点）
    startTs: 0, duration: 220,
    animFrames: 0, frameTs: [],
    last: null, history: [],   // 最近一次 / 最近 8 次移动记录
    fx: { flashMs: 0, shakeMs: 0, windupMs: 0 }
  };
  var wids = [];               // 所有在跑的窗口句柄，用于统一 cancel

  function easeInOut(p) { return p < 0.5 ? 2*p*p : 1 - Math.pow(-2*p+2, 2)/2; }

  /** from→to 按格展开（Bresenham），路径里每一格都是相邻格。 */
  function gridPath(r0, c0, r1, c1) {
    var out = [{ r: r0, c: c0 }];
    var dr = Math.abs(r1-r0), dc = Math.abs(c1-c0);
    var sr = r0 < r1 ? 1 : -1, sc = c0 < c1 ? 1 : -1;
    var err = dr - dc, r = r0, c = c0, guard = 0;
    while ((r !== r1 || c !== c1) && guard++ < 512) {
      var e2 = 2 * err;
      if (e2 > -dc) { err -= dc; r += sr; }
      if (e2 < dr)  { err += dr; c += sc; }
      out.push({ r: r, c: c });
    }
    return out;
  }
  function pathPassable(path) {
    var E = window.ENGINE;
    if (!E || !E.passableWorld) return true;
    for (var i = 1; i < path.length; i++) {
      try { if (!E.passableWorld(path[i].r, path[i].c, false)) return false; }
      catch (e) { return false; }
    }
    return true;
  }
  /** 把当前插值位置写回本地快照；viewport 每帧跟着中心格重算，屏幕可见逐格移动。 */
  function applyPos(r, c, fr, fc) {
    var E = window.ENGINE, st = S.state;
    if (!st) return;
    st.tile.r = r; st.tile.c = c;
    try {
      st.tile.name = (E && E.tileWorld ? E.tileWorld(r, c) : '') || st.tile.name || '草地';
    } catch (e) { }
    var vp = null;
    try { vp = E && E.viewportOf ? E.viewportOf(r, c) : null; } catch (e) { }
    if (vp && Array.isArray(vp.grid)) { st.player.viewport = vp; st.viewport = vp; }
    A.posNow = { r: fr, c: fc };
  }
  function mapGridEl() {
    try { return document.getElementById('mapGrid'); } catch (e) { return null; }
  }
  function addFx(cls) { var g = mapGridEl(); if (g) g.classList.add(cls); }
  function delFx(cls) { var g = mapGridEl(); if (g) g.classList.remove(cls); }
  function clearFx() {
    var g = mapGridEl(); if (!g) return;
    g.classList.remove('qm-anim-moving', 'qm-hit-flash', 'qm-shake', 'qm-windup');
  }

  /** 统一窗口驱动：只在自己的窗口内跑 rAF，窗口结束即停，绝非常驻循环。 */
  function runWindow(ms, onFrame, onEnd) {
    if (!A.privacyOk || A.hidden) { if (onEnd) onEnd(true); return; }
    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    var n = 0, id = null;
    function nowMs() {
      return (window.performance && performance.now) ? performance.now() : Date.now();
    }
    function step() {
      if (A.hidden) { if (onEnd) onEnd(true); return; }
      var p = Math.min(1, (nowMs() - t0) / Math.max(1, ms));
      n++;
      if (onFrame) onFrame(easeInOut(p), p, n);
      if (p >= 1) { if (onEnd) onEnd(false); return; }
      id = window.requestAnimationFrame ? window.requestAnimationFrame(step) : setTimeout(step, 16);
      wids.push(id);
    }
    id = window.requestAnimationFrame ? window.requestAnimationFrame(step) : setTimeout(step, 16);
    wids.push(id);
  }
  function cancelWindows() {
    wids.forEach(function (id) {
      try { if (window.cancelAnimationFrame) window.cancelAnimationFrame(id); } catch (e) { }
      try { clearTimeout(id); } catch (e) { }
    });
    wids.length = 0;
  }

  /** 消费 hitFlashMs：点击反馈闪烁（一次性定时器，不是循环）。 */
  function fxFlash(ms) {
    A.fx.flashMs = ms;
    var g = mapGridEl();
    if (g) { try { g.style.setProperty('--qm-flash-ms', ms + 'ms'); } catch (e) { } }
    addFx('qm-hit-flash');
    setTimeout(function () { delFx('qm-hit-flash'); }, ms);
  }
  /** 消费 cameraShakeMs：镜头轻震窗口。 */
  function fxShake(ms) {
    A.fx.shakeMs = ms;
    var g = mapGridEl();
    if (g) { try { g.style.setProperty('--qm-shake-ms', ms + 'ms'); } catch (e) { } }
    addFx('qm-shake');
    setTimeout(function () { delFx('qm-shake'); }, ms);
  }
  /** 消费 attackWindupMs：攻击类意图的前摇窗口，窗口内逐帧重绘。 */
  function fxWindup(ms) {
    A.fx.windupMs = ms;
    addFx('qm-windup');
    runWindow(ms, function (ep, raw, n) {
      if (n % 2 === 0) renderFrame(0);       // 前摇窗口内确实有逐帧消费
    }, function () { delFx('qm-windup'); });
  }

  /** 启动一次逐格移动；新意图会从当前插值格重新规划，不排队、不卡死。 */
  function startMove(r, c) {
    var st = S.state;
    if (!st || !st.tile || !A.privacyOk || A.hidden) return;
    var to = { r: +r, c: +c };
    if (!isFinite(to.r) || !isFinite(to.c)) return;
    var from = A.posNow
      ? { r: Math.round(A.posNow.r), c: Math.round(A.posNow.c) }
      : { r: +st.tile.r, c: +st.tile.c };
    var path = gridPath(from.r, from.c, to.r, to.c);
    if (path.length > 1 && !pathPassable(path)) {
      traceLocal(localState().moveTrace, { type:'move_blocked', r:to.r, c:to.c }, 40);
      renderFrame(0);
      return;
    }
    stopMove();                              // 打断上一次移动
    A.from = from; A.to = to; A.path = path;
    /* offline-0.16 / B1：路径一确定就【逐格】roll，不受动画被打断影响。
       0.15 只在 finishMove 判「整段起点→终点」一次；而 stopMove() 打断
       上一次移动时根本不调 finishMove，所以真机快速连点 / 跨 6 格点击
       全程 checked:false、cd:0、miss:0。gridPath 每格相邻，正好逐段喂
       ENGINE.encounter 的 danger-to-danger 与「冷却按每次移动递减」。 */
    var _enc = rollPathEncounters(path);
    if (_enc) {
      A.running = false;
      var _pmob = mobFromTable(_enc.mobPoint, _enc.tier,
        (st && st.player && +st.player.hpMax) || 300);
      startLocalBattle('encounter',
        _pmob ? _pmob.name : (_enc.tier === 'boss' ? '野猪王' : null), _pmob);
      traceLocal(localState().moveTrace,
        { type: 'encounter_battle', kind: _pmob ? _pmob.name : (_enc.tier === 'boss' ? '野猪王' : '野猪'),
          mobPoint: _enc.mobPoint || null, tile: _enc.toTile, step: _enc.step }, 40);
      saveState();
      return;                 /* 停在遇敌处，不启动移动补间 */
    }
    /* offline-0.7：0.15 秒 / 格。总时长 = (格数-1) × moveStepMs，逐格插值；
       长路径不封顶，按格数线性累加，跨 3~5 格能数出逐格过程。
       animFrames / frameIntervalMs / posFrom / posTo 诊断字段保持原样。 */
    var stepMs = Math.max(16, +T.moveStepMs || 150);
    var steps = Math.max(1, (path && path.length ? path.length - 1 : 1));
    A.moveStepMs = stepMs; A.moveSteps = steps;
    A.duration = steps * stepMs;
    A.startTs = Date.now(); A.animFrames = 0; A.frameTs = [];
    A.running = true;
    fxFlash(Math.max(16, +T.hitFlashMs || 120));
    fxShake(Math.max(16, +T.cameraShakeMs || 180));
    addFx('qm-anim-moving');
    runWindow(A.duration, function (ep) {
      var idx = ep * (A.path.length - 1);
      var i0 = Math.min(A.path.length - 1, Math.floor(idx));
      var frac = idx - i0;
      var p0 = A.path[i0], p1 = A.path[Math.min(A.path.length - 1, i0 + 1)] || p0;
      var fr = p0.r + (p1.r - p0.r) * frac;
      var fc = p0.c + (p1.c - p0.c) * frac;
      applyPos(Math.round(fr), Math.round(fc), fr, fc);
      renderFrame(0);                        // ← 每帧真正调 render()
      A.animFrames++;
      A.frameTs.push(Date.now());
    }, finishMove);
  }
  function finishMove(aborted) {
    var st = S.state, p = st && st.player, w = st && st.world;
    if (!st || !A.to) { A.running = false; return; }
    var r = A.to.r, c = A.to.c;
    applyPos(r, c, r, c);
    renderFrame(0);                          // 落定帧
    A.animFrames++; A.frameTs.push(Date.now());
    /* 天数 / 探索 / 日志只在动画结束时落定一次，不随插值帧反复写 */
    try {
      w.days = (+w.days || 1) + 0.05;
      w.date = '单机 · 第 ' + Math.floor(w.days) + ' 天';
      /* offline-0.8：自然跨过整数游戏日也按同套公式日结（+0.05 ×20 = 1 日） */
      if (maybeSettleDay()) renderFrame(0);
      var cols = (st.cfg && st.cfg.worldCols) || 400;
      var arr = p.explored || (p.explored = []);
      for (var dr = -3; dr <= 3; dr++) for (var dc = -3; dc <= 3; dc++) {
        var rr = r + dr, cc = c + dc;
        if (rr < 0 || cc < 0 || cc >= cols) continue;
        var id = rr * cols + cc, wi = id >>> 5, bit = id & 31;
        arr[wi] = (arr[wi] || 0) | (1 << bit);
      }
    } catch (e) { }
    /* offline-0.5：移动只写 recent_log / animHistory / 本机内部轨迹，
       不再 push 到 player.logs（render() 会把它渲染成屏中日志），也不弹 toast。 */
    traceLocal(localState().moveTrace, { type:'move_path', r:r, c:c }, 40);
    var intervals = [];
    for (var i = 1; i < A.frameTs.length; i++) intervals.push(A.frameTs[i] - A.frameTs[i - 1]);
    var sum = 0; for (var k = 0; k < intervals.length; k++) sum += intervals[k];
    var avg = intervals.length ? Math.round(sum / intervals.length * 10) / 10 : 0;
    A.last = {
      type: 'move', posFrom: A.from, posTo: A.to, pathLen: A.path.length,
      animFrames: A.animFrames, durationMs: A.duration,
      frameIntervalMs: avg, frameIntervalsMs: intervals,
      aborted: !!aborted, ts: Date.now()
    };
    A.history.push(A.last); if (A.history.length > 8) A.history.shift();
    A.running = false;
    clearFx();
    /* offline-0.16：逐格遇敌已在 startMove() 路径确定时判过（不受打断影响）；
       这里只做落定后的地图增量刷新与浮层让位同步，不改逐格补间 / 网格 / zoom。 */
    if (!aborted) { try { refreshMaps(); } catch (e) { } }
    try { syncBarSuppression(); } catch (e) { }
    saveState();
    /* 不再 toast：屏中飘字 / 状态条全部去掉，保留当前格高亮与小地图光点 */
  }
  function stopMove() {
    if (A.running) { cancelWindows(); A.running = false; }
    clearFx();
  }
  /* 页面隐藏：立刻停帧并把角色直接落定到 posTo，不留在中间格 */
  try {
    document.addEventListener('visibilitychange', function () {
      A.hidden = !!document.hidden;
      if (A.hidden && A.running) { stopMove(); finishMove(true); }
    });
  } catch (e) { }


  /* 本地图鉴：数据来自 art/gu_index.js（152 张蛊虫立绘），不走任何请求。
     过滤条件与既有 askCodex() 一致：转数 OR / 流派 OR / 组间 AND / 名称关键词。 */
  function codexFrame(q) {
    var E = window.ENGINE || {};
    var artList = (window.GU_ART_LIST ? window.GU_ART_LIST() : []);
    var artByName = {};
    artList.forEach(function (x) { artByName[x.n] = x; });
    /* offline-0.15：图鉴不再只有 152 张立绘索引。
       v0.1.8 全量蛊虫数据本来就在同源 engine.js 里（api 已导出）：
         ENGINE.GU_BATTLE.gu  —— 战斗表 1~5 转（488 条 + 旧表 8 条）
         ENGINE.GU_EQUIP     —— 155 条「未收录 / pending」蛊
       两者按名称去重合并，再用 art/gu_index.js 的 152 条覆盖立绘与转数/流派，
       得到与联机版一致的全库条目数；名称/品阶/技能/图鉴索引/掉落权重同源。 */
    var full = {};
    function descOf(g) {
      var a = (g && g.effects) || [];
      return a.map(function (x) { return x.raw || x.type || ''; })
              .filter(Boolean).slice(0, 3).join('；');
    }
    var btab = (E.GU_BATTLE && E.GU_BATTLE.gu) || {};
    Object.keys(btab).forEach(function (nm) {
      var g = btab[nm] || {};
      full[nm] = {
        名称: nm, 转数: Number(g.转数) || 1, 流派: g.流派 || '待校订',
        描述: descOf(g), 技能: (g.effects || []).length,
        真元: g.真元 == null ? null : g.真元, 冷却: g.冷却 == null ? null : g.冷却,
        掉落权重: (E.CFG && E.CFG.DROP_RATE != null) ? E.CFG.DROP_RATE : null,
        来源: '战斗表', 形态: '', 已获得: false, 立绘: 'lh_default.png'
      };
    });
    var etab = E.GU_EQUIP || {};
    Object.keys(etab).forEach(function (nm) {
      if (full[nm]) return;
      var g = etab[nm] || {};
      full[nm] = {
        名称: nm, 转数: 1, 流派: '待校订',
        描述: g.挂起原因 ? String(g.挂起原因) : descOf(g),
        技能: (g.effects || []).length, 真元: null, 冷却: null,
        掉落权重: (E.CFG && E.CFG.DROP_RATE != null) ? E.CFG.DROP_RATE : null,
        来源: '未收录表', 形态: '', 已获得: false, 立绘: 'lh_default.png'
      };
    });
    Object.keys(artByName).forEach(function (nm) {
      var a = artByName[nm];
      var f = full[nm] || {
        名称: nm, 描述: '', 技能: 0, 真元: null, 冷却: null,
        掉落权重: null, 来源: '立绘索引'
      };
      f.转数 = a.r || f.转数 || 1;
      f.流派 = a.dao || f.流派;
      f.形态 = a.shape || '';
      f.已获得 = true;
      f.立绘 = (window.QM_ART ? window.QM_ART.url(a.f) : ('art/' + a.f));
      full[nm] = f;
    });
    var list = Object.keys(full).map(function (nm) { return full[nm]; });
    list.sort(function (a, b) {
      return (Number(a.转数) - Number(b.转数)) ||
             String(a.名称).localeCompare(String(b.名称), 'zh');
    });
    var kind = String((q && q.kind) || '蛊虫');
    var zhuan = (q && q.zhuan) || [], schools = (q && q.schools) || [];
    var kw = String((q && q.q) || '').trim();
    var arr = list.filter(function (x) {
      if (zhuan.length && zhuan.indexOf(x.转数) < 0) return false;
      if (schools.length) {
        var hit = schools.some(function (s) {
          return x.流派 === s || String(x.流派 || '').split(/[／\/、,，|｜]+/)[0] === s;
        });
        if (!hit) return false;
      }
      if (kw && String(x.名称).indexOf(kw) < 0 &&
          String(x.流派).indexOf(kw) < 0 && String(x.描述).indexOf(kw) < 0) return false;
      return true;
    });
    return { type: 'codex', kind: kind, items: arr,
             total: list.length, count: arr.length, columns: 8, offline: true,
             fullCount: list.length, battleCount: Object.keys(btab).length,
             equipCount: Object.keys(etab).length, artCount: artList.length,
             lhCount: (window.QM_LH_COUNT || 0) };
  }
  /* offline-0.4：移动改为 rAF 逐格补间。
     修复前 intent() 只 logIntent + 重发同一份快照，r/c 日志在变但
     tile / viewport 永远不动，于是「点了有反应、屏幕没变化」。 */
  /** 兼容入口：真正的逐格驱动在 QM_ANIM.startMove()；保留函数名便于回流与自检。 */
  function moveLocal(r, c) { startMove(r, c); }

  /* 真源 index.js L1103 need(c,cond,msg)：失败下发 type:'error'，
     client.html L4330 把它转成红色 toast。此前 shim 所有拒绝只弹自己的 modal，
     而主干 send() 后同步弹的乐观窗没有任何否定 → 「照弹成功窗、后台静默 reject」。 */
  function needLocal(cond, msg) {
    if (cond) return true;
    try { emitFrame({ type: 'error', msg: msg || '操作未通过校验' }, 0); } catch (e) { }
    /* 主干 client.html L7533-7541 在 send() 返回后【同步】弹「合炼已开始」乐观窗，
       本层不改主干。把拒绝窗延迟一拍（宏任务）弹出，确保它落在乐观窗之后，
       用户看到的最后是明确的「操作未通过 / 未建立任务」，不再「照弹成功窗」。 */
    setTimeout(function () {
      localModal('操 作 未 通 过',
        '<div class="kv" style="font-size:11px;line-height:1.9">' + escLocal(msg || '操作未通过校验') +
        '<br><span style="color:var(--dim)">未扣除材料 / 真元 / 元石，未建立炼制任务。</span></div>' +
        '<div style="margin-top:8px"><button class="mini" data-lclose>知道了</button></div>', bindClose);
    }, 0);
    return false;
  }
  window.QM_LOCAL_NEED = needLocal;   /* 验收探针 */

  function toastLocal(msg) {
    try { if (window.toast) { window.toast(msg, false, 1600); return; } } catch (e) { }
    try { console.log('[offline] ' + msg); } catch (x) { }
  }


  /* ================= offline-0.5：本地玩法内容（纯本地，零服务端帧） =================
     反馈：「DOM 骨架已在，缺触发 + 本地数据」。原来 NPC 按钮只 toast「功能挂起」、
     board={} / player.task 是占位对象导致悬赏榜永远空、phase 恒为 world 导致 kai
     容器永不显示。本模块全部通过 QM_OFFLINE.intent() 进入，本地直接弹面板 / 结算 /
     写存档，不依赖任何服务端帧下发，也不改既有 render() 的业务规则。 */
  function defaultLocal() {
    return {
      completed: {},            // taskId -> true（完成态）
      taskId: null,
      battle: null,
      kai: { round: 0, step: 0, results: [], picked: -1, done: false },
      kaiDone: false,
      moveTrace: [],            // 内部轨迹，只进 Bug 报告，不渲染到屏幕
      intentTrace: [],          // 内部轨迹，只进 Bug 报告，不渲染到屏幕
      /* offline-0.6：战斗字段契约 / 基准 / 每帧摘要，全部只进本机报告与存档 */
      battlePhase: 'idle',      // idle | in_battle | settled
      battleRounds: 0,
      frameSummary: [],
      playerBase: null,
      lastSettlement: null,
      /* offline-0.8：本地日结。burnedDays 与初始 leftYears=60 对应
         (100 岁 ×365 − 60×365 = 14600)；lastSettledDay 防导入后重复结算。 */
      burnedDays: 14600,
      lastSettledDay: null,
      daySettlement: null,
      skillCd: {},              // 技能冷却（本地契约字段）
       /* offline-0.15：本地奖励写入闭环 / 遇敌冷却与保底 / 开窍首次触发去重 */
       grantLog: {},             // 发奖留痕（随存档持久化，重进不丢也不重复发）
       encounterState: { cd: 0, miss: 0 },   // ENGINE.encounter 的冷却与 pity 状态
       kaiAutoShown: false       // 首次进入自动触发开窍大典，只弹一次
     };
  }
  /* 本地悬赏任务表：8 条，含描述 / 目标 / 奖励 / 完成态字段。
     openBounty() 直接消费 boardFrame() 里的 items（第一辑字段结构不变）。 */
  var LOCAL_BOARD = [
    { id:'bt1', 辑:'第一辑', 委托名:'清剿竹林野猪', 发布人:'悬赏执事', 地点:'青茅山 · 竹林',
      目标:'击败野猪 ×3', 委托文本:'近来野猪糟蹋药田，执事揭榜，凡击退者按功给赏。',
      适合:'一转初窍', 合理化:'寨缘低危委托', 战斗怪:'野猪',
      奖励元石:12, 奖励功绩:4, 经验:18, 状态:'可接' },
    { id:'bt2', 辑:'第一辑', 委托名:'采集月兰花瓣', 发布人:'药圃管事', 地点:'月兰花海',
      目标:'带回月兰花瓣 ×5', 委托文本:'月兰夜里开得最盛，采五瓣回来入药，别踩坏花根。',
      适合:'一转初窍', 合理化:'采集类委托', 战斗怪:'竹叶青',
      奖励元石:10, 奖励功绩:3, 经验:15, 状态:'可接' },
    { id:'bt3', 辑:'第一辑', 委托名:'护送药担过寨门', 发布人:'守门家老', 地点:'青茅山 · 寨门',
      目标:'护送药担至寨外', 委托文本:'药担沉，路上不太平，随行一程，别让山匪摸了去。',
      适合:'一转初窍', 合理化:'护送类委托', 战斗怪:'山匪',
      奖励元石:14, 奖励功绩:5, 经验:20, 状态:'可接' },
    { id:'bt4', 辑:'第一辑', 委托名:'清扫竹林深处野猪王', 发布人:'悬赏执事', 地点:'竹林深处',
      目标:'击败野猪王', 委托文本:'深处那头已伤了两个人，榜贴在执事案头好几天了。',
      适合:'一转中窍', 合理化:'高危委托', 战斗怪:'野猪王',
      奖励元石:24, 奖励功绩:8, 经验:32, 状态:'可接' },
    { id:'bt5', 辑:'第一辑', 委托名:'修缮蛊室炉灶', 发布人:'蛊师', 地点:'青茅山 · 蛊室',
      目标:'修好炼蛊炉灶', 委托文本:'炉膛裂了道缝，火气不稳，先清了窜进来的山耗子。',
      适合:'一转初窍', 合理化:'寨内杂务', 战斗怪:'山耗子',
      奖励元石:9, 奖励功绩:3, 经验:12, 状态:'可接' },
    { id:'bt6', 辑:'第一辑', 委托名:'探查后山瀑布异动', 发布人:'家主', 地点:'后山瀑布',
      目标:'查清瀑布异响', 委托文本:'夜里水声不对，去看看是不是有人借道，别惊动寨里。',
      适合:'一转中窍', 合理化:'探查类委托', 战斗怪:'山匪',
      奖励元石:18, 奖励功绩:6, 经验:26, 状态:'可接' },
    { id:'bt7', 辑:'第一辑', 委托名:'代抄学堂蛊经', 发布人:'学堂先生', 地点:'青茅山 · 学堂',
      目标:'抄录蛊经三卷', 委托文本:'旧经虫蛀得厉害，抄一份留档，顺手把啃书的小虫赶了。',
      适合:'一转初窍', 合理化:'文事委托', 战斗怪:'书虫',
      奖励元石:8, 奖励功绩:2, 经验:10, 状态:'可接' },
    { id:'bt8', 辑:'第一辑', 委托名:'醉肆押送青竹酒', 发布人:'酒保', 地点:'青茅山 · 醉肆',
      目标:'押送青竹酒两坛', 委托文本:'两坛酒送去寨口，路上莫要自己先开了封。',
      适合:'一转初窍', 合理化:'押送类委托', 战斗怪:'醉汉',
      奖励元石:16, 奖励功绩:5, 经验:22, 状态:'可接' }
  ];
  /* 不同地块不同敌怪（第五节 ①④）：真源 server/index.js L170-195 读
     历练点怪物表.json 构造 MOB_TILES / MOB_BY_POINT，L2925-2940 用
     E.makeEnemy('profile', p.hpMax, profile) 按 mobPoint 取怪，未挂载 /
     竹林系回退 boar / boarKing。单机不再保留第二份本地 NPC 数值表：
     概率、档位、encounter 判定全在 engine.js；localMobTiles() 的
     WORLD.PLACE_AREAS 同源构造与 tryLocalEncounter 的 boarCd/boarMiss
     写回均不动。 */
  function mobFallback(tier, hpMax) {
    var E = window.ENGINE;
    if (!E || typeof E.makeEnemy !== 'function') return null;
    var e = E.makeEnemy(tier === 'boss' ? 'boarKing' : 'boar', hpMax || 300) || {};
    return { name: e.name, hp: e.hp, max: e.max || e.hp, atk: e.atk,
             speed: e.speed, power: e.atk, shield: e.shield || 0,
             statuses: {}, traits: (e.traits || []).slice(),
             drop: null, source: 'engine.makeEnemy/fallback' };
  }
  function mobFromTable(mobPoint, tier, hpMax) {
    var E = window.ENGINE, T = window.QM_MOB_TABLE;
    if (!E || typeof E.makeEnemy !== 'function' || !T || !T.points || !mobPoint) return null;
    var pt = T.points[mobPoint] || T.points[(T.mapping || {})[mobPoint]];
    if (!pt) return null;
    var profile = (tier === 'boss' ? pt.boss : (pt.normal && pt.normal[0])) || null;
    if (!profile) return null;
    var e = E.makeEnemy('profile', hpMax || 300, profile);
    if (!e) return null;
    return { name: e.name, hp: e.hp, max: e.max || e.hp, atk: e.atk,
             speed: e.speed, power: e.atk, shield: e.shield || 0,
             statuses: {}, traits: (e.traits || []).slice(),
             drop: (profile.掉落 || []).slice(), mobPoint: mobPoint,
             source: 'engine.makeEnemy/profile' };
  }
  window.QM_LOCAL_MOB_FROM_TABLE = mobFromTable;   /* 验收探针 */

  /* 本地技能表：4 只原稿 1 转蛊，engine.js 的 GU_SKILLS / canCastGu 均返回可用。
     actPanelBuild() 直接消费 cfg.guSkills + me.equipped + E.canCastGu(n,me.zhuan)。 */

  /* ================= offline-0.15：本地奖励写入闭环 =================
     修复前：战斗结算只写 exp / stones 并弹「战斗结算」modal，
       drop.材料（兽骨×2 / 兽肉×1 等）一个都没进背包；悬赏只写三个数值；
       开窍只改天赋字段，giftPool / giftItem 是哑数据；日结没有发奖留痕。
     联机版缺的是「服务端判完之后 → 写回背包/存档 → 下发 snapshot」这一步，
     这里用本地等价实现：所有发奖路径统一走 grantLocal()，
     按 v0.1.8 既有背包契约写 me.inventory（材料/食物/礼盒）与
     me.bag（蛊虫，字符串数组），saveState() + renderFrame(0) 立刻可见，
     grantLog 随存档持久化，同一结算只发一次，重进不丢也不重复。 */
  function grantLocal(rw, source, key) {
    var L = localState(), st = S.state, pl = st && st.player;
    if (!pl || !rw) return { ok: false, added: [] };
    L.grantLog = L.grantLog || {};
    if (key && L.grantLog[key]) return { ok: true, dedup: true, added: [] };
    var added = [];
    function num(v) { var x = Number(v); return isFinite(x) ? x : 0; }
    if (rw.元石) { pl.stones = num(pl.stones) + num(rw.元石); added.push('元石+' + num(rw.元石)); }
    if (rw.功绩) {
      pl.merit = num(pl.merit) + num(rw.功绩);
      if (st.world) st.world.currentMerit = num(st.world.currentMerit) + num(rw.功绩);
      added.push('功绩+' + num(rw.功绩));
    }
    if (rw.经验) { pl.exp = num(pl.exp) + num(rw.经验); added.push('经验+' + num(rw.经验)); }
    pl.inventory = pl.inventory || {};
    var mats = rw.材料 || rw.items || rw.inventory || null;
    if (typeof mats === 'string') {
      /* "兽骨×2" / "兽骨 x2" / "兽骨*2" / "兽骨" */
      var mm = String(mats).match(/^(.+?)\s*(?:[×xX*]\s*(\d+))?$/);
      if (mm) {
        var mn = String(mm[1]).trim(), mq = Math.max(1, num(mm[2] || 1));
        pl.inventory[mn] = num(pl.inventory[mn]) + mq;
        added.push(mn + '×' + mq);
      }
    } else if (mats && typeof mats === 'object') {
      Object.keys(mats).forEach(function (mn) {
        var mq = Math.max(1, num(mats[mn]) || 1);
        pl.inventory[mn] = num(pl.inventory[mn]) + mq;
        added.push(mn + '×' + mq);
      });
    }
    var gus = rw.蛊虫 || rw.gu || null;
    if (gus) {
      pl.bag = pl.bag || [];
      (Array.isArray(gus) ? gus : [gus]).forEach(function (gn) {
        if (gn) { pl.bag.push(String(gn)); added.push(String(gn) + '（蛊虫袋）'); }
      });
    }
    if (rw.礼盒) {
      var gn2 = String(rw.礼盒);
      pl.inventory[gn2] = num(pl.inventory[gn2]) + 1;
      added.push(gn2 + '×1');
    }
    if (rw.蛊虫袋) {
      pl.guStock = pl.guStock || {};
      var gn3 = String(rw.蛊虫袋);
      pl.guStock[gn3] = num(pl.guStock[gn3]) + 1;
      added.push(gn3 + '（待收入空窍）');
    }
    var gkey = key || ('g_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
    L.grantLog[gkey] = { source: source || '', added: added.slice(), ts: Date.now() };
    saveState();
    renderFrame(0);
    return { ok: true, dedup: false, added: added };
  }
  window.QM_LOCAL_GRANT = grantLocal;   /* 验收探针：可直接查发奖结果 */

  /* ================= offline-0.15：危险地块遇敌（消费 engine.js 现成判定） =================
     规则层一字未改：直接调 ENGINE.encounter()，用它自己的
     CFG.ENCOUNTER / ENC_NORMAL=0.40 / ENC_BOSS=0.15 / BOAR_CD=3 / BOAR_PITY=8，
     含「危险格 → 危险格」口径、冷却按每次移动递减、深处才出首领、miss 保底。
     fromTile / toTile 用 ENGINE.tileWorld() 取同源地形，随机源是本地 Math.random，
     不请求任何服务端。命中后走既有 startLocalBattle() 本地战斗入口。 */

  /* ================= offline-0.18 / M2 §2.4：全量危险地形 mobTiles =================
     用户拍板「所有地形 = 所有危险地形」，不是字面全图每一格。
     数据不补外部 JSON：直接由同源 engine.js 的 WORLD.PLACE_AREAS（25 个历练点，
     边缘 / 深处地形）与 WORLD.PLACES（危险:true + 区域.边缘地形/深处地形）构造。
     mobPoint 值 = 地点名兜底（仅展示用，不参与 roll）；isDanger 只看键是否存在。
     DANGER_COST 两项由 engine.encounter 内部硬编码，WORLD.DEEP_TILES 作第 6 参。
     ENCOUNTER_MODE / 双端 isDanger / 0.25 / 0.40 / 0.40 / 0.15 / CD3 / PITY8
     全部由 engine.encounter 自己维护，这里一个概率数字都不重写。 */
  function localMobTiles() {
    var E = window.ENGINE, W = (E && E.WORLD) || {}, out = {}, k, a, z;
    var A = W.PLACE_AREAS || {};
    for (k in A) {
      a = A[k];
      if (!a || (a.类别 !== '危险' && !a.危险)) continue;
      var e1 = a.边缘 || a['边缘地形'] || '', d1 = a.深处 || a['深处地形'] || '';
      if (e1) out[e1] = k;
      if (d1) out[d1] = k;
    }
    var P = W.PLACES || {};
    for (k in P) {
      a = P[k];
      if (!a || !a.危险) continue;
      z = a.区域 || {};
      if (z.边缘地形) out[z.边缘地形] = k;
      if (z.深处地形) out[z.深处地形] = k;
      if (a.边缘) out[a.边缘] = k;
      if (a.深处) out[a.深处] = k;
    }
    /* 阶段2l · 南疆未挂表区域 fb 兜底（用户拍板「照抄」；真源 index.js 用关键词
       const fb = 定位，中转仓与联机 server/index.js L185 同文）：
         const fb = MOB_TABLE.地点映射.find(r => r.已挂载);
         if (fb) for (const [name, a] of Object.entries(E.WORLD.PLACE_AREAS)) {
           if (a.来源 !== '原青茅山' && !m[a.边缘]) {
             m[a.边缘] = fb.怪表点位; m[a.深处] = fb.怪表点位;
           }
         }
       单机副本 QM_MOB_TABLE 没有「地点映射」数组，meta.未挂载=[] 且 mapping 19 条
       即全部已挂载，故 fb 取 mapping 首条的值（= 首个已挂载点位名），同源不写死数值。
       落点收窄：只把 out 里「查不到 points/mapping」的【值】替换成 fb，
       不新增 out 的【键】、不扩表、不改 engine、不改怪表文件。
       于是 15 个未挂表地点名（30 个地形 key：边缘+深处）从「回退野猪」变成
       「复用首个已挂载点位」；9 个已对上的保持原地点名；青茅山等非历练点仍
       不在 out 里，checked:false / 11 条合法回退明账不受影响。
       注：真源字面循环覆盖 40 片南疆区域（含青茅山核心区），本等价按单机既有
       48 块构造收窄，差异如实记进交付说明，不逐字复刻 40 片循环。 */
    var _T = window.QM_MOB_TABLE, _fb = null;
    if (_T && _T.mapping) {
      var _mk = Object.keys(_T.mapping);
      if (_mk.length) _fb = _T.mapping[_mk[0]];
    }
    if (_fb && _T && _T.points) {
      for (var _t in out) {
        var _v = out[_t];
        if (_T.points[_v] || _T.points[(_T.mapping || {})[_v]]) continue;
        out[_t] = _fb;
      }
    }
    return out;
  }
  window.QM_LOCAL_MOB_TILES = localMobTiles;   /* 验收探针 */
  window.QM_LOCAL_STATE_FN = localState;       /* 验收探针：本地态只读入口（补测驱动写回用） */
  /* M6：判完 → 写回 player → saveState → 同一次 tick emitFrame(snapshot) → render()
     全量重绘（面板 → 背包 → 地图 → 玉盘局部），顺序不能反。 */
  function commitLocal() {
    /* S3 / M3 §3.2：裁决 → saveState → 主 render() 全量 → 玉盘局部 → 地图增量，顺序不反。
       本地等价只走 snapshot 一种帧；真源 netlayer 的 type:'patch' 是差量内部帧
       （单机不启用），且不存在独立 progress 帧，progress 只在
       player.fight.progress / spar.progress 字段内。 */
    saveState();
    renderFrame(0);                                        /* 主 render 全量（面板/背包/地图） */
    try { if (typeof window.qm3jCraftRender === 'function') window.qm3jCraftRender(); }
    catch (e) { }                                          /* 玉盘局部重绘 */
    try { if (typeof window.QM_MM_REFRESH === 'function') window.QM_MM_REFRESH(false); }
    catch (e) { }                                          /* M5 地图增量通道，保留不删 */
    return true;
  }

  function tryLocalEncounter(from, to) {
    var E = window.ENGINE, L = localState(), st = S.state;
    if (!E || typeof E.encounter !== 'function' || !st || !from || !to) return null;
    var f = '', g = '';
    try {
      f = (E.tileWorld ? E.tileWorld(from.r, from.c) : '') || '草地';
      g = (E.tileWorld ? E.tileWorld(to.r, to.c) : '') || '草地';
    } catch (e) { return null; }
    L.encounterState = L.encounterState || { cd: 0, miss: 0 };
    var res;
    try {
      res = E.encounter(f, g, L.encounterState, Math.random, localMobTiles(),
                        (E.WORLD && E.WORLD.DEEP_TILES) || null);
    } catch (e) { return null; }
    L.encounterState.cd = res.cd;
    L.encounterState.miss = res.miss;
    L.lastEncounter = {
      fromTile: f, toTile: g, checked: !!res.checked, hit: !!res.hit,
      tier: res.tier || null, pity: !!res.pity, cd: res.cd, miss: res.miss,
      rateNormal: res.rateNormal, rateBoss: res.rateBoss,
      mobPoint: res.mobPoint || null, ts: Date.now()
    };
    /* M6：判完写回 player（snapshot 里 tile.boarCd / boarMiss 即对外口径） */
    var _pl = st && st.player;
    if (_pl) { _pl.boarCd = res.cd; _pl.boarMiss = res.miss; }
    traceLocal(L.moveTrace, { type: 'encounter_roll', hit: !!res.hit, tier: res.tier || null }, 40);
    if (res.hit) {
      var mob = mobFromTable(res.mobPoint, res.tier,
        (st && st.player && +st.player.hpMax) || 300);
      var kind = mob ? mob.name : (res.tier === 'boss' ? '野猪王' : null);
      startLocalBattle('encounter', kind, mob);
      traceLocal(L.moveTrace, { type: 'encounter_battle',
        kind: mob ? mob.name : (kind || '野猪'),
        mobPoint: res.mobPoint || null, source: mob ? mob.source : 'engine.makeEnemy/fallback' }, 40);
    }
    saveState();
    return L.lastEncounter;
  }
  window.QM_LOCAL_ENCOUNTER = tryLocalEncounter;   /* 验收探针 */
  /* offline-0.16 / B1：逐格路径 roll 的验收入口，可直接喂一条竹林路径 */
  window.QM_ROLL_PATH = function (path) { return rollPathEncounters(path); };

  var BATTLE_SKILLS = [
    { name:'月光蛊', cost:50, cooldown:1 },
    { name:'溪流蛊', cost:40, cooldown:1 },
    { name:'熊力蛊', cost:30, cooldown:2 },
    { name:'灵涎蛊', cost:30, cooldown:1 }
  ];
  var LOCAL_TALENTS = [
    { name:'甲等 · 元海充盈', sea:0.18, rate:0.018 },
    { name:'乙等 · 灵窍敏悟', sea:0.14, rate:0.015 },
    { name:'丙等 · 体魄强健', sea:0.12, rate:0.012 }
  ];

  function localState() {
    var st = S.state;
    if (!st) return defaultLocal();
    if (!st.local || typeof st.local !== 'object') st.local = defaultLocal();
    var L = st.local, d = defaultLocal();
    if (!L.completed || typeof L.completed !== 'object') L.completed = d.completed;
    if (!L.kai) L.kai = d.kai;
    if (!Array.isArray(L.kai.results)) L.kai.results = [];
    if (!Array.isArray(L.moveTrace)) L.moveTrace = [];
    if (!Array.isArray(L.intentTrace)) L.intentTrace = [];
    if (typeof L.kaiDone !== 'boolean') L.kaiDone = false;
    if (typeof L.battlePhase !== 'string') L.battlePhase = L.battle ? 'in_battle' : 'idle';
    if (typeof L.battleRounds !== 'number') L.battleRounds = 0;
    if (!Array.isArray(L.frameSummary)) L.frameSummary = [];
    if (!L.playerBase) L.playerBase = null;
    if (!L.lastSettlement) L.lastSettlement = null;
    if (!L.skillCd || typeof L.skillCd !== 'object') L.skillCd = {};
    /* offline-0.8 日结字段：导入老存档时按当前值补齐，接着累计而不是回到初始值 */
    if (typeof L.burnedDays !== 'number')
      L.burnedDays = Math.max(0, (100 - (+((st.player || {}).leftYears) || 60)) * 365);
    if (typeof L.lastSettledDay !== 'number')
      L.lastSettledDay = Math.floor(+((st.world || {}).days) || 1);
    if (!L.daySettlement) L.daySettlement = null;
    /* v0.1.8：老档 p.task → p.tasks 的运行时兜底（与 loadState 同一套规则） */
    if (st.player) {
      if (!Array.isArray(st.player.tasks)) {
        st.player.tasks = [];
        if (st.player.task && st.player.task.id) st.player.tasks.push(st.player.task);
      }
      if (st.player.tasks.length > MAX_TASKS)
        st.player.tasks = st.player.tasks.slice(0, MAX_TASKS);
    }
    /* v0.1.8：历史别名兜底统一交给 golden engine 的 tileName() / QM018_TILE()，
       本地不再写任何地名映射表；两条链分叉就此收口。 */
    if (st.tile && typeof st.tile.name === 'string') {
      try {
        var EW = window.ENGINE || {};
        var alias = (typeof window.QM018_TILE === 'function') ? window.QM018_TILE(st.tile.name)
                  : (typeof EW.QM018_TILE === 'function') ? EW.QM018_TILE(st.tile.name) : null;
        if (alias && alias !== st.tile.name) st.tile.name = alias;
        else if (typeof EW.tileName === 'function')
          st.tile.name = EW.tileName(st.tile.r, st.tile.c) || st.tile.name;
      } catch (e) { }
    }
    return L;
  }

  /* ================= offline-0.8：本地日结（游戏日 +1） =================
     公式全部取自同源 ENGINE：dailyExpGain / addExp / dailyRecover / canLevel /
     leftYears / zhenyuanMaxOf。不引入任何服务端帧；结算写回 state_v1，
     调用方随后 renderFrame(0) 让面板即时 render() 一次。
     初始档静态常量不变（100/100 血 · 50/50 真元 · 0/100 经验 · 60 寿元），
     不抄基准图那个第 58 年后期存档的 360/360、650/650。 */
  function dailyGainOf(p) {
    p = p || {};
    var E = window.ENGINE || {}, buff = (+p.expBuffDays || 0) > 0;
    if (E.dailyExpGain) return E.dailyExpGain(+p.expNeed || 100, +p.talentRate || 0.012, buff);
    return (+p.expNeed || 100) * (+p.talentRate || 0.012);
  }
  function settleOneDay(st, acc) {
    var p = st.player, E = window.ENGINE || {}, L = localState();
    var gain = dailyGainOf(p), beforeExp = +p.exp || 0;
    if (acc.days === 0) acc.expBefore = beforeExp;
    /* Q99/Q100：经验满后不再增加、不保留溢出；返回本次实际增加量 */
    var got = E.addExp ? E.addExp(p, gain) : (function () {
      var cap = +p.expNeed || 100, b = +p.exp || 0;
      p.exp = Math.min(cap, b + Math.max(0, gain)); return p.exp - b;
    })();
    /* Q51：每游戏日回血 + 回真元（同源 dailyRecover） */
    if (E.dailyRecover) E.dailyRecover(p, 1);
    if (+p.expBuffDays > 0) p.expBuffDays = Math.max(0, +p.expBuffDays - 1);
    /* 寿元：burnedDays 逐日累计，整数岁按同源 leftYears() 换算 */
    L.burnedDays = (+L.burnedDays || 0) + 1;
    if (E.leftYears) p.leftYears = E.leftYears(L.burnedDays, +p.lifeBonusDays || 0);
    /* 元海 / 空窍同源：只有 qiaoCap 是真实基数(>=100) 才用 zhenyuanMaxOf 重算，
       单机占位 qiaoCap=1 时保持 50/50 初始档，绝不把上限算成 0。 */
    if (E.zhenyuanMaxOf && (+p.qiaoCap || 0) >= 100)
      p.zhenyuanMax = E.zhenyuanMaxOf(+p.qiaoCap, +p.seaRatio || 0.12);
    p.canLevel = !!(E.canLevel ? E.canLevel(p) : ((+p.exp || 0) >= (+p.expNeed || 1)));
    acc.expGain += got; acc.days++;
    acc.expAfter = +p.exp || 0; acc.hpAfter = +p.hp || 0;
    acc.zhenyuanAfter = +p.zhenyuan || 0; acc.leftYears = +p.leftYears || 0;
    acc.burnedDays = L.burnedDays; acc.seaRatio = +p.seaRatio || 0.12;
    acc.qiaoCap = +p.qiaoCap || 1; acc.zhenyuanMax = p.zhenyuanMax != null ? +p.zhenyuanMax : 50;
    acc.talentRate = +p.talentRate || 0.012;
  }
  function maybeSettleDay() {
    var st = S.state;
    if (!st || !st.world || !st.player) return 0;
    var L = localState(), cur = Math.floor(+st.world.days || 1);
    if (typeof L.lastSettledDay !== 'number') L.lastSettledDay = cur;
    var n = cur - L.lastSettledDay;
    if (!(n > 0)) return 0;
    if (n > 365) n = 365;                    // 防止异常跳变一次结算过多
    var dayBefore = L.lastSettledDay;
    var acc = { days:0, expGain:0, expBefore:+st.player.exp || 0, expAfter:0,
      hpAfter:0, zhenyuanAfter:0, leftYears:0, burnedDays:0,
      seaRatio:0, qiaoCap:0, zhenyuanMax:0, talentRate:0 };
    for (var i = 0; i < n; i++) settleOneDay(st, acc);
    /* offline-0.16 / B5：委托随游戏日超时失效（明确提示，不静默） */
    try { expireTasks(n); } catch (e) { }
    L.lastSettledDay = cur;
    var ds = {
      type: 'day', dayBefore: dayBefore, dayAfter: cur, delta: acc,
      expGainPerDay: Math.round(dailyGainOf(st.player) * 1000) / 1000,
      playerBefore: { exp: acc.expBefore },
      playerAfter: { exp: acc.expAfter, leftYears: acc.leftYears, seaRatio: acc.seaRatio,
        qiaoCap: acc.qiaoCap, zhenyuanMax: acc.zhenyuanMax,
        talentRate: acc.talentRate, canLevel: !!st.player.canLevel },
      ts: Date.now()
    };
    L.daySettlement = ds;                    // 日结专用，不被战斗结算覆盖
    L.lastSettlement = ds;                   // 主界面态报告直接看到 type:'day'
    saveState();
    return n;
  }
  function localAdvanceDay(o) {
    var st = S.state;
    if (!st || !st.world) return true;
    var w = st.world, n = Math.max(1, +(o && o.days) || 1);
    w.days = Math.floor(+w.days || 1) + n;
    w.date = '单机 · 第 ' + Math.floor(w.days) + ' 天';
    maybeSettleDay();
    renderFrame(0);                          /* 面板即时 render() 一次 */
    return true;
  }

  function traceLocal(arr, o, cap) {
    try {
      arr.push({ t: Date.now(), type: String(o.type || ''), r: o.r, c: o.c });
      if (arr.length > cap) arr.shift();
    } catch (e) { }
  }
  /** v0.1.8：两特殊地块 r99c87 / r100c87 从 golden WORLD 读，不另写一份地名表。 */
  function specialTilesLocal() {
    var EW = window.ENGINE || {}, W = EW.WORLD || {}, out = {};
    try {
      var T = W.SPECIAL_TILES || W.specialTiles || W.TILES || {};
      out['99,87'] = T['99,87'] || null;
      out['100,87'] = T['100,87'] || null;
      if (typeof EW.tileName === 'function') {
        out['99,87'] = out['99,87'] || EW.tileName(99, 87) || null;
        out['100,87'] = out['100,87'] || EW.tileName(100, 87) || null;
      }
      /* offline-0.17：golden WORLD 没有 SPECIAL_TILES 表，tileName 对这两个
         坐标也返回空，所以旧实现永远 {"99,87":null,"100,87":null}。
         明账：这是「未生成」不是「未访问」。用同源 tileWorld() 兜底把实际
         地形名显示出来，至少能区分「是普通地形」与「读取失败」。 */
      if (typeof EW.tileWorld === 'function') {
        if (!out['99,87']) out['99,87'] = EW.tileWorld(99, 87) || null;
        if (!out['100,87']) out['100,87'] = EW.tileWorld(100, 87) || null;
      }
    } catch (e) { }
    return out;
  }
  /** 供 snapshotFrame() 下发：items 兼容旧渲染；tasks 按 v0.1.8 契约最多 3 条。 */
  /** 供 snapshotFrame() 下发：openBounty() 读 board.items 渲染 8 张本地榜。 */
  function boardFrame() {
    var L = localState(), pl = (S.state && S.state.player) || {};
    /* M4 §4：按转数（1~5）生成固定 6 张、玩家独立 seed；任务池仍是
       LOCAL_BOARD 8 条（0.5 起真机已通过的「悬赏可接取」不回滚），
       榜单只是按当前转数取 6 张展示，接取 / 在身 / 交差 / 发奖整链不变。 */
    var z = Math.max(1, Math.min(5, +pl.zhuan || 1));
    var seedStr = String(pl.nick || 'offline-1') + '|' + z;
    var seed = 0;
    for (var si = 0; si < seedStr.length; si++) seed = (seed * 31 + seedStr.charCodeAt(si)) >>> 0;
    var pool = LOCAL_BOARD.slice();
    /* 确定性洗牌（玩家独立 seed，不联网、不用 Math.random） */
    for (var pi = pool.length - 1; pi > 0; pi--) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      var pj = seed % (pi + 1), tmp = pool[pi]; pool[pi] = pool[pj]; pool[pj] = tmp;
    }
    var six = pool.slice(0, 6);
    return {
      items: six.map(function (x) {
        var y = {}; for (var k in x) y[k] = x[k];
        y.状态 = L.completed[x.id] ? '已完成' : '可接';
        y.转数档 = z;
        return y;
      }),
      /* M4：tasks[] 最多 taskCap=3（同源 LOCAL_BOARD.filter + slice），
         榜单 items 才是按转数洗出的固定 6 张；老档 p.task 由 loadState 迁移进 tasks。 */
      tasks: LOCAL_BOARD.filter(function (x) { return !L.completed[x.id]; })
        .slice(0, MAX_TASKS).map(function (x) {
          var y = {}; for (var k in x) y[k] = x[k];
          y.状态 = '可接'; y.转数档 = z; return y;
        }),
      key: 'offline-' + z, faction: '青茅山 · 本地榜', owner: 'offline-1',
      转数档: z, taskCap: MAX_TASKS,
      refresh: '本地悬赏榜 · 第 ' + z + ' 转档 · 固定 6 张 · 不联网、不自动换纸',
      total: six.length, 第一辑数: six.length, 第二辑数: 0
    };
  }
  function escLocal(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c];
    });
  }
  function localModal(title, html, binds) {
    try {
      if (typeof window.modal !== 'function') return false;
      window.modal(title, html);
      /* offline-0.17 / R1：不依赖 MutationObserver 的时序，开 modal 当场收起浮层。 */
      try { syncBarSuppression(); } catch (e) { }
      var box = document.getElementById('mBody');
      if (box && binds) binds(box);
      return true;
    } catch (e) { return false; }
  }
  function bindClose(box, sel) {
    box.querySelectorAll(sel || '[data-lclose]').forEach(function (b) {
      b.onclick = function () { if (window.closeModal) window.closeModal(); };
    });
  }
  /* offline-0.17 / R1：包装全局 modal / closeModal，任何一处开关都同步
     刷新浮层让位状态；原来只靠 body class 的 MutationObserver，真机上
     偶发「modal 已开但浮层还在」的一帧。包装不改原函数返回值。 */
  function installModalHooks() {
    if (window.QM_MODAL_HOOKS) return;
    window.QM_MODAL_HOOKS = true;
    try {
      var om = window.modal, oc = window.closeModal;
      if (typeof om === 'function') window.modal = function () {
        var r = om.apply(this, arguments);
        try { syncBarSuppression(); } catch (e) { }
        return r;
      };
      if (typeof oc === 'function') window.closeModal = function () {
        var r = oc.apply(this, arguments);
        try { syncBarSuppression(); } catch (e) { }
        return r;
      };
    } catch (e) { }
  }


  /* ================= offline-0.6 · A 类修法：本地战斗帧发生器 =================
     圈定结论：原战斗容器（#fightCard / #btStage / #btTrack / #actPanel / #btEnemyRow
     / #btAllyRow / #btLog / #track）与渲染函数（renderFight / renderBattleStage /
     actPanelBuild / btCardHTML / btFloat / btLogHTML / btTrackHTML / openBtUnit）
     全都在当前 client.html 里，一个字节都没被删。历史联机版服务端战斗帧就是
     m.type==='snapshot'，战斗状态挂在 player.fight；0.5 的本地 handler 从没构造过
     player.fight，而是用 modal() 弹了临时简版，所以原面板收不到帧序列 → 面板简陋、
     血条/真元/技能/伤害飘字/对手状态全看不见。故走 A，不执行 B（不从联机版抄 DOM）。

     本模块只做「本地帧发生器」：构造与联机版同形的 {type:'snapshot', player, world,
     tile, cfg, board, viewport} 对象，把 player.fight 填齐，逐帧交给既有
     window.QM_RENDER_FRAME → render() → renderFight()/renderBattleStage()。
     不创建任何连接对象、不恢复 sock / qm012Net / hello / pong / net_events /
     任何地址请求；附加的 offline 诊断字段不参与既有渲染分支。 */

  /* ---- 同一份字段契约：战斗帧、playerBase / playerNow / lastSettlement、
         Bug 报告、验收对照表全部由 contractSnapshot() 与这份清单生成 ---- */
  var FIELD_CONTRACT = {
    edition: appVersionLocal(),
    me: ['hp','hpMax','zhenyuan','zhenyuanMax','power','speed','zhuan',
         'equipped','skills','skillCd','waitingAction','progress.me'],
    opponent: ['name','hp','max','atk','speed','power','shield','statuses',
               'traits','skills','progress.e1'],
    battle: ['kind','round','battleRounds','units','logs','skillReady',
             'damage','taken','drop','waitingAction'],
    settlement: ['battleRounds','frameSummary','damage','taken','drop','win','ts'],
    note: '联机版 snapshot.player.fight 字段同形；单机无真实对手玩家，opponent 由 engine.makeEnemy 按历练点怪物表同源生成（profile 档）；未挂表地块按真源 fb 兜底复用首个已挂载点位，怪表完全缺失才回退野猪/野猪王'
  };

  function guSkillsLocal() {
    var out = [];
    try {
      var G = (window.ENGINE && window.ENGINE.GU_SKILLS) || {};
      for (var k in G) if (G.hasOwnProperty(k)) out.push(k);
    } catch (e) { }
    BATTLE_SKILLS.forEach(function (x) { if (out.indexOf(x.name) < 0) out.push(x.name); });
    return out;
  }
  function equippedLocal() {
    var p = (S.state && S.state.player) || {};
    if (Array.isArray(p.equipped) && p.equipped.length) return p.equipped.slice();
    return BATTLE_SKILLS.map(function (x) { return x.name; });
  }
  function skillsLocal() {
    var cd = localState().skillCd || {}, p = (S.state && S.state.player) || {};
    return equippedLocal().map(function (n) {
      var meta = null;
      BATTLE_SKILLS.forEach(function (x) { if (x.name === n) meta = x; });
      var sk = null;
      try { sk = (window.ENGINE && window.ENGINE.GU_SKILLS) ? window.ENGINE.GU_SKILLS[n] : null; } catch (e) { }
      return { name: n, cost: sk && sk.真元 ? sk.真元 : (meta ? meta.cost : 0),
               cooldown: +cd[n] || 0, ready: (+cd[n] || 0) <= 0,
               rank: sk && sk.转数 ? sk.转数 : 1,
               canCast: (function () {
                 try { return window.ENGINE && window.ENGINE.canCastGu ?
                   !!window.ENGINE.canCastGu(n, +p.zhuan || 1) : true; } catch (e) { return true; }
               })() };
    });
  }
  /** playerBase / playerNow / 战斗帧 me 侧字段：唯一来源。 */
  function contractSnapshot(state) {
    var st = S.state || {}, p = st.player || {}, L = localState(), b = L.battle;
    var s = state || {};
    var enemyHp = s.enemyHp != null ? s.enemyHp : (b ? b.hp : 0);
    var enemyMax = b ? b.hpMax : 0;
    var mob = (b && b.mob) || mobFallback('normal', 300) || {};
    return {
      hp: Math.max(0, Math.round(s.hp != null ? s.hp : (+p.hp || 100))),
      hpMax: Math.max(1, +p.hpMax || 100),
      zhenyuan: Math.max(0, Math.round(s.zy != null ? s.zy : (p.zhenyuan != null ? +p.zhenyuan : 50))),
      zhenyuanMax: Math.max(1, p.zhenyuanMax != null ? +p.zhenyuanMax : 50),
      power: +p.power || 12, speed: +p.speed || 10, zhuan: +p.zhuan || 1,
      equipped: equippedLocal(), skills: skillsLocal(),
      skillCd: Object.assign({}, L.skillCd || {}),
      waitingAction: !!s.waiting,
      progress: { me: +s.progressMe || 0, e1: +s.progressEnemy || 0 },
      opponent: {
        name: b ? b.enemy : (mob.name || '—'),
        hp: Math.max(0, Math.round(enemyHp)), max: Math.max(1, enemyMax || mob.max || 1),
        atk: mob.atk || 0, speed: mob.speed || 0, power: mob.power || mob.atk || 0,
        shield: mob.shield || 0, statuses: Object.assign({}, mob.statuses || {}),
        traits: (mob.traits || []).slice(), skills: [{ name:'扑击', cost:0, cooldown:0, ready:true }]
      },
      battleRounds: L.battleRounds || 0,
      damage: +s.damage || 0, taken: +s.taken || 0, drop: s.drop || null,
      battlePhase: L.battlePhase || 'idle'
    };
  }

  /* ---- 战斗单位与同形 snapshot 帧 ---- */
  function battleUnits(state) {
    var p = (S.state && S.state.player) || {}, L = localState(), b = L.battle || {};
    var s = state || {}, cd = L.skillCd || {};
    var mob = b.mob || mobFallback('normal', 300) || {};
    var meHp = Math.max(0, Math.round(s.hp != null ? s.hp : (+p.hp || 100)));
    var eHp = Math.max(0, Math.round(s.enemyHp != null ? s.enemyHp : (b.hp || 0)));
    var ally = {
      id: 'me', me: true, name: p.nick || '自测蛊师',
      hp: meHp, max: Math.max(1, +p.hpMax || 100),
      atk: +p.power || 12, power: +p.power || 12, speed: +p.speed || 10,
      zy: Math.max(0, Math.round(s.zy != null ? s.zy : (p.zhenyuan != null ? +p.zhenyuan : 50))),
      zyMax: Math.max(1, p.zhenyuanMax != null ? +p.zhenyuanMax : 50),
      shield: 0, statuses: Object.assign({}, s.statuses || {}),
      traits: [], cooldowns: Object.assign({}, cd),
      skills: skillsLocal()
    };
    var enemy = {
      id: 'e1', me: false, name: b.enemy || mob.name,
      hp: eHp, max: Math.max(1, b.hpMax || mob.max || 1),
      atk: mob.atk || 0, power: mob.power || mob.atk || 0, speed: mob.speed || 0,
      zy: 0, zyMax: 1, shield: mob.shield || 0,
      statuses: Object.assign({}, mob.statuses || {}),
      traits: (mob.traits || []).slice(), cooldowns: {},
      skills: [{ name:'扑击', cost:0, cooldown:0, ready:true }]
    };
    return [ally, enemy];
  }
  function battleFight(state, event) {
    var s = state || {}, L = localState(), b = L.battle || {};
    var us = battleUnits(s), pr = { me: +s.progressMe || 0, e1: +s.progressEnemy || 0 };
    var ready = skillsLocal().filter(function (x) { return x.ready && x.canCast; })
                             .map(function (x) { return x.name; });
    return {
      kind: b.kind || 'arena', units: us, progress: pr,
      logs: (s.logs || []).slice(-40), round: +s.round || 1,
      battleRounds: L.battleRounds || 0,
      skillReady: ready, damage: +s.damage || 0, taken: +s.taken || 0,
      drop: s.drop || null, win: !!s.win,
      waitingAction: !!s.waiting, localEvent: String(event || ''),
      fieldContract: FIELD_CONTRACT.edition
    };
  }
  /** 与联机版服务端帧同形：type/player/world/tile/cfg/board/viewport。
      仅追加 offline 诊断字段（既有 QM_RENDER_FRAME 分支不消费，不参与渲染）。 */
  function battleFrame(event, state, meta) {
    var st = S.state || {}, p = {}, cfg = {}, k;
    for (k in st.player) p[k] = st.player[k];
    for (k in st.cfg) cfg[k] = st.cfg[k];
    var s = state || {};
    p.hp = Math.max(0, Math.round(s.hp != null ? s.hp : (+st.player.hp || 100)));
    p.zhenyuan = Math.max(0, Math.round(s.zy != null ? s.zy : (st.player.zhenyuan != null ? +st.player.zhenyuan : 50)));
    p.power = +st.player.power || 12; p.speed = +st.player.speed || 10;
    p.zhuan = +st.player.zhuan || 1;
    p.equipped = equippedLocal();
    p.skillCd = Object.assign({}, localState().skillCd || {});
    p.waitingAction = !!s.waiting;
    p.fight = s.noFight ? null : battleFight(s, event);
    cfg.guSkills = guSkillsLocal();
    return {
      type: 'snapshot', player: p, world: st.world, tile: st.tile,
      cfg: cfg, board: boardFrame(), viewport: st.viewport, offline: true,
      /* 诊断附加：不参与既有渲染分支，仅用于 Bug 报告 / 每帧摘要核验 */
      offlineFrame: {
        event: String(event || ''), seq: (meta && meta.seq) || 0,
        round: +s.round || 1, ts: Date.now(), local: true,
        contract: FIELD_CONTRACT.edition,
        /* offline-0.9：两个原哑参数的消费值随帧透传，报告可直接核验 */
        comboWindowMs: (meta && meta.comboWindowMs) || comboWindowOf(),
        dropMultiplier: (meta && meta.dropMultiplier) || dropMultiplier(+s.round || 1)
      }
    };
  }

  /* ================= offline-0.7：战斗层特效消费 =================
     0.6 的 fxFlash / fxShake / fxWindup 只作用于 #mapGrid，进入 qm-battle 后
     #mapGrid 被 CSS 隐藏 → 战斗里看不见命中闪 / 抖动，且 attackWindupMs 从没
     被本地战斗 handler 调用，报告里恒为 0。这里统一在【战斗帧发生器】出口消费：
     同一份事件帧既进 frameSummary，也驱动 #fightCard 上的类名与飘字，
     逐项 bool 写进 fxConsumed 供 Bug 报告核验。 */
  function fxConsumedFresh() {
    return { windup:false, floatText:false, hitFlash:false,
             cameraShake:false, lowHpBurst:false };
  }
  function fxClass(fc, name, ms, cssVar) {
    if (!fc || !fc.classList) return;
    try {
      if (cssVar) fc.style.setProperty(cssVar, ms + 'ms');
      fc.classList.remove(name);
      void fc.offsetWidth;                 /* 强制重排，保证同回合内可重播 */
      fc.classList.add(name);
      setTimeout(function () { try { fc.classList.remove(name); } catch (e) { } }, ms);
    } catch (e) { }
  }
  function fxAnchor(rowId) {
    var row = null, card = null;
    try { row = document.getElementById(rowId); } catch (e) { }
    try { card = row && row.querySelector ? row.querySelector('.bt-card') : null; } catch (e) { }
    return { row:row, card:card || row };
  }
  /* offline-0.8：飘字锚点锁定在左半战场（58%），绝不飘到右半日志区；
     z-index 900 高于 fightCard(500) 但低于工具条；停留按联机版基准 floatTextMs。 */
  function battleFloatText(text, kind, fms, anchorEl) {
    if (typeof document === 'undefined' || !document.body || !document.createElement) return;
    var anchor = anchorEl;
    if (!anchor) {
      try { anchor = document.querySelector('#btEnemyRow .bt-card') ||
                     document.getElementById('btEnemyRow'); } catch (e) { }
    }
    var r = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
    if (!r) return;
    var f = document.createElement('div');
    f.className = 'bt-float ' + kind; f.textContent = text;
    try { f.style.setProperty('--qm-float-ms', fms + 'ms'); } catch (e) { }
    var vw = window.innerWidth || 1024, vh = window.innerHeight || 600;
    var x = Math.max(12, Math.min(Math.round(vw * 0.55), (r.left || 0) + (r.width || 120) / 2));
    var y = Math.max(20, Math.min(vh - 40, (r.top || 0) + 16));
    f.style.left = x + 'px'; f.style.top = y + 'px';
    try { document.body.appendChild(f); } catch (e) { return; }
    setTimeout(function () { try { if (f.remove) f.remove(); } catch (e) { } }, fms);
  }
  function consumeBattleFx(ev, sum) {
    var L = localState();
    if (!L.fxConsumed || typeof L.fxConsumed !== 'object') L.fxConsumed = fxConsumedFresh();
    var F = L.fxConsumed;
    var en = fxAnchor('btEnemyRow'), al = fxAnchor('btAllyRow');
    var wms = Math.max(16, +T.attackWindupMs || 260);
    var hms = Math.max(16, +T.hitFlashMs || 120);
    var sms = Math.max(16, +T.cameraShakeMs || 180);
    var fms = Math.max(200, +T.floatTextMs || 1100);
    if (ev === 'action') {
      A.fx.windupMs = wms;                 /* ← tuningConsumed.attackWindupMs 不再是 0 */
      F.windup = true;
      fxClass(al.row, 'qm-fx-windup', wms, '--qm-windup-ms');
    } else if (ev === 'damage') {
      A.fx.flashMs = hms; A.fx.shakeMs = sms;
      F.hitFlash = true; F.cameraShake = true; F.floatText = true;
      /* 我方出手 → 敌方卡闪 / 抖 / 飘伤害；我方受击 → 我方卡飘承伤 */
      fxClass(en.row, 'qm-fx-flash', hms, '--qm-flash-ms');
      fxClass(en.row, 'qm-fx-shake', sms, '--qm-shake-ms');
      if (+sum.damage > 0) battleFloatText('-' + (+sum.damage || 0), 'dmg', fms, en.card);
      if (+sum.taken > 0)  battleFloatText('-' + (+sum.taken || 0), 'dmg', fms, al.card);
    } else if (ev === 'enemy_hp' || ev === 'settle') {
      var mx = +sum.enemyMax || 1, hp = +sum.enemyHp || 0;
      if (hp > 0 && hp / mx <= 0.3) {      /* 残血爆发：敌方 ≤30% 触发，锚定敌方区 */
        F.lowHpBurst = true;
        fxClass(en.row, 'qm-fx-lowhp', 620, null);
      }
    }
  }

  /** 本地帧发生器公开入口：只把同形帧交给既有渲染入口，绝不建连接 / 发请求。 */
  function emitBattleFrame(frame) {
    if (!frame || frame.type !== 'snapshot') return false;
    emitFrame(frame, 0);
    var L = localState(), of = frame.offlineFrame || {}, f = frame.player && frame.player.fight;
    var u0 = f && f.units && f.units[0], u1 = f && f.units && f.units[1];
    var sum = {
      seq: of.seq || L.frameSummary.length + 1, event: of.event || '',
      round: of.round || 1, ts: of.ts || Date.now(),
      hp: u0 ? u0.hp : 0, hpMax: u0 ? u0.max : 0,
      zhenyuan: u0 ? u0.zy : 0, zhenyuanMax: u0 ? u0.zyMax : 0,
      power: u0 ? u0.power : 0, speed: u0 ? u0.speed : 0,
      enemy: u1 ? u1.name : '', enemyHp: u1 ? u1.hp : 0, enemyMax: u1 ? u1.max : 0,
      damage: f ? f.damage : 0, taken: f ? f.taken : 0,
      waiting: !!(frame.player && frame.player.waitingAction),
      skillReady: f ? (f.skillReady || []).slice() : [],
      drop: f ? f.drop : null, battleRounds: L.battleRounds || 0,
      /* offline-0.9：帧摘要带消费值，参数存在即被消费、不再哑 */
      comboWindowMs: of.comboWindowMs || comboWindowOf(),
      dropMultiplier: of.dropMultiplier != null ? of.dropMultiplier : dropMultiplier(of.round || 1)
    };
    L.frameSummary.push(sum);
    if (L.frameSummary.length > 200) L.frameSummary.shift();
    /* offline-0.7：事件帧在战斗层同步消费特效（逐项 bool 记账） */
    try { consumeBattleFx(of.event || '', sum); } catch (e) { }
    return true;
  }

  /* ---- battleRoundMs rAF 窗口：逐帧喂回，窗口结束立即停帧（沿用 0.4 补间口径） ----
     独立 BATTLE_ANIM，不写 A.history / A.last，保证移动动画诊断一字不污染。 */
  var BA = window.QM_BATTLE_ANIM = {
    running: false, animFrames: 0, frameTs: [], frameIntervalMs: 0,
    durationMs: 1400, history: [], last: null, stoppedIdle: true
  };
  function battleWindow(events, onDone) {
    var L = localState();
    if (!A.privacyOk || A.hidden || !events || !events.length) {
      /* 未同意隐私 / 页面隐藏：不发 rAF，同步落最后一帧后直接结束 */
      for (var q = 0; q < events.length; q++)
        emitBattleFrame(battleFrame(events[q].event, events[q].state, events[q]));
      finishBattleWindow(true, onDone);
      return;
    }
    cancelBattleWindow();
    /* offline-0.7：每回合独立窗口，7 个事件帧摊到 1400ms 内逐帧可见 */
    var duration = Math.max(240, +T.battleRoundMs || 1400);
    BA.running = true; BA.animFrames = 0; BA.frameTs = []; BA.durationMs = duration;
    BA.battleRoundMs = duration; BA.stoppedIdle = false;
    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    var total = events.length, sent = 0, id = null;
    function nowMs() { return (window.performance && performance.now) ? performance.now() : Date.now(); }
    function step() {
      if (A.hidden) { finishBattleWindow(true, onDone); return; }
      var now = nowMs(), prog = Math.min(1, (now - t0) / Math.max(1, duration));
      BA.animFrames++; BA.frameTs.push(now);
      /* offline-0.7：7 个事件帧按窗口时间摊开，窗口跑满 battleRoundMs 才收尾；
         不再用 sent>=total 提前退出（那会把一回合压成 6 帧一闪而过）。 */
      var want = Math.min(total, Math.max(1, Math.ceil(easeInOut(prog) * total)));
      while (sent < want) {
        var e = events[sent++];
        emitBattleFrame(battleFrame(e.event, e.state, e));
      }
      if (prog >= 1) { finishBattleWindow(false, onDone); return; }
      id = window.requestAnimationFrame ? window.requestAnimationFrame(step) : setTimeout(step, 16);
    }
    id = window.requestAnimationFrame ? window.requestAnimationFrame(step) : setTimeout(step, 16);
    BA._id = id;
  }
  function cancelBattleWindow() {
    if (BA._id != null) {
      try { if (window.cancelAnimationFrame) window.cancelAnimationFrame(BA._id); } catch (e) { }
      try { clearTimeout(BA._id); } catch (e) { }
      BA._id = null;
    }
  }
  function finishBattleWindow(aborted, onDone) {
    cancelBattleWindow();
    var iv = [], i, sum = 0;
    for (i = 1; i < BA.frameTs.length; i++) { iv.push(BA.frameTs[i] - BA.frameTs[i - 1]); sum += iv[i - 1]; }
    BA.frameIntervalMs = iv.length ? Math.round(sum / iv.length * 10) / 10 : 0;
    BA.running = false; BA.stoppedIdle = true;
    BA.last = { type:'battle', animFrames: BA.animFrames, durationMs: BA.durationMs,
                frameIntervalMs: BA.frameIntervalMs, aborted: !!aborted, ts: Date.now() };
    BA.history.push(BA.last); if (BA.history.length > 8) BA.history.shift();
    if (onDone) onDone(!!aborted);
  }

  /* ---- 回合事件序列：回合开始 / 出手 / 伤害 / 对手血量 / 技能可用态 / 结算 ----
     每帧自带完整 state 快照，帧内容与 frameSummary 一一对应。 */
  /* offline-0.9：消除哑参数。T.comboWindowMs / T.dropCurve 此前只出现在
     调参表与 prompt 文案里，没有任何运行时消费点（参数存在但没消费 = 哑引用）。
     现在：comboWindowMs 随战斗帧下发并在 frameSummary 记账；
     dropCurve 按回合序号取倍率作用于本地掉落表，结论可回流。 */
  function comboWindowOf() { return Math.max(16, +T.comboWindowMs || 420); }
  function dropMultiplier(round) {
    var c = (T.dropCurve && T.dropCurve.length) ? T.dropCurve : [1.00, 0.72, 0.50, 0.34];
    var i = Math.min(c.length - 1, Math.max(0, (+round || 1) - 1));
    return +c[i] || 1;
  }
  function battleRoundEvents(o) {
    var L = localState(), b = L.battle, st = S.state, p = st.player;
    if (!b || !p) return [];
    var seq = Array.isArray(o.seq) ? o.seq : [];
    var rest = !!o.rest, attack = o.attack !== false;
    var round = b.round;
    var dmg = rest ? 0 : (14 + ((round * 3) % 7) + seq.length * 6 + (attack ? 0 : -4));
    if (dmg < 0) dmg = 0;
    var taken = Math.max(1, (b.mob.atk || 6) - (rest ? 6 : 0));
    var hp0 = Math.max(1, +p.hp || 100), e0 = Math.max(0, b.hp);
    var hp1 = rest ? Math.min(+p.hpMax || 100, hp0 + 6) : Math.max(1, hp0 - taken);
    var e1 = Math.max(0, e0 - dmg);
    var zy0 = p.zhenyuan != null ? +p.zhenyuan : 50, zy1 = rest ? Math.min(p.zhenyuanMax != null ? +p.zhenyuanMax : 50, zy0 + 10)
      : Math.max(0, zy0 - (seq.length ? seq.length * 8 : 4));
    var win = e1 <= 0;
    var drop = win ? Object.assign({}, b.mob.drop || {}) : null;
    var base = [];
    /* 冷却递减；本回合释放的蛊置冷却 */
    var cd = Object.assign({}, L.skillCd || {});
    for (var k in cd) if (cd[k] > 0) cd[k]--;
    seq.forEach(function (n) {
      var meta = null; BATTLE_SKILLS.forEach(function (x) { if (x.name === n) meta = x; });
      cd[n] = meta ? meta.cooldown : 1;
    });
    L.skillCd = cd;
    var logs = (b.log || []).slice(-30);
    /* offline-0.9：comboWindowMs 真正随帧下发（此前是哑参数） */
    var comboMs = comboWindowOf();
    var dropMul = dropMultiplier(round);
    function push(event, s, note) {
      base.push({ event: event, seq: base.length + 1, note: note,
                  comboWindowMs: comboMs, dropMultiplier: dropMul,
                  state: Object.assign({
                    round: round, hp: hp0, zy: zy0, enemyHp: e0,
                    progressMe: 0, progressEnemy: 0, waiting: false,
                    damage: 0, taken: 0, drop: null, win: false,
                    comboWindowMs: comboMs, dropMultiplier: dropMul,
                    logs: logs.slice(), skillReady: [], statuses: {}
                  }, s) });
    }
    push('round_start', { progressMe: 8, progressEnemy: 6,
      logs: logs.concat(['第 ' + round + ' 回合 · 行动轨道开始']), waiting: false });
    push('action', { progressMe: 34, progressEnemy: 22,
      logs: logs.concat(['第 ' + round + ' 回合 · 行动轨道开始',
        rest ? '你选择调息，回复气血与真元' : ('你出手' + (seq.length ? '：' + seq.join('、') : '') + (attack ? ' + 普攻' : ''))]),
      waiting: false });
    push('damage', { hp: hp1, zy: zy1, enemyHp: e1, damage: dmg, taken: taken,
      progressMe: 62, progressEnemy: 48,
      logs: logs.concat(['第 ' + round + ' 回合 · 行动轨道开始',
        rest ? '你选择调息，回复气血与真元' : ('你出手' + (seq.length ? '：' + seq.join('、') : '') + (attack ? ' + 普攻' : '')),
        '造成 ' + dmg + ' 伤害，受到 ' + taken + ' 伤害']),
      waiting: false });
    push('enemy_hp', { hp: hp1, zy: zy1, enemyHp: e1, damage: dmg, taken: taken,
      progressMe: 78, progressEnemy: 66,
      logs: logs.concat(['第 ' + round + ' 回合 · 行动轨道开始',
        rest ? '你选择调息，回复气血与真元' : ('你出手' + (seq.length ? '：' + seq.join('、') : '') + (attack ? ' + 普攻' : '')),
        '造成 ' + dmg + ' 伤害，受到 ' + taken + ' 伤害',
        b.enemy + ' 气血 ' + e1 + ' / ' + b.hpMax]),
      waiting: false });
    var ready = skillsLocal().filter(function (x) { return x.ready && x.canCast; }).map(function (x) { return x.name; });
    push('skill_ready', { hp: hp1, zy: zy1, enemyHp: e1, damage: dmg, taken: taken,
      progressMe: 92, progressEnemy: 84, waiting: false,
      logs: logs.concat(['第 ' + round + ' 回合 · 行动轨道开始',
        rest ? '你选择调息，回复气血与真元' : ('你出手' + (seq.length ? '：' + seq.join('、') : '') + (attack ? ' + 普攻' : '')),
        '造成 ' + dmg + ' 伤害，受到 ' + taken + ' 伤害',
        b.enemy + ' 气血 ' + e1 + ' / ' + b.hpMax,
        '技能可用：' + (ready.length ? ready.join('、') : '全部冷却中')]),
      statuses: {} });
    push('settle', { hp: hp1, zy: zy1, enemyHp: e1, damage: dmg, taken: taken,
      progressMe: 100, progressEnemy: 100, waiting: !win, win: win, drop: drop,
      logs: logs.concat(['第 ' + round + ' 回合 · 行动轨道开始',
        rest ? '你选择调息，回复气血与真元' : ('你出手' + (seq.length ? '：' + seq.join('、') : '') + (attack ? ' + 普攻' : '')),
        '造成 ' + dmg + ' 伤害，受到 ' + taken + ' 伤害',
        b.enemy + ' 气血 ' + e1 + ' / ' + b.hpMax,
        '技能可用：' + (ready.length ? ready.join('、') : '全部冷却中'),
        win ? ('结算：' + b.enemy + ' 已击退，掉落 ' + JSON.stringify(drop)) : '结算：进入下一回合']),
      statuses: {} });
    return { events: base, result: {
      hp: hp1, zy: zy1, enemyHp: e1, damage: dmg, taken: taken,
      win: win, drop: drop, round: round, cd: cd
    } };
  }

  /* ---------- 本地战斗：原面板帧驱动（0.6 起不再弹简版 modal） ----------
     进入战斗只在 player 上挂 fight + 发 round_start 帧，既有 setInterval(160ms)
     会自动加 body.qm-battle，联机版原战斗面板（#fightCard.on 全屏 grid）原样出现。 */
  function startLocalBattle(src, kind, mobOverride) {
    var L = localState(), st = S.state;
    if (!st || !st.player) return;
    var hp = Math.max(1, +st.player.hp || 100);
    var mob = mobOverride || mobFallback(
      (kind === 'arena' || /野猪王|boss/i.test(String(kind || ''))) ? 'boss' : 'normal',
      +st.player.hpMax || 300);
    /* 引擎不可用时的防空对象：只保字段形状，不含任何第二份怪物数值表 */
    if (!mob) mob = { name: '野猪', hp: 90, max: 90, atk: 6, speed: 8, power: 6,
                      shield: 0, statuses: {}, traits: [], drop: null,
                      source: 'shape-only-fallback' };
    L.battle = {
      enemy: mob.name, hp: mob.hp, hpMax: mob.max || mob.hp, mob: mob,
      myHp: hp, round: 1, source: src || 'npc',
      kind: (src === 'task_event_start' ? 'task' : (kind === 'arena' ? 'arena' : 'npc')),
      taskId: (st.player.task && st.player.task.id) || null, log: []
    };
    L.battlePhase = 'in_battle'; L.battleRounds = 0;
    L.frameSummary = []; L.skillCd = {}; L.lastSettlement = null;
    L.fxConsumed = fxConsumedFresh();
    /* 与 frameSummary 同口径：开新战斗清空战斗窗口历史，不再混入上一场时间戳 */
    try { if (window.QM_BATTLE_ANIM) window.QM_BATTLE_ANIM.history.length = 0; } catch (e) { }
    try { if (window.QM_BATTLE_VIEW && window.QM_BATTLE_VIEW.back) window.QM_BATTLE_VIEW.back(); } catch (e) { }
    L.playerBase = contractSnapshot();          /* 初始基准对照表：与战斗帧同契约 */
    st.player.fight = battleFight({ round: 1, hp: hp, zy: st.player.zhenyuan != null ? +st.player.zhenyuan : 50,
      enemyHp: mob.hp, progressMe: 8, progressEnemy: 6, waiting: true,
      logs: ['第 1 回合 · ' + mob.name + ' 挡在前面，行动轨道开始'] }, 'round_start');
    st.player.waitingAction = true;
    saveState();
    /* 首帧：回合开始（同形 snapshot，逐帧喂回原渲染函数） */
    emitBattleFrame(battleFrame('round_start', {
      round: 1, hp: hp, zy: st.player.zhenyuan != null ? +st.player.zhenyuan : 50, enemyHp: mob.hp,
      progressMe: 8, progressEnemy: 6, waiting: true,
      logs: ['第 1 回合 · ' + mob.name + ' 挡在前面，行动轨道开始']
    }, { seq: 1 }));
  }
  /** 重新把行动面板喂一帧（技能可用态），不重建 DOM、不弹 modal。 */
  function showLocalBattle() {
    var L = localState(), b = L.battle, st = S.state;
    if (!b || !st || !st.player) return;
    emitBattleFrame(battleFrame('skill_ready', {
      round: b.round, hp: Math.max(1, +st.player.hp || 100),
      zy: st.player.zhenyuan != null ? +st.player.zhenyuan : 50, enemyHp: Math.max(0, b.hp),
      progressMe: 92, progressEnemy: 84, waiting: true,
      logs: (b.log || []).slice(-20).concat(['轮到你行动 · 技能位已刷新'])
    }, { seq: L.frameSummary.length + 1 }));
  }
  function battleLeave() {
    var L = localState(), st = S.state;
    try { if (window.QM_BATTLE_VIEW && window.QM_BATTLE_VIEW.back) window.QM_BATTLE_VIEW.back(); } catch (e) { }
    if (!st || !st.player) return true;
    var b = L.battle;
    L.lastSettlement = {
      type: 'battle', battleRounds: L.battleRounds || 0,
      frameSummary: L.frameSummary.slice(-60),
      damage: 0, taken: 0, drop: null, win: false, cancelled: true, ts: Date.now()
    };
    L.battle = null; L.battlePhase = 'settled';
    st.player.fight = null; st.player.waitingAction = false;
    saveState(); renderFrame(0);      /* 同形 snapshot 清 fight → 原面板自动收起 */
    localModal('战 斗', '<div class="kv">已撤退，未产生结算。</div>' +
      '<div style="margin-top:8px"><button class="mini" data-lclose>知道了</button></div>', bindClose);
    return true;
  }
  function settleBattle(res) {
    var L = localState(), st = S.state, b = L.battle;
    if (!b) return;
    var tid = b.taskId;
    if (st.player.task && st.player.task.id === tid) {
      st.player.task.done = true;
      if (st.player.task.event) st.player.task.event.done = true;
    }
    /* offline-0.16 / B5：同步在身任务数组，qm018 悬赏榜的「已打完」才读得到 */
    if (Array.isArray(st.player.tasks)) {
      st.player.tasks.forEach(function (t) {
        if (t && t.id === tid) { t.done = true; if (t.event) t.event.done = true; }
      });
    }
    /* offline-0.15：先算倍率，再把【全部】奖励一次性写回背包与存档。
       修复前只写 exp / stones，drop.材料 从来没进过 inventory，
       所以「结算弹了获得奖励、背包却空着、重进也没了」。 */
    var _mul = dropMultiplier(L.battleRounds || 1);
    if (res.drop && res.drop.元石) res.drop.元石 = Math.max(1, Math.round(res.drop.元石 * _mul));
    var _grant = grantLocal({
      经验: 12,
      元石: (res.drop && res.drop.元石) || 0,
      材料: (res.drop && res.drop.材料) || null
    }, 'battle', 'battle:' + (b.enemy || '') + ':' + (L.battleRounds || 0) + ':' + (b.source || '') + ':' + (b.round || 1));
    st.player.fight = null; st.player.waitingAction = false;
    L.battle = null; L.battlePhase = 'settled';
    L.lastSettlement = {
      type: 'battle', battleRounds: L.battleRounds || 0,
      frameSummary: L.frameSummary.slice(-60),
      comboWindowMs: comboWindowOf(), dropCurve: (T.dropCurve || []).slice(),
      dropMultiplier: _mul,
      damage: res.damage, taken: res.taken, drop: res.drop, win: true, ts: Date.now()
    };
    saveState(); renderFrame(0);
    var win = '<div class="kv" style="font-size:11px;line-height:1.9">战斗胜利 · <b>' +
      escLocal(b.enemy) + '</b> 已击退（共 ' + L.battleRounds + ' 回合）。<br>' +
      (tid ? '委托「' + escLocal((st.player.task && st.player.task.name) || '') +
        '」已标记完成，回悬赏榜「提交并领取奖励」结算。<br>' : '') +
      '伤害 ' + res.damage + ' · 承伤 ' + res.taken + ' · 掉落 ' +
      escLocal(JSON.stringify(res.drop || {})) + '<br>' +
      '已入背包：' + escLocal((_grant.added || []).join('、') || '无') +
      '<br>结算已写入本机存档，重进不丢。</div>' +
      '<div style="margin-top:9px;display:flex;gap:6px;flex-wrap:wrap">' +
      '<button class="mini" data-lclose>知道了</button>' +
      '<button class="mini" data-lreport>导出战斗态报告</button>' +
      (tid ? '<button class="mini" data-lopen>打开悬赏榜</button>' : '') + '</div>';
    localModal('战 斗 结 算', win, function (box) {
      bindClose(box);
      var o = box.querySelector('[data-lopen]');
      if (o) o.onclick = function () { window.QM_OFFLINE.intent({ type: 'bounty_open' }); };
      var rp = box.querySelector('[data-lreport]');
      if (rp) rp.onclick = function () { api.exportBugReport(); };
    });
  }
  /** 一次行动 = 6 类事件序列，220ms rAF 窗口逐帧喂回；窗口结束停帧。 */
  function localBattleAction(o) {
    if (typeof o === 'string') o = { act: o };
    if (!o || typeof o !== 'object') o = { act: 'attack' };
    var act = String(o.act || (o.rest ? 'rest' : (o.seq && o.seq.length ? 'cast' : 'attack')));
    var L = localState(), b = L.battle, st = S.state;
    if (!b || !st || !st.player) return true;
    if (act === 'close') { if (window.closeModal) window.closeModal(); return true; }
    if (act === 'flee' || act === 'leave') return battleLeave();
    var R = battleRoundEvents(o), res = R.result;
    if (!R.events.length) return true;
    /* 先把权威值落到本地快照，后续每帧 state 自带完整数值快照 */
    st.player.hp = res.hp; st.player.zhenyuan = res.zy;
    b.hp = res.enemyHp; b.round = res.round + 1;
    b.log = (b.log || []).concat(R.events[R.events.length - 1].state.logs.slice(-6));
    L.battleRounds = res.round; L.skillCd = res.cd;
    saveState();
    battleWindow(R.events, function () {
      if (res.win) { settleBattle(res); return; }
      /* 未分胜负：补一帧 skill_ready，把行动面板（技能位/冷却）交回玩家 */
      st.player.fight = battleFight({
        round: b.round, hp: res.hp, zy: res.zy, enemyHp: res.enemyHp,
        progressMe: 8, progressEnemy: 6, waiting: true,
        logs: (b.log || []).slice(-20)
      }, 'skill_ready');
      st.player.waitingAction = true;
      emitBattleFrame(battleFrame('skill_ready', {
        round: b.round, hp: res.hp, zy: res.zy, enemyHp: res.enemyHp,
        progressMe: 8, progressEnemy: 6, waiting: true,
        logs: (b.log || []).slice(-20)
      }, { seq: L.frameSummary.length + 1 }));
      saveState();
    });
    return true;
  }

  /* ---------- 悬赏榜：揭榜 / 交差 / 完成态 ---------- */
  function localBountyOpen() {
    /* offline-0.16 / B5：qm018 的 window.openBounty() 读
       QM3L_BOARD_OVERRIDE || me.board || window.board；单机三者全空，
       于是「本月 0 张 / 本月榜单：（空）」。每次开榜前刷新本地榜。 */
    try { syncBoardOverride(); } catch (e) { }
    try { if (typeof window.openBounty === 'function') { window.openBounty(); return true; } }
    catch (e) { }
    var L = localState(), h = '<div class="kv">本地悬赏榜 · 共 ' + LOCAL_BOARD.length + ' 张</div>';
    LOCAL_BOARD.forEach(function (x) {
      h += '<div class="kv" style="border-bottom:1px solid var(--line);padding:4px 0">' +
        '<b>' + escLocal(x.委托名) + '</b> · ' + escLocal(x.目标) + ' · 奖励 元石 ' + x.奖励元石 +
        ' · ' + (L.completed[x.id] ? '已完成' : '可接') + '</div>';
    });
    localModal('悬 赏 榜', h + '<div style="margin-top:8px"><button class="mini" data-lclose>关闭</button></div>', bindClose);
    return true;
  }
  function localAcceptTask(id) {
    var L = localState(), st = S.state, pl = st.player, x = null;
    LOCAL_BOARD.forEach(function (b) { if (b.id === id) x = b; });
    if (!x) return false;
    if (L.completed[id]) {
      localModal('悬 赏 榜', '<div class="kv">这张榜已完成过了，换一张吧。</div>' +
        '<div style="margin-top:8px"><button class="mini" data-lclose>关闭</button></div>', bindClose);
      return true;
    }
    /* offline-0.16 / B5：在身上限 3 条，不再只许 1 条 */
    try { syncBoardOverride(); } catch (e) { }
    pl.tasks = Array.isArray(pl.tasks) ? pl.tasks : [];
    if (pl.tasks.length >= MAX_TASKS) {
      localModal('悬 赏 榜', '<div class="kv">在身委托已满（最多同时 ' + MAX_TASKS +
        ' 条），先交差再揭新榜。</div>' +
        '<div style="margin-top:8px"><button class="mini" data-lclose>关闭</button></div>', bindClose);
      return true;
    }
    var t = {
      id: x.id, name: x.委托名, faction: '青茅山', remain: 5, done: false,
      辑: '第一辑', 转数档: 1,
      完成文本: '执事验过印记，榜纸揭下来了。', 提交物: [],
      reward: { 元石: x.奖励元石, 功绩: x.奖励功绩, 经验: x.经验 },
      event: { r: st.tile.r, c: st.tile.c + 2, tile: '空地', done: false }
    };
    pl.tasks.push(t);
    pl.task = t;                 /* 兼容既有 settleBattle / 单任务渲染 */
    L.taskId = id;
    saveState(); renderFrame(0);
    localModal('揭 榜 成 功', '<div class="kv" style="font-size:11px;line-height:1.9">' +
      '已接取 <b>' + escLocal(x.委托名) + '</b>（在身 ' + pl.tasks.length + '/' + MAX_TASKS + '）<br>' +
      '目标：' + escLocal(x.目标) +
      '<br>奖励：元石 ' + x.奖励元石 + ' · 功绩 ' + x.奖励功绩 + ' · 经验 ' + x.经验 +
      '<br>委托事件刷在 r' + st.tile.r + ' c' + (st.tile.c + 2) +
      '，打赢那一场即可回榜交差。</div>' +
      '<div style="margin-top:9px;display:flex;gap:6px;flex-wrap:wrap">' +
      '<button class="mini" data-levent>去打这一场</button>' +
      '<button class="mini" data-lboard>打开悬赏榜</button>' +
      '<button class="mini" data-lclose>关闭</button></div>', function (box) {
      bindClose(box);
      var e = box.querySelector('[data-levent]');
      if (e) e.onclick = function () { window.QM_OFFLINE.intent({ type:'task_event_start' }); };
      var b = box.querySelector('[data-lboard]');
      if (b) b.onclick = function () { window.QM_OFFLINE.intent({ type:'bounty_open' }); };
    });
    return true;
  }
  function localSubmitTask(taskId) {
    var L = localState(), st = S.state, pl = st.player, T = null;
    try { syncBoardOverride(); } catch (e) { }
    pl.tasks = Array.isArray(pl.tasks) ? pl.tasks : [];
    if (taskId) {
      for (var ti = 0; ti < pl.tasks.length; ti++)
        if (pl.tasks[ti] && pl.tasks[ti].id === taskId) { T = pl.tasks[ti]; break; }
    }
    if (!T) T = pl.task;
    if (!T || !T.done) {
      localModal('悬 赏 榜', '<div class="kv">' + (T ? '委托还没打完，先去触发委托事件。' : '手上没有可提交的委托。') +
        '</div><div style="margin-top:8px"><button class="mini" data-lclose>关闭</button></div>', bindClose);
      return true;
    }
    var rw = T.reward || {};
    /* 0.15 已接入 grantLocal，这里继续复用同一套入包链路 + 去重 */
    var _grant = grantLocal({
      元石: rw.元石, 功绩: rw.功绩, 经验: rw.经验,
      材料: T.奖励物品 || '兽骨×1'
    }, 'bounty', 'bounty:' + (T.id || 'unknown'));
    if (T.id) L.completed[T.id] = true;
    pl.tasks = pl.tasks.filter(function (q) { return q && q.id !== T.id; });
    pl.task = null; L.taskId = null;
    saveState(); renderFrame(0);
    localModal('交 差 结 算', '<div class="kv" style="font-size:11px;line-height:1.9">' +
      '委托「' + escLocal(T.name) + '」已提交。<br>元石 +' + (+rw.元石 || 0) +
      ' · 功绩 +' + (+rw.功绩 || 0) + ' · 经验 +' + (+rw.经验 || 0) +
      '<br>已入背包：' + escLocal((_grant.added || []).join('、') || '无') +
      '<br>完成态已写入本机存档，重复揭榜会提示已完成。</div>' +
      '<div style="margin-top:8px"><button class="mini" data-lclose>知道了</button></div>', bindClose);
    return true;
  }

  /* ---------- NPC / 怪格交互：弹面板或进战斗 ---------- */
  function localNpc(o) {
    var npc = String(o.npc || '寨中人'), tile = String(o.tile || '');
    if (npc.indexOf('悬赏执事') >= 0) { startLocalBattle('npc_interact', null); return true; }
    var talk = {
      '商铺掌柜':'兽骨、兽肉都按本地价挂着，不联网也能买。',
      '演武教头':'想练手？演武广场的闯关是本地演示战斗。',
      '学堂先生':'蛊经在图鉴里，152 张立绘都在本机。',
      '蛊师':'炉灶刚修好，炼化进度条这版不会再误弹了。',
      '酒保':'青竹酒两坛，押送的榜刚贴出去。',
      '店小二':'客房空着，本地快照不会同步给别人。',
      '家主':'后山瀑布夜里响得怪，榜上已经写了。',
      '守门家老':'寨墙不可通行，走寨门。'
    }[npc] || '本地演示内容，功能不再挂起。';
    var h = '<div class="kv" style="font-size:11px;line-height:1.9">' +
      escLocal(npc) + ' · ' + escLocal(tile) + '<br>' + escLocal(talk) +
      '<br><span style="color:var(--dim)">所有交互走 QM_OFFLINE.intent() 本地 handler，不依赖帧下发。</span></div>' +
      '<div style="margin-top:9px;display:flex;gap:6px;flex-wrap:wrap">' +
      '<button class="mini" data-lfight>切 磋（本地战斗）</button>' +
      '<button class="mini" data-lboard>查看悬赏榜</button>' +
      '<button class="mini" data-lclose>离 开</button></div>';
    localModal(escLocal(npc), h, function (box) {
      bindClose(box);
      var f = box.querySelector('[data-lfight]');
      if (f) f.onclick = function () { window.QM_OFFLINE.intent({ type:'battle_start', kind:'npc' }); };
      var b = box.querySelector('[data-lboard]');
      if (b) b.onclick = function () { window.QM_OFFLINE.intent({ type:'bounty_open' }); };
    });
    return true;
  }

  /* ---------- 开窍大典：复用 #kai 容器，首次进入 / 一转境界可触发 ---------- */

  /* ================= offline-0.18 / M1：开窍状态机按定稿重建 =================
     真源：engine.js L21409-21443（probOf / kaiStep / kaiSettle / seaOf / grade0）
           + server/index.js L2835-2851（每 tick 5 步、每轮归零、命中即停）
           + server/index.js L1463-1482（kaiqiao_pick 一次性写回 player）。
     与 0.17 的差异：不再固定 [4,8,12] 步、不再「每 4 步判一次」、
     不再「三次走完未点选自动取最优」——picked 初始 -1，done && picked<0
     才允许手点，任何一张都不默认选中。step<10 时 kaiSettle 给 sea=0，
     删掉「无资质配 0.08 元海」的本地兜底。 */
  function kaiState() {
    var L = localState(), pl = (S.state && S.state.player) || null;
    var k = L.kai;
    if (!k || typeof k !== 'object')
      k = L.kai = { round:0, step:0, results:[], picked:-1, done:false,
                    holding:false, settled:false };
    if (!Array.isArray(k.results)) k.results = [];
    if (typeof k.picked !== 'number') k.picked = -1;
    if (typeof k.round !== 'number') k.round = 0;
    if (typeof k.step !== 'number') k.step = 0;
    /* M6：写回 player.kai，golden 的 renderKai() 直接读 me.kai */
    if (pl) {
      var old = pl.kai || {};
      pl.kai = { round:k.round, step:k.step, results:k.results.slice(),
                 picked:k.picked, done:!!k.done, holding:!!k.holding,
                 settled:!!k.settled, grade:old.grade || null,
                 steps:old.steps || 0, sea:old.sea || 0,
                 seaText:old.seaText || '', pickedBy:k.pickedBy || null };
    }
    return k;
  }

  /* ================= S2 / 第 16 条：开窍礼盒 gift_open 本地等价 =================
     真源 server/index.js L1559-1569 逐字口径：
       const gi = (p.bag||[]).indexOf(GIFT_ITEM);  need(gi>=0)
       need(GIFT_POOL.includes(name), '该蛊不在一转可用列表')
       p.bag.splice(gi,1); grantGu(p,name,GIFT_ITEM); savePlayer(p); push(p)
     礼盒在【p.bag】不在 inventory；grantGu 顺带写 codexSeen，高转分流 guEggs。
     单机老档里若礼盒仍存在 pl.inventory['开窍礼盒']，仅作兼容兜底消耗，
     新档一律走 pl.bag，避免「真源背包契约」这处旧错注再带一遍。 */
  function localGiftOpen(o) {
    var L = localState(), st = S.state, pl = st && st.player;
    if (!pl) return true;
    var GIFT = '开窍礼盒';
    pl.bag = pl.bag || [];
    var gi = pl.bag.indexOf(GIFT);
    var legacy = 0;
    if (gi < 0) {                       /* 老档兜底：inventory 口径只消耗、不新发 */
      pl.inventory = pl.inventory || {};
      legacy = Number(pl.inventory[GIFT] || 0);
      if (legacy > 0) {
        pl.inventory[GIFT] = legacy - 1;
        if (pl.inventory[GIFT] <= 0) delete pl.inventory[GIFT];
      }
    }
    var have = (gi >= 0 ? pl.bag.filter(function (x) { return x === GIFT; }).length : legacy);
    if (!(have > 0)) { toastLocal('没有可用的' + GIFT); return true; }
    var name = String((o && (o.gu || o.name)) || '');
    var pool = (pl.giftPool && pl.giftPool.slice()) || giftPoolLocal();
    if (!name) name = pool[0] || '月光蛊';
    /* 真源 GIFT_POOL.includes(name) 校验：不在一转可用列表明确拒绝 */
    if (pool.indexOf(name) < 0) { toastLocal('该蛊不在一转可用列表'); return true; }
    if (gi >= 0) pl.bag.splice(gi, 1);
    /* grantGu 同源语义：所选蛊入 bag + 图鉴登记（高转蛊分流蛊卵，真源 L448-472） */
    pl.codexSeen = pl.codexSeen || [];
    if (pl.codexSeen.indexOf(name) < 0) pl.codexSeen.push(name);
    pl.bag.push(name);
    var gkey = 'gift:' + Date.now() + ':' + name;
    L.grantLog = L.grantLog || {};
    L.grantLog[gkey] = { source: 'gift_open', added: [name + '（蛊虫袋）', GIFT + '-1'], ts: Date.now() };
    L.lastGiftOpen = { gu: name, giftBefore: have, giftAfter: have - 1,
                       container: gi >= 0 ? 'bag' : 'inventory(legacy)', ts: Date.now() };
    try { window.QM_LOCAL_GIFT_LAST = L.lastGiftOpen; } catch (e) { }
    /* S3：裁决 → saveState → 同一拍 push(snapshot) → render() */
    commitLocal();
    toastLocal('礼盒开启：获得 ' + name + ' · ' + GIFT + ' 剩余 ' + (have - 1) + ' 个');
    return true;
  }
  window.QM_LOCAL_GIFT_OPEN = localGiftOpen;   /* 验收探针 */

  /* ================= S1 / 第 2 条定案：三条定时器 + 本地帧通道 =================
     T1 1000ms worldTick  : 开窍 5 步/tick（E.kaiStep）、日结、craft/refine 到期结算
                           真源 server/index.js L3258 setInterval(worldTick, 1000)
     T2   50ms 战斗·切磋  : E.battleTick → ready[0] → progress 溢出继承 → E.enemyTurn
                           真源 L2891 setInterval(..., 50)
     T3  200ms 移动逐格   : pathQueue.shift() 逐格 + E.passableWorldFor 硬拦
                           【实拉值，非注释推定】engine.js L68 CFG.MOVE_SEC = 0.2、
                           index.js L2957 }, CFG.MOVE_SEC * 1000)、
                           schema.json「移动.每格耗时 0.2 现实秒·锁定」、
                           设定口径 §8.1「0.2 秒一步」，四处互证。
     三者【不共用 tick】，但【共用本地唯一一条帧入口】commitLocal() → snapshot。
     下发口径精确版（中转仓实拉后更正）：真源 push(p) 只收 snapshot(p)，
     netlayer.pushFrame 对声明 patchCap 的客户端另发 type:'patch' 差量帧
     （首帧 full / 之后 ops+del，_lastSnap.player 为拷贝）；没有独立
     type:'progress' 帧，progress 始终在 player.fight.progress / spar.progress。
     单机不启用差量、无连接对象，本地等价只走 snapshot 一种帧，不造 progress 帧。
     主干 client.html 没有帧循环，帧全由本层 push。 */
  var LOCAL_TICKS = window.QM_LOCAL_TICKS = { t1: null, t2: null, t3: null, started: false, beats: { t1: 0, t2: 0, t3: 0 } };
  function localKaiHold(o) {
    var k = kaiState();
    if (k.done || k.picked >= 0) return true;
    /* 真源 index.js L1464：kaiqiao_hold 校验 p.phase === 'kaiqiao' && !p.kai.done */
    var _ph = (S.state && S.state.player && S.state.player.phase) || '';
    if (_ph !== 'kaiqiao') { needLocal(false, '当前不在开窍阶段'); return true; }
    k.holding = !(o && o.on === false);
    if (!k.holding) return true;                 /* 松手仅暂停 holding，不结算 */
    /* M1 驱动层：每一轮独立从 0 步起。归零从「结算当拍」移到「玩家重新按住」，
       否则结算后权威 step 立刻归 0，rAF 的 kaiVisual 还停在上一轮 20 步，
       软收敛把它往 0 拉 → 真机「结算后立即停止，然后从第一步重新走」。 */
    if (k.settled) { k.step = 0; k.settled = false; }
    kaiState(); saveState();
    /* 不再同步跑 5 步：由 T1 下一拍推进；1000/50/200 三条定时器与
       client.html qm013Feel 的 rAF 插值层都保留，不拿 1 秒 5 步当界面帧率。 */
    renderFrame(0);
    return true;
  }
  function invSnapSafe(pl) {
    var o = {};
    try { for (var k in (pl.inventory || {})) if (Number(pl.inventory[k]) > 0) o[k] = Number(pl.inventory[k]); }
    catch (e) { }
    return o;
  }
  window.QM_LOCAL_WORLD_TICK = worldTickLocal;   /* 验收探针：手动推进一拍 */

  /* T1 每拍：开窍推进 5 步 / 日结 / 合炼到期结算（按 world.days，同源 E.refineRoll） */
  function worldTickLocal() {
    var changed = false, L = localState(), k = kaiState(), st = S.state, pl = st && st.player, E = window.ENGINE;
    try {
      if (k && k.holding && !k.done && k.picked < 0) { localKaiStep(); changed = true; }
    } catch (e) { }
    try { if (maybeSettleDay() > 0) changed = true; } catch (e) { }
    /* 真源 index.js L793-829 settleCraftJobs / L464-479 settleRefining：
       按 world.days 到期 → 把发起时已裁定的 j.result 写成 lastCraftResult
       （主干 showResult L7591-7607 读 结果/产物/产物转数/产物类别 等字段），
       成功产物经 grantLocal 入背包；此前本段只写 {ok,rate,输出}，弹空结果。 */
    try {
      var jobs = (pl && Array.isArray(pl.craftJobs)) ? pl.craftJobs : [];
      for (var ji = jobs.length - 1; ji >= 0; ji--) {
        var j = jobs[ji];
        if (!j || j.untilDays == null || +st.world.days < +j.untilDays) continue;
        var r = j.result || {};
        var ok = (r.结果 === '成功') && !!r.产物;
        if (ok) {
          pl.bag = pl.bag || []; pl.bag.push(String(r.产物));
          var gk = 'craft_settle:' + (j.id || ji);
          grantLocal({ 材料: String(r.产物) + '×1' }, 'craft_settle', gk);
          L.grantLog = L.grantLog || {};
          L.grantLog[gk] = { source: 'craft_settle', added: [String(r.产物)], ts: Date.now() };
        }
        pl.lastCraftResult = {
          id: j.id || ('craft_' + ji), 结果: r.结果 || (ok ? '成功' : '失败'),
          产物: r.产物 || null, 产物转数: r.产物转数 || null,
          产物类别: r.产物类别 || null, 变体类型: r.变体类型 || 'none',
          数值: r.数值 || {}, 原型: r.原型 || null, 匹配度: r.匹配度 != null ? r.匹配度 : null,
          失败原因: r.失败原因 || '', 材料损失: r.材料损失 || '',
          ok: ok, rate: j.result && j.result.rate, ts: Date.now()
        };
        L.craftLog = L.craftLog || [];
        L.craftLog.push({ ts: Date.now(), phase: 'settled', jobId: j.id || ('craft_' + ji),
          recipe: j.recipe && j.recipe.输出蛊虫, success: ok, output: r.产物 || null,
          before: {}, afterInput: {}, after: invSnapSafe(pl), grantKey: j.id || ('craft_' + ji) });
        if (L.craftLog.length > 20) L.craftLog.shift();
        L.craftLast = L.craftLog[L.craftLog.length - 1];
        jobs.splice(ji, 1);
        changed = true;
      }
    } catch (e) { }
    try { if (settleRefiningLocal(pl, L)) changed = true; } catch (e) { }
    return changed;
  }
  /* T2 每拍：战斗进度条 0→100，走 engine.battleTick / enemyTurn / battleOver */
  function fightTickLocal() {
    var st = S.state, pl = st && st.player, E = window.ENGINE;
    if (!pl || !pl.fight || !pl.fight.running) return false;
    var f = pl.fight;
    f.progress = f.progress || {};
    var units = Array.isArray(f.units) ? f.units : [];
    if (!E || typeof E.battleTick !== 'function' || !units.length) return false;
    var ready = E.battleTick(units, f.progress);
    if (!ready || !ready.length) return true;   /* 未走满 100，仍推一帧 progress */
    var actor = ready[0];
    f.progress[actor] = Math.max(0, (f.progress[actor] || 0) - (E.CFG ? E.CFG.TRACK_MAX : 100));
    if (actor === 'me') {
      f.running = false; pl.waitingAction = true;
    } else {
      try {
        var enemy = units.find(function (u) { return u.id === actor; });
        if (enemy && typeof E.enemyTurn === 'function') {
          var r = E.enemyTurn({ units: units, player: pl, worldDays: st.world ? st.world.days : 1 }, enemy, Math.random);
          (r.logs || []).forEach(function (x) { });
          var me = units.find(function (u) { return u.id === 'me'; });
          if (me) pl.hp = me.hp;
          var over = (typeof E.battleOver === 'function') ? E.battleOver(units) : null;
          if (over && over.over) { f.running = false; pl.fight = f; settleBattle(over.win); }
        }
      } catch (e) { }
    }
    return true;
  }
  /* T3 每拍：移动逐格 200ms（实拉值：engine.CFG.MOVE_SEC=0.2 / index.js L2957） */
  function moveTickLocal() {
    var L = localState(), st = S.state, E = window.ENGINE;
    if (!L || !st || !Array.isArray(L.moveQueue) || !L.moveQueue.length) return false;
    var nxt = L.moveQueue.shift();
    if (!nxt) return false;
    try {
      if (E && typeof E.passableWorldFor === 'function' &&
          !E.passableWorldFor(st.player, nxt.r, nxt.c, false)) {
        L.moveQueue = [];                 /* 身份硬拦层：拦住即清空路径 */
        return true;
      }
    } catch (e) { }
    st.tile = { r: nxt.r, c: nxt.c, name: nxt.name || (st.tile && st.tile.name) || '' };
    try { if (E && typeof E.viewportOf === 'function') st.viewport = E.viewportOf(nxt.r, nxt.c); } catch (e) { }
    try { tryLocalEncounter(st.tile, nxt); } catch (e) { }
    return true;
  }
  function startLocalTicks() {
    if (LOCAL_TICKS.started) return;
    LOCAL_TICKS.started = true;
    LOCAL_TICKS.t1 = setInterval(function () {
      LOCAL_TICKS.beats.t1++;
      var ch = false; try { ch = worldTickLocal(); } catch (e) { }
      /* 哪条定时器裁决，就在那拍末尾 push 一帧走原样 render 链路（S3） */
      if (ch) commitLocal();
    }, 1000);
    LOCAL_TICKS.t2 = setInterval(function () {
      LOCAL_TICKS.beats.t2++;
      var ch = false; try { ch = fightTickLocal(); } catch (e) { }
      if (ch) commitLocal();
    }, 50);
    LOCAL_TICKS.t3 = setInterval(function () {
      LOCAL_TICKS.beats.t3++;
      var ch = false; try { ch = moveTickLocal(); } catch (e) { }
      if (ch) commitLocal();
    }, 200);
  }
  window.QM_LOCAL_START_TICKS = startLocalTicks;

  function localKaiOpen() {
    var L = localState();
    if (L.kaiDone) {
      /* offline-0.17 / R2：礼成后连开窍页都不进，强制回主界面并隐藏入口。 */
      try { localKaiLeave(false); } catch (e) { }
      try { syncKaiEntry(); } catch (e) { }
      localModal('开 窍 大 典',
        '<div class="kv">开窍大典礼成，天赋已定，不可重刷。<br>' +
        '最终天赋 <b>' + escLocal((S.state.player.kai || {}).grade || '—') + '</b> · 元海 ' +
        ((S.state.player.seaRatio || 0) * 100).toFixed(1) + '% · ' +
        ((S.state.player.kai || {}).steps || 0) + ' 步。</div>' +
        '<div style="margin-top:8px"><button class="mini" data-lclose>关闭</button></div>', bindClose);
      return true;
    }
    /* M1 §1.1：三次走完但 picked<0 时不封盘、不默认选中任何一张，
       保持三张候选完整可见可点；「礼成」只在玩家手点 kaiqiao_pick 后发生。 */
    try { kaiState(); } catch (e) { }
    window.QM_LOCAL_KAI_ACTIVE = true;
    try {
      document.body.classList.remove('qm-phase-world');
      document.body.classList.add('qm-phase-kai');
    } catch (e) { }
    /* offline-0.15：client.html 的 syncPhase() 每 120ms 按 window.me.phase
       toggle body class；只改 class 会被它在下一次 tick 覆盖回 world，
       导致「自动触发了但 CSS 压缩/隐藏规则没生效」。这里同步权威 phase。 */
    try { if (S.state && S.state.player) S.state.player.phase = 'kaiqiao'; } catch (e) { }
    try { if (window.me) window.me.phase = 'kaiqiao'; } catch (e) { }
    renderLocalKai();
    return true;
  }
  function renderLocalKai() {
    var L = localState(), k = L.kai;
    var el = document.getElementById('kai'); if (!el) return;
    el.style.display = 'block';
    var w = document.getElementById('world'); if (w) w.style.display = 'none';
    var round = document.getElementById('kaiRound'), stat = document.getElementById('kaiStat'),
        res = document.getElementById('kaiResults'), hold = document.getElementById('hold');
    if (round) round.textContent = k.done ? '三次已走完 · 请选一个天赋'
      : ('第 ' + Math.min(k.round + 1, 3) + ' / 3 次');
    /* offline-0.17 R3：#kaiStat 的 <b> 步数由 client.html qm013Feel 的 rAF
       连续插值独占（KAI_STEP_PER_SEC=5 / KAI_SOFT=0.28），主干 renderKai 已被
       它包装覆盖。此前本函数每拍 innerHTML 整块重写，把插值值盖回权威 5 步 →
       一跳一跳 + 结算后倒回第一步。现在只追加说明与按钮，不碰 <b>。 */
    if (stat && !document.getElementById('kaiLocalNote')) {
      var note = document.createElement('span');
      note.id = 'kaiLocalNote';
      note.setAttribute('style', 'color:var(--dim);font-size:9px;display:block;margin-top:4px');
      note.innerHTML = '按住「前进」本地连续插值（rAF），松手软收敛；权威裁决 1 秒 5 步 · 三次走完手点一张，不默认选中。' +
        '<button class="mini" id="kaiLeaveLocal" style="margin-left:6px">返回青茅山（稍后再来）</button>';
      stat.appendChild(note);
    }
    if (res) {
      res.innerHTML = '';
      for (var i = 0; i < 3; i++) {
        var d = document.createElement('div'), r = k.results[i];
        if (!r) { d.className = 'res empty'; d.textContent = '天赋 ' + (i + 1) + ' · 未结算'; }
        else {
          d.className = 'res' + (k.picked === i ? ' on' : '');
          d.innerHTML = '<div class="lb">天赋 ' + (i + 1) + ' · 强度 ' + escLocal(r.grade || r.name) + '</div><div class="g">' + escLocal(r.name) +
            '</div><div class="s">' + r.steps + ' 步 · 元海 ' + (r.sea * 100).toFixed(1) + '%</div>';
          (function (idx) {
            d.onclick = function () { window.QM_OFFLINE.intent({ type:'kaiqiao_pick', index:idx }); };
          })(i);
        }
        res.appendChild(d);
      }
    }
    if (hold) { hold.disabled = k.done;
      hold.textContent = k.done ? '已 走 完' : '长 按 前 进（每 0.2 秒一步 · 松手暂停）'; }
    var lv = document.getElementById('kaiLeaveLocal');
    if (lv) lv.onclick = function () { window.QM_OFFLINE.intent({ type:'kai_leave' }); };
  }
  /* offline-0.17 / R2：把三次结算「封盘」成最终天赋。
     口径：三张卡是三次结算的候选，玩家可点任意一张（仍是「选一个」）；
     若三次走完未点选就离开 / 重进 / 触发 kai_open，自动取 steps 最大
     （品阶最高）的一条，绝不默认取第 0 条把「丁等」覆盖成「无资质」。
     picked 语义：-1 = 未选；0..2 = 最终采用的结果索引；
     pickedBy = 'user' | 'auto-best' | null。 */
  /* M1 §1.2 写回一步：kaiqiao_pick 一次性写
     aptitude / seaRatio / talentRate / phase → recalcStats → saveState。
     R3：qiaoCap 改按真源 E.levelStats(zhuan,xiao) 接成长规则（见函数内），
     不加 ≥50 保底；真元上限 = 空窍容量 × 元海占比。 */
  function localKaiPick(i) {
    var L = localState(), k = kaiState(), st = S.state, pl = st && st.player, E = window.ENGINE;
    if (!k.done || k.picked >= 0 || !pl) return true;          /* M1：done && picked<0 才允许 */
    if (!(typeof i === 'number' && isFinite(i) && i >= 0 && i < k.results.length))
      return true;                                             /* 无效序号明确拒绝，不默认取 0 */
    var r = k.results[i];
    k.picked = i; k.pickedBy = 'user';
    var grade = r.name || r.grade || '无资质';
    var sea = Number(r.sea) || 0;                               /* step<10 时 kaiSettle 给 0 */
    var cfgT = (E && E.CFG && E.CFG.TALENT_DAILY) || {};
    var rate = cfgT[grade] != null ? cfgT[grade] : 0;
    /* 第五节②：写回【前】的人物面板实际值，必须在四字段赋值之前采样，
       否则 delta.* 恒为 0，真机仍判不出「天赋写回是否贯通」。 */
    var _twBefore = { aptitude: pl.aptitude, seaRatio: pl.seaRatio,
      talentRate: pl.talentRate, zhenyuanMax: pl.zhenyuanMax,
      qiaoCap: pl.qiaoCap, hpMax: pl.hpMax, power: pl.power, speed: pl.speed };
    pl.aptitude = grade; pl.seaRatio = sea; pl.talentRate = rate; pl.phase = 'world';
    /* offline-0.17 R3：qiaoCap 按真源接上成长规则，不再恒 1。
       engine.js L58 QIAO_BASE=1000、L60 QIAO_BIG=2.2、L21455 levelStats(zhuan,xiao)
       → qiaoCap / hpMax / speed / power 四项原子重算；
       index.js L386-392 recalcStats(p) 同款四项 → E.zhenyuanMaxOf(qiaoCap, seaRatio)
       → L1479 hp、zhenyuan 满值；schema.json L611-612「真元上限 = 空窍容量 ×
       元海占比，空窍容量按转数/小境界取值」。
       真机 qiaoCap=1 → round(1×0.4)=0 把真元/技能/合炼整条玩法链锁死，
       按用户拍板接真源；不加「≥50 保底」（第 4 条定案不变）。
       内容值变化如实导出：一转初阶 qiaoCap 1→1000、hpMax 100→300、
       power 12→50、speed 10（不变），丙等 0.4 → zhenyuanMax 400。 */
    var _ls = (E && typeof E.levelStats === 'function')
      ? E.levelStats(Number(pl.zhuan) || 1, Number(pl.xiao) || 0) : null;
    if (_ls) {
      pl.qiaoCap = _ls.qiaoCap; pl.hpMax = _ls.hpMax;
      pl.speed = _ls.speed;     pl.power = _ls.power;
    }
    var qiaoCap = Number(pl.qiaoCap) || 1;
    var zyMax = (E && typeof E.zhenyuanMaxOf === 'function')
      ? E.zhenyuanMaxOf(qiaoCap, sea) : Math.round(qiaoCap * sea);
    pl.zhenyuanMax = Math.round(zyMax);
    pl.zhenyuan = pl.zhenyuanMax;   /* 真源 L1479 满值 */
    pl.hp = Number(pl.hpMax) || 100;
    pl.kai = { done:true, picked:i, pickedBy:'user', grade:grade,
               steps:Number(r.steps) || 0, sea:sea,
               seaText:(E && typeof E.seaText === 'function') ? E.seaText(sea) : '',
               results:k.results.slice() };
    L.kaiDone = true;
    /* 第五节②：写回前后实际值 + delta.seaRatio，供真机 Bug 报告直接判天赋写回。
       playerBase / playerNow 是战斗单位契约，kaiProgress.results 是候选值，
       三者都不能替代这份「人物面板写回」判据。 */
    L.talentWriteback = {
      picked: i, pickedBy: 'user', candidateSteps: Number(r.steps) || 0,
      source: 'index.js kaiqiao_pick L1469-1482 + recalcStats L386-392 + engine.zhenyuanMaxOf',
      before: _twBefore,
      after: { aptitude: pl.aptitude, seaRatio: pl.seaRatio,
               talentRate: pl.talentRate, zhenyuanMax: pl.zhenyuanMax,
               qiaoCap: pl.qiaoCap, hpMax: pl.hpMax, power: pl.power, speed: pl.speed },
      delta: { seaRatio: (pl.seaRatio || 0) - (_twBefore.seaRatio || 0),
               talentRate: (pl.talentRate || 0) - (_twBefore.talentRate || 0),
               zhenyuanMax: (pl.zhenyuanMax || 0) - (_twBefore.zhenyuanMax || 0) },
      /* index.js kaiqiao_pick L1469-1482 + recalcStats L386-392 的字段清单与顺序。
         applied=本轮真实写入；content-value-kept=单机按「内容值允许不同」保留初始档，
         未调 E.levelStats 覆盖，差异如实导出，不伪造同源数值。 */
      recalcStatsFields: [
        { key:'kai.picked',   at:'L1475', value:i,            applied:true },
        { key:'aptitude',     at:'L1476', value:pl.aptitude,   applied:true },
        { key:'seaRatio',     at:'L1476', value:pl.seaRatio,   applied:true },
        { key:'talentRate',   at:'L1477', value:pl.talentRate, applied:true },
        { key:'phase',        at:'L1478', value:pl.phase,      applied:true },
        { key:'qiaoCap',      at:'L388',  value:pl.qiaoCap,    applied:true,  via:'E.levelStats(zhuan,xiao).qiaoCap' },
        { key:'hpMax',        at:'L389',  value:pl.hpMax,      applied:true,  via:'E.levelStats(zhuan,xiao).hpMax' },
        { key:'speed',        at:'L389',  value:pl.speed,      applied:true,  via:'E.levelStats(zhuan,xiao).speed' },
        { key:'power',        at:'L389',  value:pl.power,      applied:true,  via:'E.levelStats(zhuan,xiao).power' },
        { key:'zhenyuanMax',  at:'L390',  value:pl.zhenyuanMax,applied:true,  via:'E.zhenyuanMaxOf(qiaoCap, seaRatio)' },
        { key:'hp',           at:'L1480', value:pl.hp,         applied:true },
        { key:'zhenyuan',     at:'L1480', value:pl.zhenyuan,   applied:true },
        { key:'savePlayer',   at:'L1482', value:'saveState()', applied:true }
      ],
      engineSeaOfCandidate: (E && typeof E.seaOf === 'function')
        ? E.seaOf(Number(r.steps) || 0) : null,
      ts: Date.now()
    };
    saveState();
    /* 礼盒走 0.15 已修好的同一入包链路，固定 key → 只发一次 */
    var _grant = grantLocal({
      礼盒: pl.giftItem || '开窍礼盒',
      蛊虫: (pl.giftPool && pl.giftPool[0]) || '月光蛊'
    }, 'kai', 'kai:once');
    localKaiLeave(false);
    var pk = pl.kai;
    localModal('开 窍 大 典 · 礼 成', '<div class="kv" style="font-size:11px;line-height:1.9">' +
      '天赋强度判定：<b>' + escLocal(pk.grade) + '</b>（' + pk.steps + ' 步' +
      (pk.seaText ? ' · ' + pk.seaText : '') + '）<br>' +
      '最终采用：第 ' + (i + 1) + ' 张候选（共 ' + k.results.length + ' 张 · 玩家点选）<br>' +
      '元海 ' + (pk.sea * 100).toFixed(1) + '% · 天赋日增 ' +
      (rate * 100).toFixed(1) + '%<br>' +
      '礼成赐物：' + escLocal((_grant.added || []).join('、') || '无') +
      '<br>结果已写入本机存档与人物面板，开窍不可重刷。</div>' +
      '<div style="margin-top:8px"><button class="mini" data-lclose>返回青茅山</button></div>', bindClose);
    return true;
  }
  /* M1 §1.2 驱动层：一个 worldTick 跑 5 步；每轮独立从 0 步起；
     rng() < probOf(n) 才 step+1，否则 failed 停步 → kaiSettle 产出该轮候选；
     round++，round>=3 时 done=true。绝不写成「结算概率」。 */
  function localKaiStep() {
    var L = localState(), k = kaiState(), E = window.ENGINE;
    if (k.done || k.picked >= 0) return true;
    /* 尊重松手：结算时 k.holding=false 必须保持，不能每拍无条件强置 true。
       worldTickLocal 已判 k.holding && !k.done && k.picked<0 才调用本函数。 */
    if (!k.holding) return true;
    for (var i = 0; i < 5 && !k.done; i++) {
      var one = (E && typeof E.kaiStep === 'function')
        ? E.kaiStep({ step: k.step }, Math.random)
        : { step: k.step + 1, failed: false, capped: (k.step + 1) >= 50 };
      k.step = Number(one.step != null ? one.step : k.step);
      if (one.failed || one.capped) {
        var se = (E && typeof E.kaiSettle === 'function')
          ? E.kaiSettle(k.step, one.capped ? '50 步封顶'
                        : '按已走到 ' + k.step + ' 步结算')
          : { steps: k.step, name: '无资质', sea: 0, reason: '本地兜底' };
        /* 反例修正：sea 只取 kaiSettle 的结果，step<10 一律 0，不另配默认元海 */
        k.results[k.round] = { name: se.name, grade: se.name,
                               steps: Number(se.steps) || 0, sea: Number(se.sea) || 0,
                               reason: se.reason || '' };
        k.round++; k.settled = true; k.holding = false;
        k.done = k.round >= 3;
        break;
      }
    }
    k.lastRoll = { step: k.step, round: k.round, holding: !!k.holding };
    kaiState();                 /* 写回 player.kai 供 golden renderKai() 读 */
    saveState();
    renderFrame(0);             /* 主 render() 全量重绘（含 renderKai） */
    renderLocalKai();           /* 单机层补「返回青茅山」与长按按钮文案，后画不被覆盖 */
    return true;
  }
  function localKaiLeave(notify) {
    /* M1：未点选不封盘，离开只暂停；重进仍是三张候选、picked=-1。 */
    try { kaiState(); } catch (e) { }
    window.QM_LOCAL_KAI_ACTIVE = false;
    try {
      document.body.classList.remove('qm-phase-kai');
      document.body.classList.add('qm-phase-world');
    } catch (e) { }
    try { if (S.state && S.state.player) S.state.player.phase = 'world'; } catch (e) { }
    try { if (window.me) window.me.phase = 'world'; } catch (e) { }
    var el = document.getElementById('kai'); if (el) el.style.display = 'none';
    var w = document.getElementById('world'); if (w) w.style.display = 'block';
    try { syncBarSuppression(); } catch (e) { }
    renderFrame(0);
    saveState();     /* A2：开窍进度 / kaiDone 随返回一起落盘 */
    try { syncKaiEntry(); } catch (e) { }
    if (notify) localModal('开 窍 大 典',
      '<div class="kv">已返回青茅山。未礼成前可从<b>玩家面板「开 窍 大 典」</b>' +
      '按钮再触发（反馈浮层里也保留了一份入口）；礼成后入口自动隐藏，不可重刷。</div>' +
      '<div style="margin-top:8px"><button class="mini" data-lclose>关闭</button></div>', bindClose);
    return true;
  }


  /* ================= offline-0.16 · A1：全屏 / 模态流程让位 ================= */
  function syncBarSuppression() {
    try {
      var b = document.body; if (!b) return;
      var modal = document.getElementById('modal'),
          big = document.getElementById('bigMap'),
          kai = document.getElementById('kai'),
          km = document.getElementById('kmQiao');
      /* 只认 class .on / inline display:block，不用 getComputedStyle 兜底：
         未显式打开的元素在部分 WebView / jsdom 里 computed display 可能是
         block，会把 suppressed 永久置 true —— 关了 modal 浮层也回不来。 */
      var isOn = function (x) {
        if (!x) return false;
        if (x.classList && x.classList.contains('on')) return true;
        var sd = x.style && x.style.display;
        return !!(sd && sd !== 'none');
      };
      var active =
        isOn(modal) || isOn(big) || isOn(kai) || isOn(km) ||
        b.classList.contains('qm-phase-kai') ||
        b.classList.contains('qm-battle');
      b.classList.toggle('qm-bar-suppressed', !!active);
      /* 浮层本体：硬关注音/伪元素残留 + 不透明 + 独立合成层（双保险） */
      try { cleanBarLayer(); } catch (e) { }
    } catch (e) { }
  }
  function cleanBarLayer() {
    var bar = document.getElementById('qmOfflineBar'); if (!bar) return;
    try {
      bar.style.background = '#0a1216';
      bar.style.opacity = '1';
      bar.style.zIndex = '120';
      bar.style.transform = 'translate3d(0,0,0)';
      bar.style.setProperty('-webkit-transform', 'translate3d(0,0,0)');
      bar.style.setProperty('contain', 'paint');
      bar.querySelectorAll('rt,[data-py],[data-pinyin]').forEach(function (x) {
        x.style.display = 'none';
      });
      bar.querySelectorAll('button').forEach(function (x) {
        x.style.textShadow = 'none';
        x.style.setProperty('-webkit-text-stroke', '0');
      });
    } catch (e) { }
    /* 展开态 clamp 到视口右侧，不再停在地图正中压住「可做 / 动作」输入框；
       折叠态、拖动记忆、位置记忆全部保留。 */
    try {
      if (!bar.classList.contains('qm-bar-folded')) {
        var vw = window.innerWidth || 800, w = bar.offsetWidth || 300;
        var L = parseFloat(bar.style.left);
        if (isFinite(L)) {
          var maxL = Math.max(8, vw - w - 8);
          if (L > maxL) bar.style.left = maxL + 'px';
          if (L < 0) bar.style.left = '8px';
        }
      }
    } catch (e) { }
  }
  function startBarObserver() {
    if (window.QM_BAR_OBSERVER_STARTED) return;
    window.QM_BAR_OBSERVER_STARTED = true;
    try { installModalHooks(); } catch (e) { }
    syncBarSuppression();
    try {
      if (typeof MutationObserver !== 'undefined') {
        var mo = new MutationObserver(syncBarSuppression);
        mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        ['modal', 'bigMap', 'kmQiao', 'kai'].forEach(function (id) {
          var e = document.getElementById(id);
          if (e) mo.observe(e, { attributes: true, attributeFilter: ['class', 'style'] });
        });
      }
    } catch (e) { }
  }
  window.QM_BAR_STATE_EXT = function () {
    return { suppressed: !!(document.body &&
             document.body.classList.contains('qm-bar-suppressed')) };
  };

  /* ================= offline-0.16 · B1：逐格遇敌 roll =================
     联机口径 ENCOUNTER_MODE='danger-to-danger' + 「冷却按每次移动递减」，
     一次「移动」= 相邻一格。gridPath 返回的正是逐格路径（含起点），
     所以逐段喂 ENGINE.encounter，cd / miss / pity 全部由同源引擎维护。
     不补概率表、不改 engine.js、不请求服务端。 */
  function rollPathEncounters(path) {
    var E = window.ENGINE, L = localState();
    if (!E || typeof E.encounter !== 'function' || !path || path.length < 2) return null;
    L.encounterState = L.encounterState || { cd: 0, miss: 0 };
    L.encounterLog = L.encounterLog || [];
    var hitRec = null;
    for (var i = 1; i < path.length; i++) {
      var a = path[i - 1], b = path[i], f = '', g = '';
      try {
        f = (E.tileWorld ? E.tileWorld(a.r, a.c) : '') || '草地';
        g = (E.tileWorld ? E.tileWorld(b.r, b.c) : '') || '草地';
      } catch (e) { continue; }
      var res;
      try {
        res = E.encounter(f, g, L.encounterState, Math.random, localMobTiles(),
                          (E.WORLD && E.WORLD.DEEP_TILES) || null);
      } catch (e) { continue; }
      L.encounterState.cd = res.cd;
      L.encounterState.miss = res.miss;
      var rec = {
        step: i, fromTile: f, toTile: g,
        checked: !!res.checked, hit: !!res.hit, tier: res.tier || null,
        pity: !!res.pity, cd: res.cd, miss: res.miss,
        rateNormal: res.rateNormal, rateBoss: res.rateBoss,
        mobPoint: res.mobPoint || null, ts: Date.now()
      };
      /* offline-0.17 / R4：每次路径 roll 都刷新 lastEncounter 为本段判定，
         不再留着上一会话的竹林命中（0.16 只在 checked 时覆盖，草地连走
         24 段后报告仍显示旧 hit）。另存 lastDangerEncounter 保留最近一次
         危险格判定，两个字段都进导出，口径一目了然。 */
      L.lastEncounter = rec;
      if (rec.checked) L.lastDangerEncounter = rec;
      L.encounterLog.push(rec);
      if (L.encounterLog.length > 24) L.encounterLog.shift();
      traceLocal(L.moveTrace, { type: 'encounter_roll', hit: rec.hit,
                                tier: rec.tier, checked: rec.checked, tile: g }, 40);
      if (rec.hit) { hitRec = rec; break; }   /* 命中即停 */
    }
    return hitRec;
  }

  /* ================= offline-0.16 · C1：移动落定后增量刷新地图 ================= */
  function refreshMaps() {
    /* M5：迷雾保留；只按 explored 位图重绘该视口切片 + 小地图，不做全图重算。
       golden 的 render() 每帧已含 drawMini()；这里额外强制 MM_CACHE.base 重建，
       让快速连续移动后已探索格子与全图视野跟上人物坐标。 */
    try { if (typeof window.QM_MM_REFRESH === 'function') window.QM_MM_REFRESH(true); }
    catch (e) { }
  }

  /* ================= offline-0.16 · B5：本地榜挂到 openBounty 钩子 ================= */
  function syncBoardOverride() {
    try {
      window.QM3L_BOARD_OVERRIDE = boardFrame();
      /* offline-0.17 / R2：礼成后不留死按钮。人物面板那份隐藏，
         反馈浮层那份灰掉并禁用（保留 DOM，导出/诊断仍能找到它）。 */
      try { syncKaiEntry(); } catch (e) { }
      var st = S.state, pl = st && st.player;
      if (!pl) return;
      pl.tasks = Array.isArray(pl.tasks) ? pl.tasks : [];
      if (pl.task) {
        var found = false, tid = pl.task.id;
        for (var i = 0; i < pl.tasks.length; i++) {
          if (pl.tasks[i] && pl.tasks[i].id === tid) { pl.tasks[i] = pl.task; found = true; break; }
        }
        if (!found) pl.tasks.push(pl.task);
      } else {
        pl.tasks = pl.tasks.filter(function (t) { return t && !t.done; });
      }
      if (pl.tasks.length > MAX_TASKS) pl.tasks.length = MAX_TASKS;
    } catch (e) { }
  }
  function expireTasks(days) {
    var st = S.state, pl = st && st.player, L = localState();
    if (!pl || !Array.isArray(pl.tasks) || !days) return;
    var expired = [];
    pl.tasks = pl.tasks.filter(function (t) {
      if (!t || t.done) return true;
      t.remain = (+t.remain || 5) - days;
      if (t.remain > 0) return true;
      expired.push(t.name || t.id || '委托');
      return false;
    });
    if (pl.task && (pl.task.remain <= 0 || expired.indexOf(pl.task.name) >= 0)) pl.task = null;
    if (expired.length) {
      L.taskExpired = (L.taskExpired || []).concat(expired).slice(-20);
      toastLocal('委托超时失效：' + expired.join('、'));
    }
  }

  /* ================= offline-0.16 · B4：本地合练（玉盘）闭环 =================
     修复前 gu_craft 落到 LOCAL.handle 的 default:false → 真空转：
     投入材料既没扣、也没产出。这里校验 → 扣除 → 同源配方判定 →
     grantLocal 写回背包与存档（含去重）→ 明确结果，失败也不静默。 */
  /* ================= offline-0.17 · R2：开窍入口状态 ================= */
  function syncKaiEntry() {
    var done = !!(localState().kaiDone);
    try {
      var kb = document.getElementById('btnKaiLocal');
      if (kb) { kb.style.display = done ? 'none' : ''; kb.classList.toggle('on', !done); }
    } catch (e) { }
    try {
      var bar = document.getElementById('qmOfflineBar');
      if (bar) bar.querySelectorAll('button').forEach(function (b) {
        if (/开\s*窍\s*大\s*典/.test(b.textContent)) {
          b.disabled = done;
          b.style.opacity = done ? '.42' : '';
          b.title = done ? '开窍已完成，不可重刷' : '';
          b.style.display = done ? 'none' : '';
        }
      });
    } catch (e) { }
  }

  function localGuCraft(o) {
    var st = S.state, pl = st && st.player, E = window.ENGINE, L = localState();
    if (!pl) return true;
    var its = (o && o.items) || [];
    if (!its.length) { needLocal(false, '玉盘是空的，请先投入材料或蛊虫'); return true; }
    function invSnap() {
      var o2 = {};
      for (var k in (pl.inventory || {})) if (Number(pl.inventory[k]) > 0) o2[k] = Number(pl.inventory[k]);
      return o2;
    }
    var before = invSnap();
    function own(n) {
      var v = Number((pl.inventory || {})[n] || 0);
      (pl.bag || []).forEach(function (x) { if (x === n) v++; });
      for (var k in (pl.guStock || {})) if (k === n) v += Number(pl.guStock[k] || 0);
      return v;
    }
    var need = {}, nm;
    its.forEach(function (x) {
      var n = x.名称 || x.name || x.n, q = Math.max(1, Number(x.数量 || x.qty || x.q || 1));
      if (n) need[n] = (need[n] || 0) + q;
    });
    var miss = [];
    for (nm in need) if (own(nm) < need[nm])
      miss.push(nm + '（需 ' + need[nm] + '，有 ' + own(nm) + '）');
    /* 真源 index.js need() 失败回执：此前缺这条，主干 send() 后同步弹的
       「合炼已开始」乐观窗没有任何否定 → 后台静默 reject。 */
    if (!needLocal(!miss.length, '投入不足，未扣除任何材料、未产出：' + miss.join('；')))
      return true;
    /* 第三节（移植链）：配方一律由 engine.js REFINE_RECIPES 固定给出。 */
    var rid = o && o.recipe_id,
        rec = (E && typeof E.refineRecipeById === 'function' && rid)
          ? E.refineRecipeById(rid)
          : ((E && E.REFINE_RECIPES && rid) ? E.REFINE_RECIPES[rid] : null);
    if (!rec && E && E.REFINE_RECIPES) {
      var _keys = Object.keys(need), _hit = null;
      for (var _rk in E.REFINE_RECIPES) {
        var _r = E.REFINE_RECIPES[_rk], _ins = _r.输入 || _r.input || [];
        if (!_ins.length) continue;
        var _names = _ins.map(function (x) { return x.n || x.名称 || x.name; });
        if (_keys.length === _names.length &&
            _keys.every(function (n) { return _names.indexOf(n) >= 0; })) { _hit = _r; break; }
      }
      rec = _hit;
    }
    if (!needLocal(!!rec, '本次投入未匹配到 engine.js REFINE_RECIPES 固定配方，未扣除材料、未产出'))
      return true;
    /* 真源 index.js L1832-1847：成本 / 任务上限 / 发起时裁定 / 建 craftJobs。
       主干 cost 文案「1 天 · 真元 80 · 元石 20」是自由合炼默认；
       固定配方取 engine 的 日 / 真元 / 石 字段，同源不写死。 */
    var days = Math.max(1, Number(rec.日 != null ? rec.日 : (rec.游戏日 || 1)) || 1);
    var costZy = Number(rec.真元 != null ? rec.真元 : (rec.真元成本 != null ? rec.真元成本 : 80));
    var costStone = Number(rec.石 != null ? rec.石 : (rec.元石成本 != null ? rec.元石成本 : 20));
    if (!needLocal((+pl.zhenyuan || 0) >= costZy, '真元不足（需 ' + costZy + '）')) return true;
    if (!needLocal((+pl.stones || 0) >= costStone, '元石不足（需 ' + costStone + '）')) return true;
    pl.craftJobs = pl.craftJobs || [];
    if (!needLocal(pl.craftJobs.length < 3, '同时最多 3 个炼制任务')) return true;
    /* 所有校验通过后才扣料 / 扣成本（真源 L1844-1845 顺序） */
    for (nm in need) {
      var q = need[nm];
      var fromInv = Math.min(q, Number((pl.inventory || {})[nm] || 0));
      if (fromInv > 0) { pl.inventory[nm] = Number(pl.inventory[nm]) - fromInv; q -= fromInv; }
      if (q > 0 && pl.guStock && Number(pl.guStock[nm] || 0) > 0) {
        var g = Math.min(q, Number(pl.guStock[nm])); pl.guStock[nm] -= g; q -= g;
      }
      if (q > 0 && Array.isArray(pl.bag)) {
        for (var bi = pl.bag.length - 1; bi >= 0 && q > 0; bi--)
          if (pl.bag[bi] === nm) { pl.bag.splice(bi, 1); q--; }
      }
    }
    var afterInput = invSnap();
    pl.zhenyuan = Math.max(0, (+pl.zhenyuan || 0) - costZy);
    pl.stones = Math.max(0, (+pl.stones || 0) - costStone);
    /* 发起时裁定（真源 L1820-1831：结果已由服务端裁定，到期入库） */
    var roll = (E && typeof E.refineRoll === 'function')
      ? E.refineRoll(rec, Math.random, 0)
      : { success: Math.random() < (Number(rec.率) || 0), rate: Number(rec.率) || 0 };
    var outName = rec.输出 || rec.输出蛊虫 || rec.output || null;
    var result = (roll.success && outName)
      ? { 结果: '成功', 产物: String(outName), 产物转数: Number(rec.转数 || rec.输出转数 || 1),
          产物类别: '战斗蛊', 变体类型: 'none', 数值: {}, 原型: String(outName), 匹配度: 1,
          失败原因: '', 材料损失: '' }
      : { 结果: '失败', 产物: null, 变体类型: 'none', 数值: {},
          失败原因: '炼制未成（成功率 ' + Math.round((Number(roll.rate) || 0) * 100) + '%）',
          材料损失: '50%' };
    var nowDays = +st.world.days || 1;
    var jid = 'C' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    pl.craftJobs.push({ id: jid, 名称: rec.配方名 || rec.编号 || rid || '合炼',
      mode: (o && o.mode) || 'free', items: need, recipe_id: rid || null,
      recipe: { 输出蛊虫: outName, 输出转数: Number(rec.转数 || 1) },
      result: result, fromDays: nowDays, untilDays: nowDays + days,
      costZy: costZy, costStone: costStone });
    L.craftLog = L.craftLog || [];
    var entry = { ts: Date.now(), phase: 'submitted', jobId: jid,
      inputs: need, recipe: rec.配方名 || rec.编号 || rid || '固定配方',
      success: !!roll.success, rate: Number(roll.rate) || 0, output: outName,
      grantKey: jid, before: before, afterInput: afterInput, after: invSnap(),
      costZy: costZy, costStone: costStone, fromDays: nowDays, untilDays: nowDays + days };
    L.craftLog.push(entry);
    if (L.craftLog.length > 20) L.craftLog.shift();
    L.craftLast = entry;
    commitLocal();
    /* 主干 send() 后会同步弹「合炼已开始 / 进度条 / 到期自动结算」乐观窗；
       现在 craftJobs 真建、进度条由 renderCraftBar 读 me.craftJobs、到期由
       worldTickLocal 结算，乐观窗不再是演戏。 */
    toastLocal('合炼任务已建立 · ' + (rec.配方名 || rid) + ' · ' + days + ' 游戏日到期');
    return true;
  }

  /* 真源 index.js L2087-2098：gu_refine 手动炼化一只未炼化蛊，一游戏日。
     此前落到 localStub 只弹「本地演示」窗，pl.guRefine / refineJobs 从没建，
     主干 send 后 closeModal() → 用户实感「背包自动收起只是关窗」。 */
  function localGuRefine(o) {
    var st = S.state, pl = st && st.player, E = window.ENGINE, L = localState();
    if (!pl) return true;
    var name = String((o && (o.name || o.gu)) || '');
    if (!needLocal(pl.phase === 'world' && !pl.dead && !pl.fight, '当前不能炼化')) return true;
    if (!needLocal(!pl.guRefine, '已有蛊在炼化中')) return true;
    pl.bag = pl.bag || [];
    var bi = pl.bag.indexOf(name);
    if (!needLocal(bi >= 0, '背包里没有这只未炼化蛊')) return true;
    pl.bag.splice(bi, 1);
    var days = (E && E.U2 && E.U2.REFINE_DAYS) || 1;
    var nowDays = +st.world.days || 1;
    pl.guRefine = { name: name, fromDays: nowDays, untilDays: nowDays + days };
    pl.refinedGu = pl.refinedGu || []; pl.benming = pl.benming || null;
    L.refineLog = L.refineLog || [];
    L.refineLog.push({ ts: Date.now(), phase: 'submitted', name: name,
      fromDays: nowDays, untilDays: nowDays + days });
    if (L.refineLog.length > 20) L.refineLog.shift();
    commitLocal();
    toastLocal('开始炼化【' + name + '】· 需 ' + days + ' 游戏天');
    return true;
  }
  window.QM_LOCAL_GU_REFINE = localGuRefine;   /* 验收探针 */

  /* 真源 index.js L464-479 settleRefining：到期记为已炼化并退回背包，
     第一只炼化完成的蛊自动成为本命蛊。 */
  function settleRefiningLocal(pl, L) {
    var g = pl && pl.guRefine;
    if (!g || +S.state.world.days < +g.untilDays) return false;
    pl.bag = pl.bag || []; pl.bag.push(g.name);
    pl.refinedGu = pl.refinedGu || [];
    if (pl.refinedGu.indexOf(g.name) < 0) pl.refinedGu.push(g.name);
    if (!pl.benming) pl.benming = g.name;
    pl.guRefine = null;
    L.refineLog = L.refineLog || [];
    L.refineLog.push({ ts: Date.now(), phase: 'settled', name: g.name,
      refinedGu: pl.refinedGu.slice(), benming: pl.benming });
    if (L.refineLog.length > 20) L.refineLog.shift();
    return true;
  }


  var LOCAL = {
    board: LOCAL_BOARD,
    handle: function (o) {
      var ty = String(o.type || '');
      switch (ty) {
        case 'npc_interact':      return localNpc(o);
        case 'bounty_open':       return localBountyOpen();
        case 'accept_task':       return localAcceptTask(o.task_id);
        case 'submit_task':       return localSubmitTask(o.task_id);
        case 'battle_start':
        case 'task_event_start':
        case 'hidden_task':       startLocalBattle(ty, o.kind); return true;
        case 'battle_action':     return localBattleAction(o);
        case 'day_advance':        return localAdvanceDay(o);
        case 'battle_leave':      return battleLeave();
        case 'kai_open':          return localKaiOpen();
        /* S2 实锤：真源 qm010Js 发 {type:'gift_open',gu:n}；原 shim 无 handler，
           只落 default 分支 renderFrame → 零 kai_open / 零 grant，礼盒 1→1 未扣。 */
        case 'gift_open':         return localGiftOpen(o);
        case 'kai_leave':         return localKaiLeave(true);
        /* S1：按住只置 holding，5 步/tick 由 T1 worldTick 镜像服务端推进，
           不再一次 intent 同步跑完 5 步直接 settle。 */
        case 'kaiqiao_hold':      return localKaiHold(o);
        case 'kaiqiao_pick':      return localKaiPick(o.index == null ? null : +o.index);
        /* offline-0.16 / B4：玉盘合炼投料此前落到 default:false 静默空转 */
        case 'gu_craft':          return localGuCraft(o);
        case 'refine_start':      return localGuCraft({ items: [], recipe_id: o.id });
        case 'gu_refine':         return localGuRefine(o);   /* 真源 L2087-2098 */
        case 'redeem_merit':
        case 'inn_news':
        case 'inn_rest':
        case 'clan_stipend':
        case 'leave_village':
        case 'gate_enter':
        case 'player_info':
        case 'friend_request':
        case 'chat':
        case 'world_chat':       return localStub(ty);
        default:                  return false;
      }
    }
  };
  function localStub(ty) {
    var names = {
      gu_refine:'炼 化', redeem_merit:'功 绩 商 店', inn_news:'打 听 消 息',
      inn_rest:'休 息 回 血', clan_stipend:'领 取 族 俸', leave_village:'出 寨',
      gate_enter:'进 入 门 槛', player_info:'玩 家 信 息', friend_request:'好 友',
      chat:'聊 天', world_chat:'世 界 频 道'
    };
    localModal(names[ty] || '本 地 演 示',
      '<div class="kv" style="font-size:11px;line-height:1.9">该交互已由 QM_OFFLINE 本地接管，' +
      '不再出现「功能挂起」或空响应。<br><span style="color:var(--dim)">纯本机演示，' +
      '不联网、不依赖在线判定；需要完整规则请在正式工程复验。</span></div>' +
      '<div style="margin-top:8px"><button class="mini" data-lclose>知道了</button></div>', bindClose);
    renderFrame(0);
    return true;
  }

  /* ---------- 本机 Bug 采集（仅本地缓冲，绝不自动上报） ----------
     公测期间靠它收集崩溃线索：错误 / 资源失败 / 未处理 Promise 只写进本机
     SharedPreferences（或 localStorage），测试者主动导出 JSON 后手动回传。 */
  var BUG_LIMIT = 200;
  var BUGS = window.QM_OFFLINE_BUGS = [];
  try {
    var savedBugs = JSON.parse(store.get('buglog_v1') || '[]');
    if (Array.isArray(savedBugs)) BUGS.push.apply(BUGS, savedBugs.slice(-BUG_LIMIT));
  } catch (e) { }
  function pushBug(b) {
    try {
      b.t = Date.now();
      BUGS.push(b);
      if (BUGS.length > BUG_LIMIT) BUGS.shift();
      store.set('buglog_v1', JSON.stringify(BUGS));
    } catch (e) { }
  }
  /* 把 head 里 qmEarlyDiag 抓到的早期错误 / 资源失败 / rejection 合并进本机缓冲，
     之后置 handed=true，避免与下方监听重复记录。 */
  (function mergeEarly() {
    var e = window.__QM_EARLY;
    if (!e || e.handed) return;
    e.handed = true;
    (e.errors || []).forEach(function (x) {
      pushBug({ kind: 'error', early: true, earlyTs: x.t, msg: x.msg, src: x.src,
                line: x.line, col: x.col, stack: x.stack });
    });
    (e.rejections || []).forEach(function (x) {
      pushBug({ kind: 'rejection', early: true, earlyTs: x.t, msg: x.msg, stack: x.stack });
    });
    (e.resFailures || []).forEach(function (x) {
      pushBug({ kind: 'resource', early: true, earlyTs: x.t, tag: x.tag, src: x.src });
    });
  })();

  window.addEventListener('error', function (ev) {
    var t = ev.target;
    if (t && t.tagName && (t.tagName === 'IMG' || t.tagName === 'SCRIPT')) {
      pushBug({ kind: 'resource', tag: t.tagName, src: String(t.src || '') });
      return;
    }
    pushBug({ kind: 'error', msg: String(ev.message || ''), src: String(ev.filename || ''),
              line: ev.lineno || 0, col: ev.colno || 0,
              stack: ev.error && ev.error.stack ? String(ev.error.stack).slice(0, 1200) : '' });
  }, true);
  window.addEventListener('unhandledrejection', function (ev) {
    var r = ev.reason;
    pushBug({ kind: 'rejection', msg: String((r && r.message) || r || ''),
              stack: r && r.stack ? String(r.stack).slice(0, 1200) : '' });
  });

  /* ---------- 纯本地意图分发（全局唯一 send 落点，无任何连接对象） ---------- */
  var api = window.QM_OFFLINE = {
    version: appVersionLocal(),
    start: function () {
      /* 隐私门控「同意并进入」后才置 true；未同意时 QM_ANIM 一律不启动 rAF */
      A.privacyOk = true;
      try {
        var n = document.getElementById('nick');
        if (n && n.value && S.state && S.state.player) S.state.player.nick = n.value.trim();
      } catch (e) { }
      /* offline-0.5：明确视图切换——离开登录态、进入主界面态；
         反馈工具条到这一刻才初始化/显示（登录态只显示登录卡）。 */
      try {
        document.body.classList.remove('qm-phase-login');
        document.body.classList.add('qm-phase-world');
      } catch (e) { }
      ensureToolbar();
      /* 首次进入 / 一转境界：开窍大典入口高亮，点一下即可触发可见流程 */
      try {
        var kb = document.getElementById('btnKaiLocal'), LK = localState();
        if (kb) {
          var canKai = !LK.kaiDone && /一转|初窍/.test(String(S.state.player.realm || ''));
          kb.classList.toggle('on', !!canKai);
          kb.textContent = canKai ? '开 窍 大 典 · 可 触 发' : '开 窍 大 典';
          /* offline-0.16 / A2：返回提示说的「玩家面板再触发」必须真能触发 */
          kb.onclick = function () { api.intent({ type: 'kai_open' }); };
        }
      } catch (e) { }
      try { startBarObserver(); } catch (e) { }
      renderFrame(0);
      saveState();
      /* S1 / 第 2 条：shim 自起三条定时器镜像服务端，主干无帧循环 */
      try { startLocalTicks(); } catch (e) { }
      /* offline-0.15 · 第 3 项选方案 ①：对齐联机版「首次进入自动触发」。
         去重口径：L.kaiDone（选完天赋后置 true，永不再触发，奖励只发一次）+
         L.kaiAutoShown（本次启动只弹一次；中途点「稍后再来」后可用工具条
         「开 窍 大 典」手动重进）。老档 kaiDone=true 直接跳过，不破存档。 */
      setTimeout(function () {
        try {
          var LK = localState();
          if (!LK.kaiDone && !LK.kaiAutoShown) {
            LK.kaiAutoShown = true;
            saveState();
            localKaiOpen();
          }
        } catch (e) { }
      }, 320);
      try {
        var st = document.getElementById('status');
        if (st) st.textContent = '单机公测 · 本地快照 · 无服务器';
      } catch (e) { }
    },
    intent: function (o) {
      if (!o || typeof o !== 'object') return false;
      logIntent(o);                          // recent_log / Bug 报告缓冲（保留）
      if (o.type === 'codex_query') {
        emitFrame(codexFrame(o), 0);        // 图鉴：直接给本地 152 条立绘数据
      } else if (o.type === 'move_path' && o.r != null && o.c != null) {
        moveLocal(+o.r, +o.c);              // rAF 逐格补间 → 格数 ×150ms 内多帧可见过程
      } else if (LOCAL.handle(o)) {
        /* offline-0.5：NPC / 悬赏 / 战斗 / 开窍 / 其余交互全部本地 handler 接管，
           弹面板、结算、写存档，不依赖任何服务端帧下发。 */
      } else {
        if (/(attack|skill|fight|spar|battle|use_gu)/i.test(String(o.type || '')))
          fxWindup(Math.max(16, +T.attackWindupMs || 260));
        renderFrame(0);
      }
      /* 意图只写 recent_log / 内部轨迹 / Bug 缓冲，不再渲染可见飘字、状态条或 toast */
      traceLocal(localState().intentTrace, o, 60);
      /* M6：判完 → 写回 player → saveState → 同一次 tick 下发 snapshot → render() */
      try { kaiState(); } catch (e) { }
      /* S3：写回统一一条 —— 裁决 → saveState → 同一次 tick 的 push/全量重绘 */
      commitLocal();
      return true;
    },
    state: function () { return S.state; },
    log: function () { return S.log.slice(); },
    reset: function () {
      S.state = defaultState(); S.log = []; saveState();
      callVoid('resetSave');
      renderFrame(0);
      toastLocal('本地现场已重置');
    },
    dump: function () { return store.dump(); },
    /** offline-0.6：本地战斗帧发生器（A 类修法公开入口）。
        只接受与联机版同形的 snapshot 帧，交给既有 QM_RENDER_FRAME，不建任何连接。 */
    emitBattleFrame: function (frame) { return emitBattleFrame(frame); },
    battleState: function () {
      var L = localState(), st = S.state || {}, p = st.player || {};
      return { version: appVersionLocal(), approach: 'A', battlePhase: L.battlePhase,
               battleRounds: L.battleRounds, battle: L.battle ? {
                 enemy: L.battle.enemy, hp: L.battle.hp, hpMax: L.battle.hpMax,
                 round: L.battle.round, source: L.battle.source, kind: L.battle.kind } : null,
               playerFight: !!p.fight, waitingAction: !!p.waitingAction,
               fieldContract: FIELD_CONTRACT, frameSummary: L.frameSummary.slice(-20),
               playerBase: L.playerBase, playerNow: contractSnapshot(),
               lastSettlement: L.lastSettlement, anim: window.QM_BATTLE_ANIM || null };
    },
    battleSequence: function (o) { return battleRoundEvents(o || {}).events.map(function (x) {
      return { seq: x.seq, event: x.event, note: x.note }; }); },
    /** 公测 Bug 报告：纯本机数据，导出后由测试者手动回传，不含任何设备标识符。 */
    bugReport: function () {
      var dev = {};
      try { dev = JSON.parse(call('getDeviceInfo', '{}') || '{}') || {}; } catch (e) { }
      var fb = [];
      try { fb = JSON.parse(store.get('feedback') || '[]') || []; } catch (e) { }
      var diag = {};
      try { diag = (window.QM_DIAG && window.QM_DIAG.snapshot) ? window.QM_DIAG.snapshot() : {}; }
      catch (e) { diag = { error: String(e) }; }
      /* offline-0.4：一眼看出「220ms 里画了 13 帧」还是「只画了 1 帧」。
         animFrames / posFrom / posTo / frameIntervalMs 为本轮要求新增的诊断项。 */
      var L = A.last || {};
      return JSON.stringify({
        meta: { edition: 'offline-beta', version: api.version, exported_at: Date.now(),
                device: dev, bug_count: BUGS.length, log_count: S.log.length,
                renderFrameCount: D.renderFrameCount, lastFrameTs: D.lastFrameTs,
                lastFrameType: D.lastFrameType,
                frameSamples: (D.frameSamples || []).slice(),
                frameSamplePhases: (function () {
                  var o = {}, a = D.frameSamples || [];
                  a.forEach(function (x) { var k = x.phase || 'world'; o[k] = (o[k] || 0) + 1; });
                  return o;
                })(),
                readyState: document.readyState,
                viewState: document.body ? document.body.className : '',
                phase: (window.me && window.me.phase) || 'login',
                localContent: (function () {
                  try {
                    var LC = localState(), PT = (S.state && S.state.player.task) || null;
                    var doneN = 0;
                     LOCAL_BOARD.forEach(function (x) { if (LC.completed[x.id]) doneN++; });
                     var PL = (S.state && S.state.player) || {};
                     var rolls = LC.encounterLog || [];
                     var ck = 0, ht = 0, bs = 0;
                     rolls.forEach(function (x) {
                       if (x.checked) ck++;
                       if (x.hit) { ht++; if (x.tier === 'boss') bs++; }
                     });
                     return { boardTotal: LOCAL_BOARD.length,
                               boardShown: (window.QM3L_BOARD_OVERRIDE &&
                                  window.QM3L_BOARD_OVERRIDE.items || []).length,
                               boardAvailable: LOCAL_BOARD.length - doneN,
                               boardCompleted: doneN,
                               maxTasks: MAX_TASKS,
                               tasksCount: Array.isArray(PL.tasks) ? PL.tasks.length : 0,
                               boardOverrideItems: (window.QM3L_BOARD_OVERRIDE &&
                                 window.QM3L_BOARD_OVERRIDE.items || []).length,
                               giftPoolCount: giftPoolLocal().length,
      grantLogCount: Object.keys((LC.grantLog || {})).length,
      lastEncounter: LC.lastEncounter || null,
      encounterRolls: rolls.slice(-12),
      encounterStats: { rolls: rolls.length, checked: ck, hit: ht, boss: bs,
                        reason: ck ? '危险格白名单判定' :
                          (rolls.length ? '非危险地形 / 冷却期：checked=false 为同源独立分支（M2 §2.3）' : '本次未移动') },
      lastDangerEncounter: LC.lastDangerEncounter || null,
      craftCount: (LC.craftLog || []).length,
      craftLast: LC.craftLast || null,
      craftJobsCount: Array.isArray(PL.craftJobs) ? PL.craftJobs.length : 0,
      craftJobs: (PL.craftJobs || []).slice(-3).map(function (x) {
        return { id: x.id, 名称: x.名称, fromDays: x.fromDays, untilDays: x.untilDays,
                 costZy: x.costZy, costStone: x.costStone, 结果: x.result && x.result.结果 };
      }),
      guRefine: PL.guRefine || null,
      refinedGuCount: Array.isArray(PL.refinedGu) ? PL.refinedGu.length : 0,
      refineLogCount: (LC.refineLog || []).length,
      frameSamplePhases: (function () {
        var o = {}, a = (window.QM_DIAG && window.QM_DIAG.frameSamples) || [];
        a.forEach(function (x) { var k = x.phase || 'world'; o[k] = (o[k] || 0) + 1; });
        return o;
      })(),
      craftSnapshots: (LC.craftLog || []).slice(-3).map(function (x) {
        return { before: x.before, afterInput: x.afterInput, output: x.output,
                 after: x.after, grantKey: x.grantKey, success: x.success };
      }),
      codexFullCount: codexFrame({ kind: '蛊虫' }).total,
      kaiProgress: { round: LC.kai.round, step: LC.kai.step,
                      totalStep: LC.kai.totalStep || 0, done: !!LC.kai.done,
                      picked: LC.kai.picked, pickedBy: LC.kai.pickedBy || null,
                      pickedMeaning: LC.kai.picked < 0 ? '未选（M1：不默认选中任何一张）' :
                        ('最终采用第 ' + (LC.kai.picked + 1) + ' 张候选 · ' +
                         (LC.kai.pickedBy === 'auto-best' ? '未点选自动取最优' : '玩家点选')),
                      kaiDone: !!LC.kaiDone,
                      grade: (PL.kai && PL.kai.grade) || null,
                      steps: (PL.kai && PL.kai.steps) || 0,
                      seaText: (PL.kai && PL.kai.seaText) || '',
                      seaRatio: PL.seaRatio, results: LC.kai.results,
                      aptitude: PL.aptitude || null,
                      talentRate: PL.talentRate != null ? PL.talentRate : null },
      /* 第五节②：天赋写回人物面板的实际值 / 前后差，真机可直接判，不靠战斗单位快照 */
      talentWriteback: (function () {
        try { return localState().talentWriteback || null; } catch (e) { return null; }
      })(),
                               specialTiles: specialTilesLocal(),
                              completed: Object.keys(LC.completed).length,
                              taskId: PT ? PT.id : null, taskDone: PT ? !!PT.done : false,
                              kaiDone: LC.kaiDone, battle: !!LC.battle,
                              battlePhase: LC.battlePhase, battleRounds: LC.battleRounds,
                              frameSummaryCount: LC.frameSummary.length,
                              moveTrace: LC.moveTrace.length, intentTrace: LC.intentTrace.length };
} catch (e) { return { error: String(e) }; }
                })(),
                /* offline-0.6：同一份字段契约（战斗帧 / 基准 / 当前值 / 结算） */
                fieldContract: FIELD_CONTRACT,
                playerBase: (function () {
                  try { return localState().playerBase || contractSnapshot(); }
                  catch (e) { return { error: String(e) }; }
                })(),
                playerNow: (function () {
                  try { return contractSnapshot(); } catch (e) { return { error: String(e) }; }
                })(),
                lastSettlement: (function () {
                  try { return localState().lastSettlement || null; }
                  catch (e) { return null; }
                })(),
                battlePhase: (function () {
                  try { return localState().battlePhase; } catch (e) { return 'idle'; }
                })(),
                frameSummary: (function () {
                  try { return localState().frameSummary.slice(-60); } catch (e) { return []; }
                })(),
                battleAnimFrames: (window.QM_BATTLE_ANIM && window.QM_BATTLE_ANIM.animFrames) || 0,
                battleFrameIntervalMs: (window.QM_BATTLE_ANIM && window.QM_BATTLE_ANIM.frameIntervalMs) || 0,
                battleHistory: (window.QM_BATTLE_ANIM && window.QM_BATTLE_ANIM.history) ?
                  window.QM_BATTLE_ANIM.history.slice() : [],
                animFrames: L.animFrames || 0,
                posFrom: L.posFrom || null,
                posTo: L.posTo || null,
                frameIntervalMs: L.frameIntervalMs || 0,
                frameIntervalsMs: L.frameIntervalsMs || [],
                animDurationMs: L.durationMs || A.duration,
                animPathLen: L.pathLen || 0,
                animAborted: !!L.aborted,
                animHistory: A.history.slice(),
                                 tuningConsumed: {
                   moveAnimMs: A.duration, moveStepMs: +T.moveStepMs || 150,
                   moveSteps: A.moveSteps || 0,
                   hitFlashMs: A.fx.flashMs, cameraShakeMs: A.fx.shakeMs,
                   attackWindupMs: A.fx.windupMs,
                   battleRoundMs: (window.QM_BATTLE_ANIM && window.QM_BATTLE_ANIM.battleRoundMs) || +T.battleRoundMs || 1400,
                   floatTextMs: +T.floatTextMs || 1100
                 },
                 /* offline-0.7：三项节奏参数 + 特效逐项 bool */
                 battleRoundMs: (window.QM_BATTLE_ANIM && window.QM_BATTLE_ANIM.battleRoundMs) || +T.battleRoundMs || 1400,
                 floatTextMs: +T.floatTextMs || 1100,
                 fxConsumed: (function () {
                   try { return Object.assign(fxConsumedFresh(), localState().fxConsumed || {}); }
                   catch (e) { return fxConsumedFresh(); }
                 })(),
                 /* offline-0.8：日结诊断（lastSettlement 为 day 或 battle 二选一，
                    daySettlement 专留最后一次日结，不会被战斗覆盖） */
                 dayBefore: (function () { try { var d = localState().daySettlement; return d ? d.dayBefore : null; } catch (e) { return null; } })(),
                 dayAfter: (function () { try { var d = localState().daySettlement; return d ? d.dayAfter : null; } catch (e) { return null; } })(),
                 expGainPerDay: (function () {
                   try { var d = localState().daySettlement;
                     return d ? d.expGainPerDay : Math.round(dailyGainOf((S.state && S.state.player) || {}) * 1000) / 1000; }
                   catch (e) { return 0; } })(),
                 daySettlement: (function () { try { return localState().daySettlement || null; } catch (e) { return null; } })(),
                 diagnostics: diag,
                note: '本机导出；不含设备标识符，需由测试者手动回传给项目方' },
        bugs: BUGS.slice(),
        recent_log: S.log.slice(-60),
        feedback: fb.slice(-20),
        tuning: JSON.parse(JSON.stringify(T))
      }, null, 2);
    },
    /** 登录态 / 主界面态都能导出；只有用户主动点击才生成文件，绝不自动上报。 */
    exportBugReport: function () {
      var json = api.bugReport();
      if (NAT && NAT.exportBugReport) { call1('exportBugReport', json); return json; }
      try {
        var blob = new Blob([json], { type: 'application/json' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'danji-bugreport-' + Date.now() + '.json';
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
      } catch (e) { }
      return json;
    },
    clearBugs: function () {
      BUGS.length = 0;
      store.set('buglog_v1', '[]');
      toastLocal('本机错误日志已清空');
    }
  };

  /* ---------- 立绘 / 资源加载规范：路径为相对 art/，回流正式工程可直接复用 ---------- */
  window.QM_ART = {
    base: T.artBase,
    url: function (name) { return T.artBase + name; },
    get: function (name, cb) {
      var im = new Image();
      im.onload = function () { if (cb) cb(im); };
      im.onerror = function () { if (cb) cb(null); };   // 未铺量时静默回退，不炸 UI
      im.src = T.artBase + name;
      return im;
    },
    preload: function (list) {
      (list || []).forEach(function (n) { try { new Image().src = T.artBase + n; } catch (e) { } });
    },
    /* 真机自检：逐个加载，回调 {ok,total}；缺图不抛异常，只在结果里体现 */
    verify: function (files, cb) {
      var list = (files && files.length) ? files
        : ['gu_y1_001.webp', 'gu_y1_018.webp', 'gu_y2_001.webp', 'gu_y2_104.webp'];
      var done = 0, ok = 0, total = list.length;
      list.forEach(function (f) {
        var im = new Image();
        im.onload = function () { done++; ok++; if (done === total && cb) cb({ ok: ok, total: total }); };
        im.onerror = function () { done++; if (done === total && cb) cb({ ok: ok, total: total }); };
        im.src = T.artBase + f;
      });
      if (!total && cb) cb({ ok: 0, total: 0 });
    }
  };

  /* ---------- 离线自测工具条：导出 / 导入 / 反馈 / 调参 ---------- */
  /* ---------- 公测反馈面板：默认收缩 / 可展开 / 可拖动 / 位置记忆 ----------
     修复前：固定右上角 330px 宽、一整排按钮 + 3 个输入框，正好压住
     #miniWrap（right:18px;top:14px）与顶部标题，用户「太大了什么都操作不了」。
     现在默认是一个 ~104px 的小胶囊放在底部偏右（避开小地图与 tilebar），
     点「展开」才出完整面板；按住标题栏可拖到任意位置，位置写进本机存档。 */
  function el(tag, css, text) {
    var n = document.createElement(tag);
    if (css) n.style.cssText = css;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function btn(label, fn) {
    var b = el('button', '', label);
    b.type = 'button';
    b.onclick = fn;
    return b;
  }

  var BAR = { folded: true, left: null, top: null, dragging: false,
              userMoved: false, pinned: false };
  window.QM_BAR_STATE = function () {
    return { folded: BAR.folded, left: BAR.left, top: BAR.top,
             dragging: BAR.dragging, userMoved: BAR.userMoved, pinned: BAR.pinned };
  };

  function buildToolbar() {
    if (document.getElementById('qmOfflineBar')) return;
    /* offline-0.4：改用版本化 key。上一版把 bar_folded='0' 和 bar_pos 写进了本机，
       导致新包启动仍是 folded:false / 330×259 / x470 y72，正好盖住 mapGrid 右侧与 miniWrap。
       v4 首次无值 → 强制默认折叠；位置只在用户**主动拖动过**之后才生效。 */
    /* offline-0.5：冷启动一律折叠，绝不记忆上次展开状态。
       上一版把展开态写进 bar_folded_v4='0'，用户展开过一次后重进就是
       330×259 @x470 y101，压住 mapGrid 右侧与 miniWrap。 */
    BAR.folded = true;
    try { store.set('bar_folded_v4', '1'); } catch (e) { }
    var saved = null;
    try { saved = JSON.parse(store.get('bar_pos_v4') || 'null'); } catch (e) { }
    if (saved && isFinite(saved.left) && isFinite(saved.top)) {
      BAR.left = saved.left; BAR.top = saved.top;
      BAR.userMoved = true; BAR.pinned = true;
    }

    /* 双保险：即使 <style id="qmBarCss"> 被某次 golden 对齐再次带走，
       position:fixed + 顶层 z-index 也不会让面板退回文档流被容器裁切。 */
    var bar = el('div', 'position:fixed;z-index:120;box-sizing:border-box;max-width:92vw');
    bar.id = 'qmOfflineBar';

    /* --- 标题栏（拖拽把手） --- */
    var head = el('div', '');
    head.className = 'qm-bar-head';
    head.id = 'qmBarHead';
    var title = el('span', '', '蛊仙传 · 单机公测 ' + appVersionLocal());
    title.className = 'qm-bar-title';
    var grip = el('span', '', '⠿');
    grip.className = 'qm-bar-grip';
    grip.title = '按住拖动面板';
    var fold = el('button', '', '');
    fold.type = 'button';
    fold.className = 'qm-bar-foldbtn';
    fold.id = 'qmBarFold';
    head.appendChild(title); head.appendChild(grip); head.appendChild(fold);

    /* --- 内容区 --- */
    var body = el('div', '');
    body.className = 'qm-bar-body';
    body.id = 'qmBarBody';

    var row = el('div', '');
    row.className = 'qm-bar-row';
    row.appendChild(btn('导出存档', function () {
      if (NAT && NAT.exportSave) { callVoid('exportSave'); return; }
      try {
        var blob = new Blob([store.dump()], { type: 'application/json' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'danji-offline-save-' + Date.now() + '.json';
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
      } catch (e) { toastLocal('导出失败：' + e); }
    }));
    row.appendChild(btn('导入存档', function () {
      if (NAT && NAT.importSave) { callVoid('importSave'); return; }
      toastLocal('导入请用离线 APK 内的「导入存档」（系统文件选择器）');
    }));
    row.appendChild(btn('重置存档', function () {
      if (!window.confirm('清空本地存档与反馈，恢复初始公测现场？')) return;
      api.reset();
    }));
    row.appendChild(btn('操作日志', function () {
      var tail = S.log.slice(-20).map(function (x) {
        return new Date(x.t).toLocaleTimeString() + ' ' + x.type +
          (x.r != null ? ' r' + x.r + ' c' + x.c : '');
      }).join('\n');
      window.alert('最近操作（共 ' + S.log.length + ' 条）\n\n' + (tail || '（空）'));
    }));
    row.appendChild(btn('立绘自检', function () {
      if (!window.QM_ART || !window.QM_ART.verify) { toastLocal('立绘模块未加载'); return; }
      var n = (window.GU_ART_INDEX && window.GU_ART_INDEX.count) || 0;
      toastLocal('正在校验立绘…（索引 ' + n + ' 张）');
      window.QM_ART.verify(null, function (r) {
        toastLocal(r.ok === r.total
          ? '立绘加载正常 · 抽检 ' + r.ok + '/' + r.total + ' · 索引 ' + n + ' 张'
          : '立绘加载异常 · 成功 ' + r.ok + '/' + r.total + '，请检查 art/ 目录');
      });
    }));
    row.appendChild(btn('导出 Bug 报告', function () {
      api.exportBugReport();
      toastLocal('Bug 报告已交给系统文件选择器（本机 ' + BUGS.length + ' 条）');
    }));
    row.appendChild(btn('开 窍 大 典', function () {
      window.QM_OFFLINE.intent({ type: 'kai_open' });
    }));
    row.appendChild(btn('隐私说明', function () {
      if (NAT && NAT.showPrivacy) { callVoid('showPrivacy'); return; }
      window.alert('纯离线单机：不申请任何权限、不联网、不采集；进度与错误日志仅存本机，只有你主动导出才生成文件。');
    }));
    row.appendChild(btn('清空错误日志', function () { api.clearBugs(); }));
    row.appendChild(btn('调数值', function () {
      var k = window.prompt('调参键（hitFlashMs / cameraShakeMs / moveAnimMs / attackWindupMs / comboWindowMs / dropCurve）');
      if (!k || !(k in T)) return;
      var v = window.prompt('新值（dropCurve 用逗号分隔）', String(T[k]));
      if (v === null) return;
      var nv = (k === 'dropCurve') ? v.split(',').map(Number) : Number(v);
      if (window.QM_OFFLINE_TUNE(k, nv)) toastLocal(k + ' → ' + JSON.stringify(nv));
    }));
    body.appendChild(row);

    var note = el('div', '', '每轮反馈三条（录屏辅助）· 保存后随存档一起导出');
    note.className = 'qm-bar-note';
    body.appendChild(note);

    var ids = ['qmFbWorst', 'qmFbBest', 'qmFbNum'];
    var labels = ['最别扭的操作', '最爽的一击', '想改的数值'];
    labels.forEach(function (lb, i) {
      var inp = document.createElement('input');
      inp.id = ids[i]; inp.placeholder = lb;
      inp.className = 'qm-bar-fb';
      body.appendChild(inp);
    });
    var save = btn('保存本轮反馈', function () {
      var one = {
        t: Date.now(),
        worst: (document.getElementById('qmFbWorst') || {}).value || '',
        best: (document.getElementById('qmFbBest') || {}).value || '',
        number: (document.getElementById('qmFbNum') || {}).value || '',
        tuning: JSON.parse(JSON.stringify(T)),
        recentLog: S.log.slice(-10)
      };
      store.feedback(one);
      ids.forEach(function (id) { var e = document.getElementById(id); if (e) e.value = ''; });
      toastLocal('本轮反馈已存档 · 记得录屏');
    });
    body.appendChild(save);

    bar.appendChild(head); bar.appendChild(body);
    document.body.appendChild(bar);

    /* --- 折叠 / 展开 --- */
    function applyFold() {
      bar.classList.toggle('qm-bar-folded', !!BAR.folded);
      fold.textContent = BAR.folded ? '展开 ▸' : '收起 ▾';
      title.textContent = BAR.folded ? '⚙ 反馈 / Bug'
        : ('蛊仙传 · 单机公测 ' + appVersionLocal());
      fold.title = BAR.folded ? '展开反馈面板' : '收起反馈面板';
      try { store.set('bar_folded_v4', BAR.folded ? '1' : '0'); } catch (e) { }
      if (BAR.folded) {
        /* 折叠态一律贴右下小胶囊：即使拖过位置也不沿用，绝不落在 x470 y101 */
        bar.classList.remove('qm-bar-pinned');
        BAR.pinned = false;
        bar.style.left = ''; bar.style.top = '';
        bar.style.right = ''; bar.style.bottom = '';
      } else if (BAR.userMoved) {
        /* 只有「用户主动展开且拖过」才使用自定义位置；展开态仍受 clamp 限制 */
        BAR.pinned = true;
        bar.classList.add('qm-bar-pinned');
        clampBar();
      }
    }
    fold.addEventListener('click', function (e) {
      e.stopPropagation(); e.preventDefault();
      BAR.folded = !BAR.folded;
      applyFold();
    });
    head.addEventListener('dblclick', function (e) {
      e.stopPropagation(); BAR.folded = !BAR.folded; applyFold();
    });

    /* --- 拖动：PointerEvent 优先，touch 回退；位置限制在视口内 --- */
    function clampBar() {
      try {
        var vw = window.innerWidth || 360, vh = window.innerHeight || 640;
        var rect = bar.getBoundingClientRect ? bar.getBoundingClientRect() : null;
        var bw = rect ? rect.width : 120, bh = rect ? rect.height : 40;
        if (BAR.left == null) return;
        BAR.left = Math.max(0, Math.min(vw - bw, BAR.left));
        BAR.top = Math.max(0, Math.min(vh - bh, BAR.top));
        bar.style.left = BAR.left + 'px';
        bar.style.top = BAR.top + 'px';
        bar.style.right = 'auto'; bar.style.bottom = 'auto';
      } catch (e) { }
    }
    function savePos() {
      try { store.set('bar_pos_v4', JSON.stringify({ left: BAR.left, top: BAR.top })); } catch (e) { }
    }
    var startX = 0, startY = 0, startL = 0, startT = 0;
    function onDown(e) {
      if (e.target === fold || BAR.dragging) return;   // 多套事件源只处理第一个
      var pt = e.touches && e.touches[0] ? e.touches[0] : e;
      if (!pt || !isFinite(pt.clientX)) return;
      var rect = bar.getBoundingClientRect ? bar.getBoundingClientRect() : null;
      BAR.left = rect ? rect.left : BAR.left;
      BAR.top = rect ? rect.top : BAR.top;
      startX = pt.clientX; startY = pt.clientY;
      startL = BAR.left; startT = BAR.top;
      BAR.dragging = true;
      head.classList.add('qm-dragging');
      if (e.preventDefault) e.preventDefault();
    }
    function onMove(e) {
      if (!BAR.dragging) return;
      var pt = e.touches && e.touches[0] ? e.touches[0] : e;
      if (!pt || !isFinite(pt.clientX)) return;
      BAR.left = startL + (pt.clientX - startX);
      BAR.top = startT + (pt.clientY - startY);
      BAR.pinned = true;
      bar.classList.add('qm-bar-pinned');
      clampBar();
      if (e.preventDefault) e.preventDefault();
    }
    function onUp() {
      if (!BAR.dragging) return;
      BAR.dragging = false;
      BAR.userMoved = true;             // 只有主动拖过，展开时才使用自定义位置
      head.classList.remove('qm-dragging');
      savePos();
    }
    /* 三套事件源都注册：Android WebView 走 PointerEvent，老 WebView 走 touch，
       桌面/测试环境走 mouse。BAR.dragging 保证同一手势只被处理一次。 */
    head.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    head.addEventListener('touchstart', onDown, { passive: false });
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onUp);
    head.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('resize', clampBar);

    if (BAR.userMoved && !BAR.folded) clampBar();
    applyFold();
  }

  function ensureToolbar() {
    try { buildToolbar(); } catch (e) { }
  }
  function bootUI() {
    try {
      var st = document.getElementById('status');
      if (st) st.textContent = '单机公测 · 本地快照 · 无服务器';
      var connect = document.getElementById('connect');
      if (connect) connect.textContent = '进入单机版';
      var nick = document.getElementById('nick');
      if (nick && !nick.value) nick.value = '自测蛊师';
      /* offline-0.5：登录态明确打 class，CSS 只保留登录卡；
         反馈工具条延迟到 QM_OFFLINE.start()（进入主界面）才创建。 */
      document.body.classList.add('qm-phase-login');
      var lr = document.getElementById('btnLoginReport');
      if (lr) lr.onclick = function () { api.exportBugReport(); };
      var kb = document.getElementById('btnKaiLocal');
      if (kb) kb.onclick = function () { api.intent({ type: 'kai_open' }); };
      var br = document.getElementById('btnBattleReport');
      if (br) br.onclick = function () { api.exportBugReport(); };
    } catch (e) { }
  }

  loadState();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootUI);
  else bootUI();
  window.addEventListener('beforeunload', function () { try { saveState(); } catch (e) { } });
})();
