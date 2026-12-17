// 上游不可用与产品断言失败分开：凭据/网络问题记「未证」，代码/行为问题仍判红。
//
// 为什么需要这一层：`provider:check` 等暗卷门在账号未实名、key 失效或断网时会抛
// `HTTP 403 / fetch failed`。旧行为把这条外部事实当成未捕获异常，整道门直接崩，
// 既没有 `UNVERIFIED` 计数，也让后续断言全部看不到。这里只认**上游/网络**这一类，
// 不认 400/404/422 这类「请求或配置真的写错了」——那些必须红。
export function providerUnavailableReason(err: unknown): string | null {
  const message = err instanceof Error ? err.message : String(err);
  if (/HTTP\s+(401|403|429|5\d\d)\b/iu.test(message)) return message.slice(0, 240);
  if (/IDENTITY_VERIFICATION_REQUIRED|authentication_error|permission_error|invalid_api_key|insufficient_quota|rate_limit/iu.test(message)) {
    return message.slice(0, 240);
  }
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up/iu.test(message)) {
    return message.slice(0, 240);
  }
  return null;
}
