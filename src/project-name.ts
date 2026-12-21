export const PROJECT_NAME_MAX_LENGTH = 64;
// Cross-platform disallowed folder characters + ASCII control characters.
export const PROJECT_NAME_BAD_CHARS = /[/\\:*?"<>|\u0000-\u001f]/;

export type ProjectNameFailureReason = "empty-name" | "too-long" | "bad-name";
export type ProjectNameIssue =
  | "empty-name"
  | "too-long"
  | "bad-chars"
  | "leading-dot"
  | "trailing-dot";

export type ProjectNameValidation =
  | { ok: true; name: string }
  | { ok: false; issue: ProjectNameIssue; reason: ProjectNameFailureReason; message: string };

/** Validate a project name under cross-platform folder-name rules (browser- and Node-safe). */
export function validateProjectFolderName(raw: string): ProjectNameValidation {
  const name = raw.trim();
  if (name === "") {
    return { ok: false, issue: "empty-name", reason: "empty-name", message: "项目名不能为空" };
  }
  if (name.length > PROJECT_NAME_MAX_LENGTH) {
    return {
      ok: false,
      issue: "too-long",
      reason: "too-long",
      message: `项目名太长（${String(name.length)} > ${String(PROJECT_NAME_MAX_LENGTH)} 字符）`,
    };
  }
  if (PROJECT_NAME_BAD_CHARS.test(name)) {
    return {
      ok: false,
      issue: "bad-chars",
      reason: "bad-name",
      message: "项目名不能包含 / \\ : * ? \" < > | 这些字符（它是文件夹名）",
    };
  }
  if (name === "." || name === ".." || name.startsWith(".")) {
    return {
      ok: false,
      issue: "leading-dot",
      reason: "bad-name",
      message: "项目名不能以点开头（会被当成隐藏目录）",
    };
  }
  // Trailing spaces were already trimmed above; trailing dots are dropped silently on some OSes.
  if (name.endsWith(".")) {
    return {
      ok: false,
      issue: "trailing-dot",
      reason: "bad-name",
      message: "项目名不能以点结尾（部分平台会把它丢掉）",
    };
  }
  return { ok: true, name };
}
