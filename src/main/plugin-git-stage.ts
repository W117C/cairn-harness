import { spawn } from "node:child_process";
import { lookup as dnsLookup } from "node:dns/promises";
import { lstat, mkdir, realpath, rm } from "node:fs/promises";
import { BlockList, isIP } from "node:net";
import { dirname, join, resolve } from "node:path";
import { parsePluginImportRequest, type StagedPluginSource } from "./plugin-source";
import {
  isPublicPluginAddress,
  type PluginAddressLookup,
} from "./plugin-package-download";
import { pluginDirectorySha256 } from "./plugin-local-stage";

const MAX_GIT_OUTPUT_BYTES = 1024 * 1024;

export interface GitRunnerOptions {
  readonly cwd?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly signal?: AbortSignal;
}

export type GitRunner =
  (args: readonly string[], options: GitRunnerOptions) => Promise<string>;

export function hardenedGitEnvironment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_LFS_SKIP_SMUDGE: "1",
    GCM_INTERACTIVE: "never",
  };
}

const systemLookup: PluginAddressLookup = async (hostname) => {
  const rows = await dnsLookup(hostname, { all: true, verbatim: true });
  return rows.map((row) => row.address);
};

export const hardenedGitRunner: GitRunner = async (args, options) => {
  return await new Promise<string>((resolveOutput, reject) => {
    const child = spawn("git", [...args], {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    let stdout = "";
    let stderr = "";
    let outputBytes = 0;
    const collect = (target: "stdout" | "stderr", chunk: Buffer): void => {
      outputBytes += chunk.length;
      if (outputBytes > MAX_GIT_OUTPUT_BYTES) {
        child.kill();
        reject(new Error(`git output exceeds ${String(MAX_GIT_OUTPUT_BYTES)} bytes`));
        return;
      }
      if (target === "stdout") stdout += chunk.toString("utf8");
      else stderr += chunk.toString("utf8");
    };
    child.stdout.on("data", (chunk: Buffer) => { collect("stdout", chunk); });
    child.stderr.on("data", (chunk: Buffer) => { collect("stderr", chunk); });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) {
        resolveOutput(stdout.trim());
        return;
      }
      reject(new Error(
        `git ${args[0] ?? "command"} failed (${signal ?? String(code)}): ${stderr.trim() || "no stderr"}`,
      ));
    });
  });
};

const FAKE_IP_BLOCK = new BlockList();
FAKE_IP_BLOCK.addSubnet("198.18.0.0", 15, "ipv4");

/** 代理软件 TUN Fake-IP 模式会把 github.com 解析到 RFC 2544 段（198.18.0.0/15）。
 *  仅对 HTTPS github.com 放行该段（git 仍校验证书）；其它域名与所有私有/回环/元数据段照旧拦截。 */
export function isAllowedGitRepositoryAddress(url: URL, address: string): boolean {
  if (isPublicPluginAddress(address)) return true;
  return url.protocol === "https:"
    && url.hostname.toLowerCase() === "github.com"
    && isIP(address) === 4
    && FAKE_IP_BLOCK.check(address, "ipv4");
}

async function publicRepositoryAddresses(
  url: URL,
  lookup: PluginAddressLookup,
): Promise<void> {
  const addresses = await lookup(url.hostname);
  if (addresses.length === 0) throw new Error("Git repository host has no public address");
  for (const address of addresses) {
    if (!isAllowedGitRepositoryAddress(url, address)) {
      throw new Error(`Git repository host resolved to a non-public address: ${address}`);
    }
  }
}

function cloneArgs(repositoryUrl: string, ref: string | undefined, destination: string): string[] {
  return [
    "-c", "protocol.file.allow=never",
    "-c", "protocol.ext.allow=never",
    "-c", "core.hooksPath=/dev/null",
    "-c", "core.symlinks=false",
    "-c", "credential.helper=",
    "clone",
    "--depth=1",
    "--single-branch",
    "--no-tags",
    "--recurse-submodules=no",
    ...(ref === undefined ? [] : ["--branch", ref]),
    "--",
    repositoryUrl,
    destination,
  ];
}

async function requireManifest(root: string): Promise<void> {
  const manifest = await lstat(join(root, ".claude-plugin", "plugin.json")).catch(() => null);
  if (manifest === null || !manifest.isFile() || manifest.isSymbolicLink()) {
    throw new Error("Git plugin must contain a real .claude-plugin/plugin.json manifest");
  }
}

const GITHUB_SHORTHAND_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u;
const GITHUB_DOMAIN_PREFIX_RE = /^github\.com\//iu;
const GITHUB_TREE_PATH_RE = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/tree\/(.+)$/u;
const GITHUB_REPO_PATH_RE = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(\.git)?$/u;

function validGitHubSegment(segment: string): boolean {
  return segment !== "." && segment !== ".." && !segment.startsWith("-");
}

