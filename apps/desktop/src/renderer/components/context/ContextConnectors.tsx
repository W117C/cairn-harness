import type { ConnectionState } from "../../derived/context-pane";
import type { StringCatalog } from "../../strings";
import { useStrings } from "../../state/locale";

export interface ContextConnectorsProps {
  connections: readonly ConnectionState[];
  loading: boolean;
  error: string | null;
  onRetry?(): void;
}

function connectionDetail(connection: ConnectionState, strings: StringCatalog): string | undefined {
  if (connection.kind === "plugin") {
    if (connection.detail === "enabled") return strings.contextPane.pluginEnabled;
    if (connection.detail === "disabled") return strings.contextPane.pluginDisabled;
    if (connection.detail === "runtime") return strings.contextPane.pluginRuntime;
  }
  if (connection.detail === undefined) return undefined;
  const states = strings.contextPane.connectionStates;
  return Object.hasOwn(states, connection.detail)
    ? states[connection.detail as keyof typeof states]
    : connection.detail;
}

export function ContextConnectors(props: ContextConnectorsProps): React.JSX.Element {
  const strings = useStrings();
  return (
    <section className="context-connectors" data-context-connectors aria-label={strings.contextPane.connectors}>
      {props.loading && <div className="context-loading" role="status">{strings.contextPane.loading}</div>}
      {props.error !== null && (
        <div className="context-banner" data-cds="Banner" role="alert">
          <span>{props.error.split("; ").map((part) => part === "channel-status-unavailable" ? strings.contextPane.channelUnavailable : part).join("; ")}</span>
          {props.onRetry !== undefined && <button type="button" onClick={props.onRetry}>{strings.contextPane.retry}</button>}
        </div>
      )}
      {!props.loading && props.error === null && props.connections.length === 0 && (
        <div className="context-empty" data-context-connectors-empty>{strings.contextPane.noConnectors}</div>
      )}
      <ul className="context-connection-list">
        {props.connections.map((connection) => {
          const kindLabel = connection.kind === "mcp"
            ? strings.contextPane.mcp
            : connection.kind === "channel" ? strings.contextPane.channel : strings.contextPane.plugin;
          const detail = connectionDetail(connection, strings);
          return (
            <li key={connection.id} data-context-connection={connection.kind} data-status={connection.status}>
              <span className="context-connection-name">{connection.name}</span>
              <span className="context-connection-kind">{kindLabel}</span>
              <span className="context-connection-status">{strings.contextPane[connection.status]}</span>
              {detail !== undefined && <span className="context-connection-detail">{detail}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
