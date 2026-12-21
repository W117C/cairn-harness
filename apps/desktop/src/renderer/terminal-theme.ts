// 终端配色：全部取桌面主题令牌，不写死终端专用色值——深/浅主题与设置切换自动一致。
import type { ITheme } from "@xterm/xterm";

/** 令牌 → 实算 CSS 颜色（DOM 壳传 getComputedStyle 探针；测试传 identity）。 */
export function terminalThemeFromColor(read: (css: string) => string): ITheme {
  const hsl = (token: string): string => `hsl(var(${token}))`;
  return {
    background: read(hsl("--bg-100")),
    foreground: read(hsl("--text-000")),
    cursor: read(hsl("--text-000")),
    cursorAccent: read(hsl("--bg-100")),
    selectionBackground: read("var(--hairline-strong)"),
    black: read(hsl("--text-400")),
    red: read(hsl("--color-danger-ink")),
    green: read(hsl("--color-diff-add-ink")),
    yellow: read(hsl("--color-run-ink")),
    blue: read(hsl("--chart-1")),
    magenta: read(hsl("--chart-5")),
    cyan: read(hsl("--chart-3")),
    white: read(hsl("--text-200")),
    brightBlack: read(hsl("--text-400")),
    brightRed: read(hsl("--color-danger-ink")),
    brightGreen: read(hsl("--color-diff-add-ink")),
    brightYellow: read(hsl("--color-run-ink")),
    brightBlue: read(hsl("--accent-control-text")),
    brightMagenta: read(hsl("--chart-5")),
    brightCyan: read(hsl("--chart-3")),
    brightWhite: read(hsl("--text-000")),
  };
}

/** 读当前文档主题的实算颜色（tokens.css 的 HSL 三元组/相对色经浏览器解析成 rgb()）。 */
export function terminalThemeFromDocument(): ITheme {
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;width:0;height:0;visibility:hidden;pointer-events:none";
  document.body.appendChild(probe);
  try {
    return terminalThemeFromColor((css) => {
      probe.style.color = "";
      probe.style.color = css;
      return getComputedStyle(probe).color;
    });
  } finally {
    probe.remove();
  }
}
