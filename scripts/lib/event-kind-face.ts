/** AGENTS.md「Event log」那一段的机器面：**新事件类型只允许是日志结构控制记录**。
 *
 *  为什么需要它（原来只是一句散文）：
 *  AGENTS.md 写「A new event kind is only allowed for a log-structural control record…
 *  Anything that describes what the agent did goes through an existing event's optional field」，
 *  并给了 `docs/adr/0005-log-structural-records.md` 当依据。但全仓**没有任何一格**在判这件事：
 *  `KNOWN_TYPES` 是 `Record<AgentEvent["type"], true>`，它只保证「联合类型与注册表同集」——
 *  新增一个 `type: "agent_thought"` 照样编译通过、`events.test.ts` 照样绿，因为那条测的是
 *  「未知类型被拒」，不是「已知类型凭什么进得来」。
 *
 *  这条规则正好是「可强制执行却只写在文档里」的典型：**白名单是有限集**，
 *  而「新加的那个必须属于这一小撮」是纯函数可判的。
 *
 *  判据不靠正则扫源码猜语义，而是读 `src/events/types.ts` 里那份**运行时真值**
 *  `CONTROL_RECORD_KINDS`（见该文件的定义）：它必须存在、必须是 `KNOWN_TYPES` 的子集，
 *  且 `KNOWN_TYPES` 里**多出来的每一个**都必须被显式登记为「描述 agent 做了什么」的既有类型。
 *  ⇒ 新增一种事件时，人只有两条路：进控制记录白名单（并说明为什么它是关于日志本身的），
 *  或者在 `DESCRIBES_AGENT_ACTION` 里登记（并说明为什么它不能用既有字段承载）。
 *  两条都要写理由，两条都会在 diff 里显形。
 *
 *  纯函数、取料注入：判卷能拿合成输入把两态各钉一次（真机上这类尺最容易只测「对的那一态」）。
 */

export interface EventKindFaceInput {
  /** `src/events/types.ts` 全文。 */
  typesSource: string;
}

export interface EventKindFaceFinding {
  kind:
    | "missing-control-whitelist"
    | "control-not-in-known"
    | "unregistered-kind"
    | "empty-whitelist"
    | "duplicate-registration";
  detail: string;
}