export function normalizeGitHubPluginInput(input: {
  readonly repositoryUrl: string;
  readonly ref?: string;
}): { readonly repositoryUrl: string; readonly ref?: string } {
  const rawUrl = typeof input.repositoryUrl === "string" ? input.repositoryUrl.trim() : "";
  const explicitRef = typeof input.ref === "string" && input.ref.trim() !== "" ? input.ref.trim() : undefined;
  if (rawUrl === "") {
    throw new Error("Git repository URL must be a non-empty HTTPS URL");
  }

  let candidate = rawUrl;
  const hasScheme = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u.test(candidate);
  if (!hasScheme && !candidate.includes("@") && !candidate.includes(":")) {
    const shorthand = GITHUB_SHORTHAND_RE.exec(candidate);
    if (shorthand !== null) {
      const owner = shorthand[1] as string;
      const repo = (shorthand[2] as string).replace(/\.git$/u, "");
      if (!validGitHubSegment(owner) || !validGitHubSegment(repo)) {
        throw new Error("GitHub shorthand must use valid owner/repo segments");
      }
      return {
        repositoryUrl: `https://github.com/${owner}/${repo}`,
        ...(explicitRef === undefined ? {} : { ref: explicitRef }),
      };
    }
    if (GITHUB_DOMAIN_PREFIX_RE.test(candidate)) {
      candidate = `https://${candidate}`;
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      repositoryUrl: rawUrl,
      ...(explicitRef === undefined ? {} : { ref: explicitRef }),
    };
  }

  if (parsed.protocol === "https:" && parsed.hostname.toLowerCase() === "github.com") {
    if (parsed.username !== "" || parsed.password !== "") {
      throw new Error("Git repository URL must not contain credentials");
    }
    if (parsed.port !== "" && parsed.port !== "443") {
      throw new Error("Git repository URL must use the default HTTPS port");
    }
    const cleanPath = parsed.pathname.replace(/\/+$/u, "");
    const treeMatch = GITHUB_TREE_PATH_RE.exec(cleanPath);
    if (treeMatch !== null) {
      const owner = treeMatch[1] as string;
      const repo = treeMatch[2] as string;
      const treeRef = decodeURIComponent(treeMatch[3] as string).replace(/\/+$/u, "");
      if (!validGitHubSegment(owner) || !validGitHubSegment(repo) || treeRef === "") {
        throw new Error("GitHub repository URL contains an invalid owner, repo, or tree ref");
      }
      const ref = explicitRef ?? treeRef;
      return {
        repositoryUrl: `https://github.com/${owner}/${repo}`,
        ref,
      };
    }
    const repoMatch = GITHUB_REPO_PATH_RE.exec(cleanPath);
    if (repoMatch !== null) {
      const owner = repoMatch[1] as string;
      const repo = repoMatch[2] as string;
      const suffix = repoMatch[3] ?? "";
      if (!validGitHubSegment(owner) || !validGitHubSegment(repo)) {
        throw new Error("GitHub repository URL contains an invalid owner or repo");
      }
      return {
        repositoryUrl: `https://github.com/${owner}/${repo}${suffix}`,
        ...(explicitRef === undefined ? {} : { ref: explicitRef }),
      };
    }
    throw new Error("GitHub URL must identify owner/repo or owner/repo/tree/<ref>");
  }

  return {
    repositoryUrl: candidate,
    ...(explicitRef === undefined ? {} : { ref: explicitRef }),
  };
}

export async function stageGitPlugin(input: {
  readonly repositoryUrl: string;
  readonly ref?: string;
  readonly subdir?: string;
  readonly destination: string;
  readonly signal?: AbortSignal;
  readonly runGit?: GitRunner;
  readonly lookup?: PluginAddressLookup;
}): Promise<StagedPluginSource> {
  const normalized = normalizeGitHubPluginInput({
    repositoryUrl: input.repositoryUrl,
    ...(input.ref === undefined ? {} : { ref: input.ref }),
  });
  const request = parsePluginImportRequest({
    kind: "git",
    repositoryUrl: normalized.repositoryUrl,
    ...(input.subdir === undefined ? {} : { subdir: input.subdir }),
    ...(normalized.ref === undefined ? {} : { ref: normalized.ref }),
  });
  if (request.kind !== "git") throw new Error("Git staging received a non-Git request");
  const repositoryUrl = new URL(request.repositoryUrl);
  await publicRepositoryAddresses(repositoryUrl, input.lookup ?? systemLookup);

  const destination = resolve(input.destination);
  const existing = await lstat(destination).catch(() => null);
  if (existing !== null) throw new Error(`Git staging destination already exists: ${destination}`);
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  const runGit = input.runGit ?? hardenedGitRunner;
  const env = hardenedGitEnvironment();
  let complete = false;
  try {
    await runGit(cloneArgs(request.repositoryUrl, request.ref, destination), {
      env,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    const commit = (await runGit(["rev-parse", "HEAD"], {
      cwd: destination,
      env,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })).trim().toLowerCase();
    if (!/^[a-f0-9]{40}$/u.test(commit)) throw new Error("Git clone returned an invalid HEAD commit");
    if (await lstat(join(destination, ".gitmodules")).then(() => true, () => false)) {
      throw new Error("Git plugin contains .gitmodules; submodules are not supported");
    }
    const gitDir = await lstat(join(destination, ".git")).catch(() => null);
    if (gitDir?.isSymbolicLink()) throw new Error("Git metadata must not be a symbolic link");
    await rm(join(destination, ".git"), { recursive: true, force: true });
    const root = request.subdir ? join(destination, request.subdir) : destination;
    if (request.subdir && await realpath(join(root, ".claude-plugin")) !== join(await realpath(destination), request.subdir, ".claude-plugin")) {
      throw new Error("Plugin directory must not be a symbolic link");
    }
    await requireManifest(root);
    const packageSha256 = await pluginDirectorySha256(root);
    complete = true;
    return {
      root,
      source: {
        kind: "git",
        repositoryUrl: request.repositoryUrl,
        ...(request.subdir === undefined ? {} : { subdir: request.subdir }),
        ref: request.ref ?? "HEAD",
        commit,
      },
      packageSha256,
    };
  } finally {
    if (!complete) await rm(destination, { recursive: true, force: true }).catch(() => undefined);
  }
}
