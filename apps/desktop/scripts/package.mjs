// Keep the source layout intact: the core's import.meta/fixture paths must survive packaging.
// pnpm deploy supplies a locked, isolated production dependency tree; no second npm resolution.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, createReadStream, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = dirname(dirname(fileURLToPath(import.meta.url)));
const repoRoot = resolve(desktopDir, "..", "..");

export function makeRuntimePackage(source) {
  return {
    // This name also identifies Cairn's safeStorage keychain entry.
    name: "cairn",
    version: source.version,
    type: source.type,
    private: true,
    main: "apps/desktop/src/main/entry.cjs",
    dependencies: { ...source.dependencies },
  };
}

export function readSourceProvenance(root) {
  const git = (args) => {
    const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
    if (result.error || result.signal || result.status !== 0) throw new Error("无法读取构建来源：需要可读的 Git 工作树");
    return result.stdout.trim();
  };
  return {
    sourceCommit: git(["rev-parse", "--verify", "HEAD"]),
    sourceDirty: git(["status", "--porcelain", "--untracked-files=normal"]) !== "",
  };
}

export function preparePackageStaging(root, out) {
  const sourceProvenance = readSourceProvenance(root);
  mkdirSync(dirname(out), { recursive: true });
  return { sourceProvenance, staging: mkdtempSync(join(dirname(out), ".cairn-package-")) };
}

export function codeSigningTargets(appDir) {
  const targets = [];
  const visit = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue; // Framework aliases must not be traversed twice.
      const path = join(directory, entry.name);
      visit(path);
      if (/\.(app|framework|xpc)$/.test(entry.name)) targets.push(path);
    }
  };
  const frameworks = join(appDir, "Contents/Frameworks");
  if (existsSync(frameworks)) visit(frameworks);
  return [...targets, appDir];
}

// Ad-hoc signing changes the CDHash on every build; macOS then blocks the first keychain
// lookup on the ACL prompt. The smoke isolates that with Chromium's in-memory keychain, so
// the packaged process still exercises safeStorage without depending on a human to approve.
export const PACKAGED_SMOKE_ARGS = ["--use-mock-keychain"];

export function packagedSmokePassed(result) {
  return result.status === 0 && !result.error && !result.signal
    && /^\[cairn-smoke\] PASS in \d+ ms\r?$/m.test(result.stdout ?? "");
}

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** 发行清单：把「这份归档是什么、由谁构建、依赖锁是哪一份」写成可核对的单一文件。 */
export function buildReleaseManifest(input) {
  return {
    schemaVersion: 1,
    version: input.version,
    buildHost: { platform: input.platform, arch: input.arch },
    electron: input.electronVersion,
    signing: input.signing ?? "ad-hoc",
    notarized: input.notarized ?? false,
    archive: { name: input.archiveName, sha256: input.archiveSha256, bytes: input.archiveBytes },
    runtimeLockSha256: input.dependencyLockSha256,
    sourceCommit: input.sourceCommit,
    sourceDirty: input.sourceDirty,
  };
}

/** 签名/公证凭据只从环境读取；全空 ⇒ 保持默认的 ad-hoc + 未公证预览包。 */
export function signingPlan(env = process.env) {
  const identity = (env.CAIRN_SIGN_IDENTITY ?? "").trim();
  const notaryProfile = (env.CAIRN_NOTARY_KEYCHAIN_PROFILE ?? "").trim();
  const appleId = (env.CAIRN_APPLE_ID ?? "").trim();
  const hasNotary = notaryProfile !== "" || appleId !== "";
  if (hasNotary && identity === "") {
    throw new Error("配置了公证凭据但没有 CAIRN_SIGN_IDENTITY：ad-hoc 签名不能提交 Apple 公证");
  }
  return {
    identity: identity === "" ? null : identity,
    signing: identity === "" ? "ad-hoc" : "developer-id",
    notarize: identity !== "" && hasNotary,
    notaryProfile: notaryProfile === "" ? null : notaryProfile,
    appleId: appleId === "" ? null : appleId,
    applePassword: (env.CAIRN_APPLE_PASSWORD ?? "").trim(),
    appleTeamId: (env.CAIRN_APPLE_TEAM_ID ?? "").trim(),
  };
}

