import { Brain, CalendarClock, MessagesSquare, Puzzle, Sparkles, Users } from "lucide-react";
import { useStrings } from "../state/locale";
import "./capability-links.css";

export type CairnCapability = "skills" | "plugins" | "memory" | "automation" | "team" | "channels";

export interface CapabilityLinksProps {
  onOpenCapability: (capability: CairnCapability) => void;
  pluginUpdateCount?: number;
}

/** Temporary P1 home for Cairn-only capabilities; P3 owns the permanent window. */
export function CapabilityLinks(props: CapabilityLinksProps): React.JSX.Element {
  const STR = useStrings();
  const pluginBadge = props.pluginUpdateCount !== undefined && Number.isInteger(props.pluginUpdateCount) && props.pluginUpdateCount > 0
    ? props.pluginUpdateCount
    : null;
  const links = [
    { id: "skills" as const, label: STR.capabilityLinks.skills, icon: Sparkles },
    { id: "plugins" as const, label: STR.capabilityLinks.plugins, icon: Puzzle },
    { id: "memory" as const, label: STR.capabilityLinks.memory, icon: Brain },
    { id: "automation" as const, label: STR.capabilityLinks.automation, icon: CalendarClock },
    { id: "team" as const, label: STR.capabilityLinks.team, icon: Users },
    { id: "channels" as const, label: STR.capabilityLinks.channels, icon: MessagesSquare },
  ];
  return (
    <section className="capability-links" aria-labelledby="capability-links-title">
      <div className="capability-links-head">
        <h2 id="capability-links-title">{STR.capabilityLinks.title}</h2>
        <p>{STR.capabilityLinks.p3Note}</p>
      </div>
      <div className="capability-links-grid">
        {links.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className="capability-link"
            data-capability={id}
            aria-label={id === "plugins" && pluginBadge !== null
              ? STR.navigation.badgeCount.replace("{label}", label).replace("{count}", String(pluginBadge))
              : undefined}
            onClick={() => { props.onOpenCapability(id); }}
          >
            <Icon size={15} aria-hidden="true" />
            <span>{label}</span>
            {id === "plugins" && pluginBadge !== null && (
              <span className="capability-link-badge" data-capability-badge="plugins" aria-hidden="true">
                {pluginBadge > 99 ? "99+" : String(pluginBadge)}
              </span>
            )}
          </button>
        ))}
      </div>
    </section>
  );
}
