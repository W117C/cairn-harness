import { createHash } from "node:crypto";
import type { SpawnArgs, StageRoleResolution, WorkerContext } from "./orchestrator-types";

export interface ReadDelegationKeyInput {
  args: SpawnArgs;
  task: string;
  context: WorkerContext;
  resources: readonly string[];
  dependsOn: readonly string[];
  stageRole?: StageRoleResolution;
  parentMode: string;
  maxTurns: number;
  threadId?: string;
  fence?: string;
  conversationId?: string;
  cascadeFrom?: string;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

/** Exact in-flight identity for ordinary read delegation. It deliberately has no semantic
 *  similarity or task-length heuristic: any prompt, context, scope, stage, permission, or
 *  conversation difference produces a different key. */
export function readDelegationKey(input: ReadDelegationKeyInput): string | null {
  if (input.args.mode !== "read") return null;
  const stage = input.stageRole;
  const canonical = {
    task: input.task,
    context: {
      files: input.context.files ?? [],
      decisions: input.context.decisions ?? [],
      constraints: input.context.constraints ?? [],
    },
    resources: sortedUnique(input.resources),
    dependsOn: sortedUnique(input.dependsOn),
    stage: stage === undefined
      ? null
      : {
          mode: stage.mode,
          role: stage.role ?? null,
          roleDefinition: stage.roleDefinition ?? null,
          allowedTools: sortedUnique(stage.allowedTools ?? []),
          disallowedTools: sortedUnique(stage.disallowedTools ?? []),
        },
    permission: {
      parentMode: input.parentMode,
      requestedTier: typeof input.args.tier === "string" ? input.args.tier : null,
      maxTurns: input.maxTurns,
      model: typeof input.args.model === "string" ? input.args.model : null,
      cascadeFrom: input.cascadeFrom ?? null,
    },
    // conversationId 是派工方会话的稳定身份，优先于 worker 自身的 threadId/fence
    // （新建 worker 时两者必然不同，用它们做键组件会让同会话重复派工永远查不到同键）。
    conversation: {
      id: input.conversationId ?? null,
      threadId: input.conversationId !== undefined ? null : (input.threadId ?? null),
      fence: input.conversationId !== undefined ? null : (input.fence ?? null),
    },
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
