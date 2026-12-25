import { useEffect, useState } from "react";
import type { ProjectDiagnosis } from "../../../../../src/main/ipc-protocol";

/** 当前工作区的只读诊断；切工作区时重查。失败按 null，成品面走 working。 */
export function useWorkDiagnosis(workspace: string | null): ProjectDiagnosis | null {
  const [result, setDiagnosis] = useState<{ workspace: string; diagnosis: ProjectDiagnosis } | null>(null);
  useEffect(() => {
    if (workspace === null) {
      setDiagnosis(null);
      return;
    }
    let alive = true;
    void window.agent.projectDiagnose(workspace).then((d) => {
      if (alive) setDiagnosis({ workspace, diagnosis: d });
    }, () => {
      if (alive) setDiagnosis(null);
    });
    return () => { alive = false; };
  }, [workspace]);
  return result?.workspace === workspace ? result.diagnosis : null;
}
