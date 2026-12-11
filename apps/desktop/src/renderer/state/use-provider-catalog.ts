// Provider 目录与 key 状态（第 1096 页从 workbench.ts 拆出）：
// workbench.ts 已到 1198/1200 行帽，任何新增都会破 I4。这里只搬一组自洽状态：
// providerInfo（模型目录）＋ providerKeys（stored ∪ env）＋ 两个刷新函数 ＋ configuredProviders。
// 业务语义逐字保留：providerInfo 失败仍诚实降级 null 并出声；key 状态失败仍落 null（未知，不是空）。
//
// 2026-12-04 追加 `.agent/providers.json` 的 broken 回执：
//   · 读取时机跟 providerInfo 同拍（启动 / 切工作区 / 关设置后重读）；
//   · 关掉（dismiss）只记在当前工作区，切项目不受影响；读到干净配置时清掉该工作区的关闭记录，
//     下次再坏会重新出现；
//   · 没有工作区 / 读失败 ≠ 「配坏了」：不显示，不拿不知道冒充 broken。
import { useCallback, useMemo, useRef, useState } from "react";
import type { ProviderCustomListBroken, ProviderInfo } from "../../../../../src/main/ipc-protocol";

export interface ProviderKeyStatus {
  available: boolean;
  stored: string[];
  envActive: boolean;
  envProviders: string[];
}

/** 全局提示的视图对象：broken=null 时组件不渲染；dismiss 只作用于当前工作区。 */
export interface CustomProviderBrokenView {
  broken: ProviderCustomListBroken | null;
  dismiss: () => void;
}

interface CustomProviderBrokenReadout {
  workspace: string;
  broken: ProviderCustomListBroken;
}

/** 关闭记录的身份：同一工作区里路径或原始错误变了，就是另一件事，应重新提示。 */
function brokenIdentity(broken: ProviderCustomListBroken): string {
  return `${broken.path}\u0000${broken.message}`;
}

export function useProviderCatalog(setLastNotice: (message: string) => void, activeWorkspace: string | null = null): {
  providerInfo: ProviderInfo | null;
  providerKeys: ProviderKeyStatus | null;
  /** 首次 getProviderInfo 是否已有结论（2026-12-06 验收小修 4）：
   *  false = 还没装载完，首页不许先显「未选模型」；true 后按规则显示。 */
  providerInfoLoaded: boolean;
  refreshProviderInfo: () => Promise<void>;
  refreshProviderKeys: () => Promise<void>;
  configuredProviders: Set<string> | undefined;
  customProviderBroken: CustomProviderBrokenView;
} {
  const [providerInfo, setProviderInfo] = useState<ProviderInfo | null>(null);
  const [providerInfoLoaded, setProviderInfoLoaded] = useState(false);
  // key 状态（stored ∪ env 在场）：ModelPicker 据此过滤内置模型（没配 key 的不显示，而非置灰）。
  const [providerKeys, setProviderKeys] = useState<ProviderKeyStatus | null>(null);
  const [customBroken, setCustomBroken] = useState<CustomProviderBrokenReadout | null>(null);
  const [dismissedBroken, setDismissedBroken] = useState<ReadonlyMap<string, string>>(new Map());
  // 回调闭包里的 activeWorkspace 可能过时：以 ref 对上「响应回来时仍在这一个工作区」。
  const workspaceRef = useRef(activeWorkspace);
  workspaceRef.current = activeWorkspace;
  const customBrokenRef = useRef(customBroken);
  customBrokenRef.current = customBroken;

  const refreshCustomProviderBroken = useCallback(() => {
    if (activeWorkspace === null) {
      setCustomBroken(null);
      return;
    }
    const workspace = activeWorkspace;
    let request: ReturnType<typeof window.agent.providerCustomList>;
    try {
      request = window.agent.providerCustomList();
    } catch {
      return; // IPC 面还没就绪：不知道 ≠ broken。
    }
    void request.then((result) => {
      // 切工作区后迟到的响应不许覆盖当前工作区的结论。
      if (workspaceRef.current !== workspace) return;
      if (result.broken !== undefined) {
        setCustomBroken({ workspace, broken: result.broken });
        return;
      }
      // ok:false 且没有 broken = 读取失败，不是「配置干净」的证据；保持现有结论。
      if (!result.ok) return;
      setCustomBroken((current) => (current !== null && current.workspace === workspace ? null : current));
      // 配置已修好：清掉该工作区的关闭记录，下次再坏会重新提示。
      setDismissedBroken((current) => {
        if (!current.has(workspace)) return current;
        const next = new Map(current);
        next.delete(workspace);
        return next;
      });
    }).catch(() => {
      // 读取失败没有坏配置的证据：保持现有结论，不伪造 broken。
    });
  }, [activeWorkspace]);

  const refreshProviderInfo = useCallback(() => {
    refreshCustomProviderBroken();
    // 「静默丢弃要出声」：provider-info 解析失败仍诚实降级 null + 一条可见通知。
    return window.agent.getProviderInfo().then((info) => {
      setProviderInfo(info);
      setProviderInfoLoaded(true);
    }).catch((err: unknown) => {
      setProviderInfo(null);
      setProviderInfoLoaded(true); // 失败也是一个结论：装载已结束，之后按规则显示（未选 + 通知）
      setLastNotice(`主会话模型目录不可用：${err instanceof Error ? err.message : String(err)}`);
    });
  }, [setLastNotice, refreshCustomProviderBroken]);

  const refreshProviderKeys = useCallback(() => {
    return window.agent.providerKeyStatus().then(setProviderKeys).catch(() => setProviderKeys(null));
  }, []);

  const dismissCustomProviderBroken = useCallback(() => {
    const current = customBrokenRef.current;
    if (current === null) return;
    const workspace = current.workspace;
    const identity = brokenIdentity(current.broken);
    setDismissedBroken((prev) => new Map(prev).set(workspace, identity));
  }, []);

  // 已配 key 的 provider 集合（stored ∪ env 在场）：ModelPicker 据此过滤内置模型。
  const configuredProviders = useMemo(
    () => (providerKeys === null ? undefined : new Set<string>([...providerKeys.stored, ...providerKeys.envProviders])),
    [providerKeys],
  );
  const customProviderBroken = useMemo<CustomProviderBrokenView>(() => {
    if (activeWorkspace === null || customBroken === null || customBroken.workspace !== activeWorkspace) {
      return { broken: null, dismiss: dismissCustomProviderBroken };
    }
    if (dismissedBroken.get(activeWorkspace) === brokenIdentity(customBroken.broken)) {
      return { broken: null, dismiss: dismissCustomProviderBroken };
    }
    return { broken: customBroken.broken, dismiss: dismissCustomProviderBroken };
  }, [activeWorkspace, customBroken, dismissedBroken, dismissCustomProviderBroken]);

  return { providerInfo, providerInfoLoaded, providerKeys, refreshProviderInfo, refreshProviderKeys, configuredProviders, customProviderBroken };
}
