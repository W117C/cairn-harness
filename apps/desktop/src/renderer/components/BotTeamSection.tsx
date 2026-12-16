// 侧栏 Bot/Team 区块（Stage 5）：列出持久注册表中的 Bot/Team，支持立即暂停/恢复与撤销项目/工具范围。
import { useEffect, useState } from "react";
import type { BotDefinition, TeamDefinition } from "../../../../../src/main/ipc-protocol";
import "./bot-team.css";

interface BotTeamList {
  bots: BotDefinition[];
  teams: TeamDefinition[];
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function BotTeamSection(): React.JSX.Element | null {
  const [data, setData] = useState<BotTeamList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const api = typeof window === "undefined" ? undefined : window.agent;
    if (api === undefined || typeof api.listBotsTeams !== "function") return;
    void api.listBotsTeams().then((res) => {
      if (!alive) return;
      if (res !== null && typeof res === "object" && Array.isArray(res.bots) && Array.isArray(res.teams)) {
        setData({ bots: res.bots, teams: res.teams });
      }
    }).catch((err: unknown) => { if (alive) setError(errorText(err)); });
    return () => { alive = false; };
  }, []);

  const replaceBot = (bot: BotDefinition): void => {
    setData((d) => (d === null ? d : { ...d, bots: d.bots.map((b) => (b.id === bot.id ? bot : b)) }));
  };
  const replaceTeam = (team: TeamDefinition): void => {
    setData((d) => (d === null ? d : { ...d, teams: d.teams.map((t) => (t.id === team.id ? team : t)) }));
  };
  const run = (key: string, task: () => Promise<void>): void => {
    setBusy(key);
    setError(null);
    void task().catch((err: unknown) => { setError(errorText(err)); }).finally(() => { setBusy(null); });
  };

  if (error !== null && data === null) {
    return (
      <section className="bot-team-section" aria-label="Bots & Teams">
        <div className="bot-team-error" role="alert">{error}</div>
      </section>
    );
  }
  if (data === null || (data.bots.length === 0 && data.teams.length === 0)) return null;

  return (
    <section className="bot-team-section" aria-label="Bots & Teams">
      {error !== null && <div className="bot-team-error" role="alert">{error}</div>}
      {data.bots.length > 0 && (
        <div className="bot-team-group">
          <div className="bot-team-title">Bots</div>
          {data.bots.map((bot) => {
            const key = `bot:${bot.id}`;
            return (
              <div className="bot-row" key={key} data-paused={bot.paused}>
                <div className="bot-line">
                  <span className="bot-handle">@{bot.handle}</span>
                  <span className="bot-name">{bot.name}</span>
                  {bot.paused && <span className="bot-paused">已暂停</span>}
                  <button
                    type="button"
                    className="bot-toggle"
                    disabled={busy !== null}
                    aria-label={bot.paused ? `恢复 ${bot.name}` : `暂停 ${bot.name}`}
                    onClick={() => {
                      run(key, async () => { replaceBot(await window.agent.setBotPaused(bot.id, !bot.paused)); });
                    }}
                  >
                    {bot.paused ? "恢复" : "暂停"}
                  </button>
                </div>
                {bot.allowedProjects.length > 0 && (
                  <div className="bot-scopes" aria-label={`${bot.name} 项目范围`}>
                    {bot.allowedProjects.map((project) => (
                      <button
                        type="button"
                        className="bot-scope"
                        key={`p:${project}`}
                        title={`撤销项目访问：${project}`}
                        disabled={busy !== null}
                        onClick={() => {
                          run(`${key}:project:${project}`, async () => {
                            replaceBot(await window.agent.revokeBotProject(bot.id, project));
                          });
                        }}
                      >
                        <span>项目：{project}</span>
                        <span aria-hidden="true">×</span>
                      </button>
                    ))}
                  </div>
                )}
                {bot.allowedTools.length > 0 && (
                  <div className="bot-scopes" aria-label={`${bot.name} 工具范围`}>
                    {bot.allowedTools.map((tool) => (
                      <button
                        type="button"
                        className="bot-scope"
                        key={`t:${tool}`}
                        title={`撤销工具权限：${tool}`}
                        disabled={busy !== null}
                        onClick={() => {
                          run(`${key}:tool:${tool}`, async () => {
                            replaceBot(await window.agent.revokeBotTool(bot.id, tool));
                          });
                        }}
                      >
                        <span>工具：{tool}</span>
                        <span aria-hidden="true">×</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {data.teams.length > 0 && (
        <div className="bot-team-group">
          <div className="bot-team-title">Teams</div>
          {data.teams.map((team) => {
            const key = `team:${team.id}`;
            return (
              <div className="bot-row" key={key} data-paused={team.paused}>
                <div className="bot-line">
                  <span className="bot-handle">{team.handle ? `@${team.handle}` : team.name}</span>
                  <span className="bot-name">{team.name}</span>
                  {team.paused && <span className="bot-paused">已暂停</span>}
                  <button
                    type="button"
                    className="bot-toggle"
                    disabled={busy !== null}
                    aria-label={team.paused ? `恢复 ${team.name}` : `暂停 ${team.name}`}
                    onClick={() => {
                      run(key, async () => { replaceTeam(await window.agent.setTeamPaused(team.id, !team.paused)); });
                    }}
                  >
                    {team.paused ? "恢复" : "暂停"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
