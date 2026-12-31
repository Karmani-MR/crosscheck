import type { Agents, AgentRun, AgentsView, Plan } from '../../app/agents-contract';
import type { Result } from '../../app/store';
import type { Review } from '../../agent-files';

// The contract agreed with the engine of handoffs. Until it is there, both readers below find nothing and no handoff is offered.
/** A finished run's reply, ready for another agent and waiting for one press. Memory only. */
export interface Handoff {
  readonly id: string;
  readonly madeAt: number;
  /** The run whose reply is passed on. */
  readonly from: string;
  readonly fromAgentId: string;
  readonly fromAgent: string;
  /** The agent that would get it. */
  readonly to: string;
  readonly toAgent: string;
  readonly question: string;
  readonly step: number;
  /** `run(plan)` is the approval: once, for exactly `plan.text`. */
  readonly plan: Plan;
  /** Empty while it can be sent. */
  readonly problem: string;
}
export interface HandoffAsk { from: string; to: string; question?: string; notes?: string[]; added?: readonly Review[] }
export interface HandoffActions {
  handoff(ask: HandoffAsk): Result<string>;
  cancelHandoff(id: string): void;
}

export const handoffActions = (agents: Agents) => {
  const some = agents as Agents & Partial<HandoffActions>;
  return some.handoff && some.cancelHandoff ? some as Agents & HandoffActions : undefined;
};
export const handoffsOf = (view: AgentsView): readonly Handoff[] => (view as AgentsView & { handoffs?: Handoff[] }).handoffs ?? [];
export const cameFrom = (run: AgentRun) => (run as AgentRun & { handoff?: { run: string; agent: string; step: number } | null }).handoff ?? null;
