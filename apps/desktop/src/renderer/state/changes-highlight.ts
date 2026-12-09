// 一轮结束且有改动时的高亮状态（ADR 0021）：只高亮顶栏「改动」按钮，不自动弹右栏。
import { useEffect, useRef, useState } from "react";

export interface ChangesHighlightPrev {
  key: string;
  running: boolean;
}

export interface ChangesHighlightInput {
  key: string;
  running: boolean;
  fileCount: number;
  changesVisible: boolean;
}

/** 计算下一个改动按钮高亮态（纯函数，判卷可直接测试每条分支）。 */
export function nextChangesHighlight(
  prev: ChangesHighlightPrev | null,
  cur: ChangesHighlightInput,
  currentHighlight: boolean,
): boolean {
  if (prev === null || prev.key !== cur.key) return false;
  if (cur.changesVisible || cur.fileCount === 0) return false;
  if (prev.running && !cur.running) return true;
  return currentHighlight;
}

export function useChangesHighlight(input: {
  sessionKey: string;
  running: boolean;
  fileCount: number;
  changesVisible: boolean;
}): boolean {
  const [highlight, setHighlight] = useState(false);
  const prevRef = useRef<ChangesHighlightPrev | null>(null);
  const { sessionKey, running, fileCount, changesVisible } = input;

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { key: sessionKey, running };
    setHighlight((current) =>
      nextChangesHighlight(prev, { key: sessionKey, running, fileCount, changesVisible }, current),
    );
  }, [sessionKey, running, fileCount, changesVisible]);

  return highlight;
}
