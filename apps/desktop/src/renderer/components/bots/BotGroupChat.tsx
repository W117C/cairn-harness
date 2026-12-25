import "./bots-page.css";

export function BotGroupChat(props: {
  teamName: string;
  activity?: readonly { who: string; what: string }[];
  onApprove: () => void;
  onStop: () => void;
}): React.JSX.Element {
  const activity = props.activity ?? [];
  return (
    <section className="bot-group-chat" aria-label="群聊">
      <h2>{props.teamName} 正在商量分工</h2>
      <p>你可以在旁边看。需要拍板时再决定。</p>
      {activity.length > 0 && (
        <ol className="bot-group-activity">
          {activity.map((line, i) => (
            <li key={String(i) + line.who}>
              <strong>{line.who}</strong>
              {" "}
              {line.what}
            </li>
          ))}
        </ol>
      )}
      <div className="bot-card-actions">
        <button type="button" className="mini-btn" onClick={props.onApprove}>同意继续</button>
        <button type="button" className="mini-btn" onClick={props.onStop}>先停</button>
      </div>
    </section>
  );
}
