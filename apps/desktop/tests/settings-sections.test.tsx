// 批 6（总纲阶段 3-1/3-2 + 细则 §六）：设置页正文四段拆分重建——
// 通用 = 外观/语言/快捷键三卡（主题 = 3 选项卡带小预览图）；模型与 Provider 三段
// （当前供应商与密钥 / 联网搜索 / 自定义接口）；权限与安全 = 四档 OptionCard（自动 = danger + 警示行）
// + 方案门通俗文案 + 网络只读行；关于与更新保持。全部走 settings-ui 公共件（ss-* 结构锚）。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";

/** 快捷键表（唯一事实源）：通用页不再复述它已有的行（第 866 页）。 */
const shortcutsTable = readFileSync(new URL("../src/renderer/shortcuts.ts", import.meta.url), "utf8");
import { fileURLToPath } from "node:url";
import { readAppSurface } from "./helpers/app-surface";
import { STR } from "../src/renderer/strings";
import {
  AboutSection,
  AdvancedSection,
  GeneralSection,
  PermissionsSection,
  ProviderSection,
  licenseExpiryHint,
  licenseLabel,
  providerStatusLabel,
  providerStatusParts,
} from "../src/renderer/components/settings-sections";
import { DEFAULT_SETTINGS, type AppSettings, type TextSizeSetting, type UiSizeSetting } from "../../../src/main/settings";

const S = (over: Partial<AppSettings> = {}): AppSettings => ({ ...DEFAULT_SETTINGS, ...over });
const noop = (): void => undefined;

const STATUS = { available: true, stored: [] as string[], envActive: false };
/** 识图默认读数：未声明（本仓 cn:hy3 今天的真形状）。需要别的态时就地覆写。 */
const VISION = { state: "undeclared" as const, modelId: "cn:hy3", declaredModalities: [] as readonly string[] };

