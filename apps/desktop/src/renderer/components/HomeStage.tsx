// 首页主区域（2026-12-01《Agent 桌面端 UI 规范》§6「首页」）。
//
// 结构：logo（44px）→ 问候语。快捷按钮不在这里 —— 它们在**输入框下方**
// （HomeQuickActions，挂在 composer 之下）。
// 规范明确「不使用卡片式入口，顶部栏不放文字」——所以这里没有任何卡片容器，
// 也没有说明性副标题。
import { CairnMark } from "./CairnMark";
import "./home-stage.css";

export interface HomeStageProps {
  /** 问候语：按当前时段选（文案在文案表里，这里只收算好的句子）。 */
  greeting: string;
}

export function HomeStage(props: HomeStageProps): React.JSX.Element {
  return (
    <div className="home-stage">
      <CairnMark className="home-stage-mark" />
      <h1 className="home-stage-greeting">{props.greeting}</h1>
    </div>
  );
}