/** 从 `export const X = [ ... ]` / `= { ... }` 里取字符串字面量成员（保持出现顺序、去重前）。 */
function stringMembers(source: string, name: string): string[] | null {
  // 允许 `readonly string[]`、`Record<..., true>` 两种声明形态；数组用 `[`，对象用 `{`。
  const head = new RegExp(`export\\s+const\\s+${name}\\s*(?::[^=]+)?=\\s*([\\[{])`, "u").exec(source);
  if (head === null) return null;
  const open = head[1]!;
  const close = open === "[" ? "]" : "}";
  const start = head.index + head[0].length;
  let depth = 1;
  let i = start;
  for (; i < source.length; i += 1) {
    if (source[i] === open) depth += 1;
    else if (source[i] === close) {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  if (depth !== 0) return null;
  const body = source.slice(start, i);
  // 只取**键**：对象字面量里 `foo: true,` 的 `foo`；数组里 `"foo",` 的 `foo`。
  const out: string[] = [];
  for (const m of body.matchAll(/(?:"([^"]+)"|'([^']+)'|([A-Za-z_$][\w$]*))\s*(?::|,|$)/gu)) {
    const name_ = m[1] ?? m[2] ?? m[3];
    if (name_ !== undefined && name_ !== "true" && name_ !== "false") out.push(name_);
  }
  return out;
}

/** 白名单里每个 kind 的**理由**：`{ kind: "…" }` 或 `"kind"` 之后必须跟注释。这里只判条数，
 *  理由的**内容**不可机器判（那属于「无法简化的判断」），但「有没有写」可以。 */
function documentedKinds(source: string, name: string): Set<string> {
  const out = new Set<string>();
  const head = new RegExp(`export\\s+const\\s+${name}\\s*(?::[^=]+)?=`, "u").exec(source);
  if (head === null) return out;
  // 理由注释习惯写在**声明上方**（JSDoc），也可能写在声明体内部或紧随其后的表里。
  // 所以取料窗口必须双向：前 2000 / 后 4000。只往后看会把「注释在声明上方」这种最常见的写法
  // 读成「没写理由」——本判据落地时第一个 bug 就是这个，它当场把四条真理由报成了缺失。
  const window = source.slice(Math.max(0, head.index - 2000), head.index + 4000);
  for (const m of window.matchAll(/\/\*\*?([\s\S]*?)\*\//gu)) {
    const body = m[1]!;
    for (const k of body.matchAll(/`([a-z_]+)`/gu)) out.add(k[1]!);
  }
  return out;
}

/**
 * 判据：
 *  ① 存在 `CONTROL_RECORD_KINDS`（AGENTS.md 点名的那个有限集）；
 *  ② 它非空（空集会让 ③ 恒真——这是本仓反复踩的「空表让断言空转」）；
 *  ③ 它是 `KNOWN_TYPES` 的子集（写了个不存在的事件类型 = 白名单在描述一个幻觉）；
 *  ④ `KNOWN_TYPES` 里除控制记录外的每一个，都登记在 `DESCRIBES_AGENT_ACTION` 里；
 *  ⑤ 两份名单不相交、也没有重复登记。
 */
export function checkEventKindFace(input: EventKindFaceInput): EventKindFaceFinding[] {
  const out: EventKindFaceFinding[] = [];
  const known = stringMembers(input.typesSource, "KNOWN_TYPES");
  if (known === null) {
    out.push({
      kind: "missing-control-whitelist",
      detail: "读不到 `KNOWN_TYPES`（事件注册表的事实源）——这一格无从判，不等于通过",
    });
    return out;
  }
  const control = stringMembers(input.typesSource, "CONTROL_RECORD_KINDS");
  if (control === null) {
    out.push({
      kind: "missing-control-whitelist",
      detail:
        "`src/events/types.ts` 里没有 `CONTROL_RECORD_KINDS`。AGENTS.md 的「新事件类型只允许是日志结构控制记录」" +
        "目前没有机器面：新增任何 `type:` 都只受联合类型约束，不受这条规则约束。" +
        "补上那份有限集（并逐条写理由），这条规则才第一次可执行。",
    });
    return out;
  }
  if (control.length === 0) {
    out.push({ kind: "empty-whitelist", detail: "`CONTROL_RECORD_KINDS` 是空集——白名单为空时「只有控制记录能新增」恒真，判据空转" });
  }
  const knownSet = new Set(known);
  const controlSet = new Set(control);

  for (const k of controlSet) {
    if (!knownSet.has(k)) {
      out.push({
        kind: "control-not-in-known",
        detail: `\`CONTROL_RECORD_KINDS\` 点了 \`${k}\`，但 \`KNOWN_TYPES\` 里没有这种事件——白名单在描述一个不存在的事件类型`,
      });
    }
  }

  const action = stringMembers(input.typesSource, "DESCRIBES_AGENT_ACTION");
  const actionSet = new Set(action ?? []);
  if (action === null) {
    // 没有登记表时，除控制记录外的每一种事件都必须**当场**被解释——否则这一格是静默盲区。
    const unexplained = known.filter((k) => !controlSet.has(k));
    for (const k of unexplained) {
      out.push({
        kind: "unregistered-kind",
        detail:
          `事件 \`${k}\` 既不在 \`CONTROL_RECORD_KINDS\` 里，也没有 \`DESCRIBES_AGENT_ACTION\` 登记表可查。` +
          "AGENTS.md：描述 agent 做了什么的东西走既有事件的可选字段；真要新开一种，就得说明为什么既有字段承载不了。",
      });
    }
    return out;
  }

  for (const k of known) {
    if (controlSet.has(k)) continue;
    if (!actionSet.has(k)) {
      out.push({
        kind: "unregistered-kind",
        detail:
          `事件 \`${k}\` 不在 \`CONTROL_RECORD_KINDS\`，也不在 \`DESCRIBES_AGENT_ACTION\`。` +
          "新增事件类型必须二选一并写理由：它是「关于日志本身」的控制记录，还是「agent 做了什么」" +
          "（后者按 AGENTS.md 应改走既有事件的可选字段）。",
      });
    }
  }

  for (const k of actionSet) {
    if (controlSet.has(k)) {
      out.push({
        kind: "duplicate-registration",
        detail: `\`${k}\` 同时出现在两份名单里：控制记录描述的是日志本身，不该又登记成「agent 做了什么」`,
      });
    }
    if (!knownSet.has(k)) {
      out.push({
        kind: "duplicate-registration",
        detail: `\`DESCRIBES_AGENT_ACTION\` 点了 \`${k}\`，但 \`KNOWN_TYPES\` 里没有这种事件——登记表在描述一个不存在的事件类型`,
      });
    }
  }

  // 理由面：白名单里每个 kind 都要在附近的注释里被点到（「有没有写理由」可机器判）。
  const documented = documentedKinds(input.typesSource, "CONTROL_RECORD_KINDS");
  for (const k of controlSet) {
    if (!documented.has(k)) {
      out.push({
        kind: "unregistered-kind",
        detail: `\`CONTROL_RECORD_KINDS\` 里的 \`${k}\` 没有理由：在同一处注释里用反引号点一次名，说明它为什么是关于日志本身的记录`,
      });
    }
  }
  return out;
}
