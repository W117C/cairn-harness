import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PluginRuntime,
  expandSkillInvocation,
  type PluginRuntimeOptions,
} from "../src/agent/plugins";
import { handleListSkills, handleSkillBody, pluginRuntimeOpts } from "../src/main/state-handlers";
import {
  defaultGraduatedSkillsRoot,
  loadEnabledGraduatedSkills,
  SkillGraduationStore,
} from "../src/main/evolve/skill-graduation";

const tempDirs: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const runtimes: PluginRuntime[] = [];
async function loadRuntime(
  root: string,
  workspace: string,
  skillsRoot: string,
  extra: Partial<PluginRuntimeOptions> = {},
): Promise<PluginRuntime> {
  const rt = await PluginRuntime.load({
    userPluginsDir: join(root, "user-plugins"),
    projectPluginsDir: join(root, "project-plugins"),
    projectSkillsDir: join(root, "project-skills"),
    looseRoots: [],
    foreignSources: [],
    workspace,
    pluginDataRoot: join(root, "plugin-data"),
    trustFile: join(root, "trust.json"),
    home: root,
    loadGraduatedSkills: () => loadEnabledGraduatedSkills(skillsRoot),
    ...extra,
  });
  runtimes.push(rt);
  return rt;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  while (runtimes.length > 0) await runtimes.pop()!.shutdown().catch(() => {});
  while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
});