/** notarytool 调用参数（纯函数：测试可核对两条凭据路径，不启动 xcrun）。 */
export function notarizationArgs(plan, target) {
  if (plan.notaryProfile) {
    return ["notarytool", "submit", target, "--keychain-profile", plan.notaryProfile, "--wait"];
  }
  if (!plan.appleId) throw new Error("未配置 Apple 公证凭据");
  if (!plan.applePassword || !plan.appleTeamId) {
    throw new Error("CAIRN_APPLE_ID 公证需要同时设置 CAIRN_APPLE_PASSWORD 与 CAIRN_APPLE_TEAM_ID");
  }
  return [
    "notarytool", "submit", target,
    "--apple-id", plan.appleId,
    "--password", plan.applePassword,
    "--team-id", plan.appleTeamId,
    "--wait",
  ];
}

/** 统一入口：Developer ID 带 hardened runtime 与时间戳；未配置时保持原 ad-hoc 路径。 */
export function signingArgs(identity, target) {
  return identity
    ? ["--force", "--options", "runtime", "--timestamp", "--sign", identity, "--preserve-metadata=entitlements,flags", target]
    : ["--force", "--sign", "-", "--preserve-metadata=entitlements,flags", target];
}

export function checksumLines(entries) {
  return entries.map((entry) => `${entry.sha256}  ${entry.name}\n`).join("");
}

export function pruneRuntimeState(root, allowedFixturePaths) {
  const visit = (directory, inAgent = false) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const rel = relative(root, path).split(sep).join("/");
      if ([".mimosa", ".git", ".DS_Store", "node_modules"].includes(entry.name)
        || (entry.name === ".agent" && (!rel.startsWith("fixtures/") || entry.isSymbolicLink()))) {
        rmSync(path, { recursive: true, force: true });
      } else if (entry.isDirectory()) {
        visit(path, inAgent || entry.name === ".agent");
        if ((inAgent || entry.name === ".agent") && readdirSync(path).length === 0) rmSync(path, { recursive: true });
      } else if (inAgent && (!allowedFixturePaths.has(rel) || entry.isSymbolicLink())) {
        rmSync(path, { force: true });
      }
    }
  };
  for (const payload of ["src", "fixtures", "plugins", "apps/desktop/src"]) {
    const path = join(root, payload);
    if (existsSync(path)) visit(path);
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error || result.signal || result.status !== 0) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    throw new Error(`${command} 失败：${result.error?.message ?? result.signal ?? result.status}`);
  }
  return result;
}

