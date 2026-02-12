/**
 * Event types for the Orca experience recording system.
 *
 * Events are immutable records of observations, thinking, and actions
 * that form the agent's experience stream. They are stored as JSONL
 * and processed during learning to build long-term memories.
 *
 * Ported from pd-experiment/servers/orca/domain/events.py
 */

// ---------------------------------------------------------------------------
// Observation types
// ---------------------------------------------------------------------------

export type UserMessage = {
  platform: string;
  channelId?: string;
  threadId?: string;
  userId: string;
  userName?: string;
  content: string;
};

export type ToolResult = {
  toolUseId: string;
  status: "success" | "error";
  content: string;
};

export type SystemEvent = {
  eventType: string;
  content: string;
  metadata?: Record<string, unknown>;
};

export type UserMessageObservation = {
  observationType: "user_message";
  userMessage: UserMessage;
};

export type ToolResultObservation = {
  observationType: "tool_result";
  toolResult: ToolResult;
};

export type SystemEventObservation = {
  observationType: "system_event";
  systemEvent: SystemEvent;
};

export type ObservationBody =
  | UserMessageObservation
  | ToolResultObservation
  | SystemEventObservation;

export type Observation = {
  body: ObservationBody;
};

// ---------------------------------------------------------------------------
// Thinking types
// ---------------------------------------------------------------------------

export type Reasoning = {
  text: string;
};

export type ReasoningThinking = {
  thinkingType: "reasoning";
  reasoning: Reasoning;
};

export type ThinkingBody = ReasoningThinking; // extensible for other thinking types

export type Thinking = {
  body: ThinkingBody;
};

// ---------------------------------------------------------------------------
// Action types
// ---------------------------------------------------------------------------

export type AgentMessage = {
  content: string;
  metadata?: Record<string, unknown>;
};

export type ToolUse = {
  toolUseId: string;
  toolName: string;
  input: Record<string, unknown>;
};

export type AgentMessageAction = {
  actionType: "agent_message";
  agentMessage: AgentMessage;
};

export type ToolUseAction = {
  actionType: "tool_use";
  toolUse: ToolUse;
};

export type ActionBody = AgentMessageAction | ToolUseAction;

export type Action = {
  body: ActionBody;
};

// ---------------------------------------------------------------------------
// Event envelope
// ---------------------------------------------------------------------------

export type ObservationEvent = {
  eventType: "observation";
  observation: Observation;
};

export type ThinkingEvent = {
  eventType: "thinking";
  thinking: Thinking;
};

export type ActionEvent = {
  eventType: "action";
  action: Action;
};

export type EventBody = ObservationEvent | ThinkingEvent | ActionEvent;

export type ExperienceEvent = {
  eventId: string;
  agentId: string;
  episodeId?: string;
  body: EventBody;
  createdAt: string; // ISO 8601
  metadata?: Record<string, unknown>;
};

// ---------------------------------------------------------------------------
// Episode helper
// ---------------------------------------------------------------------------

export type Episode = {
  episodeId: string;
  events: ExperienceEvent[];
};

// ---------------------------------------------------------------------------
// Learning state
// ---------------------------------------------------------------------------

export type LearningState = {
  lastLearningAt?: string; // ISO 8601
  lastLearningEpisodeId?: string;
};

// ---------------------------------------------------------------------------
// Learning output types (streamed during learning)
// ---------------------------------------------------------------------------

export type LearnOutputProgress = { type: "progress"; message: string };
export type LearnOutputThinking = { type: "thinking"; content: string };
export type LearnOutputText = { type: "text"; content: string };
export type LearnOutputMemoryCreated = {
  type: "memory_created";
  memoryType: "episodic" | "semantic" | "models";
  name: string;
};
export type LearnOutputDone = {
  type: "done";
  memoriesCreated: number;
  durationSeconds: number;
};
export type LearnOutputError = {
  type: "error";
  message: string;
  recoverable: boolean;
};

export type LearnOutput =
  | LearnOutputProgress
  | LearnOutputThinking
  | LearnOutputText
  | LearnOutputMemoryCreated
  | LearnOutputDone
  | LearnOutputError;
