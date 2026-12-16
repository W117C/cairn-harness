// scripts-gates 域的变异配置条目（2026-10-17 从 scripts/mutate-verify.mjs 按域拆出，见 PROGRESS 第 501 页）。
// 每条 = 一处语义突变 + 期望被它杀死的具体用例标题。追加条目时放进对应域的文件；
// **组间顺序不影响任何判据**（每条独立），同一文件内保持原顺序以便 diff。
// 2026-12-16：撤掉 123 条锚点——它们的判卷文件不在公开树里（c292d456 发布清理删掉了对应的内部测试），不再指向不存在的用例：tests/mutate-verify-gates.test.ts×74、tests/mutate-needles-check.test.ts×14、tests/head-cert-deps.test.ts×10、tests/mutate-shards.test.ts×12、tests/evidence-typecheck.test.ts×13。
export const MUTATIONS = [
  {
    // 第 487 页事故的直接产物：那道门当初不存在，所以我把别人 42 行在飞改动连进了 commit。
    // 判据是**增量比**（未声明文件新增 ≥ 我声明那批新增之和 × 2），不是绝对行数——
    // 第一版用绝对行数量不出真事故（271→359 只有 1.3 倍，而其中 42 行是别人的）。
    id: "carried-hunks-ratio-blind",
    src: "scripts/lib/commit-surface.ts",
    test: "tests/commit-surface-check.test.ts",
    desc: "夹带判据的倍数闸失效（>= 换成 >，或阈值乘 100）⇒ 别人没提交的 hunk 又被连进 commit，"
      + "而那一族的后果是「HEAD 上入库的测试 import 不存在的函数」，本地 gates 还全绿",
    apply: (s) => s.replace("export const CARRIED_DELTA_RATIO = 2;", "export const CARRIED_DELTA_RATIO = 200;"),
    expectFail: "未声明文件的新增恰好是我那批的 2 倍 ⇒ 响（判据是 ≥，边界含等号）",
  },
  {
    id: "typecheck-triage-scratches-into-tracked",
    src: "scripts/lib/typecheck-triage.ts",
    test: "tests/typecheck-triage.test.ts",
    desc: "归因把所有报错都算成 HEAD 内 ⇒ 别人未跟踪的草稿又会被当本仓回归，白开一次 worktree 对照（已发生两次）",
    apply: (s) => s.replace("    if (untracked.has(f)) { scratch.push(f); continue; }", "    if (untracked.has(f)) { head.push(f); continue; }"),
    expectFail: "全在未跟踪草稿：head 空、scratch 列出该文件，并明说 HEAD 类型干净",
  },
  {
    id: "typecheck-parse-trims-at-whitespace",
    src: "scripts/lib/typecheck-triage.ts",
    test: "tests/typecheck-triage.test.ts",
    desc: "解析报错行改回按非空白切路径 ⇒ 目录名带空格（本仓历史目录名 deepseek harness 就带空格）时截出半个路径，整列归因作废",
    apply: (s) => s.replace("const TSC_ERROR_LINE = /^(.+?)\\(\\d+,\\d+\\): error TS\\d+/u;", "const TSC_ERROR_LINE = /^(\\S+?)\\(\\d+,\\d+\\): error TS\\d+/u;"),
    expectFail: "路径含空格也能解析（本仓目录名就有空格；按空白切会截出半个路径）",
  },
  {
    id: "typecheck-clean-verdict-unearned",
    src: "scripts/lib/typecheck-triage.ts",
    test: "tests/typecheck-triage.test.ts",
    desc: "「HEAD 态类型干净」只看 `head` 一档空 ⇒ 报错全落在**在飞 tracked**（或工作树状态取不到）时照样给这句假绿结论。"
      + "第 330 页补第三档时这条判据的形状跟着变：那句现在要三档都空才许说",
    apply: (s) => s.replace("if (t.head.length === 0 && t.dirtyTracked.length === 0 && t.undetermined.length === 0) {", "if (t.head.length === 0) {"),
    expectFail: "★已跟踪但工作树脏 ⇒ 归「在飞改动中的 tracked」，既不算 HEAD 缺陷也不算草稿（两次现读的都是这一格）",
  },
  {
    id: "typecheck-undetermined-read-as-head-defect",
    src: "scripts/lib/typecheck-triage.ts",
    test: "tests/typecheck-triage.test.ts",
    desc: "工作树状态取不到时把报错并进 `head` ⇒ 谎报「HEAD 内有缺陷」；这一格与「没量到」是两回事（规则 261：读不到与没有不许同形）",
    apply: (s) => s.replace("    if (dirty === null) { undetermined.push(f); continue; }", "    if (dirty === null) { head.push(f); continue; }"),
    expectFail: "零报错不打任何归因行；工作树状态取不到时归「没有归位」，两头结论都不许给",
  },
  {
    id: "scan-scope-empty-list-silent",
    src: "scripts/lib/scan-scope.ts",
    test: "tests/assertion-health-scan.test.ts",
    desc: "「没拿到清单」与「没有要扫的东西」同形 ⇒ 体检在 git 异常/空清单时静默扫 0 个文件并报零命中（假绿）",
    apply: (s) => s.replace("return files.length === 0 ? null : files;", "return files;"),
    expectFail: "已跟踪清单为空 ⇒ 返回 null（调用方退回磁盘遍历，不静默少判）",
  },
  {
    id: "verdict-takes-last-line-not-conclusion",
    src: "scripts/lib/gate-verdict.ts",
    test: "tests/gates-scan.test.ts",
    desc: "结论行退回「就取最后一行」⇒ vitest 的收尾是 Duration / Start at，计数在它前面，" +
      "汇总页于是显示一句没用的话——取错一行比不取更坏，因为它看起来像结论",
    apply: (s) => s.replace("    if (VERDICT_MARK.test(l)) return clip(l);", "    if (false) return clip(l);"),
    expectFail: "vitest 形态取计数那一行，而不是收尾的 Duration",
  },
  {
    id: "verdict-not-stripping-ansi",
    src: "scripts/lib/gate-verdict.ts",
    test: "tests/gates-scan.test.ts",
    desc: "剥色没吃共用件（各门自己判一次）⇒ 调用者 TERM 带色时结论行里嵌着 \\x1b，" +
      "汇总页打出一串脏码——同一族在 vitest-summary 里已修过一次，这里不能重抄一份漏掉",
    apply: (s) => s.replace("  const lines = stripAnsi(output).split(\"\\n\")", "  const lines = output.split(\"\\n\")"),
    expectFail: "带 ANSI 颜色的输出仍取到干净的结论行（剥色吃共用件）",
  },
  // ---- 自愈这条手段自己的判卷（2026-09-23）：`leftoverActionOf` / `budgetMsOf` 决定的是
  // 「要不要拿备份盖掉盘上的源文件」，判错一分支就是**不可逆地覆盖别人的改动** ⇒ 每支都要有反面对手。
  // ---- HEAD 归属两面判据（2026-09-23，追加九–十二）：判据自己也得有分辨力。
  //      接线那两格怎么钉：`.mjs` 不过 tsc（tsconfig 的 include 有 scripts/ 但没开 allowJs），
  //      少喂一支面、少算一支数都不会有编译期信号 ⇒ 把两件事搬进 lib 并让求和处**当场崩**
  //      （`anchorFaces` / `blockingTotalOf`，下面三根针钉它们的失效方式）。
  //      仍然没钉、也不假装已覆盖的一格：接线**不去调用**这两个函数（改回内联手搓）——那要 vm-slice 真跑
  //      `reportNeedles` 才量得到，本仓不用"源码形状断言"充数 ⇒ 留名在任务 #63。
  // ── 第 161 页 · 认证树的锁：占不到就不动树（任务 #29）
  // 这一组的判卷**真跑子进程**（`--tree=/dev/null/…` 那棵必然建不起来），所以前四条的"杀死"来自行为而不是文字：
  // 拒跑那一支被拆掉后，输出里会出现 `worktree add exit=`＝它已经动过树了。
  // ── 第 167 页 · 成本分母（任务 #37）：每条锚点实际付了几次判卷，必须是读数而不是「次数 × 单价」的模型
  // 六条各咬一处：算错分桶／把「没量」说成 0 秒／撤掉缺项守卫／没跑的条不单列／汇总不真吃账本／时间根本没记。
  // ── 第 169 页 · 选择子唯一性（`-t` 精确跑法的前置闸）：四条各咬一处——不报／三态合一／分母／接线
  // ── 第 236 页 · id 名单要分桶挂标签：并排印在整行末尾会把唯一的零命中条指成「多命中」的一员
  // ── 第 170 页 · 按标题选跑法（`-t`）：六条各咬一处——取料坏当 0／把 skipped 当跑过／不转义／共存支／闸门／空格子
  {
    id: "triage-ignores-structured-kinds-line",
    src: "scripts/lib/mutation-rerun-triage.ts",
    test: "tests/mutation-rerun-triage.test.ts",
    desc: "下游不读 `REDKINDS=` 那一行、只回头猜散文 ⇒ runner 在出口定好类别这件事白做，" +
      "改一句给人看的文案就让归因静默降级（规则 205/213：同一谓词不许两份副本，宽度还各不一样）",
    apply: (s) => s.replace(
      '  const kinds = redKindsOf(stdout);\n  if (kinds !== null) {',
      '  const kinds = null;\n  if (kinds !== null) {',
    ),
    expectFail: "REDKINDS 在场就直接认类别，不再回头猜散文",
  },
  // ── 第 211 页：主检出树闸的两名变异证人（待办 #8 结案：判卷早就齐，缺的是锚点）
  // 两条分钉两半：`mutateTreeGuard` 的判据（git-dir vs common-dir 同指＝主检出），与「判据的结论真的接在退出码上」。
  // 后一条是本仓最贵那一族（门装了不锁）：判卷那五处断言认的是 stderr 里的句子，
  // 把 `if (TREE.kind === "refused")` 摘掉，句子就再也不出现——只有真跑那支能看见，所以必须有一条机器证人。
  {
    id: "triage-baseline-prose-not-line-anchored",
    src: "scripts/lib/mutation-rerun-triage.ts",
    test: "tests/mutation-rerun-triage.test.ts",
    desc: "「基线红」那一档的 `m` 旗标摘掉 ⇒ 只有当那句诊断正好落在**整段输出第一行**才认。" +
      "真机把基线诊断印在缩进的分类行上（`   基线就不是全绿（不应发生）:`），摘掉 `m` 就整档失灵，" +
      "于是被污染的判定会被读成「读不出」而不是「基线红」——后者才说得出「别信这一条存活/红的结论」（规则 251 的第二注入面）",
    apply: (s) => s.replace("基线就不是全绿/mu.test(stdout)", "基线就不是全绿/gu.test(stdout)"),
    expectFail: "真的基线红那一行照旧认（缩进在行首，不是任意位置）",
  },
  {
    id: "triage-killed-requires-checkmark-prefix",
    src: "scripts/lib/mutation-rerun-triage.ts",
    test: "tests/mutation-rerun-triage.test.ts",
    desc: "把「已杀死」那一档的可选前缀写成必需 ⇒ 真机那句无后缀的汇总行认不出来。" +
      "第 188 页实测的形状：runner 把每条锚点的 desc **原样**印进 `✅ <id> — <desc>`，" +
      "所以任何不认行首的判据都会把「描述里引用了这句话」读成「机器说了这句话」",
    apply: (s) => s.replace("(?:✅ )?全部变异被正确杀死", "✅ 全部变异被正确杀死"),
    expectFail: "绿跑里有一条 ✅ 描述正好引用了『基线就不是全绿』⇒ 仍判已杀死，不许读成基线红",
  },
  {
    id: "triage-noeffect-prose-not-line-anchored",
    src: "scripts/lib/mutation-rerun-triage.ts",
    test: "tests/mutation-rerun-triage.test.ts",
    desc: "「未生效」那一档摘掉 `m` ⇒ 缩进的分类行不再算，只在整段第一行才认。" +
      "这一档认错的方向是**多做事**：空操作被读成读不出，读者会去重跑一条本来就什么都不改的锚点。" +
      "**第一版判卷杀不掉这条**：样本写成单行字符串，那句本来就在整段开头 ⇒ 有 `m` 没 `m` 同行为（等价突变，第 186 页那一族的第三种表现）。" +
      "现在样本前面垫了一行 `变异验证：1 条`",
    apply: (s) => s.replace("(?:突变|变异)未生效/mu.test(stdout)", "(?:突变|变异)未生效/gu.test(stdout)"),
    expectFail: "未生效那一档也只认行首形状（带 ❌ 判红· 前缀的分类行算，塞在描述中间不算）",
  },
  {
    id: "triage-red-summary-drops-new-wording",
    src: "scripts/lib/mutation-rerun-triage.ts",
    test: "tests/mutation-rerun-triage.test.ts",
    desc: "判红汇总行只认旧措辞（丢掉『|判红』那一支）⇒ 新版 runner 那句「N 条判红（按类别分开数…）」被读成「读不出」。" +
      "更坏的组合在这里：这一档失灵之后，如果某条描述里恰好写着『已杀死』那句原文的逐字形式，" +
      "一次真判红的跑就能从「已杀死」那一支出出去＝**假绿**（现读：表里确有描述含那句原文）",
    apply: (s) => s.replace("条(?:变异存活或误伤|判红)", "条变异存活或误伤"),
    expectFail: "反方向更要紧：红跑的 ✅ 描述里引用了『全部变异被正确杀死』⇒ 不许读成已杀死",
  },

  /* ── 第 281 页：证据面门的归因分面（未跟踪＝不在 HEAD 的危险码只点名、不进棘轮）。
   *    七支各钉一种坏法：豁免根本不生效 / 豁免写过头 / 面取不到被当成"没有" / 口径没印进读数 /
   *    取料前缀不按 include 现读 / 分面时凭空少一条 / runner 那行接线掉。判卷全部喂合成夹具，
   *    所以这七支都买得起（真仓那一趟两侧同值时配不了锚点，见第 272 页第 7 项）。 ── */

  /* ── 第 284 页：把 D-9 的取料面收成共用构造器，并把 TS2353（键被静默丢掉）纳进危险码。
   *    四支各钉一种坏法：新纳的那支码被摘掉 / 排除面写宽（探针脚本给自己作证）/
   *    三态被抹平（"取不到"交成"空面"）/ 接线掉（门不走共用构造器 ⇒ 形状还会再漂一次）。 ── */

  /* ── 第 259 页（任务 #4）：证据面类型检查门。八支各钉一个**不同的**判卷，且每一支都对应写门时真犯过的错。
   *    这一族最坏的地方是「坏法都长得像绿」：解析取错字段 ⇒ 危险码恒 0；退出码认错 ⇒ 红读成没测；
   *    拒绝分支 fail-open ⇒ 没跑读成跑过。所以钉子全在判定与进程出口上，不在文案上。 ── */

  /* ── 第 260 页（任务 #6）：锚点指针的「接线」那一格。五支钉三种坏法：
   *    ⑴取符号时把 needle 自己那一行切掉（声明行→上一条函数）；⑵函数体里的局部 const 被当成边界；
   *    ⑶源文件读不到却算成 wired（「没尺」读成「尺说没问题」）；⑷分格并成一锅；⑸门那一步被喂空表。
   *    第⑤支的 src 就是本文件（自-hosted）⇒ 针脚里带**真换行**（写成转义的 `\n`），否则 replace 先撞进这张表自己那份引文，
   *    代码一个字没动、报成「变异存活」——本仓为这条立过两次（规则 325 那一案的姊妹形）。 */
  /* ---- 尺自己的哨兵必须能拦住退出码（10-02 第三簇：正哨兵连着 MISS 而脚本一直退 0）---- */
  {
    id: "map-ruler-selfcheck-always-ok",
    src: "scripts/lib/probe-self-check.ts",
    test: "tests/locate-recall-ruler.test.ts",
    desc: "哨兵那一半不拦 ⇒ 整张表的命中率照样退 0 出数，而「图里真没有它」这句话只躺在日志里；" +
      "本仓第 N 次同一形状：判据在场、出口不在",
    apply: (s) => s.replace("  if (!posHit) return { ok: false,", "  if (false) return { ok: false,"),
    expectFail: "正哨兵从没命中过 ⇒ 不 ok，且明说这一列不可引用",
  },
  /* ---- 2026-10-06 第 404 页：#109 基准失败轨迹 ⇒ 学习环输入（留档器三顶帽 ＋ 跑器接线 ＋ 名字同源）---- */
  {
    id: "keep-archives-non-failure-runs",
    src: "scripts/lib/failed-trace-keep.ts",
    test: "tests/failed-trace-keep.test.ts",
    desc: "「这一行算不算失败」那道闸被摘 ⇒ 绿的那趟也留档：目录从「只有失败」变成「全都要」，"
      + "既撞 repo-hygiene 的 outputs 占比帽，又把学习环的输入混进噪声（留档小的原因是**裁决**，不是帽）",
    apply: (s) => s.replace(`    return none("not-a-failure", "这一行的裁决是「" + i.verdict + "」⇒ 不是失败，不留档");\n`, ""),
    expectFail: "verdict=「PASS」⇒ skipped=not-a-failure，且连 failures/ 目录都不该被造出来",
  },
  {
    id: "keep-count-cap-silent-drop",
    src: "scripts/lib/failed-trace-keep.ts",
    test: "tests/failed-trace-keep.test.ts",
    desc: "条数帽那一格被摘 ⇒ 超帽那几条**静默不写**（本仓点名的形状：少写了没人说），"
      + "而那行读数也就再也说不出「丢弃合计」",
    apply: (s) => s.replace(`    return none("count-cap", `, `    return none("unused-count-cap", `),
    expectFail: "4 条 FAIL / 帽 2 ⇒ 盘上恰好 2 份，读数里「超条数帽 2」与「丢弃合计 2」都在",
  },
  {
    id: "keep-total-bytes-cap-silent-drop",
    src: "scripts/lib/failed-trace-keep.ts",
    test: "tests/failed-trace-keep.test.ts",
    desc: "目录总字节帽被摘 ⇒ 一条跑飞的转录能把留档目录写到无界（留档走的是有人量的那棵树，"
      + "不拦就是把 70% 占比帽交出去）",
    apply: (s) => s.replace(`    return none("total-bytes-cap", `, `    return none("unused-total-bytes-cap", `),
    expectFail: "目录总字节帽：第二条放不进去 ⇒ 点名「超目录总帽 1」而不是少写一条没人说",
  },
  // ---- 第 435 页：提交面的删除形状那道闸（#16，空树提交的机械化）----
  // 这一族守的是同一句话：**「没量到」与「没删」不许同形**，以及**闸不许靠人看见**。
  // 判据只有一份（`scripts/lib/commit-surface.ts`），两个消费者各有一根接线锚点钉着。
  {
    id: "commit-shape-empty-tree-not-blocking",
    src: "scripts/lib/commit-surface.ts",
    test: "tests/commit-surface-check.test.ts",
    desc: "空树那一格从阻断降成只出声 ⇒ 第 431 页那种「3647 支全删、树里 0 支」又能绿着过去，"
      + "而它正是这道闸存在的全部理由（当时靠我看见 stdout 才停）",
    apply: (s) => s.replace(`      kind: "emptyTree",\n      blocking: true,`, `      kind: "emptyTree",\n      blocking: false,`),
    expectFail: "树里 0 支文件 ⇒ 单独一格 emptyTree 并阻断（第 431 页那笔的形状，不与 massDelete 混）",
  },
  {
    id: "commit-shape-null-face-folds-to-zero",
    src: "scripts/lib/commit-surface.ts",
    test: "tests/commit-surface-check.test.ts",
    desc: "把「树文件数取不到」折成 0 ⇒ 没尺被读成「树是空的／没删东西」，"
      + "这道闸最坏的一种失效方向（它会把事故读成干净）",
    apply: (s) => s.replace(`    treeFiles: treeList === null ? null : treeList.length,`, `    treeFiles: treeList?.length ?? 0,`),
    expectFail: "四段全取不到 ⇒ 两个计数都是 `null` 而不是 0（「没量到」与「没删」不许同形）",
  },
  {
    id: "commit-shape-waiver-marker-ignored",
    src: "scripts/lib/commit-surface.ts",
    test: "tests/commit-surface-check.test.ts",
    desc: "备案标记永远认不出（indexOf 写死 -1）⇒ 写了理由的那一笔照样被拦，"
      + "门看起来更严其实把「为什么删」这条审计面关掉了——没人会去写一句换不来放行的事",
    apply: (s) => s.replace(`  const at = message.indexOf(DELETE_WAIVER_MARK);`, `  const at = -1;`),
    expectFail: "有标记有话 ⇒ 认；只有标记／话太短／没标记 ⇒ 都不认",
  },
  {
    id: "commit-shape-cap-raised-without-census",
    src: "scripts/lib/commit-surface.ts",
    test: "tests/commit-surface-check.test.ts",
    desc: "帽从 4 抬到 5（现读近 120 笔的最大值就是 4）⇒ 本仓口径「帽只准调低」被反着走，"
      + "而阈值一旦离开现读出处就成了愿望",
    apply: (s) => s.replace(`export const DELETED_FILE_CAP = 4;`, `export const DELETED_FILE_CAP = 5;`),
    expectFail: "帽的取值有现读出处（4＝近 120 笔里「从树里消失的文件数」的最大值；抬帽要拿新的现读来，不许顺手）",
  },
];
