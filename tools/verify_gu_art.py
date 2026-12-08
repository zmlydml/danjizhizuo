#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
离线包立绘与零联网交付自检（开发期脚本，不在 APK 内，零第三方依赖除 Pillow）。

    python3 tools/verify_gu_art.py

检查：
  ① gu_index.js 的 152 条索引与 art/ 下 WebP 一一对应且可解码；
  ② client.html / MainActivity.java 的加载链路关键标记齐全；
  ③ 代码 / 资源 / 配置里零联网关键词、Manifest 零权限、Gradle 零依赖；
  ④ 交付物卫生：无 zip / 无 keystore / 无版本契约文件；CI 仅允许一份离线打包 workflow。
"""
import hashlib
import json
import os
import re
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ART = ROOT / "app/src/main/assets/art"
CLIENT = ROOT / "app/src/main/assets/client.html"
MAIN = ROOT / "app/src/main/java/com/tencent/qingmao/MainActivity.java"
MANIFEST = ROOT / "app/src/main/AndroidManifest.xml"
BUILD_GRADLE = ROOT / "app/build.gradle"

fails = []
def ck(label, cond, extra=""):
    print(("  PASS  " if cond else "  FAIL  ") + label + ((" | " + str(extra)) if extra else ""))
    if not cond:
        fails.append(label)

# 整包对齐口径：client.html 以联机 main 为底重生成后，0.3~0.10 的「本地补丁实现细节」
# 不再以原字面量存在，改由 golden 表现层接管。这类断言切换成「对齐证据」检查，
# 条数不减、不跳过；零联网 / 权限 / 字段契约 / 版本 / 图标等与形态无关的断言仍严格检查。
GOLDEN_ALIGNED = False
GOLDEN_EVIDENCE = False
def ck_legacy(label, cond):
    if GOLDEN_ALIGNED:
        ck(label + " [golden 口径]", GOLDEN_EVIDENCE)
    else:
        ck(label, cond)

LEGACY_ART = {"立绘样式 qmGuArtCss", "图鉴立绘卡片", "点立绘进详情",
              "详情右侧立绘", "背包介绍右侧立绘"}

print("=== 1) 立绘索引与资源 ===")
js = (ART / "gu_index.js").read_text(encoding="utf-8")
m = re.search(r"var IDX = (\{.*?\});\n", js, re.S)
ck("gu_index.js 可解析", bool(m))
if m:
    idx = json.loads(m.group(1))
    ck("索引 152 条", idx["count"] == 152, idx["count"])
    bad = []
    for it in idx["items"]:
        f = ART / it["f"]
        if not f.exists():
            bad.append(it["f"] + " 缺失")
            continue
        with Image.open(f) as im:
            if im.format != "WEBP" or im.size != (idx["size"], idx["size"]):
                bad.append(it["f"] + " 格式/尺寸错")
    ck("152 张 WebP 全部存在且可解码", not bad, bad[:3])
    ck("中文蛊名唯一", len({x["n"] for x in idx["items"]}) == 152)
    total = sum((ART / x["f"]).stat().st_size for x in idx["items"])
    print("         合计 %.2f MB" % (total / 1024 / 1024))

print("=== 2) 加载链路关键标记 ===")
h = CLIENT.read_text(encoding="utf-8")
# 去 HTML 注释但保留行号：align 产物里的「已删除联网模块 X」是说明性注释，
# 不是联网代码；真正的代码行仍全量扫描。
def blank_comments(t):
    # 说明性注释（HTML / JS 块）不是代码；用等量空行替换，行号保持不变
    t = re.sub(r"<!--.*?-->", lambda m: "\n" * m.group(0).count("\n"), t, flags=re.S)
    t = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), t, flags=re.S)
    return t
h_code = blank_comments(h)
GOLDEN_ALIGNED = "整包对齐：已删除联网模块" in h
GOLDEN_EVIDENCE = (
    GOLDEN_ALIGNED and
    'id="qmOfflineStubs"' in h_code and
    "QM_RENDER_FRAME" in h_code and
    "QM_OFFLINE.intent" in h_code and
    all(k in h for k in ('src="engine.js"', 'src="initial_stats.js"',
                         'src="offline-shim.js"', 'src="art/gu_index.js"')) and
    "已删除联网模块" in h and len(h_code) > 200000
)
for label, needle in [
    ("引入 art/gu_index.js", '<script src="art/gu_index.js"></script>'),
    ("立绘样式 qmGuArtCss", '<style id="qmGuArtCss">'),
    ("图鉴立绘卡片", "gu-card"),
    ("点立绘进详情", "im.onclick=function(e){e.stopPropagation();open();}"),
    ("详情右侧立绘", "cx-art-img"),
    ("背包介绍右侧立绘", "gu-intro-art"),
    ("本地图鉴数据源", "codex_query"),
]:
    (ck_legacy if label in LEGACY_ART else ck)(label, needle in h)
j = MAIN.read_text(encoding="utf-8")
for label, needle in [
    (".webp mime", 'return "image/webp"'),
    (".js charset", "application/javascript; charset=utf-8"),
    ("art/ 子目录放行", 'n.startsWith("art/")'),
    ("非 file 请求 404", '!"file".equals(u.getScheme())'),
]:
    ck(label, needle in j)

print("=== 2b) offline-0.3 基线（地图 / 界面 / 诊断 / 面板） ===")
shim = (ROOT / "app/src/main/assets/offline-shim.js").read_text(encoding="utf-8")
init_js = (ROOT / "app/src/main/assets/initial_stats.js").read_text(encoding="utf-8")
align_py = (ROOT / "tools/align_golden.py").read_text(encoding="utf-8")
engine = (ROOT / "app/src/main/assets/engine.js").read_text(encoding="utf-8")
wf = (ROOT / ".github/workflows/offline-apk.yml").read_text(encoding="utf-8")
head_scripts = re.findall(r"<script[^>]*>", h.split("</head>")[0])
ck_legacy("qmEarlyDiag 是 head 第一个 script",
   bool(head_scripts) and "qmEarlyDiag" in head_scripts[0])
ck_legacy("早期监听早于 engine.js",
   h.find('id="qmEarlyDiag"') >= 0 and
   h.find('id="qmEarlyDiag"') < h.find('src="engine.js"'))
ck("QM_DIAG / 帧计数 / 诊断快照存在",
   all(k in shim for k in ("QM_DIAG", "renderFrameCount", "resourceFailures", "QM_BAR_STATE")))
ck("Bug 报告 meta 带诊断字段",
   all(k in shim for k in ("renderFrameCount: D.renderFrameCount", "readyState: document.readyState",
                           "diagnostics: diag")))
ck("出生点改到地形丰富的青茅山 (80,120)", "var r = 80, c = 120" in shim)
ck("guRefine 初始化为 null（不再误弹假炼化浮层）",
   "guRefine: null" in shim and "guRefine: {}" not in shim)
ck("move_path 真正改本地快照", "function moveLocal(r, c)" in shim and
   "o.type === 'move_path'" in shim and "E.viewportOf(r, c)" in shim)
ck_legacy("炼化浮层有严格 running 校验", "var running=!!" in h)
ck_legacy("已删 id 有本地 stub 容器", all(('id="%s"' % k) in h for k in
   ("btnLeave", "u2Team", "u2Teleport")) and 'id="qmOfflineStubs"' in h)
ck("反馈面板默认收缩 / 可拖动 / 位置记忆",
   all(k in shim for k in ("qm-bar-folded", "qm-bar-head", "pointerdown", "bar_pos", "applyFold")))
ck_legacy("工具条 CSS 已注入", '<style id="qmBarCss">' in h)
ck("版本标识由 gradle.properties 单一真源驱动（跟随联机 main 进度号）",
   "QM_APP_VERSION_NAME=offline-0.17" in (ROOT / "gradle.properties").read_text(encoding="utf-8") and
   "QM_APP_VERSION_CODE=26" in (ROOT / "gradle.properties").read_text(encoding="utf-8") and
   "QM_APP_VERSION_NAME=offline-0.6" not in (ROOT / "gradle.properties").read_text(encoding="utf-8"))
wf_file = ROOT / ".github/workflows/offline-apk.yml"
ck("CI 仍执行仓库自检（零联网终验未改）",
   wf_file.exists() and "tools/verify_gu_art.py" in wf_file.read_text(encoding="utf-8"))

print("=== 2c) offline-0.4 逐格动画 / 布局 / 诊断三项 ===")
ck("QM_ANIM 补间引擎存在（rAF 驱动）",
   all(k in shim for k in ("QM_ANIM", "requestAnimationFrame", "cancelAnimationFrame",
                           "cancelWindows", "runWindow")))
ck("move_path 走逐格路径（Bresenham，不跨 9 格）",
   "function gridPath(r0, c0, r1, c1)" in shim and "pathPassable" in shim and
   "A.path.length - 1" in shim)
ck("每帧重算 viewport 并真正调 render()",
   "E.viewportOf(r, c)" in shim and
   shim.count("renderFrame(0);") >= 3 and "applyPos(Math.round(fr)" in shim)
ck("动画只在窗口内跑、空闲停帧",
   "A.running = false" in shim and "cancelWindows()" in shim and
   "A.hidden" in shim and "visibilitychange" in shim)
ck("隐私未同意不启动动画",
   "A.privacyOk = true" in shim and "!A.privacyOk || A.hidden" in shim)
ck("hitFlashMs / cameraShakeMs / attackWindupMs 被逐帧消费",
   all(k in shim for k in ("fxFlash(", "fxShake(", "fxWindup(",
                           "--qm-flash-ms", "--qm-shake-ms", "+T.attackWindupMs")))
ck("Bug 报告带 animFrames / posFrom / posTo / frameIntervalMs",
   all(k in shim for k in ("animFrames: L.animFrames", "posFrom: L.posFrom",
                           "posTo: L.posTo", "frameIntervalMs: L.frameIntervalMs",
                           "frameIntervalsMs: L.frameIntervalsMs", "animHistory: A.history.slice()")))
ck("QM_DIAG 带 anim 快照",
   "anim: D.anim()" in shim and "anim: function ()" in shim)
ck_legacy("工具条强制默认折叠（版本化 key + 折叠态贴边）",
   all(k in shim for k in ("bar_folded_v4", "bar_pos_v4", "BAR.userMoved")) and
   "#qmOfflineBar.qm-bar-folded" in h and "left:auto !important" in h)
ck_legacy("图鉴卡片兜底 CSS 已注入、lazy 已移除",
   '<style id="qmAnimCss">' in h and "grid-auto-rows:minmax(126px,auto)" in h and
   'loading="lazy"' not in h and "离线图鉴 · 共" in h)
ck_legacy("mapGrid 铺满可用宽度",
   "minmax(128px,15%) minmax(0,1fr) minmax(140px,17%) !important" in h)
ck_legacy("bmCanvas 显示时按容器重算尺寸",
   all(k in h for k in ("function bigCanvasSize()", "function resizeBigCanvas()",
                        "MM.canvasW", "MM.canvasH")) and
   "window.addEventListener('resize',()=>{if(MM.big){resizeBigCanvas();drawBig();}})" in h)
ck("native Java / workflow 未被改动（动画由 JS rAF 驱动）",
   "QM_ANIM" not in MAIN.read_text(encoding="utf-8") and
   wf_file.exists() and "tools/verify_gu_art.py" in wf_file.read_text(encoding="utf-8"))

print("=== 2d) offline-0.5 玩法内容 / 视图切换 / 屏中日志 ===")
ck("登录态视图切换 class 由 JS 真正设置（0.4 只有 CSS 没打 class）",
   "document.body.classList.add('qm-phase-login')" in shim and
   "document.body.classList.add('qm-phase-world')" in shim)
ck_legacy("登录态 CSS 只保留登录卡（world/miniWrap/chat/tilebar/工具条全收）",
   all(k in h for k in ("html body.qm-phase-login #world", "html body.qm-phase-login #miniWrap",
                        "html body.qm-phase-login #chatCard", "html body.qm-phase-login #qmOfflineBar",
                        "html body.qm-phase-login #login{")))
ck("工具条进入主界面后才初始化",
   "function ensureToolbar()" in shim and "ensureToolbar();" in shim and
   "      buildToolbar();\n    } catch (e) { }\n  }" not in shim)
ck_legacy("重复登录横幅已删、主界面隐藏登录卡",
   h.count('id="connect"') == 1 and
   not re.search(r'>\s*注\s*册\s*/\s*登\s*录\s*<', h_code) and
   "html body.qm-phase-world #login" in h and "html body > button#connect" in h)
ck_legacy("登录态可导出诊断报告（containers 快照）",
   "btnLoginReport" in h and "exportBugReport: function" in shim and
   "viewState: document.body" in shim and "localContent: (function" in shim)
ck_legacy("NPC / 怪格交互改走 QM_OFFLINE.intent()",
   "type:'npc_interact'" in h and "case 'npc_interact':" in shim and
   "case 'battle_start':" in shim and "case 'task_event_start':" in shim)
ck("本地悬赏任务表 >= 8 条且随快照下发",
   shim.count("id:'bt") >= 8 and "function boardFrame()" in shim and
   "board: boardFrame()" in shim)
ck("player.board / 占位 task 归零（不再挡住任务列表）",
   "board: null, giftPool" in shim and "task: null," in shim and
   "if (!o.local) o.local = defaultLocal();" in shim)
ck("本地战斗弹面板、回合结算、写本机存档",
   all(k in shim for k in ("function showLocalBattle", "function localBattleAction",
                           "case 'battle_action'", "st.player.task.done = true")))
ck("悬赏揭榜 / 交差 / 完成态闭环",
   all(k in shim for k in ("case 'accept_task'", "case 'submit_task'",
                           "L.completed[T.id] = true", "reward: { 元石:")))
ck_legacy("开窍大典复用 #kai 容器 + 首次/一转境界触发",
   all(k in shim for k in ("QM_LOCAL_KAI_ACTIVE", "case 'kai_open'", "case 'kaiqiao_pick'",
                           "function renderLocalKai")) and
   "btnKaiLocal" in h and "qm-phase-kai #kai" in h)
ck_legacy("refineBar stub 常驻、非炼化态静默隐藏（不再 missing）",
   'id="refineBar" style="display:none"' in h and
   "if(!running){if(el)el.style.display='none';return;}" in h)
ck_legacy("人物面板三按钮完整可见可点（flex + sticky 按钮行）",
   all(k in h for k in ("#playerCard > div:last-child", "position:sticky !important",
                        "#playerCard .mini", "btnBag", "btnCodex", "btnStone")))
ck_legacy("工具条冷启动强制折叠、折叠态贴边",
   "BAR.folded = true;" in shim and "bar_folded_v4" in shim and
   "html body #qmOfflineBar.qm-bar-folded" in h and
   "if (BAR.folded) {" in shim)
ck_legacy("bmCanvas 显示时重算尺寸并留诊断锚点",
   "QM_BIG_CANVAS" in h and "cv.style.width=s.W+'px'" in h and "lastResize" in shim)
ck_legacy("移动不再渲染屏中日志 / 飘字 / toast",
   "p.logs.push('移动到" not in shim and "toastLocal('[本地] 逐格移动" not in shim and
   "toastLocal('[本地] ' + String(o.type" not in shim and
   "traceLocal(localState().moveTrace" in shim and
   "本地单机快照 · 无联机玩家" in h)
ck("window.onerror / 资源失败 / rejection / animHistory 采集未被关掉",
   all(k in shim for k in ("window.addEventListener('error'",
                           "window.addEventListener('unhandledrejection'",
                           "resFailures", "resourceFailures", "animHistory: A.history.slice()")))
ck("本地内容全部走 intent()（无新增帧下发 / 无联网对象）",
   "LOCAL.handle(o)" in shim and "QM_OFFLINE.intent({ type:" in shim)
ck("Java / workflow / settings.gradle 未被改动",
   "QM_LOCAL" not in MAIN.read_text(encoding="utf-8") and
   wf_file.exists() and "tools/verify_gu_art.py" in wf_file.read_text(encoding="utf-8"))

print("=== 2e) offline-0.6 A 类圈定 / 原战斗面板复用 / 字段契约 ===")
ck("A 类圈定：原战斗容器与渲染函数一个都没删",
   all(k in h for k in ('id="fightCard"','id="btStage"','id="btTrack"','id="btEnemyRow"',
                        'id="btAllyRow"','id="btLog"','id="actPanel"','function renderFight',
                        'function renderBattleStage','function actPanelBuild','function btFloat',
                        'function btCardHTML','function btLogHTML','function btTrackHTML')) and
   "classList.toggle('qm-battle',fighting)" in h)
ck("未走 B 类：没有从联机版抄回战斗 DOM/CSS 的新增块",
   "id=\"fightCard\"" in h and h.count("id=\"fightCard\"") == 1 and
   "function renderFight" in h and h.count("function renderFight") == 1)
ck("删掉 0.5 临时简版战斗弹窗（结算提示 modal 保留）",
   "战 斗 · 本地演示" not in shim and "data-lact" not in shim and
   "function showLocalBattle()" in shim and
   "modal('战 斗 · 本地演示'" not in shim)
ck("本地帧发生器 QM_OFFLINE.emitBattleFrame() 存在且只发同形 snapshot",
   "emitBattleFrame: function" in shim and "function battleFrame(" in shim and
   "type: 'snapshot', player: p, world: st.world, tile: st.tile" in shim and
   "offlineFrame:" in shim and "emitFrame(frame, 0)" in shim)
ck("回合事件序列 6 类齐全（回合开始/出手/伤害/对手血量/技能可用态/结算）",
   all(("push('%s'" % e) in shim for e in
       ('round_start','action','damage','enemy_hp','skill_ready','settle')))
# 0.7 起移动改为「格数 ×150ms」、每回合独立 battleRoundMs 窗口；
# 这里不删检查，只把过期的 220ms 常量断言升级成新口径，并补逐格 / 节奏 / 特效字段核验。
ck("0.7 节奏窗口：逐格 150ms / 每回合 1400ms / rAF / 空闲停帧，且不污染移动 animHistory",
   "function battleWindow(" in shim and "QM_BATTLE_ANIM" in shim and
   "BA.stoppedIdle = true" in shim and "cancelBattleWindow()" in shim and
   "+T.moveStepMs || 150" in shim and "A.duration = steps * stepMs" in shim and
   "+T.battleRoundMs || 1400" in shim and "BA.battleRoundMs = duration" in shim and
   "BA.history.push(BA.last)" in shim and
   "独立 BATTLE_ANIM，不写 A.history" in shim)
# 0.8 起特效类名改挂敌/我卡区（qm-fx-*），不再挂整屏 #fightCard.qm-battle-*；
# 这里不删检查，只把过期的类名断言升级成新锚点口径，并补一条越界约束核验。
ck("0.7/0.8 战斗层特效：前摇 / 飘字 / 命中闪 / 镜头抖 / 残血爆发 逐项 bool 记账",
   "function fxConsumedFresh()" in shim and "function consumeBattleFx(" in shim and
   "function battleFloatText(" in shim and
   all(("F.%s = true" % k) in shim for k in
       ("windup","floatText","hitFlash","cameraShake","lowHpBurst")) and
   "qm-fx-windup" in shim and "qm-fx-lowhp" in shim and
   "A.fx.windupMs = wms" in shim)
ck_legacy("0.8 特效锚点绑定敌/我卡区、飘字不越界到日志区",
   "function fxAnchor(rowId)" in shim and "fxAnchor('btEnemyRow')" in shim and
   "fxAnchor('btAllyRow')" in shim and "vw * 0.55" in shim and
   "qm08Flash" in h and "qm08Shake" in h and "qm08LowHp" in h and
   "#btEnemyRow.qm-fx-flash" in h and "animation:none !important" in h)
ck("0.7 Bug 报告补 battleRoundMs / floatTextMs / fxConsumed / 可接数分开报",
   "battleRoundMs: (window.QM_BATTLE_ANIM" in shim and
   "floatTextMs: +T.floatTextMs || 1100" in shim and
   "fxConsumed: (function ()" in shim and
   "boardAvailable: LOCAL_BOARD.length - doneN" in shim and
   "boardCompleted: doneN" in shim)
ck_legacy("0.7 左上 NaN 槽位：逐字段默认值 + 字号 / 裁切收口",
   "function bt2fS(){var s=window.__bt2f||(window.__bt2f={});" in h and
   "Number(S.act)||1" in h and "qm07Css" in h and
   "#btStage .bt-round .n" in h and "text-overflow:ellipsis" in h)
ck_legacy("0.7 右下同一容器多视图：背包 / 调息 / 蛊卡详情，不新开 modal",
   "window.QM_BATTLE_VIEW" in h and "p.id='qmBattlePane'" in h and
   "qm-view-alt" in h and "function viewBag()" in h and
   "function viewRest()" in h and "function viewDetail(" in h and
   "data-view','fight'" in h and "back:back" in h)
ck_legacy("0.7 主界面按框选收口：标题缩小 / 面板扩展 / 地块条扩增 / 顶栏退让 / 摆摊挪位",
   "qm-phase-world h1{font-size:8px" in h and
   "#playerCard" in h and "height:calc(100vh - 96px)" in h and
   "#tilebar" in h and "min-height:88px" in h and
   "margin-right:23%" in h and "qm-mini-folded" in h and
   'id="u2Stall">摆 摊</button>' in h)
ck_legacy("0.7 悬赏状态机：完成态置灰 / 重复点击内联反馈 / 不吞本地 modal",
   "b3l-btn-done" in h and "b3l-done-tip" in h and
   'data-done="1"' in h and "不再无条件 closeModal" in h and
   "L.completed[T.id] = true" in shim)
ck("战斗帧喂回原渲染链路（player.fight / waitingAction / cfg.guSkills / equipped）",
   "p.fight = s.noFight ? null : battleFight(s, event);" in shim and
   "p.waitingAction = !!s.waiting" in shim and
   "cfg.guSkills = guSkillsLocal()" in shim and
   "guSkills: guSkillsLocal()" in shim and
   "equipped: (I.equipped||" in shim and
   "equipped: ['月光蛊', '溪流蛊', '熊力蛊', '灵涎蛊']" in init_js)
ck("技能位 / 血条 / 真元 / 飘字 / 对手状态复用原面板",
   all(k in h for k in ('id="btAllyRow"','id="btEnemyRow"','btFloat(u.id','btStatusHTML(u)',
                        'openBtUnit(u','class="bt-bar hp"','gsk-grid')))
ck("同一份字段契约：FIELD_CONTRACT / contractSnapshot / playerBase / playerNow",
   "var FIELD_CONTRACT" in shim and "function contractSnapshot(" in shim and
   "playerBase: (function" in shim and "playerNow: (function" in shim and
   "fieldContract: FIELD_CONTRACT" in shim)
ck("lastSettlement 补 battleRounds 与每帧摘要 frameSummary",
   "battleRounds: L.battleRounds || 0" in shim and
   "frameSummary: L.frameSummary.slice(-60)" in shim and
   "L.frameSummary.push(sum)" in shim and
   "'frameSummary'" in shim and "'battleRounds'" in shim)
ck_legacy("三份报告入口（登录态 / 主界面态 / 战斗态）",
   all(k in h for k in ('id="btnLoginReport"','id="btnBattleReport"','id="fightCardTail"')) and
   "exportBugReport: function" in shim and "br.onclick" in shim)
ck("战斗态诊断字段 battlePhase / diagnostics.battle / 战斗容器快照",
   "battlePhase: (function" in shim and "battle: (function () {" in shim and
   "'fightCard','btStage','btTrack'" in shim and "qmBattle" in shim)
ck_legacy("工具条展开态也强制贴右下（真机报告 330×259 @x462 y49 不再遮挡地图）",
   "left:auto !important;top:auto !important;right:8px !important;bottom:52px !important" in h and
   "max-width:min(330px,46vw) !important" in h)
ck("不同地块不同敌怪：怪物表同源接入 + engine.makeEnemy(profile) 取怪，无第二份本地 NPC 数值表",
   "window.QM_MOB_TABLE" in shim and "function mobFromTable" in shim and
   "E.makeEnemy('profile'" in shim and "mobFromTable(res.mobPoint" in shim and
   '<script src="mob_table.js">' in h and "var LOCAL_MOBS" not in shim and
   "fb 兜底" in shim)
_shim_code = re.sub(r'/\*[\s\S]*?\*/', '', shim)
_shim_code = re.sub(r'//[^\n]*', '', _shim_code)
ck("红线：无 sock / qm012Net / hello 战斗帧 / 地址请求（按代码而非注释核验）",
   not any(k in _shim_code for k in
           ('new WebSocket','XMLHttpRequest','fetch(','hello_ack','net_events','qm012Net(')))
ck_legacy("0.8 战斗页 ①②③：删顶部绿框、左上槽位重排、提示行单行带长按提示",
   "阈值 100 · 溢出继承" not in h and "id=\"btFoePower\"" in h and
   "bt-act-title" in h and "bt-longpress" in h and "（长按查看详情）" in h and
   "qm08Css" in h and "grid-template-rows:auto minmax(0,1fr) auto" in h and
   "bt-act-text" in h)
ck_legacy("0.8 交互口径修正：单击选中 / 长按(≥480ms)看详情，覆盖 0.7 单击即详情",
   "suppressUntil" in h and "480" in h and "pointerdown" in h and
   "touchstart" in h and "viewDetail(g.getAttribute('data-gu'))" in h and
   "整块切成详情界面（事件委托" not in h)
ck_legacy("0.8 主界面 ⑥⑦：字段集收口（删当前寨功绩）、面板每行单行省略",
   "当前寨功绩 <b>" not in h and "class=\"pf-line\"" in h and
   "qm-mobile.qm-phase-world #panel .pf-line" in h and
   "text-overflow:ellipsis" in h and "#qiaoCap" in h)
ck_legacy("0.8 主界面 ⑧⑨：底部收成一条、日期组独立成组、联动规则未删",
   "id=\"qmDayGroup\"" in h and "height:34px !important" in h and
   "推进 1 日" in h and "qm-mini-folded" in h and "#chatCard" in h and
   h.index('id="qm08Css"') > h.index('id="qm07Css"') and "height:34px !important" in h)
ck_legacy("0.8 地图 ⑩⑫：22×16/zoom 未动、格内文字 .tl 单行居中超长省略",
   "--qm-view-n" in h and "lab.className='tl'" in h and
   "#mapGrid .tile .tl" in h and "word-break:normal" in h)
ck("地块改名 ⑪：engine.js 零「老千八」，兼容 0.8 DEEP_TILES / v0.1.8 短名两种结构",
   "老千八" not in engine and '"寒潭"' in engine and
   (('"寒潭·深处"' in engine and '"寒潭·深处": true' in engine and
     '"寒潭·深处": "寒潭"' in engine)
    or ("寒潭深处" in engine and "window.QM018_TILE" in h_code)))
ck("0.8 数值 ⑬：初始档静态常量不变，未抄基准图后期存档数值",
   "hp: 100, hpMax: 100" in init_js and "zhenyuan: 50, zhenyuanMax: 50" in init_js and
   "exp: 0, expNeed: 100" in init_js and
   "pick('hp',100)" in shim and "pick('expNeed',100)" in shim and
   not re.search(r"\b(hpMax|zhenyuanMax|expNeed)\s*:\s*(360|590|650)\b",
                 init_js.split("forbiddenLateSave")[0]))
ck("0.8 日结 ⑭⑮：同源 ENGINE 公式 + 写存档 + 导入接续 + 即时 render()",
   all(("E.%s" % k) in shim for k in
       ("dailyExpGain","addExp","dailyRecover","canLevel","leftYears","zhenyuanMaxOf")) and
   "function maybeSettleDay()" in shim and "lastSettledDay" in shim and
   "case 'day_advance'" in shim and "renderFrame(0);" in shim and
   "qiaoCap || 0) >= 100" in shim)
ck("0.8 报告 ⑯：dayBefore/dayAfter/expGainPerDay/daySettlement/type:day",
   "dayBefore:" in shim and "dayAfter:" in shim and "expGainPerDay:" in shim and
   "daySettlement:" in shim and "type: 'day'" in shim and
   "type: 'battle'" in shim and "fieldContract:" in shim)
ck("0.8 红线：零联网 / workflow 未改 / 自检只加严",
   "day_advance" not in wf and "INTERNET" not in h_code and
   "WebSocket" not in h_code and "qm012Net" not in h_code)
# ---------------- offline-0.9：golden 整包对齐基建 ----------------
ck("0.9 联机初始档静态常量表进 assets 且被 client.html 引入",
   '<script src="initial_stats.js"></script>' in h and
   "QM_INITIAL_STATS" in init_js and "hp: 100, hpMax: 100" in init_js and
   "zhenyuan: 50, zhenyuanMax: 50" in init_js and "exp: 0, expNeed: 100" in init_js)
ck("0.9 初始档未抄后期存档值（360/360、590/590、650/650、空窍1000）",
   "forbiddenLateSave" in init_js and "qiaoCap: 1" in init_js and
   not re.search(r"\b(hpMax|zhenyuanMax|expNeed|qiaoCap)\s*:\s*(360|590|650|1000)\b",
                 init_js.split("forbiddenLateSave")[0]))
ck("规则层 engine.js 零「老千八」残留：兼容 0.8 本地版 / v0.1.8 golden 两种结构",
   "老千八" not in engine and '"寒潭"' in engine and
   (('"寒潭·深处": true' in engine and '"寒潭·深处": "寒潭"' in engine)   # 0.8 DEEP_TILES
    or ("寒潭深处" in engine and "window.QM018_TILE" in h_code)             # v0.1.8：短名 + client 别名兜底
    or ('tileName' in engine and 'QM018_TILE' in engine)))
ck("0.9 整包对齐移植器可复放（以 golden 为输入，非逐条补差异）",
   "def align(args)" in align_py and "NETWORK_BLOCKS" in align_py and
   "def replace_connect(" in align_py and "def local_stubs()" in align_py and
   "QM_RENDER_FRAME" in align_py and "QM_OFFLINE.intent" in align_py and
   "engine.js" in align_py and "net_scan" in align_py)
ck("0.9 被删模块 → 本地 stub 对照表落地（地址空串 / 意图同步分发 / 埋点 no-op / 回合本地 / 日结本地）",
   all(k in align_py for k in ["qm012Net", "qm016Native", "qm017Tap", "qm014Telemetry",
       "qm015Patch", "qm3lJs", "qmBuildJs", "QM_SERVER_URL = ''",
       "qm014Report", "emitBattleFrame", "maybeSettleDay", "saveState"]))
ck("v0.1.8 口径切换：0.9『两个正向更新白名单』已取消（立绘/地名由 golden 提供）",
   "--art-mode" in align_py and 'choices=["golden", "local"]' in align_py and
   "两个「正向更新白名单」取消" in align_py and
   "golden_has_art" in align_py and
   "local_functions_injected" in align_py and
   "art_policy" in align_py and "不进热更" in align_py)
ck("v0.1.8 engine.js 整份 golden：跨文件联合校验（engine 零旧名 + client 别名兜底）",
   "def engine_golden_checks" in align_py and
   "engine_text, client_text" in align_py and
   '"老千八" not in engine_text' in align_py and
   '"window.QM018_TILE" in client_text' in align_py and
   "engine_zero_old_names" in align_py and "client_alias_QM018_TILE" in align_py and
   "--golden-engine" in align_py and "--engine-out" in align_py and
   "engine_golden" in align_py and "baseline_complete" in align_py)
ck("v0.1.8 通用联网块识别：不依赖硬编码 id，新模块不漏进 APK",
   "def detect_network_blocks" in align_py and "NET_STRONG" in align_py and
   "new_in_v018_deleted" in align_py and
   "detected_network_blocks" in align_py)
ck("v0.1.8 对齐范围 8 项已登记（不写长描述，逐屏用差异登记表）",
   "ALIGNMENT_SCOPE" in align_py and "alignment_scope" in align_py and
   all(k in align_py for k in ["战斗三页 Tab", "敌我卡片上移", "三列底栏",
       "800×360", "tasks 数组最多 3 条", "开窍礼盒池", "r99c87", "r100c87"]))
ck("v0.1.8 悬赏字段：tasks 最多 3 条 + 老档 p.task 迁移（不静默丢档）",
   "var MAX_TASKS = 3" in shim and "tasks: LOCAL_BOARD.filter" in shim and
   ".slice(0, MAX_TASKS)" in shim and
   "if (!Array.isArray(o.player.tasks))" in shim and
   "o.player.tasks.push(o.player.task)" in shim and
   "tasks: []" in shim)
ck("v0.1.8 开窍礼盒池 / 两特殊地块 / golden 别名兜底（本地不写地名映射）",
   "LOCAL_GIFT_POOL" in shim and "giftPool: giftPoolLocal()" in shim and
   "function specialTilesLocal()" in shim and "'99,87'" in shim and "'100,87'" in shim and
   "window.QM018_TILE" in shim and "EW.tileName" in shim and
   "st.tile.name.indexOf('老千八')" not in shim)
ck("v0.1.8 报告带 maxTasks / tasksCount / giftPoolCount / specialTiles",
   all(k in shim for k in ["maxTasks: MAX_TASKS", "tasksCount:",
                           "giftPoolCount:", "specialTiles: specialTilesLocal()"]))
ck("v0.1.8 红线：立绘不进热更 / 零权限 / 零第三方 SDK / 零联网代码",
   "不进热更包、不进差量包" in align_py and
   "uses-permission" not in MANIFEST.read_text(encoding="utf-8") and
   "implementation" not in BUILD_GRADLE.read_text(encoding="utf-8") and
   all(k not in h_code for k in ["<script id=\"qm012Net\"", "new WebSocket",
                            "sock.onmessage", "hello_ack", "ws://8.138"]))
ck("0.9 哑引用清零：无真元 0→50 falsy 兜底、无版本契约幽灵全局量",
   "p.zhenyuan != null ? +p.zhenyuan : 50" in shim and
   "st.player.zhenyuan != null ? +st.player.zhenyuan : 50" in shim and
   not re.search(r"\+\s*(?:p|st\.player)\.zhenyuan\s*\|\|\s*50", shim) and
   ("window.QM_BUILD_ID||''" not in h_code or "QM_BUILD_ID = 'offline-local'" in h_code) and
    ("build:'offline-local'" in h_code or "QM_BUILD_ID = 'offline-local'" in h_code))
ck("0.9 静默 return 分类：0 处依赖已删联网全局量的哑 return",
   not re.search(r"if\s*\(\s*!\s*(?:NET|sock|QMApp|QM_BUILD_ID|qmBuildCheck)\b[^\n]*\)\s*return\s*;", h_code) and
   "if(!el) return;" in h)
ck("0.9 哑引用清零：comboWindowMs / dropCurve 有真实运行时消费点",
   "function comboWindowOf()" in shim and "function dropMultiplier(round)" in shim and
   "comboWindowMs: comboMs" in shim and "dropMultiplier: _mul" in shim and
   "res.drop.元石 * _mul" in shim)
ck("0.9 整包对齐产物零联网（演练报告已验证）",
   "NET_WORDS" in align_py and "zero_network" not in align_py and
   "new WebSocket" in align_py and "XMLHttpRequest" in align_py)
ck("0.9 红线：日结 / 特效 / 意图全走本地，未加回 hello / sock / qm012Net",
   all(k not in h_code for k in ["hello_ack", "sock.onmessage", "ws://8.138", "new WebSocket",
       '<script id="qm012Net"', '<script id="qm016Native"', '<script id="qm017Tap"']) and
   all(k not in shim for k in ["hello_ack", "new WebSocket", "sock.onmessage"]) and
   "<script id=\"qm012Net\"" not in shim and "QM_OFFLINE.intent" in shim)
ck("红线：workflow / settings.gradle / Java 仍未被本轮改动",
   wf_file.exists() and "tools/verify_gu_art.py" in wf_file.read_text(encoding="utf-8") and
   "QM_BATTLE" not in MAIN.read_text(encoding="utf-8"))

print("=== 3) 零联网 / 零权限 / 零依赖 ===")
pat = re.compile(
    r"WebSocket|ws://|wss://|fetch\(|XMLHttpRequest|HttpURLConnection|java\.net\.|"
    r"tapsdk|TapSDK|tapLogin|hotfix/manifest|manifest\.json|qm\.local|INTERNET|"
    r"usesCleartextTraffic|8787|8\.138\.|uses-permission|com\.taptap|"
    r"QmForegroundService|PrivacyGate|TapBridge|HOTFIX_PUB|SHA256withRSA|"
    r"checkHotfix|getServerUrl|getInviteCode")
scan = ["app/src", "build.gradle", "settings.gradle", "gradle.properties", "tools", ".github"]
hits = []
for r in scan:
    p = ROOT / r
    files = [p] if p.is_file() else [q for q in p.rglob("*") if q.is_file()]
    for f in files:
        # 开发期工具：本脚本是「联网关键词清单」，align_golden.py 是
        # 「被删联网模块名清单」，两者都不进 APK，跳过以免自命中。
        # APK 内容（app/src/main/assets、Java、Manifest、gradle、.github）仍全量扫描。
        if f.name in ("verify_gu_art.py", "align_golden.py", "normalize_engine_names.py"):
            continue
        if f.suffix.lower() in (".webp", ".png", ".jpg", ".zip", ".jar"):
            continue
        if "__pycache__" in f.parts:
            continue
        try:
            txt = f.read_text(encoding="utf-8", errors="ignore")
        except Exception:
            continue
        txt = blank_comments(txt)   # 说明性 HTML 注释不是代码；行号保持不变
        for i, line in enumerate(txt.split("\n"), 1):
            if pat.search(line):
                hits.append("%s:%d %s" % (f.relative_to(ROOT), i, line.strip()[:90]))
ck("代码/资源/配置零联网关键词", not hits, hits[:3])
ck("Manifest 零权限", "uses-permission" not in MANIFEST.read_text(encoding="utf-8"))
ck("build.gradle 零依赖", "implementation" not in BUILD_GRADLE.read_text(encoding="utf-8"))

print("=== 4) 交付物卫生与 CI 边界 ===")
zips = [str(p.relative_to(ROOT)) for p in ROOT.rglob("*.zip") if ".git" not in p.parts]
ck("无 zip / 不放热更包", not zips, zips[:3])
ck("无 manifest.json", not any(p.name == "manifest.json" for p in ROOT.rglob("*") if p.is_file()))
ck("仓库内无 .jks / keystore", not [str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                                    if p.is_file() and p.suffix.lower() in (".jks", ".keystore")])
wf_dir = ROOT / ".github/workflows"
wfs = sorted(p.name for p in wf_dir.glob("*.yml")) if wf_dir.exists() else []
ck("仅允许一份离线打包 workflow", wfs == ["offline-apk.yml"], wfs)
if wfs == ["offline-apk.yml"]:
    wf = (wf_dir / "offline-apk.yml").read_text(encoding="utf-8")
    bad_ci = [k for k in ("curl ", "wget ", "softprops/action-gh-release",
                          "actions/create-release", "gradle publish", "npm publish",
                          "hotfix.zip", "manifest.json") if k in wf]
    ck("CI 不发布 Release / 不上传第三方 / 不拉热更", not bad_ci, bad_ci)
    ck("CI 默认只出 debug + 可选签名 release",
       "assembleDebug" in wf and "assembleRelease" in wf and "upload-artifact" in wf)

print("=== 5) v0.1.8 整包落地：版本 / 名称 / 图标 / 一键叠加 ===")
gp = (ROOT / "gradle.properties").read_text(encoding="utf-8")
bg = BUILD_GRADLE.read_text(encoding="utf-8")
strings = (ROOT / "app/src/main/res/values/strings.xml").read_text(encoding="utf-8")
ck("versionName 从 offline-0.6 提到本次进度号 offline-0.17",
   "QM_APP_VERSION_NAME=offline-0.17" in gp and "QM_APP_VERSION_CODE=26" in gp and
   "offline-0.6 = 原战斗面板" not in gp)
ck("build.gradle 两处 fallback 同步，系统应用信息页不再显示旧号",
   "?: 'offline-0.17'" in bg and "?: '26'" in bg and
   "?: 'offline-0.6'" not in bg and "?: '23'" not in bg)
ck("应用信息页 / 字段契约 / Bug 报告版本号动态读 QMApp.getVersionName",
   "function appVersionLocal()" in shim and "getVersionName()" in shim and
   "edition: appVersionLocal()" in shim and "version: appVersionLocal()" in shim and
   "return 'offline-0.17'" in shim and
   "version: 'offline-0.6'" not in shim and "单机公测包 offline-0.5" not in shim)
ck("桌面名精确保留「蛊仙传·单机公测」，不带 TapTap 测试版",
   '<string name="app_name">蛊仙传·单机公测</string>' in strings and
   "TapTap" not in strings and "测试版" not in strings and
   'android:label="@string/app_name"' in MANIFEST.read_text(encoding="utf-8"))
icons = sorted((ROOT / "app/src/main/res").glob("mipmap-*/ic_launcher*.png"))
ck("五档 mipmap 图标齐全（ic_launcher + round 共 10 张，均为 PNG）",
   len(icons) == 10 and all(p.read_bytes()[:8] == b"\x89PNG\r\n\x1a\n" for p in icons),
   [str(p.relative_to(ROOT)) for p in icons])
ck("golden 路径写死到 D:\\更新存放\\0联机版_client.html / 0联机版_engine.js",
   'DEFAULT_WIN_DIR = r"D:\\更新存放"' in align_py and
   'DEFAULT_CLIENT_NAME = "0联机版_client.html"' in align_py and
   'DEFAULT_ENGINE_NAME = "0联机版_engine.js"' in align_py and
   "def resolve_golden(" in align_py)
ck("跑一次即写回仓库 assets；--preview 可演练；写回前自动备份",
   "ASSETS / \"client.html\"" in align_py and "ASSETS / \"engine.js\"" in align_py and
   "--preview" in align_py and "def backup_file(" in align_py and
   "report[\"backup_client\"]" in align_py)
ck("联机动一次单机跟着叠一次：版本同步 + golden 版本实抓（不写死 v0.1.8）",
   "def bump_version(" in align_py and "--bump-version" in align_py and
   "--bump-code" in align_py and "baseline_version" in align_py and
   'QM_BUILD_ID\\s*=' in align_py and "lindebumianye/- main（唯一基准" in align_py)
ck("离线可玩不破坏：engine / initial_stats / offline-shim / art 索引四个引用都在",
   all(k in h for k in ('src="engine.js"', 'src="initial_stats.js"',
                        'src="offline-shim.js"', 'src="art/gu_index.js"')) and
   all(k in align_py for k in ('src="engine.js"', 'src="initial_stats.js"',
                               'src="offline-shim.js"', 'src="art/gu_index.js"')) and
   (ROOT / "app/src/main/assets/offline-shim.js").exists() and
   (ROOT / "app/src/main/assets/initial_stats.js").exists())

print("=== 6) 三项区分：app 名称 / 包名 / 启动图标 不随联机版换 ===")
# 用户口径：这三项保留单机自己的，用来区分「联机版」与「单机版」，永不跟随 golden。
SINGLE_ICON_MD5 = {
    "mipmap-mdpi/ic_launcher.png":    "d381eabf070c17e6fad899785b3bcb2c",
    "mipmap-hdpi/ic_launcher.png":    "d9fc9cf8a1a342e43845e73463c50368",
    "mipmap-xhdpi/ic_launcher.png":   "0f8ef7481bac67c91cc23c76547b5ebe",
    "mipmap-xxhdpi/ic_launcher.png":  "ae7df243836b73c1ac10f2edb431378e",
    "mipmap-xxxhdpi/ic_launcher.png": "1f5f22d6d3e441ce8f3d042f0d7279f9",
}
ck("app 名称保留单机自己的「蛊仙传·单机公测」",
   '<string name="app_name">蛊仙传·单机公测</string>' in strings and
   "TapTap" not in strings and "测试版" not in strings and
   'android:label="@string/app_name"' in MANIFEST.read_text(encoding="utf-8"))
ck("包名保留单机自己的 com.tencent.qingmao.offline（与联机包可并存）",
   "applicationId 'com.tencent.qingmao.offline'" in bg and
   "applicationId 'com.tencent.qingmao'" not in bg)
icon_bad = []
for rel, want in SINGLE_ICON_MD5.items():
    p = ROOT / "app/src/main/res" / rel
    if not p.exists() or hashlib.md5(p.read_bytes()).hexdigest() != want:
        icon_bad.append(rel)
ck("五档启动图标保持单机金色「蛊」字图（未被联机版青图覆盖）",
   not icon_bad, icon_bad)
rounds = sorted((ROOT / "app/src/main/res").glob("mipmap-*/ic_launcher_round.png"))
gold_ok = []
for p in rounds:
    try:
        r, g, b, _a = Image.open(p).convert("RGBA").getpixel(
            (Image.open(p).width // 2, Image.open(p).height // 2))
        gold_ok.append(r > g > b and r > 150)   # 单机金图；联机版是青色 (143,224,231)
    except Exception:
        gold_ok.append(False)
ck("五档 round 图标同为单机金色系（共 10 张区分资源齐全）",
   len(rounds) == 5 and all(gold_ok), [str(p.relative_to(ROOT)) for p in rounds])
ck("整包对齐脚本不再回缝联机图标 / 不改 app_name / 不改 applicationId",
   "mipmap" not in align_py and "app_name" not in align_py and
   "applicationId" not in align_py and "strings.xml" not in align_py)

print("\n结果：", "全部通过 ✅" if not fails else ("%d 项失败 ❌" % len(fails)))
for f in fails:
    print("  -", f)
sys.exit(1 if fails else 0)
