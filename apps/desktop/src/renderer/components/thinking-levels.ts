// 思考档位词表（分段短词族：关/低/中/强/最高；id 即请求侧字面量，不动；文案出处 STR）。
//
// 为什么单独一个模块（2026-11-27）：它原本住在 `ModelPicker.tsx` 里。Composer 的芯片与
// 按需加载的 ModelMenu 都要读同一张档位词表；拆成独立模块后，词表（几百字节）可被两边
// 共享，而不会为了芯片标签把整个菜单面板拖进首屏静态闭包。
//
// 事实源仍是一份：ModelPicker.tsx 从这里 re-export，外部 import 路径不变。
import { STR } from "../strings";

export const THINKING_LEVELS = [
  { id: "off", short: STR.modelPicker.thinkOff, hint: STR.modelPicker.thinkOffHint },
  { id: "low", short: STR.modelPicker.thinkLow, hint: STR.modelPicker.thinkLowHint },
  { id: "medium", short: STR.modelPicker.thinkMedium, hint: STR.modelPicker.thinkMediumHint },
  { id: "high", short: STR.modelPicker.thinkHigh, hint: STR.modelPicker.thinkHighHint },
  { id: "xhigh", short: STR.modelPicker.thinkXhigh, hint: STR.modelPicker.thinkXhighHint },
  { id: "max", short: STR.modelPicker.thinkMax, hint: STR.modelPicker.thinkMaxHint },
] as const;

export type ThinkingLevel = (typeof THINKING_LEVELS)[number];