function occupied(path) {
  try { lstatSync(path); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

function which(cmd) {
  const r = spawnSync("which", [cmd], { encoding: "utf8" });
  return r.status === 0 ? (r.stdout.split("\n")[0] ?? "").trim() : "";
}

/** 随包运行时的来源：默认取构建机上的 node（process.execPath）与 pnpm 安装目录。 */
export function resolveBundledRuntimeInputs(env = process.env) {
  const nodeBin = (env.CAIRN_NODE_BIN ?? "").trim() || process.execPath;
  if (!nodeBin || !existsSync(nodeBin)) throw new Error("未找到可用于随包的 Node 运行时（可用 CAIRN_NODE_BIN 指定）");
  let pnpmDir = (env.CAIRN_PNPM_DIR ?? "").trim();
  if (pnpmDir === "") {
    const pnpmBin = which("pnpm");
    if (pnpmBin === "") throw new Error("未找到 pnpm：打包需要随包一份 pnpm（可用 CAIRN_PNPM_DIR 指定目录）");
    try { pnpmDir = resolve(dirname(realpathSync(pnpmBin)), ".."); }
    catch { throw new Error(`无法解析 pnpm 安装目录：${pnpmBin}`); }
  }
  if (!existsSync(join(pnpmDir, "bin", "pnpm.mjs"))) throw new Error(`pnpm 目录里缺少 bin/pnpm.mjs：${pnpmDir}`);
  return { nodeBin, pnpmDir };
}

/** 把便携 Node、pnpm 与原生 PTY 助手装进 Contents/Resources/runtime，供子进程经 PATH 使用。 */
export function bundleRuntime(appDir, env = process.env) {
  const { nodeBin, pnpmDir } = resolveBundledRuntimeInputs(env);
  const runtime = join(appDir, "Contents/Resources/runtime");
  const binDir = join(runtime, "bin");
  mkdirSync(binDir, { recursive: true });
  const node = join(runtime, "node");
  copyFileSync(nodeBin, node);
  cpSync(pnpmDir, join(runtime, "pnpm"), { recursive: true, dereference: true });
  symlinkSync("../node", join(binDir, "node"));
  const pnpmWrapper = join(binDir, "pnpm");
  writeFileSync(pnpmWrapper,
    "#!/bin/sh\nDIR=\"$(cd \"$(dirname \"$0\")\" && pwd)\"\nPATH=\"$DIR:$PATH\"; export PATH\nexec \"$DIR/node\" \"$DIR/../pnpm/bin/pnpm.mjs\" \"$@\"\n");
  chmodSync(pnpmWrapper, 0o755);
  const ptyHelper = join(binDir, "cairn-pty");
  run("cc", ["-O2", "-Wall", "-Wextra", "-o", ptyHelper, join(desktopDir, "src/main/cairn-pty.c")]);
  return { runtime, binDir, node, pnpm: pnpmWrapper, ptyHelper };
}

/** 打包态验证随包运行时真的能跑：node/pnpm 版本 + PTY 助手回显。 */
async function verifyBundledRuntime(runtime) {
  const nodeVersion = run(runtime.node, ["--version"], { stdio: "pipe", encoding: "utf8", timeout: 15_000 });
  if (!/^v\d+\./m.test(String(nodeVersion.stdout))) throw new Error("随包 Node 无法运行");
  const pnpmVersion = run(runtime.pnpm, ["--version"], {
    stdio: "pipe", encoding: "utf8", timeout: 30_000,
    env: { PATH: `${runtime.binDir}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: process.env.HOME ?? tmpdir() },
  });
  if (!/^\d+\.\d+/m.test(String(pnpmVersion.stdout))) throw new Error("随包 pnpm 无法运行");
  await new Promise((resolveDone, reject) => {
    const child = spawn(runtime.ptyHelper, [], {
      env: { PATH: `${runtime.binDir}:/usr/bin:/bin:/usr/sbin:/sbin`, SHELL: "/bin/sh", TERM: "xterm-256color" },
      stdio: ["pipe", "pipe", "pipe", "pipe"],
    });
    let out = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("随包 PTY 助手冒烟超时")); }, 10_000);
    child.stdout.on("data", (chunk) => {
      out += chunk.toString();
      if (out.includes("CAIRN_PTY_OK")) child.stdin.write("exit\n");
    });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", () => {
      clearTimeout(timer);
      if (out.includes("CAIRN_PTY_OK")) resolveDone();
      else reject(new Error(`随包 PTY 助手未回显：${out.slice(-300)}`));
    });
    child.stdin.write("echo CAIRN_PTY_OK\n");
  });
  console.log(`[package] 随包运行时通过：node ${String(nodeVersion.stdout).trim()} · pnpm ${String(pnpmVersion.stdout).trim()} · cairn-pty`);
}

function optionsOf(args) {
  const options = { out: join(desktopDir, "release"), archive: true, help: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--help" || args[i] === "-h") options.help = true;
    else if (args[i] === "--no-archive") options.archive = false;
    else if (args[i] === "--out" && args[i + 1] && !args[i + 1].startsWith("--")) options.out = resolve(args[++i]);
    else throw new Error(`未知或缺值的打包参数：${args[i]}`);
  }
  return options;
}

async function packageDesktop(options) {
  if (occupied(options.out)) throw new Error(`目标已存在：${options.out}；请用 --out 选择新目录，已有产物不会被覆盖`);
  if (process.platform !== "darwin") throw new Error("当前打包入口支持 macOS；请在 macOS 构建 Cairn.app");
  const electronDist = [join(desktopDir, "node_modules/electron/dist/Electron.app"), join(repoRoot, "node_modules/electron/dist/Electron.app")]
    .find(path => existsSync(path));
  if (!electronDist) throw new Error("未找到 Electron 运行时，请先安装仓库声明的依赖");
  const source = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  if (!source.dependencies?.tsx) throw new Error("tsx 是运行期 loader，必须声明在 dependencies 中");
  const signing = signingPlan(process.env);
  run("pnpm", ["--filter", "cairn-desktop", "build"], { cwd: repoRoot });
  const { sourceProvenance, staging } = preparePackageStaging(repoRoot, options.out);
  try {
    const appDir = join(staging, "Cairn.app");
    // ditto preserves framework-relative symlinks; Node's default cp rewrites them.
    run("ditto", [electronDist, appDir]);
    renameSync(join(appDir, "Contents/MacOS/Electron"), join(appDir, "Contents/MacOS/Cairn"));
    const plist = join(appDir, "Contents/Info.plist");
    // shortcut: 公开源码树不含二进制 cairn.icns 时跳过图标；补齐品牌资源后自然恢复。
    const iconSource = join(desktopDir, "src/renderer/public/brand/cairn.icns");
    const hasIcon = existsSync(iconSource);
    for (const [key, value] of [
      ["CFBundleExecutable", "Cairn"], ["CFBundleName", "Cairn"], ["CFBundleDisplayName", "Cairn"],
      ["CFBundleIdentifier", "com.cairn.desktop"],
      ...(hasIcon ? [["CFBundleIconFile", "cairn.icns"]] : []),
      ["CFBundleShortVersionString", source.version], ["CFBundleVersion", source.version.split(/[+-]/)[0]],
    ]) {
      const set = spawnSync("/usr/libexec/PlistBuddy", ["-c", `Set :${key} ${value}`, plist]);
      if (set.status !== 0) run("/usr/libexec/PlistBuddy", ["-c", `Add :${key} string ${value}`, plist]);
    }
    if (hasIcon) cpSync(iconSource, join(appDir, "Contents/Resources/cairn.icns"));
    const appRes = join(appDir, "Contents/Resources/app");
    run("pnpm", ["--filter=cairn-harness", "deploy", "--prod", "--ignore-scripts", "--config.injectWorkspacePackages=true", appRes], { cwd: repoRoot });
    // Nested workspace ignore rules omit generated files from deploy, even with a files whitelist.
    for (const directory of ["dist", "dist-electron"]) {
      cpSync(join(desktopDir, directory), join(appRes, "apps/desktop", directory), { recursive: true });
    }
    const tracked = run("git", ["ls-files", "-z", "--", "fixtures"], { cwd: repoRoot, stdio: "pipe", encoding: "utf8" });
    pruneRuntimeState(appRes, new Set(tracked.stdout.split("\0").filter(Boolean)));
    writeFileSync(join(appRes, "package.json"), JSON.stringify(makeRuntimePackage(source), null, 2) + "\n");
    // 关于页读这一份：构建时间、签名方式、lock 哈希与打包冒烟凭据都随包走。
    const buildInfo = {
      version: source.version, platform: process.platform, arch: process.arch,
      ...sourceProvenance,
      sourceLockSha256: createHash("sha256").update(readFileSync(join(repoRoot, "pnpm-lock.yaml"))).digest("hex"),
      packagedSmoke: "passed", signature: signing.signing, createdAt: new Date().toISOString(),
    };
    writeFileSync(join(appRes, "build-info.json"), JSON.stringify(buildInfo, null, 2) + "\n");
    // Re-seal nested code inside out; some installed Electron runtimes lack resource seals.
    const runtime = bundleRuntime(appDir, process.env);
    const signTargets = codeSigningTargets(appDir);
    const appTarget = signTargets.pop();
    for (const target of signTargets) run("codesign", signingArgs(signing.identity, target));
    for (const target of [runtime.node, runtime.ptyHelper]) {
      run("codesign", ["--force", "--sign", signing.identity ?? "-", target]);
    }
    run("codesign", signingArgs(signing.identity, appTarget));
    run("codesign", ["--verify", "--deep", "--strict", appDir]);
    await verifyBundledRuntime(runtime);

    // Prove the deployed native search tool is executable, independent of the source checkout.
    const executable = join(appDir, "Contents/MacOS/Cairn");
    const nodeEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
    delete nodeEnv.NODE_PATH;
    run(executable, ["-e", "require('tsx/cjs'); require('./src/main/agent-runner.ts'); console.log('[package] core loader ready'); process.exit(0)"], { cwd: appRes, env: nodeEnv, timeout: 30_000, killSignal: "SIGKILL" });
    run(executable, ["-e", "const {spawnSync}=require('node:child_process'); const r=spawnSync(require('@vscode/ripgrep').rgPath,['--version'],{stdio:'inherit'}); process.exit(r.status??1)"], { cwd: appRes, env: nodeEnv });

    const workspace = mkdtempSync(join(tmpdir(), "cairn-package-smoke-"));
    const smokeEnv = { ...process.env, CAIRN_SMOKE: "1", CAIRN_DESKTOP_WORKSPACE: workspace };
    for (const key of ["ELECTRON_RUN_AS_NODE", "NODE_PATH", "VITE_DEV_SERVER_URL", "M0A_PROVIDER", "M3A_MAIN_SCRIPT"]) delete smokeEnv[key];
    const smoke = run(executable, PACKAGED_SMOKE_ARGS, { cwd: workspace, env: smokeEnv, timeout: 45_000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
    process.stdout.write(smoke.stdout);
    if (!packagedSmokePassed(smoke)) throw new Error("打包态进程退出但没有冒烟成功凭据；不生成已验证产物");
    rmSync(workspace, { recursive: true, force: true });

    if (options.archive) {
      const dmgPath = join(staging, "Cairn.dmg");
      // macOS 26 的 hdiutil 已废弃；本机实测 `hdiutil create` 返回「功能未实现」，
      // 旧脚本于是静默回退 zip，README 却还写着 Cairn.dmg。主路径改走 diskutil，
      // hdiutil 只作旧系统回退，两者都失败才退 zip（并明确出声）。
      // 安装盘里放 Applications 快捷方式：用户打开 DMG 就能把 Cairn.app 拖进去。
      const dmgRoot = join(staging, "dmg");
      mkdirSync(dmgRoot, { recursive: true });
      cpSync(appDir, join(dmgRoot, "Cairn.app"), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
      cpSync(join(repoRoot, "docs/macos-trial.md"), join(dmgRoot, "安装说明.md"));
      symlinkSync("/Applications", join(dmgRoot, "Applications"));
      let dmg = spawnSync("diskutil", ["image", "create", "from", "--format", "UDZO", "--volumeName", "Cairn", dmgRoot, dmgPath], { encoding: "utf8" });
      if (dmg.status !== 0) {
        dmg = spawnSync("hdiutil", ["create", "-volname", "Cairn", "-srcfolder", dmgRoot, "-ov", "-format", "udzo", dmgPath], { encoding: "utf8" });
      }
      if (dmg.status !== 0) {
        console.warn(`[package] DMG 创建失败（diskutil/hdiutil），回退 Cairn-macOS.zip：${String(dmg.stderr ?? "").trim()}`);
        run("ditto", ["-c", "-k", "--sequesterRsrc", dmgRoot, join(staging, "Cairn-macOS.zip")]);
      }
      // 包自己跑安装验收：挂 DMG -> 复制 app -> CAIRN_SMOKE；失败就不产出（不留「能打包但不能装」的包）。
      if (dmg.status === 0 && existsSync(dmgPath)) {
        run(process.execPath, [join(desktopDir, "scripts", "install-smoke.mjs"), dmgPath], { cwd: repoRoot, env: process.env, timeout: 90_000 });
      }
      // dmgRoot 是 staging 里的 568MB 克隆；不删就会随 rename 一起混进 release（实测 release-829 多出 dmg/）。
      rmSync(dmgRoot, { recursive: true, force: true });
    }
    cpSync(join(repoRoot, "docs/macos-trial.md"), join(staging, "安装说明.md"));
    writeFileSync(join(staging, "build-info.json"), JSON.stringify(buildInfo, null, 2) + "\n");
    if (options.archive) {
      const archiveName = existsSync(join(staging, "Cairn.dmg")) ? "Cairn.dmg" : "Cairn-macOS.zip";
      const archivePath = join(staging, archiveName);
      let notarized = false;
      if (signing.notarize) {
        run("xcrun", notarizationArgs(signing, archivePath), { timeout: 30 * 60_000 });
        // DMG 可直接装订；zip 不能装订，改把票据钉进包内 app 后再验。
        run("xcrun", ["stapler", "staple", archiveName === "Cairn.dmg" ? archivePath : appDir]);
        run("xcrun", ["stapler", "validate", archiveName === "Cairn.dmg" ? archivePath : appDir]);
        notarized = true;
      }
      const archiveSha256 = await sha256(archivePath);
      // pnpm deploy writes a production lockfile. Replacing it after signing invalidates the app.
      const dependencyLockSha256 = await sha256(join(appRes, "pnpm-lock.yaml"));
      const electronVersion = JSON.parse(readFileSync(join(desktopDir, "node_modules/electron/package.json"), "utf8")).version;
      const releaseManifest = buildReleaseManifest({
        version: source.version, platform: process.platform, arch: process.arch,
        electronVersion, archiveName, archiveSha256, archiveBytes: statSync(archivePath).size,
        dependencyLockSha256, ...sourceProvenance,
        signing: signing.signing, notarized,
      });
      writeFileSync(join(staging, "release.json"), JSON.stringify(releaseManifest, null, 2) + "\n");
      const releaseSha256 = await sha256(join(staging, "release.json"));
      writeFileSync(join(staging, "SHA256SUMS"), checksumLines([
        { name: archiveName, sha256: archiveSha256 },
        { name: "release.json", sha256: releaseSha256 },
      ]));
    }
    run("codesign", ["--verify", "--deep", "--strict", appDir]);
    if (occupied(options.out)) throw new Error(`目标已存在：${options.out}；保留已有产物`);
    renameSync(staging, options.out);
    console.log(`[package] 完成（已验证打包态）：${join(options.out, "Cairn.app")}`);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try { options = optionsOf(process.argv.slice(2)); }
  catch (error) { console.error(`[package] ${error.message}`); process.exitCode = 2; }
  if (options?.help) console.log("Cairn macOS package: --out <new-directory> [--no-archive]\nBuilds, signs and smoke-tests the app before publishing; existing output is preserved.\nOptional Developer ID / notarization env: CAIRN_SIGN_IDENTITY, CAIRN_NOTARY_KEYCHAIN_PROFILE or CAIRN_APPLE_ID (+CAIRN_APPLE_PASSWORD/CAIRN_APPLE_TEAM_ID).");
  else if (options) {
    try { await packageDesktop(options); }
    catch (error) { console.error(`[package] FAIL: ${error.message}`); process.exitCode = 1; }
  }
}