describe("毕业技能接入运行时发现", () => {
  it("默认停用不可见；启用后成为受信散装技能并进入路由 / 触发 / 展开 / 快照", async () => {
    const root = await makeTempDir("cairn-grad-runtime-");
    const ws = join(root, "ws");
    await mkdir(ws, { recursive: true });
    const skillsRoot = join(root, "appdata", "skills");
    const store = new SkillGraduationStore(skillsRoot);
    await store.graduateSkill({
      id: "wf-alpha",
      name: "Alpha: Workflow",
      description: "graduated alpha",
      body: "STEP-ONE only",
    });

    const disabled = await loadRuntime(root, ws, skillsRoot);
    expect(disabled.skills()).toEqual([]);
    expect(disabled.snapshot().looseSkills).toEqual([]);
    expect(disabled.triggerSkill("/wf-alpha").ok).toBe(false);

    await store.setEnabled("wf-alpha", true);
    const rt = await loadRuntime(root, ws, skillsRoot);
    const skills = rt.skills();
    expect(skills).toHaveLength(1);
    expect(skills[0]).toMatchObject({
      plugin: null,
      name: "wf-alpha",
      description: "graduated alpha",
      path: store.skillMdPathFor("wf-alpha", "1.0.0"),
    });
    expect(rt.routingList().text).toContain("/wf-alpha — graduated alpha");
    const triggered = rt.triggerSkill("/wf-alpha");
    expect(triggered.ok).toBe(true);
    expect(triggered.output).toContain("STEP-ONE only");
    expect(triggered.output).not.toContain("description: graduated alpha");
    const expanded = expandSkillInvocation(skills, "/wf-alpha", (s) => rt.substitutionFor(s), ws);
    expect(expanded.hit).toEqual({ invoke: "/wf-alpha", args: "" });
    expect(expanded.text).toContain("STEP-ONE only");
    const snap = rt.snapshot();
    expect(snap.looseSkills).toEqual([
      { name: "wf-alpha", invoke: "/wf-alpha", description: "graduated alpha", trust: "trusted" },
    ]);
  });

  it("只加载 activeVersion；升级、启用新版本、一步回滚与再次回滚都反映到全新装载", async () => {
    const root = await makeTempDir("cairn-grad-version-");
    const ws = join(root, "ws");
    await mkdir(ws, { recursive: true });
    const skillsRoot = join(root, "appdata", "skills");
    const store = new SkillGraduationStore(skillsRoot);
    await store.graduateSkill({ id: "wf-ver", body: "BODY-V1" });
    await store.setEnabled("wf-ver", true);
    await store.graduateSkill({ id: "wf-ver", version: "1.1.0", body: "BODY-V2-EXTRA" });

    // v1.1.0 已在盘上但不是 activeVersion ⇒ 只能看到 v1.0.0。
    const v1 = await loadRuntime(root, ws, skillsRoot);
    expect(v1.triggerSkill("/wf-ver").output).toContain("BODY-V1");
    expect(v1.triggerSkill("/wf-ver").output).not.toContain("BODY-V2-EXTRA");

    await store.setEnabled("wf-ver", true, "1.1.0");
    const v2 = await loadRuntime(root, ws, skillsRoot);
    expect(v2.triggerSkill("/wf-ver").output).toContain("BODY-V2-EXTRA");

    await store.rollback("wf-ver");
    const rolledBack = await loadRuntime(root, ws, skillsRoot);
    expect(rolledBack.triggerSkill("/wf-ver").output).toContain("BODY-V1");
    expect(rolledBack.triggerSkill("/wf-ver").output).not.toContain("BODY-V2-EXTRA");

    await store.rollback("wf-ver");
    const disabled = await loadRuntime(root, ws, skillsRoot);
    expect(disabled.skills()).toEqual([]);
    expect(disabled.triggerSkill("/wf-ver").ok).toBe(false);
  });

  it("部分启用只暴露启用项；缺失文件与索引越界路径被排除且给出警告", async () => {
    const root = await makeTempDir("cairn-grad-partial-");
    const ws = join(root, "ws");
    await mkdir(ws, { recursive: true });
    const skillsRoot = join(root, "appdata", "skills");
    const store = new SkillGraduationStore(skillsRoot);
    await store.graduateSkill({ id: "wf-one", body: "ONLY-ONE" });
    await store.graduateSkill({ id: "wf-two", body: "ONLY-TWO" });
    await store.graduateSkill({ id: "wf-escape", body: "SHOULD-NOT-READ" });
    await store.graduateSkill({ id: "wf-missing", body: "MISSING-BODY" });
    await store.setEnabled("wf-one", true);
    await store.setEnabled("wf-escape", true);
    await store.setEnabled("wf-missing", true);

    const outside = join(root, "outside-skill.md");
    await writeFile(outside, "---\nname: outside\ndescription: escaped\n---\nOUTSIDE-SECRET\n", "utf8");
    const index = JSON.parse(await readFile(store.indexPath, "utf8")) as {
      skills: Record<string, { versions: Record<string, { skillMdPath: string }> }>;
    };
    index.skills["wf-escape"]!.versions["1.0.0"]!.skillMdPath = outside;
    await writeFile(store.indexPath, JSON.stringify(index), "utf8");
    await rm(store.skillMdPathFor("wf-missing", "1.0.0"));

    const rt = await loadRuntime(root, ws, skillsRoot);
    expect(rt.skills().map((s) => s.name)).toEqual(["wf-one"]);
    expect(rt.triggerSkill("/wf-one").output).toContain("ONLY-ONE");
    expect(rt.triggerSkill("/wf-escape").ok).toBe(false);
    expect(rt.triggerSkill("/wf-missing").ok).toBe(false);
    const graduatedWarnings = rt.snapshot().warnings.filter((w) => w.plugin === "graduated-skills");
    expect(graduatedWarnings.length).toBeGreaterThanOrEqual(2);
    expect(graduatedWarnings.some((w) => w.message.includes("wf-escape"))).toBe(true);
    expect(graduatedWarnings.some((w) => w.message.includes("wf-missing"))).toBe(true);
  });

  it("索引损坏 fail-closed 成警告，不拖垮其它 loose 技能发现", async () => {
    const root = await makeTempDir("cairn-grad-corrupt-");
    const ws = join(root, "ws");
    await mkdir(ws, { recursive: true });
    const skillsRoot = join(root, "appdata", "skills");
    const store = new SkillGraduationStore(skillsRoot);
    await store.graduateSkill({ id: "wf-broken", body: "BROKEN" });
    await store.setEnabled("wf-broken", true);
    await writeFile(store.indexPath, "{not-json", "utf8");
    const looseRoot = join(root, "loose");
    await mkdir(join(looseRoot, "plain"), { recursive: true });
    await writeFile(
      join(looseRoot, "plain", "SKILL.md"),
      "---\nname: plain\ndescription: plain loose\n---\nPLAIN-BODY\n",
      "utf8",
    );

    const rt = await loadRuntime(root, ws, skillsRoot, { looseRoots: [looseRoot] });
    expect(rt.skills().map((s) => s.name)).toEqual(["plain"]);
    expect(rt.triggerSkill("/plain").output).toContain("PLAIN-BODY");
    expect(rt.triggerSkill("/wf-broken").ok).toBe(false);
    expect(rt.snapshot().warnings.some((w) => w.plugin === "graduated-skills")).toBe(true);
  });

  it("生产接线：pluginRuntimeOpts 与默认毕业根共用 DSH_APPDATA，斜杠清单与正文均可见", async () => {
    const root = await makeTempDir("cairn-grad-wiring-");
    const appData = join(root, "appdata");
    const ws = join(root, "ws");
    await mkdir(ws, { recursive: true });
    vi.stubEnv("DSH_APPDATA", appData);
    vi.stubEnv("M2E_BUILTIN_PLUGINS", "off");
    vi.stubEnv("M2E_FOREIGN_SOURCES", "off");
    vi.stubEnv("M2E_PLUGIN_DATA", join(root, "plugin-data"));
    vi.stubEnv("M2E_TRUST_FILE", join(root, "trust.json"));
    vi.stubEnv("M2E_USER_PLUGINS", join(root, "user-plugins"));
    vi.stubEnv("M2E_LOOSE_SKILLS", "");

    const skillsRoot = defaultGraduatedSkillsRoot();
    expect(skillsRoot).toBe(join(root, "appdata", "skills"));
    const store = new SkillGraduationStore(skillsRoot);
    await store.graduateSkill({
      id: "wf-prod",
      name: "Prod Workflow",
      description: "生产毕业技能",
      body: "PROD-BODY",
    });
    await store.setEnabled("wf-prod", true);

    const rt = await PluginRuntime.load(pluginRuntimeOpts(ws));
    runtimes.push(rt);
    expect(rt.skills().map((s) => s.name)).toEqual(["wf-prod"]);
    expect(rt.triggerSkill("/wf-prod").output).toContain("PROD-BODY");

    const list = await handleListSkills(ws);
    expect(list.skills).toContainEqual({ invoke: "/wf-prod", description: "生产毕业技能", trust: "trusted" });
    const body = await handleSkillBody("wf-prod", ws);
    expect(body.ok).toBe(true);
    expect(body.body).toContain("PROD-BODY");
    expect(body.body).not.toContain("description: 生产毕业技能");
    expect(body.path).toBe(store.skillMdPathFor("wf-prod", "1.0.0"));
  });
});
