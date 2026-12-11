import { ArrowUpCircle, RefreshCw } from "lucide-react";
import type { PluginRowView, PluginUpdateRow } from "../../derived/plugins";
import type { PluginsMarketplaceState } from "../../state/plugins-marketplace";
import { Button, Card, ListRow, Row } from "../ui";
import { PluginMark } from "./PluginMark";

function updateDetail(row: PluginUpdateRow): string {
  if (row.sourceKind === "catalog") {
    return `${row.currentVersion ?? "未声明版本"} → ${row.nextVersion ?? "未声明版本"}`;
  }
  if (row.sourceKind === "git") return "Git 有新提交";
  return "本地目录内容已变化";
}

export interface PluginUpdatesProps {
  readonly state: PluginsMarketplaceState;
  readonly updates: readonly PluginUpdateRow[];
  readonly installedRows: readonly PluginRowView[];
  readonly busy: boolean;
  readonly mutationBlocked: boolean;
}

export function PluginUpdates(props: PluginUpdatesProps): React.JSX.Element {
  const checking = Object.values(props.state.updateChecks).some((check) => check.status === "checking");
  return (
    <section className="plugin-updates" data-marketplace-view="updates">
      <Row
        label={checking ? "正在检查更新" : props.updates.length === 0 ? "没有可用更新" : `${String(props.updates.length)} 项可更新`}
        control={(
          <Button
            disabled={checking || props.busy || props.mutationBlocked || props.installedRows.length === 0}
            onClick={() => {
              for (const row of props.installedRows) void props.state.checkPluginUpdate(row);
            }}
          >
            <RefreshCw size={14} aria-hidden="true" />
            检查更新
          </Button>
        )}
      />
      {props.updates.length > 0 && (
        <Card className="ui-list-card">
          <ul className="ui-list">
            {props.updates.map((update) => (
              <li key={update.id}>
                <ListRow
                  icon={<PluginMark id={update.row.id} name={update.row.name} variant="md" />}
                  title={update.row.name}
                  desc={updateDetail(update)}
                  status={<>{update.sourceKind === "catalog" ? "官方目录" : update.sourceKind === "git" ? "Git" : "本地"}{update.check.detail !== undefined ? ` · ${update.check.detail}` : ""}</>}
                  attrs={{ "data-plugin-row": "update", "data-plugin-id": update.id }}
                  onOpen={() => { props.state.select(update.id); }}
                  actions={(
                    <Button
                      ariaLabel={`更新 ${update.row.name}`}
                      title="更新"
                      disabled={props.busy || props.mutationBlocked}
                      onClick={() => { void props.state.updatePlugin(update.row); }}
                    >
                      <ArrowUpCircle size={16} aria-hidden="true" />
                    </Button>
                  )}
                />
              </li>
            ))}
          </ul>
        </Card>
      )}
    </section>
  );
}