describe("批 6：通用段（外观 / 语言 / 字号 / 快捷键 四卡）", () => {
  const menu = (over: Partial<AppSettings> = {}, textSize: TextSizeSetting = "md", uiSize: UiSizeSetting = "2"): string =>
    renderToStaticMarkup(<GeneralSection settings={S(over)} textSize={textSize} uiSize={uiSize} onSave={noop} onLocaleChange={noop} onCtrlTab={noop} onTextSize={noop} onUiSize={noop} onWindowVibrancy={noop} onNotify={noop} onWallpaperPick={noop} onWallpaperOpacity={noop} onWallpaperScrim={noop} onWallpaperGlass={noop} onWallpaperClear={noop}
          wallpaperUnavailable={false}
        onWallpaperRotation={() => {}} />);

  it("「Cairn 能力」入口区已下架（2026-12-01 规范 §6「需要删除：Cairn 能力 入口区」）", () => {
    // 六个能力各有自己的入口：技能中心 / 工作树在主界面侧栏，团队 / 渠道在设置页导航，
    // 插件 / 记忆 / 自动化是主界面目的地。能力区是它们的**重复入口**，删掉。
    const h = menu();
    expect(h).not.toContain("data-capability=");
    expect(h).not.toContain("Cairn 能力");
  });

  it("外观控件合并为一组，壁纸与使用习惯各自成组；保留重启与未支持提示", () => {
    const h = menu();
    for (const t of ["外观", "壁纸", "使用习惯", "主题", "文字大小", "界面密度", "窗口材质", "界面语言", "Ctrl+Tab 切任务"]) expect(h).toContain(t);
    // 2026-12-01 规范 §6：壁纸相关折叠成一行入口，进入二级页才展示 ⇒ 通用页只剩两段
    // （外观 / 使用习惯），壁纸的段在折叠状态下不渲染。
    expect((h.match(/class="ui-section"/g) ?? []).length).toBe(2);
    const appearance = h.slice(0, h.indexOf("使用习惯"));
    for (const label of ["主题", "文字大小", "界面密度", "窗口材质"]) expect(appearance).toContain(label);
    // 壁纸入口在外观段里（四类决定折叠成一行）。
    expect(appearance).toContain("壁纸");
    expect(appearance).toContain("打开");
    // 第 866 页「让布局说话」：不可推导的那半句留下（要重启），
    // 复述控件/标签的半句走掉（「默认关」= 开关当下位置；「英文尚未接入」= 右侧只有一个值）。
    expect(h).toContain("改动需重启窗口");
    expect(h).not.toContain("默认关，改动需重启窗口");
    expect(h).not.toContain("目前只有中文界面");
  });

  it("主题 = 3 个带小预览图的选项卡；选中项恰一枚 on（强调描边交给 CSS 哨兵）", () => {
    const h = menu({ theme: "dark" });
    // 只数**主题组**内的 theme-opt（字号组复用同一个 class，全文数会算成 6 个）
    const themeGroup = h.slice(h.indexOf('aria-label="主题"'), h.indexOf('aria-label="文字大小"'));
    expect((themeGroup.match(/class="theme-opt[ "]/g) ?? []).length).toBe(3);
    expect((themeGroup.match(/class="theme-opt on"/g) ?? []).length).toBe(1);
    // 2026-10-24 业主：色块小预览撤下，纯文字选项（theme-thumb 零残留）
    expect((themeGroup.match(/class="theme-thumb/g) ?? []).length).toBe(0);
    for (const t of ["跟随系统", "亮", "暗"]) expect(h).toContain(t);
    // 选中者 = dark 那颗（索引序：system/light/dark）
    const opts = [...themeGroup.matchAll(/class="theme-opt( on)?"/g)];
    expect(opts.length).toBe(3);
    expect(opts[2][1]).toBe(" on");
  });

  it("任务完成通知：开关在场、缺省开；关掉后 aria 状态跟着变", () => {
    const notifySwitch = (html: string): string =>
      html.match(/<button[^>]*aria-label="任务完成时通知"[^>]*>/)?.[0] ?? "";
    const on = menu();
    expect(on).toContain("任务完成时通知");
    // 第 866 页「让布局说话」：开关本身已经说了「开/关」，行标签已经说了「任务完成时通知」，
    // 次级说明只留不可推导的那半句（点通知会落回哪个会话）。
    expect(on).toContain("点击通知回到该任务");
    expect(on).not.toContain("窗口不在前台时发系统通知");
    expect(notifySwitch(on)).toContain('aria-checked="true"');
    const off = menu({ notifyOnComplete: false });
    expect(notifySwitch(off)).toContain('aria-checked="false"');
  });

  it("Ctrl+Tab 行：只剩标签与开关；同一条快捷键全应用只说一次", () => {
    const h = menu();
    expect(h).toContain("Ctrl+Tab 切任务");
    expect(h.match(/aria-label="Ctrl\+Tab 切任务"/), "开关仍在场").toBeTruthy();
    // 第 866 页业主口径「让布局说话」：这句此前在通用页复述了快捷键表已有的一行。
    // 反向自证不是空话——先确证信息确实还在**唯一**该在的地方（快捷键表）。
    expect(shortcutsTable).toContain("⌘⇧] / ⌘⇧[");
    expect(h).not.toContain("也可用 ⌘⇧[ / ⌘⇧] 切换");
  });

  it("语言行：可见的双语单选组，默认选中简体中文", () => {
    const h = menu();
    expect(h).toContain("简体中文");
    expect(h).toContain("English");
    expect(h).toContain('role="radiogroup" aria-label="界面语言"');
    expect(h).not.toContain("英文界面尚未接入");
    const radios = [...h.matchAll(/<button[^>]*role="radio"[^>]*aria-label="(?:简体中文|English)"[^>]*aria-checked="(true|false)"[^>]*tabindex="(-?\d+)"/g)];
    expect(radios.map((match) => [match[1], match[2]])).toEqual([["true", "0"], ["false", "-1"]]);
  });

  // 2026-10-18 字号段：CSS 三档（html[data-text-size=sm|md|lg] → --rem-scale .92|1|1.08）
  // 与「每个字号 calc 乘 --rem-scale」早就写好，但 data-text-size 从未被任何代码写过 =
  // 三档是死代码、用户无处调字号。现在补上控件与接线。
  it("字号段：三档单选，选中态跟着 props.textSize", () => {
    for (const [size, idx] of [["sm", 0], ["md", 1], ["lg", 2]] as const) {
      const h = menu({}, size);
      expect(h).toContain("文字大小");
      expect(h).toContain('aria-label="文字大小"');
      // 三档齐、且各带一个按档变字号的 A 预览
      // 边界到「组件尺寸」组之前——两组都复用 theme-opt / ts-thumb class，全文数会串组。
      const tsGroup = h.slice(h.indexOf('aria-label="文字大小"'), h.indexOf('aria-label="界面密度"'));
      expect([...tsGroup.matchAll(/class="ts-thumb" data-ts="(sm|md|lg)"/g)].map((m) => m[1])).toEqual(["sm", "md", "lg"]);
      // 字号组里恰一枚 on，且是传入的那一档（theme-opt 与主题组复用同一 class，按组分）
      const opts = [...tsGroup.matchAll(/class="theme-opt( on)?"/g)];
      expect(opts.length).toBe(3);
      expect(opts.findIndex((m) => m[1] === " on")).toBe(idx);
    }
  });

  it("组件尺寸段：五档单选，选中态跟着 props.uiSize（双轴尺寸轴 · 销 G2）", () => {
    for (const [size, idx] of [["1", 0], ["2", 1], ["3", 2], ["4", 3], ["5", 4]] as const) {
      const h = menu({}, "md", size);
      expect(h).toContain("界面密度");
      expect(h).toContain('aria-label="界面密度"');
      const uiGroup = h.slice(h.indexOf('aria-label="界面密度"'), h.indexOf('aria-label="界面语言"'));
      expect([...uiGroup.matchAll(/class="theme-opt(?: on)?"[^>]*><span>(.*?)<\/span>/g)].map((m) => m[1])).toEqual(["紧凑", "标准", "宽松", "舒适", "超大"]);
      const opts = [...uiGroup.matchAll(/class="theme-opt( on)?"/g)];
      expect(opts.length).toBe(5);
      expect(opts.findIndex((m) => m[1] === " on")).toBe(idx);
    }
  });

  it("双轴正交：字号段与尺寸段各自独立，改一档不动另一档", () => {
    const a = menu({}, "lg", "1");
    const b = menu({}, "lg", "5");
    // 字号都停在 lg（尺寸档变化不影响文字轴）
    expect(a.slice(a.indexOf('aria-label="文字大小"'), a.indexOf('aria-label="界面密度"'))).toContain('data-ts="lg"');
    expect(b.slice(b.indexOf('aria-label="文字大小"'), b.indexOf('aria-label="界面密度"'))).toContain('data-ts="lg"');
    // 但选中态分别落在第 1 / 第 5 档
    const pick = (h: string) => [...h.slice(h.indexOf('aria-label="界面密度"')).matchAll(/class="theme-opt( on)?"/g)].findIndex((m) => m[1] === " on");
    expect(pick(a)).toBe(0);
    expect(pick(b)).toBe(4);
  });

  it("外观组用标签表达控件，去掉重复的小标题和工程说明", () => {
    const h = menu();
    expect(h).not.toContain("主题偏好");
    expect(h).not.toContain("整界面文字一起缩放");
    expect(h).not.toContain("控件高 / 圆角");
    expect(h).not.toContain("未做视觉验收");
    expect(h).not.toContain("ui-section-hint");
  });
});

describe("批 6：模型与 Provider 三段", () => {
  const provider = (over: {
    status?: typeof STATUS;
    cap?: { search: { kind: "unset" } | { kind: "ok" } | { kind: "broken"; message: string }; searchEndpoint?: string;
      vision: { state: "declared" | "undeclared" | "unverified"; modelId: string | null; declaredModalities: readonly string[] } } | null;
    checkMsg?: { tone: "wait" | "ok" | "err"; text: string; hint?: string } | null;
    providers?: readonly { id: string; label: string; custom: boolean }[];
    models?: readonly { id: string; provider: string }[];
  } = {}): string =>
    renderToStaticMarkup(
      <ProviderSection
        settings={S({ provider: "glm" })}
        status={over.status ?? STATUS}
        providers={over.providers ?? [
          { id: "glm", label: "glm", custom: false },
          { id: "openai", label: "openai", custom: false },
          { id: "anthropic", label: "anthropic", custom: false },
          { id: "gemini", label: "gemini", custom: false },
        ]}
        models={over.models ?? []}
        cap={over.cap === undefined ? null : over.cap}
        keyProvider="glm"
        onKeyProviderChange={noop}
        keyInputRef={{ current: null }}
        busy={false}
        onSaveKey={noop}
        onDeleteKey={noop}
        checkMsg={over.checkMsg ?? null}
        onCheck={noop}
        onCustomSaved={noop}
        onOpenSearch={noop}
      />,
    );

  it("同屏不许两处同词：分区标题已经说了的事，行标签不再念一遍（第 892 页）", () => {
    // 「当前供应商与密钥」分区里原本第一行就叫「当前渠道」，整行只有一枚值 + 六个字；
    // 现在值与生效时机进分区头 hint，行撤掉。反向钉：整段渲染里「当前供应商」只许出现一次。
    // 2026-12-02 业主第 5 条：「渠道」改「供应商」（这一页说的是 LLM provider，不是 IM 通道）。
    // 判据的结构不变，只换词 —— 换词本身要能被这条钉住，否则同一事实会有两个名字。
    const h = provider({ cap: { search: { kind: "ok" }, vision: { state: "declared", modelId: "m", declaredModalities: ["image"] } } });
    expect((h.match(/当前供应商/g) ?? []).length, "「当前供应商」在同屏出现的次数").toBe(1);
    expect(h).not.toMatch(/当前渠道/);
    expect(h).toContain("ui-section-hint");
    expect(h).toContain("下次发送生效");
    // 2026-11-02：分区头走 providers 表的登记标签；默认夹具 label 就是 glm ⇒ 这里换
    // 一份带人话名的夹具单独钉（见下方新例）。
    expect(h).not.toContain(">当前供应商<");
  });

  it("密钥管理与能力各成一组，搜索和识图保留独立入口与状态", () => {
    const h = provider();
    // 2026-12-02 业主第 5 条：分区标题「当前渠道与密钥」→「当前供应商与密钥」。
    // 「识图能力」保留：它是模型能力的一种，和「供应商」不是同一个概念。
    for (const t of ["当前供应商与密钥", "联网搜索", "识图能力"]) expect(h).toContain(t);
    expect(h).not.toContain("自定义接口");
    // 2026-12-02 业主第 5 条：「能力」→「模型能力」（说清这一组说的是模型的哪一面，
    // 不和侧栏的「能力」分组撞名 —— 那个指技能/插件/记忆，不是模型本事）。
    expect(h).toContain('<h2 class="ui-section-title">模型能力</h2>');
    expect((h.match(/class="ui-section"/g) ?? []).length).toBe(2);
  });

  it("花费/并发三个数字输入框在字段缺省时不显示字面 undefined（2026-11-02 真机）", () => {
    // 直接渲染 AdvancedSection 的最小 props，把三个数值字段置为 undefined。
    const html = renderToStaticMarkup(
      <AdvancedSection
        settings={{
          autoMemory: true, impactAnalysis: false, promptCache: true, telemetry: false,
          maxBudgetUsd: undefined as unknown as number,
          budgetPricePerMTok: undefined as unknown as number,
          scheduleConcurrencyCap: undefined as unknown as number,
          subagentTools: true, autoVerify: true, autoVerifyRepair: false,
          actionFusion: true, requestMetering: true, observationPack: true,
          evidenceReceipts: false, economicCompaction: true,
          routingBandit: false, routingCascade: false,
        } as never}
        onSaveKey={() => undefined}
      />,
    );
    expect(html).not.toContain('value="undefined"');
    expect(html).not.toContain('defaultValue="undefined"');
  });

  it("快捷键页渲染完整分组表（与 ⌘/ 弹层同源），不是 13 条精简版（2026-11-02）", () => {
    // 第 1067 页：ShortcutsSection 按区拆分至 settings/，源文钉随正文走（三断言全保留、不放宽）。
    const src = readFileSync(new URL("../src/renderer/components/settings/ShortcutsSection.tsx", import.meta.url), "utf8");
    // 分组表由 SHORTCUT_GROUPS 驱动；核心键 SHORTCUTS 只承担 tooltip 取键。
    expect(src).toContain("SHORTCUT_GROUPS.map");
    // 位置敏感：`SHORTCUTS.map` 在快捷键弹层那份消费面是合法写法；这里钉的是设置页不渲染精简表。
    expect(src).not.toContain("SHORTCUTS.map");
    // 分组标题要出现在设置页（与弹层同一份标题族）。
    expect(src).toContain("{g.title}");
  });

  it("关于页版本行：构建信息单独一行且可折行；冒烟状态说人话（2026-11-02 真机）", () => {
    // 第 1071 页：AboutSection 按区拆分至 settings/，版本行源文断言随段走（读新文件，不放宽）。
    const src = readFileSync(new URL("../src/renderer/components/settings/AboutSection.tsx", import.meta.url), "utf8");
    const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
    // 版本号与构建信息分两行（此前挤在一行，右侧被裁成「已过」）。
    expect(src).toContain('className="ss-inline ss-version"');
    expect(src).toContain('className="sp-dim ss-version-meta"');
    expect(css).toMatch(/\.ss-version\s*\{[^}]*flex-direction:\s*column/s);
    expect(css).toMatch(/\.ss-version-meta\s*\{[^}]*overflow-wrap:\s*anywhere/s);
    // 非 passed 不许原文打印；统一读「未通过」。否定断言读整个应用面（换组件打印也算回潮）。
    expect(readAppSurface()).not.toContain('? "已过" : props.build.packagedSmoke');
    // 第 1078 页：冒烟文案收编进 STR 后源文只剩键——钉键形＋两枚值锚（原意不放宽）。
    expect(src).toContain("? STR.about.smokePassed : STR.about.smokeFailed");
    expect(STR.about.smokePassed).toBe("已通过");
    expect(STR.about.smokeFailed).toBe("未通过");
  });

  it("分区头的通道名走 providers 表的登记标签，不印机器 id（2026-11-02）", () => {
    const h = provider({ providers: [{ id: "glm", label: "智谱 GLM", custom: false }] });
    expect(h).toContain("智谱 GLM · 下次发送生效");
    expect(h).not.toContain(">glm · 下次发送生效<");
  });

  it("当前渠道行：provider 名 + 查看说明；检查连接（结果就地显示在这卡内）", () => {
    const h = provider({ checkMsg: { tone: "ok", text: "连接成功：发现 3 个可用模型" } });
    expect(h).toContain("glm");
    expect(h).toContain("下次发送生效");
    expect(h).not.toContain("模型与思考强度可在输入框旁切换");
    expect(h).toContain("检查连接");
    expect(h).toContain("连接成功：发现 3 个可用模型");
    // 「不消耗额度」进 tooltip（title），不再占行内
    expect(h).toContain("向 glm 拉一次模型清单（不消耗模型额度）");
    expect(h.indexOf(">当前渠道</span>")).toBeLessThan(h.indexOf('class="pv-split"'));
  });

  it("供应商管理（2026-10-24 参照 Codex 供应商页）：左列表选通道 + 右详情表单（堆叠字段）+ 徽章可删", () => {
    const h = provider({ status: { available: true, stored: ["glm"], envActive: true } });
    expect(h).toContain("pv-split");        // 左列表 + 右详情
    expect(h).toContain("pv-item");        // 供应商行（状态点 + 名称）
    expect(h).toContain("智谱 GLM");        // kind id 上屏前翻人话
    expect(h).toContain("pv-detail-name"); // 详情头 = 选中供应商名
    expect(h).toContain("保存密钥到钥匙串");
    expect(h).toContain("添加供应商");       // 列表底部添加入口（详情里出空白新增表单）
    // API Key 字段：标签在上、输入 + 保存按钮同一行
    expect(h).toContain("ss-flabel");
    expect(h).toContain('class="ui-input-row"');
    expect(h.indexOf("ui-input-row") < h.indexOf('type="password"')).toBe(true);
    expect(h.indexOf('type="password"') < h.indexOf("保存密钥到钥匙串")).toBe(true);
    // 已存 key 的徽章（按选中通道过滤）+ env 提示色小字
    expect(h).toContain("ss-badge");
    expect(h).toContain('aria-label="删除 glm 的 key"');
    expect(h).toContain("ss-hint tip");
    expect(h).toContain("检测到环境变量，将优先使用");
    expect(h).not.toContain("已存 key：");
  });

  it("自定义供应商进左列表（用户可添加更多大模型供应商，2026-10-24 业主）", () => {
    const h = provider({
      providers: [
        { id: "glm", label: "glm", custom: false },
        { id: "openai", label: "openai", custom: false },
        { id: "anthropic", label: "anthropic", custom: false },
        { id: "gemini", label: "gemini", custom: false },
        { id: "agnes", label: "agnes", custom: true },
        { id: "deepseek-x", label: "DeepSeek 中转", custom: true },
      ],
      models: [
        { id: "agnes-2.5-flash", provider: "agnes" },
        { id: "deepseek-chat", provider: "deepseek-x" },
      ],
    });
    expect(h).toContain("自定义");           // 分组标签
    expect(h).toContain("agnes");           // 自定义行进列表
    expect(h).toContain("DeepSeek 中转");
  });

  it("自定义详情分支：右详情就地编辑（表单预填 + 同名覆盖），独立「自定义接口」卡已撤（2026-10-24 业主：两块合并）", () => {
    const stream = readAppSurface();
    expect(stream).toContain("const activeCustom = customSelId !== null && customs.some((p) => p.id === customSelId) ? customSelId : null;");
    // 选中自定义 → 详情内嵌编辑表单（预填 editing；key 分支隔离，预填不带进新增）；添加供应商 → 空白表单。
    expect(stream).toContain('<CustomProviderForm key={`edit-${activeCustom}`} editing={editingEntry}');
    expect(stream).toContain('<CustomProviderForm key="add"');
    // 第 1077 页：该文案收编进 STR 后，源文只剩键——钉「键的源码形状 + 值锚」两半（原意不放宽）。
    expect(stream).toContain('<span className="pv-detail-name">{STR.provider.addProvider}</span>');
    expect(STR.provider.addProvider).toBe("添加供应商");
    // 编辑表单的回填源 = providerCustomList（新 IPC）。
    expect(stream).toContain("window.agent.providerCustomList()");
  });

  it("联网搜索（2026-10-16 重做）：状态点行 + 去配置 + 查看详情折叠含配法原文；已配 = 绿点、无去配置", () => {
    const unset = provider({ cap: { search: { kind: "unset" }, vision: VISION } });
    // 只看**联网搜索那一段**（识图能力段自己有 warn 条，不能让它替搜索段背锅）。
    const unsetSec = unset.slice(unset.indexOf("联网搜索"), unset.indexOf("识图能力"));
    expect(unsetSec).toContain("尚未配置可用的搜索服务");
    expect(unsetSec).toContain("配置联网搜索");
    expect(unsetSec).not.toContain("复制配置片段");
    expect(unsetSec).not.toContain(".agent/config.json");
    expect(unsetSec).not.toContain("{query}");
    const ok = provider({ cap: { search: { kind: "ok" }, searchEndpoint: "https://searx.example", vision: VISION } });
    const okSec = ok.slice(ok.indexOf("联网搜索"), ok.indexOf("识图能力"));
    expect(okSec).toContain('data-tone="ok"');            // 已配 = 绿点
    expect(okSec).toContain("配置联网搜索");
    expect(okSec).not.toContain("ss-banner warn");
    expect(ok).toContain("已配置联网搜索");
  });

  // 识图能力（2026-10-16 立口径；2026-11-01 第 886 页改语法不改口径）：
  // 实测被误读的正是这一格——render_image 成功回执 ⇒ 认为模型看过并理解了那张图。
  // 原实现用一条页面级 Banner 表达警告，与同分区上一行（点 + 句）不成一套；
  // 现在警告由**琥珀状态点 + 风险墨状态句**承担，那三句原文一字未动，仍不许出现工具名。
  it("识图未声明：警告仍可扫读（点 + 风险墨），三句原文与不暴露实现都不变", () => {
    const h = provider({ cap: { search: { kind: "ok" }, vision: { state: "undeclared", modelId: "cn:hy3", declaredModalities: [] } } });
    const sec = h.slice(h.indexOf("识图能力"));
    expect(sec).toContain('data-tone="warn"');
    expect(sec).toContain('data-warn="true"');
    expect(sec).toContain("cn:hy3");
    expect(sec).toContain("未声明支持图片输入");
    expect(sec).toContain("图片理解能力尚未确认");
    expect(sec).not.toContain("render_image");
    // 反向：不再往设置行里塞页面级 Banner（同一分区只许一种右列语法）。
    expect(sec).not.toContain("ss-banner");
    // 已声明 ⇒ 绿点、不带风险墨，但那句「尚未验证实际效果」仍在（配置事实 ≠ 实测）。
    const declared = provider({ cap: { search: { kind: "ok" }, vision: { state: "declared", modelId: "m", declaredModalities: ["text", "image"] } } });
    const dsec = declared.slice(declared.indexOf("识图能力"));
    expect(dsec).toContain('data-tone="ok"');
    expect(dsec).not.toContain('data-warn="true"');
    expect(dsec).toContain("已声明支持图片输入");
    expect(dsec).toContain("尚未验证实际效果");
    // 取不到选中模型 ⇒ 未验证（灰点 + 风险墨），不猜它支不支持。
    const unknown = provider({ cap: { search: { kind: "ok" }, vision: { state: "unverified", modelId: null, declaredModalities: [] } } });
    const usec = unknown.slice(unknown.indexOf("识图能力"));
    expect(usec).toContain("未验证");
    expect(usec).toContain('data-warn="true"');
  });

  it("自定义表单在场（合并进详情后组件仍渲染——由编辑/新增分支挂载）", () => {
    const stream = readAppSurface();
    expect(stream).toContain('aria-label="自定义接口地址"');
    expect(stream).toContain('placeholder="https://api.deepseek.com/v1"');
  });
});

describe("批 6：权限与安全段（OptionCard 四档 + danger 自动模式/完全允许）", () => {
  const perms = (over: Partial<AppSettings> = {}): string =>
    renderToStaticMarkup(<PermissionsSection settings={S(over)} onSave={noop} />);

  it("三档 OptionCard（role=radio 恰三枚）+ 完全允许说明位；当前档恰一枚 on", () => {
    const h = perms({ mode: "guided" });
    // 2026-12-06 业主裁：默认档只三档，完全允许不可作默认。
    expect((h.match(/role="radio"/g) ?? []).length).toBe(3);
    expect((h.match(/ss-opt on( |\")/g) ?? []).length).toBe(1);
    // 四个档名仍都读得到（完全允许在说明位里，不是消失了）。
    for (const t of ["只读", "需要审批", "自动模式", "完全允许"]) expect(h).toContain(t);
    // 旧 guided 配置落到「自动模式」那一格；存量 full-access 被夹回 default，同样恰一枚选中。
    expect((perms({ mode: "full-access" }).match(/ss-opt on( |\")/g) ?? []).length).toBe(1);
    expect(perms({ mode: "full-access" })).toContain('aria-checked="true"');
  });

  it("三个选项同一种卡片；风险只用一个徽标（2026-12-03 业主第 5 条）", () => {
    const h = perms();
    // 卡片不再染红/染黄：风险改由小徽标说，避免「选项」看起来像「错误」。
    expect(h).not.toContain("ss-opt danger");
    expect(h).toContain("ss-opt-risk");
    expect(h).toContain("ss-opt-warn");
    // 口径与 PermissionMenu 的 MODE_LABEL 同源（设置面直接读那份词表，不再抄第二份）
    // （riskAskAt 仍是 high）。旧文案「全部放行」让用户以为切了就万事大吉 ⇒ 实测读成"切换没用"。
    expect(h).toContain("低风险直接做，高风险操作仍会先问你");
    expect(h).not.toContain("全部放行");
    // 2026-12-06：完全允许不再是可选卡，而是说明位（它只能是任务级覆盖）。
    // 说明位必须告诉读者它在哪开、以及为什么不能当默认。
    expect(h).toContain('data-full-access-note="true"');
    expect(h).toContain("仅任务级");
    expect(h).toContain("不作为新任务默认");
    expect(h).toContain("不再询问任何操作");
    expect(h).toContain("评测判卷文件在所有档位下都受保护");
  });

  it("安全段：方案开关已撤（agent 自判，2026-11-03）；网络 = 只读说明行（无控件）", () => {
    const h = perms();
    expect(h).not.toContain("写文件前先提交方案，等我批准");
    expect(h).toContain("网络");
    expect(h).toContain("默认断网");
    // 内部词（Seatbelt）移进「技术细节」折叠，行上只留读者要做的判断。
    expect(h).toContain('<span class="ui-row-desc">默认断网；除「完全允许」档外，出网每次都要一次性批准，不记忆。</span>');
    expect(h).toContain("技术细节");
    expect(h).not.toContain('<span class="sp-tag">默认断网</span>');
    // 网络行不给按钮/开关，也不摆空控制列（布局自己解释，第 1092 页）
    const netRowAt = h.indexOf("网络");
    const nextRowAt = h.indexOf('class="ss-row"', netRowAt + 1);
    const rowHtml = h.slice(netRowAt, nextRowAt === -1 ? undefined : nextRowAt);
    expect(rowHtml).not.toContain("ss-row-ctl");
  });
});

// 2026-10-16（模型/通道页重做）：凭据状态拆三件——徽章清单 / 状态行 / env 提示各走各的样式位；
// providerStatusLabel 改为由 parts 拼回，对外字符串逐字不变（settings-panel.test 的三态断言是锚）。
describe("凭据状态三件（providerStatusParts）", () => {
  it("已存 key ⇒ 徽章清单、line 空（徽章已表达不重复摆字）、envHint 拆出", () => {
    const p = providerStatusParts({ available: true, stored: ["glm", "openai"], envActive: true });
    expect(p.stored).toEqual(["glm", "openai"]);
    expect(p.line).toBe("");
    expect(p.envHint).toBe("检测到环境变量，将优先使用");
    expect(p.tone).toBe("ok");
  });

  it("未存 ⇒ line=尚未存储任何 key；safeStorage 不可用 ⇒ warn 且不虚报徽章（fail-closed）", () => {
    expect(providerStatusParts({ available: true, stored: [], envActive: false })).toEqual({
      line: "尚未存储任何 key", stored: [], envHint: null, tone: "ok",
    });
    const bad = providerStatusParts({ available: false, stored: ["glm"], envActive: true });
    expect(bad.tone).toBe("warn");
    expect(bad.stored).toEqual([]);
    expect(bad.line).toContain("fail-closed");
  });

  it("拼回恒等：label = parts 拼回（对外串逐字不变，旧三态断言继续作锚）", () => {
    const s = { available: true, stored: ["glm"], envActive: true };
    const p = providerStatusParts(s);
    expect(`已存 key：${p.stored.join("、")}；${p.envHint ?? ""}`).toBe(providerStatusLabel(s));
    expect(providerStatusLabel(s)).toBe("已存 key：glm；检测到环境变量，将优先使用");
  });
});

describe("批 6：关于与更新段", () => {
  it("版本 + 检查更新 + 运行诊断 + 工程细节折叠区（术语收容所）", () => {
    const h = renderToStaticMarkup(
      <AboutSection version="0.1.0" updateMsg={null} onCheckUpdate={noop} diagnostics="调度器：serveScheduler 常驻；journal 投影正常。" />,
    );
    expect(h).toContain("版本与更新"); // 第 954 页：页头已经叫「关于与更新」，段标题不再同名
    expect(h).toContain("0.1.0");
    expect(h).toContain("检查更新");
    expect(h).toContain("运行诊断");
    expect((h.match(/运行诊断/g) ?? []).length).toBe(1);
    expect(h).toContain(">运行</button>");
    expect(h).toContain("工程细节");
    expect(h).toContain("serveScheduler");
  });
});

describe("批 6：样式哨兵（主题选项卡/段落样式）", () => {
  const styles = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
  it(".theme-opts 允许换行：620px 窄列里五档不横向裁切（2026-10-28 第 743 页）", () => {
    expect(styles).toMatch(/\.theme-opts\s*\{[^}]*flex-wrap:\s*wrap/s);
  });

  it(".theme-opt = 纯文字药丸；选中 = 实心底 + 主文字色（2026-12-03 业主第 3 条）", () => {
    expect(styles).toMatch(/\.theme-opt\.on \{[^}]*--bg-300[^}]*\}/);
    expect(styles).toMatch(/\.theme-opt\.on \{[^}]*--text-000[^}]*\}/);
    expect(styles).not.toContain(".theme-thumb");
  });
  it(".ss-banner 样式在（信息/警告两 tone）", () => {
    expect(styles).toMatch(/\.ss-banner\.warn \{[^}]*semantic-warning-border/);
    expect(styles).toMatch(/\.ss-banner\.warn \{[^}]*semantic-warning-surface/);
    expect(styles).toMatch(/\.ss-banner \{[^}]*semantic-info-surface/);
  });
});
describe("许可证状态一行话（四态全显式）", () => {
  it("valid / expired / invalid / inactive 各有话说，未读取不冒充未激活", () => {
    expect(licenseLabel({ state: "valid", licensee: "Acme", expiresAt: null })).toBe("有效 · Acme");
    expect(licenseLabel({ state: "valid", licensee: "Acme", expiresAt: "2027-01-01" })).toContain("至 2027-01-01");
    expect(licenseLabel({ state: "expired", licensee: "Acme", expiresAt: "2026-01-01" })).toBe("已过期 · Acme");
    expect(licenseLabel({ state: "invalid", reason: "签名不符" })).toBe("无效 · 签名不符");
    expect(licenseLabel({ state: "inactive" })).toBe("未激活");
    expect(licenseLabel(null)).toBe("未读取");
  });
});

describe("licenseExpiryHint（到期摘要）", () => {
  const now = Date.parse("2026-10-30T00:00:00Z");
  it("30 天内提醒；当天/未来 N 天各一句；远日不打扰", () => {
    expect(licenseExpiryHint({ state: "valid", licensee: "Acme", expiresAt: "2027-01-01T00:00:00Z" }, now)).toBeNull();
    expect(licenseExpiryHint({ state: "valid", licensee: "Acme", expiresAt: "2026-11-09T00:00:00Z" }, now)).toBe("还有 10 天到期");
    expect(licenseExpiryHint({ state: "valid", licensee: "Acme", expiresAt: "2026-10-30T00:00:00Z" }, now)).toBe("今天到期");
    expect(licenseExpiryHint({ state: "expired", licensee: "Acme", expiresAt: "2026-10-01T00:00:00Z" }, now)).toBe("已于 2026-10-01 过期");
    expect(licenseExpiryHint({ state: "valid", licensee: "Acme", expiresAt: null }, now)).toBeNull();
  });

  it("标签里的 ISO 时刻截到日（不显示 T00:00:00Z）", () => {
    expect(licenseLabel({ state: "valid", licensee: "Acme", expiresAt: "2027-01-01T00:00:00Z" })).toBe("有效 · Acme · 至 2027-01-01");
  });
});

describe("关于页构建信息", () => {
  it("build-info 存在时版本行显示构建日期 / 签名 / 冒烟凭据", () => {
    // 第 1071 页：AboutSection 按区拆分至 settings/，build-info 源文断言随段走（读新文件，不放宽）。
    const src = readFileSync(fileURLToPath(new URL("../src/renderer/components/settings/AboutSection.tsx", import.meta.url)), "utf8");
    expect(src).toContain("props.build.createdAt.slice(0, 10)");
    expect(src).toContain("props.build.signature");
    expect(src).toContain("props.build.packagedSmoke");
  });
});

describe("通用设置移除首启检查", () => {
  it("即使旧调用方带有重显回调，也不再展示该入口", () => {
    const legacyProps = {
      settings: S(), textSize: "md" as const, uiSize: "2" as const,
      onSave: noop, onLocaleChange: noop, onCtrlTab: noop, onTextSize: noop, onUiSize: noop,
      onWindowVibrancy: noop, onNotify: noop, onShowOnboarding: noop,
      onWallpaperPick: noop, onWallpaperOpacity: noop, onWallpaperScrim: noop,
      onWallpaperGlass: noop, onWallpaperClear: noop,
      wallpaperUnavailable: false, onWallpaperRotation: noop,
    };
    const html = renderToStaticMarkup(<GeneralSection {...legacyProps} />);
    expect(html).not.toContain("首启检查");
    expect(html).not.toContain("重新显示");
    expect(html).toContain("任务完成时通知");
  });
});
