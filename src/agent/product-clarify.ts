// 产品主路径的开工澄清：需求缺了会改变成品的关键信息时，宿主先问，不把「模型也许会问」当成保证。
// 纯函数：不读时钟、不做 IO。loop 在第一次模型请求前调用。
import type { ClarifyAnswerMap, ClarifyQuestion } from "../events";

const INTRO_SELF = /介绍自己|自我介绍|介绍页|关于我的?(网页|页面)|introduce myself/i;
const BARE_PAGE = /^(请)?(帮我)?(做|制作|写)(一个|一页|个)?(网页|页面|网站)[。.!！]?$/;
const IDENTITY_GIVEN = /我叫|我是|名字是|姓名|叫做|名叫/;

/** 这条用户原话是否缺了会改变成品的关键信息。已写明身份或只是改已有作品时不问。 */
export function productClarifyQuestions(message: string): ClarifyQuestion[] | null {
  const text = message.trim();
  if (text === "") return null;
  if (INTRO_SELF.test(text) && !IDENTITY_GIVEN.test(text)) {
    return [
      { question: "页面上怎么称呼你？", required: true },
      {
        question: "这个页面主要给谁看？",
        required: true,
        options: [{ label: "自己留着" }, { label: "发给别人" }, { label: "放到网上给陌生人看" }],
      },
      { question: "最想让别人记住你的哪一点？", required: true },
    ];
  }
  if (BARE_PAGE.test(text)) {
    return [
      {
        question: "你想做哪种页面？",
        required: true,
        options: [{ label: "介绍我自己" }, { label: "介绍一个活动或产品" }, { label: "其他用途" }],
      },
      {
        question: "这个页面主要给谁看？",
        required: true,
        options: [{ label: "自己留着" }, { label: "发给别人" }, { label: "放到网上给陌生人看" }],
      },
    ];
  }
  return null;
}

/** 每题都要有非空回答。CLI 管道提交的空答卷不算问到，宿主据此停跑，不让模型自己补。 */
export function productClarifyAnswersComplete(
  questions: readonly ClarifyQuestion[],
  answers: ClarifyAnswerMap,
): boolean {
  return questions.every((q) => {
    const value = answers[q.question];
    if (typeof value === "string") return value.trim() !== "";
    if (Array.isArray(value)) return value.some((item) => item.trim() !== "");
    return false;
  });
}
