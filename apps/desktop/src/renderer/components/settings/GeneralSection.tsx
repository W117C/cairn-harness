// 通用段（外观 / 语言 / 快捷键）——2026-11-11（第 1066 页）从 settings-sections.tsx 按区拆分至此，
// 沿用 McpSection / HooksSection 的 settings/ 子文件 + monolith 重导出模式（对外 API 面不变）。
// 2026-11-12（第 1075 页）：裸中文收编进 STR.general（值一字不改；本文件同时进 strings.test 的 REWORKED_FILES）。
import type { AppSettings } from "../../../../../../src/main/ipc-protocol";
import type { TextSizeSetting, UiSizeSetting } from "../../../../../../src/main/settings";
import { useEffect, useState } from "react";
import { useStrings } from "../../state/locale";
import { applyRadioNavigation } from "../../radio-nav";
import { wallpaperUrl } from "../../state/wallpaper";
import { WallpaperBrowser } from "./WallpaperBrowser";
import { PageShell } from "../ui";
import { sectionLabel } from "../settings-nav";
import { SettingsSection, SettingsRow } from "../settings-ui";
import { Switch } from "../Switch";

function glassTierOf(glassAlpha: number): "mild" | "mid" | "strong" {
  return glassAlpha <= 0.16 ? "mild" : glassAlpha <= 0.3 ? "mid" : "strong";
}

