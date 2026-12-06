import { useAgentApp } from "./agent-context";
import { ago } from "./agent-model";
import { Pill } from "./agent-ui";
import { humanTurns, type HumanTurn } from "./human-turns";

/**
 * 사람 차례 (AP-D065, AP-D074): what only the person's hands can do, one line each in the order it
 * came, with what happens next. It is read from the records, so it is the same after a restart.
 * In a job's conversation it shows that job's only.
 */
export function HumanTurnList({
  jobGoalId,
}: {
  readonly jobGoalId?: string;
}): React.JSX.Element | null {
  const app = useAgentApp();
  const processes = app.board.projects.flatMap((project) => project.processes);
  const turns = humanTurns(app.inbox, processes).filter(
    (turn) => jobGoalId === undefined || turn.jobGoalId === jobGoalId,
  );
  if (turns.length === 0) return null;
  const titleId = jobGoalId === undefined ? "ag-hands-title" : `ag-hands-title-${jobGoalId}`;
  return (
    <section className="ag-hands" aria-labelledby={titleId}>
      <h2 id={titleId} className="ag-hands-title">
        사람 차례 <Pill tone="accent">{turns.length}</Pill>
      </h2>
      <ol className="ag-hands-list">
        {turns.map((turn, index) => (
          <HumanTurnRow key={turn.key} turn={turn} first={index === 0} order={index + 1} />
        ))}
      </ol>
    </section>
  );
}

function HumanTurnRow({
  turn,
  first,
  order,
}: {
  readonly turn: HumanTurn;
  readonly first: boolean;
  readonly order: number;
}): React.JSX.Element {
  const app = useAgentApp();
  const agent = app.agentById(turn.agentSessionId);
  const name = agent === undefined ? "에이전트" : app.identity(agent).name;
  const process = turn.process;
  return (
    <li className="ag-hand" data-first={first} data-lost={turn.lost}>
      <span className="ag-hand-order" aria-label={first ? "지금 차례" : `${order}번째`}>
        {first ? "지금" : order}
      </span>
      <div className="ag-hand-body">
        <p className="ag-hand-what">{turn.what}</p>
        <p className="ag-hand-meta">
          {name} 기다림{turn.since === null ? "" : ` · ${ago(turn.since, app.now)}`}
        </p>
        {turn.lost && (
          <p className="ag-hand-lost" role="status">
            터미널이 끊겼습니다 · 다시 준비하도록 {name}에게 알렸습니다
          </p>
        )}
        {turn.next !== null && <p className="ag-hand-next">다음: {turn.next}</p>}
      </div>
      <div className="ag-hand-actions">
        {process !== null && process.paneId !== null && !turn.lost && (
          <button
            className="ag-button"
            data-variant={first ? "primary" : undefined}
            type="button"
            onClick={() => app.openPane(process.paneId!, process.projectId)}
          >
            터미널 열기
          </button>
        )}
        <button className="ag-button" type="button" onClick={() => app.openDecision(turn.item)}>
          열기
        </button>
      </div>
    </li>
  );
}
