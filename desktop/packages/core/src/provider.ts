import type {
  NormalizedRunEvent,
  ProviderCapabilities,
  ProviderId,
  ProviderProbe,
  StartRunRequest,
} from "@odysseus/runtime-protocol";

export interface AgentProviderAdapter {
  readonly id: ProviderId;
  probe(): Promise<ProviderProbe>;
  capabilities(): Promise<ProviderCapabilities>;
  startRun(request: StartRunRequest): AsyncIterable<NormalizedRunEvent>;
  cancelRun(runId: string): Promise<void>;
  dispose(): Promise<void>;
}