export function GeneralSection(props: {
  /** 一级页标题（「通用」）——二级页的面包屑也用它。
   *  缺省取 `sectionLabel("general")`（导航分区名的唯一来源），判卷不必为此构造标题。 */
  title?: string;
  settings: AppSettings;
  /** 当前字号档（App 的 live state——与 settings.textSize 同源，但保存后立刻回灌）。 */
  textSize: TextSizeSetting;
  onSave: (patch: Record<string, unknown>) => void;
  /** 语言立即写设置并切换共享 runtime；不走 panelPatch 白名单。 */
  onLocaleChange: (next: AppSettings["locale"]) => void;
  /** Ctrl+Tab 走单键直调通道（不入 panelPatch 白名单）。 */
  onCtrlTab: (next: boolean) => void;
  /** 字号档同样走单键直调（不入 panelPatch 白名单；理由同 onCtrlTab）。 */
  onTextSize: (next: TextSizeSetting) => void;
  /** 2026-10-20：组件尺寸档（尺寸轴）；同样走单键直调，理由同上。 */
  uiSize: UiSizeSetting;
  onUiSize: (next: UiSizeSetting) => void;
  onWindowVibrancy: (next: boolean) => void;
  /** 完成通知开关（同样走单键直调：panelPatch 白名单不动）。 */
  onNotify: (next: boolean) => void;
  /** 2026-11-14（设计规格 §3.3/§5.4）：壁纸行——选文件 / 清除 / 三个滑杆。
   *  全部走单键直调（不进 panelPatch 白名单）。 */
  onWallpaperPick: () => void;
  /** v73：应用内选择器选中路径后交给上层应用（同一条校验与落设置路径）。 */
  onWallpaperPickPath?: (path: string) => void;
  /** 判卷缝：直接给浏览器的初始读数。 */
  initialBrowser?: { dir: string; parent: string | null; entries: { name: string; path: string; kind: "dir" | "file" }[] };
  onWallpaperOpacity: (next: number) => void;
  onWallpaperScrim: (next: number) => void;
  onWallpaperGlass: (next: number) => void;
  /** 2026-11-17：三格一起落盘（滑杆松手）。缺省时回落三笔单独回调（保留给老调用方/单测）。 */
  onWallpaperDisplay?: (next: { opacity: number; scrim: number; glassAlpha: number }) => void;
  onWallpaperClear: () => void;
  /** 设计规格 §7 降级链：媒体读不出时设置行点名「文件不可用」（运行期状态，不是设置字段）。 */
  wallpaperUnavailable: boolean;
  /** 定时轮换（2026-11-16）：整块 rotation 交给上层写（走 setSettings 的 wallpaper 合并，不走 panelPatch 白名单）。 */
  onWallpaperRotation: (next: AppSettings["wallpaper"]["rotation"]) => void;
  /** 网站壁纸（2026-11-16）：把 https 地址交给上层写设置（kind=web）。 */
  onWallpaperSetWeb?: (url: string) => void;
  /** 多显示器（v77）：判卷缝——直接给解析结果（生产走 wallpaperDisplays）。 */
  initialDisplays?: { id: string; source: string; path?: string }[];
  /** 壁纸二级页初始是否展开（2026-12-01 规范 §6：折叠成一行入口，点进去才展示）。
   *  生产不传 = 折叠态；判卷用它渲染展开态（静态渲染点不了按钮）。 */
  initialWallpaperOpen?: boolean;
}): React.JSX.Element {
  const STR = useStrings();
  const pageTitle = props.title ?? sectionLabel("general");
  // 标签数组必须在 render 内取活动目录，不能在模块求值时冻结成中文。
  const themeOptions: readonly { id: AppSettings["theme"]; label: string }[] = [
    { id: "system", label: STR.general.themeSystem },
    { id: "light", label: STR.general.themeLight },
    { id: "dark", label: STR.general.themeDark },
  ];
  const textSizeOptions: readonly { id: TextSizeSetting; label: string }[] = [
    { id: "sm", label: STR.general.textSizeSm },
    { id: "md", label: STR.general.textSizeMd },
    { id: "lg", label: STR.general.textSizeLg },
  ];
  const glassTiers: readonly { id: "mild" | "mid" | "strong"; value: number; label: string }[] = [
    { id: "mild", value: 0.12, label: STR.general.wallpaperGlassMild },
    { id: "mid", value: 0.25, label: STR.general.wallpaperGlassMid },
    { id: "strong", value: 0.45, label: STR.general.wallpaperGlassStrong },
  ];
  const uiSizeOptions: readonly { id: UiSizeSetting; label: string }[] = [
    { id: "1", label: STR.general.uiSize1 },
    { id: "2", label: STR.general.uiSize2 },
    { id: "3", label: STR.general.uiSize3 },
    { id: "4", label: STR.general.uiSize4 },
    { id: "5", label: STR.general.uiSize5 },
  ];
  const localeOptions: readonly { id: AppSettings["locale"]; label: string }[] = [
    { id: "zh-CN", label: STR.general.languageChinese },
    { id: "en-US", label: STR.general.languageEnglish },
  ];
  const [browsing, setBrowsing] = useState(false);
  const [displays, setDisplays] = useState<{ id: string; source: string; path?: string }[]>(props.initialDisplays ?? []);
  const [displayNote, setDisplayNote] = useState<string | null>(null);
  // v78：文件源时把「解析出来的天气」显示出来（面板不只让你填路径，还告诉你读到了什么）。
  const [weatherNow, setWeatherNow] = useState<{ kind: string; source: string } | null>(null);
  const [weatherKey, setWeatherKey] = useState("");
  const [webUrl, setWebUrl] = useState("");
  // 壁纸滑杆草稿（2026-11-17）：拖动过程只改本地预览，松手/失焦/键盘松键才落盘——此前
  // onChange 每个事件都走一次 setSettings IPC 并重置右下「已保存 ✓」闪条，拖一格连写 N 次盘。
  const [sliderDraft, setSliderDraft] = useState<{ opacity: number; scrim: number; glassAlpha: number } | null>(null);
  // 2026-12-01《Agent 桌面端 UI 规范》§6 设置页：「壁纸相关（当前壁纸 / 网站壁纸 / 定时轮换 /
  // 轮换依据）折叠成一个『壁纸』入口，进入二级页面再展示」。
  // 这四块原本是「通用」页里一个近 400 行的分区 —— 一屏塞满四类决定，读不出主次。
  // 现在：通用页只留一行入口；点进去在**同一页内**展开壁纸区（带返回），
  // 不换导航分区（换分区会丢「通用」的位置感，也让侧栏选中态说谎）。
  const [wallpaperOpen, setWallpaperOpen] = useState(props.initialWallpaperOpen === true);
  const [failedPreview, setFailedPreview] = useState<string | null>(null);
  const previewUrl = wallpaperUrl(props.settings.wallpaper.revision);
  /** 「当前壁纸 › 选择…」里的第二个来源（网站地址）展开态。
   *  默认按当前壁纸类型：已经用着网站壁纸的人打开页面就该看见地址，而不是再点一次。 */
  const [webOpen, setWebOpen] = useState(props.settings.wallpaper.kind === "web");

  useEffect(() => {
    const w = props.settings.wallpaper.rotation.weather;
    if (w.source !== "file" || w.filePath === null) { setWeatherNow(null); return; }
    void (async () => {
      try {
        const r = await window.agent.wallpaperWeatherNow();
        if (r.ok === true && typeof r.kind === "string") setWeatherNow({ kind: r.kind, source: String(r.source ?? "") });
      } catch { setWeatherNow(null); }
    })();
  }, [props.settings.wallpaper.rotation.weather.source, props.settings.wallpaper.rotation.weather.filePath, props.settings.wallpaper.rotation.weather.kind]);

  useEffect(() => {
    if (props.initialDisplays !== undefined) return;
    void (async () => {
      try {
        const r = await window.agent.wallpaperDisplays();
        if (r.ok === true && r.displays !== undefined) setDisplays(r.displays.map((d) => ({ id: d.id, source: d.source, ...(d.path === undefined ? {} : { path: d.path }) })));
      } catch { /* 读不到就不显示 */ }
    })();
  }, [props.initialDisplays]);
  // 壁纸压暗三档的本地草稿与提交（提到组件层：不透明度在一级页，压暗/玻璃在「更多选项」，
  // 两处必须共用同一份草稿与同一次合并落盘——否则拖动时会各写各的快照，后一笔覆盖前一笔）。
  const wp = sliderDraft ?? {
    opacity: props.settings.wallpaper.opacity,
    scrim: props.settings.wallpaper.scrim,
    glassAlpha: props.settings.wallpaper.glassAlpha,
  };
  const pct = (v: number): string => `${String(Math.round(v * 100))}%`;
  const commitScales = (): void => {
    if (sliderDraft === null) return;
    if (props.onWallpaperDisplay !== undefined) {
      props.onWallpaperDisplay({ opacity: sliderDraft.opacity, scrim: sliderDraft.scrim, glassAlpha: sliderDraft.glassAlpha });
    } else {
      props.onWallpaperOpacity(sliderDraft.opacity);
      props.onWallpaperScrim(sliderDraft.scrim);
      props.onWallpaperGlass(sliderDraft.glassAlpha);
    }
    setSliderDraft(null);
  };
  return (
    // 页面壳由本组件持有（2026-12-03 业主 F 条）：通用是**一级页**，壁纸是**二级页**，
    // 两者的标题/面包屑/滚动容器必须同源——放在 SettingsPanel 里包一层，二级页就会
    // 长出一级页的标题（图 3 里「壁纸」压在「通用」上面就是这么来的）。
    <PageShell
      title={wallpaperOpen ? STR.general.wallpaper : pageTitle}
      {...(wallpaperOpen ? { parent: { label: pageTitle, onOpen: () => { setWallpaperOpen(false); } } } : {})}
    >
      {wallpaperOpen ? null : (
      <SettingsSection title={STR.general.appearanceTitle}>
        <SettingsRow label={STR.general.theme}>
          <div className="theme-opts" role="radiogroup" aria-label={STR.general.theme}>
            {themeOptions.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={props.settings.theme === t.id}
                tabIndex={props.settings.theme === t.id ? 0 : -1}
                className={"theme-opt" + (props.settings.theme === t.id ? " on" : "")}
                onClick={() => props.onSave({ theme: t.id })}
                onKeyDown={(e) => {
                  const current = themeOptions.findIndex((o) => o.id === props.settings.theme);
                  applyRadioNavigation(e, current, themeOptions.length, (index) => {
                    const target = themeOptions[index];
                    if (target !== undefined) props.onSave({ theme: target.id });
                  });
                }}
              >
                {/* 2026-10-24 业主：不要色块小预览——主题选择就是三个词，文字直给。 */}
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        </SettingsRow>
        <SettingsRow label={STR.general.textSize}>
          <div className="theme-opts" role="radiogroup" aria-label={STR.general.textSize}>
            {textSizeOptions.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={props.textSize === t.id}
                tabIndex={props.textSize === t.id ? 0 : -1}
                className={"theme-opt" + (props.textSize === t.id ? " on" : "")}
                onClick={() => props.onTextSize(t.id)}
                onKeyDown={(e) => {
                  const current = textSizeOptions.findIndex((o) => o.id === props.textSize);
                  applyRadioNavigation(e, current, textSizeOptions.length, (index) => {
                    const target = textSizeOptions[index];
                    if (target !== undefined) props.onTextSize(target.id);
                  });
                }}
              >
                <span className="ts-thumb" data-ts={t.id} aria-hidden="true">A</span>
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        </SettingsRow>
        <SettingsRow label={STR.general.uiSize}>
          <div className="theme-opts" role="radiogroup" aria-label={STR.general.uiSize}>
            {uiSizeOptions.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={props.uiSize === t.id}
                tabIndex={props.uiSize === t.id ? 0 : -1}
                className={"theme-opt" + (props.uiSize === t.id ? " on" : "")}
                onClick={() => props.onUiSize(t.id)}
                onKeyDown={(e) => {
                  const current = uiSizeOptions.findIndex((o) => o.id === props.uiSize);
                  applyRadioNavigation(e, current, uiSizeOptions.length, (index) => {
                    const target = uiSizeOptions[index];
                    if (target !== undefined) props.onUiSize(target.id);
                  });
                }}
              >
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        </SettingsRow>
        <SettingsRow label={STR.general.vibrancy} desc={STR.general.vibrancyDesc}>
          <Switch
            label={STR.general.vibrancy}
            checked={props.settings.windowVibrancy === true}
            onChange={props.onWindowVibrancy}
            onText={STR.general.on}
            offText={STR.general.off}
          />
        </SettingsRow>
        {/* 壁纸入口（2026-12-01 规范 §6）：当前壁纸 / 网站壁纸 / 定时轮换 / 轮换依据
            四类决定折叠成一行入口，点进去才展开它们。 */}
        <SettingsRow label={STR.general.wallpaper}>
          <button type="button" className="mini-btn" onClick={() => { setWallpaperOpen(true); }}>
            {STR.general.wallpaperOpen}
          </button>
        </SettingsRow>
      </SettingsSection>
      )}
      {/* 壁纸自成一段：它有一套自己的决定（来源 / 网站 / 轮换 / 多屏 / 显示），
          挂在「外观」段尾会让一整段读成外观的第六条。
          2026-12-01 规范 §6：折叠成「壁纸」入口后，这里只在二级页面里出现。 */}
      {wallpaperOpen ? (
      <>
      {/* 二级页不再有页内「返回」（2026-12-03 业主 F 条）：
          左上角「返回」是退出设置，右上角「返回」是回通用 —— 同一个词两种意思。
          位置感交给面包屑「通用 › 壁纸」，标题只写「壁纸」。
          段落标题也不重复：页面标题已经是「壁纸」，再写一遍就是同一事实两份。 */}
      <SettingsSection>
        {/* 壁纸（2026-11-16 重构）：此前选图、网站、轮换（含天气）、多屏与三个滑杆**全塞在一条**
            SettingsRow 的控件列里——真机截图里就是一条从右往左堆的控件带，而「壁纸」这个标签
            孤零零悬在左边。现在按「一次决定一行」拆开：标签说是哪件事，控件自己说怎么做；
            轮换依据 / 天气 / 昼夜这类从属行只在相关时出现。 */}
        {/* 控件换成「标签在上、控件占满卡片」的堆叠行（2026-12-03 业主 F 条）：
            预览 + 三个按钮塞在右列时整条挤成一串，「未设置」紧贴按钮、占位文字被截。 */}
        <SettingsRow stacked label={STR.general.wallpaperCurrent}>
          <div className="cw-settings">
            {/* 2026-11-17（玻璃质感打磨）：效果预览小样——壁纸缩略 + 一块真实地板公式的迷你玻璃卡，
                不用先应用就能看见「这张图 + 这档玻璃」长什么样。 */}
            {props.settings.wallpaper.kind !== "none" && (
              <div className="cw-preview" role="img" aria-label={STR.general.wallpaperPreview} data-wallpaper-preview="true">
                {props.settings.wallpaper.kind === "image"
                  ? <img className="cw-preview-media" src={previewUrl} alt="" aria-hidden="true"
                      onError={() => { setFailedPreview(previewUrl); }} onLoad={() => { setFailedPreview(null); }} />
                  : <span className="cw-preview-media cw-preview-web" aria-hidden="true">{props.settings.wallpaper.kind === "web" ? STR.general.wallpaperPreviewWeb : STR.general.wallpaperUnavailable}</span>}
                <span className="cw-preview-glass" aria-hidden="true" />
              </div>
            )}
            <div className="cw-settings-actions">
              {/* 「未设置」是状态词，不是动作：放在按钮左边当静态回执。
                  2026-11-15 真机实测：旧写法把它塞进按钮文案，已设壁纸时按钮反而读「未设置」。 */}
              {props.settings.wallpaper.kind === "none" && (
                <span className="ss-static">{STR.general.wallpaperNone}</span>
              )}
              {/* 「选择…」是一个菜单，不是按钮（2026-12-03 业主第 4 条）：图片来源与网站地址
                  是同一个问题的两个答案，分成两个平行按钮等于让读者先做一次分类。 */}
              <details className="cw-pick">
                <summary className="mini-btn">{STR.general.wallpaperChoose}</summary>
                <div className="cw-pick-menu" role="menu">
                  <button type="button" role="menuitem" onClick={(e) => { (e.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open"); props.onWallpaperPick(); }}>
                    {STR.general.wallpaperPick}
                  </button>
                  {props.onWallpaperSetWeb !== undefined && (
                    <button type="button" role="menuitem" data-wallpaper-web-open="true"
                      onClick={(e) => { (e.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open"); setWebOpen(true); }}>
                      {STR.general.wallpaperWebMenuItem}
                    </button>
                  )}
                </div>
              </details>
              {props.onWallpaperPickPath !== undefined && (
                <button type="button" className="mini-btn" data-wallpaper-browse-toggle="true"
                  onClick={() => { setBrowsing(!browsing); }}>
                  {STR.general.wallpaperBrowse}
                </button>
              )}
              {props.settings.wallpaper.kind !== "none" && (
                <button type="button" className="mini-btn" onClick={props.onWallpaperClear}>
                  {STR.general.wallpaperClear}
                </button>
              )}
              {/* 选中的文件读不出（被删/移动/解码失败）⇒ 在这里点名，不让用户对着「已设壁纸但看不见」猜。 */}
              {(props.wallpaperUnavailable || failedPreview === previewUrl) && props.settings.wallpaper.kind !== "none" && (
                <span className="ss-static">{STR.general.wallpaperUnavailable}</span>
              )}
            </div>
            {/* 网站地址（原「网站壁纸」行，2026-12-03 业主第 4 条并进「选择…」）：
                只收 https；iframe 带 sandbox 隔离——这句安全边界收进输入框的悬停提示，
                行上只留「https」这一个要遵守的约束。 */}
            {webOpen && props.onWallpaperSetWeb !== undefined && (
              <div className="cw-web-row" data-wallpaper-web-row="true">
                <span className="cw-web-label">{STR.general.wallpaperWeb}<span className="ui-row-note">{STR.general.wallpaperWebNote}</span></span>
                <input
                  className="ss-input cw-web-url"
                  aria-label={STR.general.wallpaperWebUrl}
                  title={STR.general.wallpaperWebHint}
                  placeholder={STR.general.wallpaperWebUrl}
                  value={webUrl}
                  onChange={(e) => setWebUrl(e.target.value)}
                />
                <button
                  type="button"
                  className="mini-btn"
                  data-wallpaper-web-apply="true"
                  onClick={() => props.onWallpaperSetWeb?.(webUrl)}
                >
                  {STR.general.wallpaperWebApply}
                </button>
              </div>
            )}
            {browsing && props.onWallpaperPickPath !== undefined && (
              <WallpaperBrowser onPickPath={props.onWallpaperPickPath} {...(props.initialBrowser === undefined ? {} : { initial: props.initialBrowser })} />
            )}
          </div>
        </SettingsRow>
        {/* 定时轮换（2026-11-16）：到点换下一张；候选少于两张时按纯函数口径不轮换。 */}
        <SettingsRow label={STR.general.wallpaperRotation}>
          <div className="cw-rotation" data-wallpaper-rotation="true">
            {/* 2026-11-17（批6）：原生 checkbox 换成 Switch——同一页所有开关都是 Switch（role=switch + 状态字），
                唯独轮换是原生勾选框，控件家族不一致（审计第 6 条）。 */}
            <span className="cw-rotation-toggle">
              <Switch
                checked={props.settings.wallpaper.rotation.enabled}
                onChange={(next) => {
                  props.onWallpaperRotation({ ...props.settings.wallpaper.rotation, enabled: next });
                }}
                label={STR.general.wallpaperRotation}
              />
            </span>
            {/* 轮换关着时不摆「分钟 / 加入轮换 / 候选数」：它们只在开着时决定得了东西，
                摆在那里会让一级页面看起来比实际复杂（业主 2026-12-03 F 条·渐进展示）。 */}
            {props.settings.wallpaper.rotation.enabled && (<>
            <input
              className="ss-input cw-rotation-minutes"
              type="number"
              min={1}
              max={1440}
              aria-label={STR.general.wallpaperRotationMinutes}
              value={props.settings.wallpaper.rotation.everyMinutes}
              onChange={(e) => {
                const minutes = Number(e.target.value);
                if (!Number.isFinite(minutes)) return;
                props.onWallpaperRotation({ ...props.settings.wallpaper.rotation, everyMinutes: minutes });
              }}
            />
            <span className="ss-static">{STR.general.wallpaperRotationUnit}</span>
            <button
              type="button"
              className="mini-btn"
              data-wallpaper-rotation-add="true"
              disabled={props.settings.wallpaper.path === null}
              /* 禁用态要说清为什么（业主 2026-12-03 F 条）：「看起来像被禁用」而不说原因，
                 用户只能猜是自己点错了还是应用坏了。 */
              title={props.settings.wallpaper.path === null ? STR.general.wallpaperRotationAddHint : undefined}
              onClick={() => {
                const path = props.settings.wallpaper.path;
                if (path === null) return;
                const paths = props.settings.wallpaper.rotation.paths;
                if (paths.includes(path)) return;
                props.onWallpaperRotation({ ...props.settings.wallpaper.rotation, paths: [...paths, path].slice(0, 32) });
              }}
            >
              {STR.general.wallpaperRotationAdd}
            </button>
            <span className="ss-static" data-wallpaper-rotation-count="true">
              {`${STR.general.wallpaperRotationCount}${String(props.settings.wallpaper.rotation.paths.length)}`}
            </span>
            </>)}
          </div>
        </SettingsRow>
        {/* 轮换依据只在「定时轮换」开着时出现：关着时它决定不了任何事。 */}
        {props.settings.wallpaper.rotation.enabled && (
        <SettingsRow label={STR.general.wallpaperRotationMode}>
          <span className="cw-rotation-modes" role="group" aria-label={STR.general.wallpaperRotationMode}>
            {([
              ["interval", STR.general.wallpaperRotationInterval],
              ["dayNight", STR.general.wallpaperRotationDayNight],
              ["weather", STR.general.wallpaperRotationWeather],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={`mini-btn cw-rotation-mode${props.settings.wallpaper.rotation.mode === value ? " on" : ""}`}
                data-rotation-mode={value}
                aria-pressed={props.settings.wallpaper.rotation.mode === value}
                onClick={() => props.onWallpaperRotation({ ...props.settings.wallpaper.rotation, mode: value })}
              >
                {label}
              </button>
            ))}
          </span>
        </SettingsRow>
        )}
        {props.settings.wallpaper.rotation.enabled && props.settings.wallpaper.rotation.mode === "dayNight" && (
          <SettingsRow label={STR.general.wallpaperDayNight}>
            <div className="cw-rotation">
              <button
                type="button"
                className="mini-btn"
                data-wallpaper-daynight="day"
                onClick={() => {
                  const path = props.settings.wallpaper.path;
                  if (path !== null) props.onWallpaperRotation({ ...props.settings.wallpaper.rotation, dayPath: path });
                }}
              >
                {STR.general.wallpaperRotationSetDay}
              </button>
              <button
                type="button"
                className="mini-btn"
                data-wallpaper-daynight="night"
                onClick={() => {
                  const path = props.settings.wallpaper.path;
                  if (path !== null) props.onWallpaperRotation({ ...props.settings.wallpaper.rotation, nightPath: path });
                }}
              >
                {STR.general.wallpaperRotationSetNight}
              </button>
              <span className="ss-static" data-wallpaper-daynight-count="true">
                {`${STR.general.wallpaperRotationDayNightCount}${String((props.settings.wallpaper.rotation.dayPath === null ? 0 : 1) + (props.settings.wallpaper.rotation.nightPath === null ? 0 : 1))}`}
              </span>
            </div>
          </SettingsRow>
        )}
        {props.settings.wallpaper.rotation.enabled && props.settings.wallpaper.rotation.mode === "weather" && (
          <SettingsRow label={STR.general.wallpaperWeather}>
            <div className="cw-rotation">
              <span className="cw-rotation-modes" role="group" aria-label={STR.general.wallpaperWeatherKind}>
                {([
                  ["clear", STR.general.wallpaperWeatherClear],
                  ["clouds", STR.general.wallpaperWeatherClouds],
                  ["rain", STR.general.wallpaperWeatherRain],
                  ["snow", STR.general.wallpaperWeatherSnow],
                ] as const).map(([kind, label]) => (
                  <button
                    key={kind}
                    type="button"
                    className={`mini-btn${props.settings.wallpaper.rotation.weather.kind === kind ? " on" : ""}`}
                    data-weather-kind={kind}
                    aria-pressed={props.settings.wallpaper.rotation.weather.kind === kind}
                    onClick={() => props.onWallpaperRotation({
                      ...props.settings.wallpaper.rotation,
                      weather: { ...props.settings.wallpaper.rotation.weather, kind },
                    })}
                  >
                    {label}
                  </button>
                ))}
              </span>
              <span className="cw-rotation-modes" role="group" aria-label={STR.general.wallpaperWeatherSource}>
                {([
                  ["manual", STR.general.wallpaperWeatherSourceManual],
                  ["file", STR.general.wallpaperWeatherFromFile],
                  ["http", STR.general.wallpaperWeatherSourceHttp],
                ] as const).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={`mini-btn${props.settings.wallpaper.rotation.weather.source === value ? " on" : ""}`}
                    data-weather-source={value}
                    aria-pressed={props.settings.wallpaper.rotation.weather.source === value}
                    onClick={() => props.onWallpaperRotation({
                      ...props.settings.wallpaper.rotation,
                      weather: { ...props.settings.wallpaper.rotation.weather, source: value },
                    })}
                  >
                    {label}
                  </button>
                ))}
              </span>
              {props.settings.wallpaper.rotation.weather.source === "http" && (
                <>
                  <input
                    className="ss-input cw-weather-url"
                    aria-label={STR.general.wallpaperWeatherUrl}
                    placeholder={STR.general.wallpaperWeatherUrl}
                    value={props.settings.wallpaper.rotation.weather.httpUrl ?? ""}
                    onChange={(e) => props.onWallpaperRotation({
                      ...props.settings.wallpaper.rotation,
                      weather: { ...props.settings.wallpaper.rotation.weather, httpUrl: e.target.value === "" ? null : e.target.value },
                    })}
                  />
                  <input
                    className="ss-input cw-weather-key"
                    type="password"
                    aria-label={STR.general.wallpaperWeatherKey}
                    placeholder={STR.general.wallpaperWeatherKey}
                    value={weatherKey}
                    onChange={(e) => setWeatherKey(e.target.value)}
                    onBlur={() => {
                      // 2026-11-17（批6）：失焦即落钥匙串——此前只有点「测试连接」才写，填完不点就丢（审计第 10 条）。
                      if (weatherKey !== "") void window.agent.wallpaperWeatherSetKey(weatherKey);
                    }}
                  />
                  <button
                    type="button"
                    className="mini-btn"
                    data-wallpaper-weather-test="true"
                    onClick={() => {
                      void (async () => {
                        if (weatherKey !== "") await window.agent.wallpaperWeatherSetKey(weatherKey);
                        const r = await window.agent.wallpaperWeatherFetch();
                        setWeatherNow(r.kind === undefined || r.kind === null
                          ? { kind: STR.general.wallpaperWeatherFailed, source: r.reason ?? "" }
                          : { kind: r.kind, source: "http" });
                      })();
                    }}
                  >
                    {STR.general.wallpaperWeatherTest}
                  </button>
                </>
              )}
              {weatherNow !== null && (
                <span className="ss-static" data-wallpaper-weather-now="true">
                  {`${STR.general.wallpaperWeatherNow}${weatherNow.kind}（${weatherNow.source}）`}
                </span>
              )}
              {props.settings.wallpaper.rotation.weather.source === "file" && (
                <input
                  className="ss-input cw-weather-path"
                  aria-label={STR.general.wallpaperWeatherFile}
                  placeholder={STR.general.wallpaperWeatherFile}
                  value={props.settings.wallpaper.rotation.weather.filePath ?? ""}
                  onChange={(e) => props.onWallpaperRotation({
                    ...props.settings.wallpaper.rotation,
                    weather: { ...props.settings.wallpaper.rotation.weather, filePath: e.target.value === "" ? null : e.target.value },
                  })}
                />
              )}
              <button
                type="button"
                className="mini-btn"
                data-wallpaper-weather-set="true"
                disabled={props.settings.wallpaper.path === null}
                onClick={() => {
                  const path = props.settings.wallpaper.path;
                  if (path === null) return;
                  const r = props.settings.wallpaper.rotation;
                  props.onWallpaperRotation({ ...r, weather: { ...r.weather, paths: { ...r.weather.paths, [r.weather.kind]: path } } });
                }}
              >
                {STR.general.wallpaperWeatherSet}
              </button>
            </div>
          </SettingsRow>
        )}
        {/* 一级页只留「壁纸不透明度」（2026-12-03 业主第 4 条·渐进展示）。
            压暗 / 玻璃强度 / 多显示器是进阶项，收进「更多选项」；不展开也仍然可用。 */}
        <SettingsRow stacked label={STR.general.wallpaperOpacity}>
          <label className="cw-slider cw-slider--bare">
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={wp.opacity}
              onChange={(e) => { setSliderDraft({ ...wp, opacity: Number(e.target.value) }); }}
              onPointerUp={commitScales}
              onKeyUp={commitScales}
              onBlur={commitScales}
            />
            <span className="cw-slider-value">{pct(wp.opacity)}</span>
          </label>
        </SettingsRow>
        <details className="cw-more">
          <summary>{STR.general.wallpaperMore}</summary>
          <SettingsRow stacked label={STR.general.wallpaperScrim}>
            <label className="cw-slider cw-slider--bare">
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={wp.scrim}
                onChange={(e) => { setSliderDraft({ ...wp, scrim: Number(e.target.value) }); }}
                onPointerUp={commitScales}
                onKeyUp={commitScales}
                onBlur={commitScales}
              />
              <span className="cw-slider-value">{pct(wp.scrim)}</span>
            </label>
          </SettingsRow>
          <SettingsRow label={STR.general.wallpaperGlass}>
            <div className="cw-glass-tiers" role="group" aria-label={STR.general.wallpaperGlass} data-glass-tiers="true">
              {glassTiers.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={"mini-btn" + (glassTierOf(wp.glassAlpha) === t.id ? " on" : "")}
                  aria-pressed={glassTierOf(wp.glassAlpha) === t.id}
                  data-glass-tier={t.id}
                  onClick={() => { props.onWallpaperGlass(t.value); }}
                >{t.label}</button>
              ))}
            </div>
          </SettingsRow>
          {/* 2026-12-03 业主第 6 条：只有一块屏时这一行没有第二块屏可选，隐藏。 */}
          {displays.length > 1 && (
            <SettingsRow label={STR.general.wallpaperDisplay}>
              <div className="cw-displays" data-wallpaper-displays="true">
                {displays.map((d) => (
                  <span key={d.id} className="ss-static" data-display-id={d.id}>
                    {`${STR.general.wallpaperDisplayPrefix} ${d.id} · ${d.source === "display" ? STR.general.wallpaperDisplayOwn : d.source === "fallback" ? STR.general.wallpaperDisplayFallback : STR.general.wallpaperDisplayNone}`}
                  </span>
                ))}
                <button
                  type="button"
                  className="mini-btn"
                  data-wallpaper-display-set="true"
                  disabled={props.settings.wallpaper.path === null}
                  title={props.settings.wallpaper.path === null ? STR.general.wallpaperRotationAddHint : undefined}
                  onClick={() => {
                    const first = displays[0];
                    if (first === undefined) return;
                    void window.agent.wallpaperSetForDisplay(first.id).then((r) => {
                      setDisplayNote(r.ok === true ? STR.general.wallpaperDisplaySetOk : (r.error ?? STR.general.wallpaperDisplaySetFailed));
                    });
                  }}
                >
                  {STR.general.wallpaperDisplaySet}
                </button>
                {displayNote !== null && <span className="ss-static" data-wallpaper-display-note="true">{displayNote}</span>}
              </div>
            </SettingsRow>
          )}
        </details>

      </SettingsSection>
      </>
      ) : null}
      {/* 二级页只装壁纸：通用页的其余两段不跟着一起显示（否则「壁纸页」里一半内容与壁纸无关）。 */}
      {wallpaperOpen ? null : (
      <SettingsSection title={STR.general.habitTitle}>
        {/* 次级说明不再复述控件已经说的话：语言值就摆在右侧（只有一项），
            快捷键表里另有「⌘⇧] / ⌘⇧[」一行，这里再写一遍是同一屏的第二处。 */}
        <SettingsRow label={STR.general.language}>
          <div className="theme-opts" role="radiogroup" aria-label={STR.general.language}>
            {localeOptions.map((option) => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-label={option.label}
                aria-checked={props.settings.locale === option.id}
                tabIndex={props.settings.locale === option.id ? 0 : -1}
                className={"theme-opt" + (props.settings.locale === option.id ? " on" : "")}
                onClick={() => props.onLocaleChange(option.id)}
                onKeyDown={(e) => {
                  const current = localeOptions.findIndex((candidate) => candidate.id === props.settings.locale);
                  applyRadioNavigation(e, current, localeOptions.length, (index) => {
                    const target = localeOptions[index];
                    if (target !== undefined) props.onLocaleChange(target.id);
                  });
                }}
              >
                <span>{option.label}</span>
              </button>
            ))}
          </div>
        </SettingsRow>
        <SettingsRow label={STR.general.notify} desc={STR.general.notifyDesc}>
          <Switch
            label={STR.general.notify}
            checked={props.settings.notifyOnComplete !== false}
            onChange={props.onNotify}
            onText={STR.general.on}
            offText={STR.general.off}
          />
        </SettingsRow>
        <SettingsRow label={STR.general.ctrlTab}>
          <Switch
            label={STR.general.ctrlTab}
            checked={props.settings.ctrlTabCycle}
            onChange={props.onCtrlTab}
            onText={STR.general.on}
            offText={STR.general.off}
          />
        </SettingsRow>
      </SettingsSection>
      )}
    </PageShell>
  );
}
