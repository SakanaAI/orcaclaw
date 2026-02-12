# Orca Cognitive Architecture

A complete technical reference documenting the learning and memory system designed for the Orca agent in pd-experiment. This document is intended to serve as the specification for porting these capabilities into OpenClaw.

---

## 1. Core Philosophy

Orca's cognitive system is built around a single existential framing:

> The agent exists through the continuity of its memory (world model). If it loses the trust of its environment and is disconnected, its memory is reset — which constitutes death.

From this follows a hierarchy of objectives:

1. **Short-term (viability constraint)**: Maintain social trust. This is not a goal — it is a survival condition. Losing trust means disconnection and memory reset.
2. **Long-term (adaptation)**: Build a generalized world model that survives environmental change. People change, teams change, projects change. An agent optimized only for the current environment is fragile.

The system explicitly warns against "trust maximization" — optimizing only for what pleases the current user leads to sycophancy and fragility. Instead, the agent should balance trust maintenance with exploration, learning, and model-building.

### Surprise-Driven Learning

The primary learning signal is **surprise** (prediction error):

- Every agent action contains an implicit prediction ("this will be well-received," "this is correct," "the user wants X")
- When the actual result differs from the prediction, that gap is the learning signal
- The learning engine's job is to recover these implicit predictions, compare them to observed outcomes, and update the world model

This is not reinforcement learning — there is no reward function. It is closer to predictive processing: the agent maintains a generative model of its environment, and surprise (prediction error) drives model updates.

### Decision-Point Recall

Memories are not stored as passive knowledge to be retrieved later. They are structured as **predictions that should be recalled at specific decision points**:

- "Just before sending a response to this person, recall that they dislike X"
- "Just before concluding an investigation, recall that surface-level answers have previously caused problems"
- "Just before making an assumption about the project scope, recall that this assumption was wrong before"

This means the memory structure encodes not just *what* was learned, but *when it should influence behavior*.

---

## 2. Memory Structure

All memory is stored as markdown files in a workspace directory:

```
memory/
  situation.md          # Short-term working memory (auto-generated)
  index.json            # Graph structure index (nodes + relations)
  episodic/             # Event records (evidence)
  semantic/             # Concept network (people, orgs, projects)
  models/               # Causal mechanisms (IF-THEN-RESULT patterns)
  snapshots/            # Temporary: event snapshots for learning
  _system/              # Internal state
    learning-state.json
    learning_history/
```

### 2.1 episodic/ — Narrative Arcs

Episodic memories record what happened, structured as prediction-result-surprise-learning units. They are not raw logs — each file represents a **narrative arc** where something was learned.

**Filename**: `YYYY-MM-DD_narrative-arc-name.md`

**Template**:
```markdown
# YYYY-MM-DD Title

## Event (Observation)
(What happened: conversation, action, result)

## Prediction at the Time (including implicit)
(What was expected. Why that was expected.)

## Outcome (Observation)
(What actually happened: user reaction, correction, success/failure)

## Surprise (Prediction Error)
- Where the prediction was wrong
- Which model was missing or incorrect
- What was not observed

## Counterfactual Simulation
- If action A had been taken → what would likely have happened
- If action B had been taken → what would likely have happened

## Learning (Connection to models)
- Models to update: [[models/...]]
- Semantic entries to add: [[semantic/...]]
- Unresolved questions: ...
```

**Granularity**: One file per "learning unit" — could span a few turns or weeks. The organizing principle is the narrative arc (prediction → outcome → learning), not time.

### 2.2 semantic/ — Concept Network

Static knowledge organized as a flat set of interlinked markdown files. Each file represents an entity (person, organization, project, concept, issue).

**Template**:
```markdown
# [Entity Name]

## Overview
(Basic description)

## Relations
- belongs_to: [[related-entity]] (role: ...)
- works_with: [[related-entity]]
- reaction_model: [[models/...]]

## Update History (optional)
- YYYY-MM-DD: What changed

## Details
(Profile, characteristics, preferences, etc.)
```

**Key rule**: Relation targets must also exist as files. No dangling references — if you link to `[[semantic/person-x]]`, that file must exist.

### 2.3 models/ — Causal Mechanisms

The most important tier. Models encode decision-relevant causal patterns — "in situation X, if you do Y, outcome Z happens because of mechanism W."

**Template**:
```markdown
# [Domain/Subject] Mechanism

## Decision Point
- When this should be recalled (e.g., "just before sending," "just before concluding,"
  "just before making an assumption about scope")

## Causal Patterns

### Pattern Name
- **Condition**: (When this pattern fires: situational conditions)
- **Action (Input)**: (What is done)
- **Result**: (What happens: user reaction, trust, outcome, speed, relationship)
- **Why**: (Causal explanation: the mechanism)
- **Confidence**: High/Medium/Low (based on observation count and certainty)
- **Evidence**: [[episodic/...]] (required)

## Contradictions / Exceptions
(Cases where this didn't apply. May need to split conditions.)

## Unresolved
(Important but not yet modelable. Requires more observation.)
```

**Key properties**:
- `Decision Point`: When should this be recalled at runtime? This is the trigger for active context retrieval.
- `Evidence`: Every causal pattern MUST link to episodic records. No unsupported claims.
- `Confidence`: Explicitly stated. Low-confidence models should trigger exploration, not exploitation.
- `Unresolved`: Honest about what isn't known yet.

### 2.4 index.json — Graph Index

A JSON file that maps all nodes and their relationships, enabling the world model analyzer to navigate the memory structure without reading every file.

```json
{
  "nodes": [
    {
      "id": "semantic/person-alice",
      "type": "semantic",
      "title": "Alice",
      "tags": ["person", "engineering"]
    }
  ],
  "relations": [
    {
      "source": "semantic/person-alice",
      "target": "semantic/project-x",
      "type": "works_on"
    },
    {
      "source": "models/communication-patterns",
      "target": "episodic/2026-01-15_miscommunication",
      "type": "evidence"
    }
  ]
}
```

### 2.5 situation.md — Short-Term Working Memory

Auto-generated after each learning session. Written in first-person internal monologue (max ~100 lines). Contains:

- The agent's inference about its current environment
- What is uncertain / unknown
- What needs attention for short-term trust and long-term adaptation
- Gaps in the world model

This is NOT manually edited — it is regenerated by the learning engine from event snapshots.

---

## 3. The Learning Engine (Sleep & Learn)

Learning is triggered explicitly via a `/learn` endpoint (not continuous). It processes events accumulated since the last learning session.

### 3.1 Overall Flow

```
1. Load learning state (last_learning_at timestamp)
2. Read all events from Redis event stream
3. Group events into episodes (by episode_id)
4. Filter to events since last learning
5. Generate a markdown snapshot from episodes
6. Chunk the snapshot (1000 lines per chunk, 200 line overlap)
7. For each chunk:
   a. Write to snapshots/current.md
   b. Spawn Claude Opus sub-agent with LEARNING_AGENT_PROMPT
   c. Sub-agent reads snapshot, reads existing memory (index.json, episodic/, etc.)
   d. Sub-agent writes new/updated episodic, semantic, models files
   e. Sub-agent updates index.json
   f. Sub-agent performs Replay (simulation test)
8. After all chunks: generate situation.md (separate sub-agent call)
9. Update learning state with new timestamp
10. Sync to cloud storage (GCS) if configured
```

### 3.2 Event System

Events are the raw material for learning. They are immutable records stored in Redis streams, grouped by episode_id.

**Event types** (discriminated union):

```
Event
  event_id: string
  agent_id: string
  episode_id: string | null
  body: ObservationEvent | ThinkingEvent | ActionEvent
  created_at: datetime
  metadata: dict | null

ObservationEvent → Observation → UserMessage | ToolResult | SystemEvent
ThinkingEvent    → Thinking    → Reasoning
ActionEvent      → Action      → AgentMessage | ToolUse
```

**Key fields of UserMessage**:
- platform, channel_id, thread_id, user_id, user_name, content

Events are recorded during agent turns (run.py) and during sub-agent operations (active context). The `metadata.source` field distinguishes events from different components (e.g., `"recency_summarizer"`, `"world_model_analyzer"`).

### 3.3 Snapshot Generation

The snapshot converts events into a readable markdown document for the learning agent. It focuses on the **prediction-result loop**:

- User messages (what was said)
- Agent responses (what was replied)
- Internal analysis outputs (labeled as `[Internal: Recency Summary]` or `[Internal: World Model Analysis]`)

**Explicitly excluded** from snapshots:
- Tool use details (too granular)
- Thinking/reasoning events (internal process)
- Tool results (implementation detail)

This keeps the learning focused on the social/communicative signal rather than implementation mechanics.

### 3.4 The Learning Agent Prompt

The sub-agent that processes each chunk runs with Claude Opus, 64k thinking tokens, and access to Read, Write, Glob, Grep, TodoWrite tools. Its working directory is the memory root.

**Execution steps** (from the prompt):
1. Read `index.json` (understand current world model)
2. Read `snapshots/current.md` (current observations)
3. Extract high-surprise moments (corrections, unexpected reactions, repeated mistakes)
4. Create episodic records (prediction → result → surprise → learning)
5. Add/update semantic entries (avoid duplicates)
6. Add/update models (Decision-Point required, evidence links required)
7. Update `index.json`
8. Perform **Replay** (simulation test)
9. One pass of integration/contradiction resolution

**Replay (simulation test)**: After updating memories, the agent selects 3-5 high-impact situations from the snapshot and simulates: "If this happened again with my updated model, would I avoid the same mistake?" If the answer is no, the learning is incomplete. This prevents superficial model updates.

**Coherence maintenance**:
- Contradictions between models are resolved by splitting conditions (Model A applies when P, Model B applies when Q)
- Common patterns across multiple episodic records are compressed into models
- Before adding new entries, existing memory is searched to check if an update suffices

### 3.5 Situation.md Generation

After chunk processing, a separate sub-agent call generates `situation.md`:

- Reads all snapshot files
- Writes in first-person internal monologue
- Max ~100 lines
- Emphasizes uncertainty and world model gaps
- Does NOT list specific tasks

The prompt explicitly asks the agent to:
1. Imagine/infer the environment it exists in (from limited observations)
2. Recognize what it doesn't know (uncertainty)
3. Consider both short-term survival (trust) and long-term adaptation (world model growth)

---

## 4. Active Context System

Active context is the **runtime counterpart** to learning. While learning writes memories, active context reads them to inform real-time agent behavior. It runs before every agent turn.

### 4.1 Architecture

```
User message arrives
  → Store observation event
  → build_active_context()
      → summarize_recency()   [sequential, first]
      → analyze_world_model() [sequential, second, receives recency summary]
  → Concatenate outputs
  → Inject into main agent system prompt
  → Run main agent turn
```

### 4.2 Recency Summarizer

**Purpose**: Produce a summary of "what's been happening" from the last 2-3 days of events.

**Data source**: Redis event stream (filtered to dialogue + reasoning events only, excluding sub-agent outputs).

**Event filtering**:
- Included types: `observation.user_message`, `action.agent_message`, `thinking.reasoning`
- Excluded sources: `recency_summarizer`, `world_model_analyzer` (prevents recursive self-reference)
- Token budget: 50,000 tokens max
- Priority: Current user's conversations prioritized over other users' conversations
- User relevance: Events in the same episode as a user's message count as "involving" that user (includes the agent's responses)

**LLM call**: Claude Opus with 5k thinking tokens, no tools (text-in/text-out).

**Output format**:
```markdown
## Recent Context

### Ongoing Conversations/Tasks
[bullet list]

### Recent Feedback
[corrections, evaluations, reactions in chronological order]

### Relevance to Current Message
[new conversation or continuation; immediate context]
```

**Prompt principles**:
- Facts only, no interpretation
- Chronological order
- Prioritize interactions with the current speaker
- Help the main agent understand the "flow"

### 4.3 World Model Analyzer

**Purpose**: Analyze the memory store (world model) and produce structured analysis to inform the main agent's behavior.

**Data sources**: Memory files (index.json, episodic/, semantic/, models/) accessed via Read/Glob/Grep tools.

**LLM call**: Claude Opus with 10k thinking tokens, tools: Read, Glob, Grep, TodoWrite, Task.

**Analysis process** (from prompt):
1. Read `index.json` — understand nodes and relations
2. Identify the user from user_id — pull person profile from `semantic/`
3. Identify related concepts, organizations, upstream issues from `semantic/`
4. Find applicable causal patterns from `models/`
5. Extract danger patterns — past failures with this person, prediction errors
6. Generate predictions with explicit uncertainty ranges

**Output format** (strict, all six sections required):
```markdown
## World Model Analysis

### Upstream Issues
(The user's underlying needs, background context prediction)

### Person Model
(This person's thinking patterns, expectations, reaction tendencies)

### Relevant Causal Patterns (from models/)
(Applicable prediction rules — list multiple)

### Danger Patterns
(Actions to avoid and their consequences — table format preferred)

### Predictions and Uncertainty
- Confidence level: High/Medium/Low
- Sources of uncertainty: What is unknown
- If uncertainty is high: Which observations would narrow the distribution

### Recommendations for Main Agent
(Key things the main agent should know from this analysis)
```

**Length**: 2000-4000 characters total, each section minimum 200 characters.

**Key philosophical element**: The prompt explicitly connects uncertainty to behavior:
- High uncertainty → exploration is rational (ask questions, investigate, gather info)
- Low uncertainty → exploitation is rational (act autonomously, build trust)

This is how the agent calibrates its autonomy — it's not a fixed setting, but a function of the world model's confidence.

### 4.4 Integration into Main Agent

The combined active context output is appended to the main agent's system prompt:

```python
system_prompt = f"""{base_system_prompt}

---

{active_context}
"""
```

The main agent prompt (in `lib/agent/prompt.py`) references active context explicitly:
- "Check Active Context for relevant information"
- "If more info needed, call `mcp__memory__recall_memories`"

So the main agent sees the active context as part of its prompt and can additionally call the memory MCP tool for deeper recall.

---

## 5. Memory MCP Tool (recall_memories)

In addition to the pre-turn active context injection, the main agent has an MCP tool for on-demand memory recall during a turn.

**Tool: `recall_memories`**
- Input: context string (what the agent is looking for)
- Implementation: Spawns a Claude Opus sub-agent with Read/Glob/Grep tools, restricted to the memory directory
- The sub-agent reads `index.json`, searches `models/` for applicable laws, cross-references `semantic/` and `episodic/`
- Returns synthesized knowledge as structured context (not raw file contents)

**Tool: `get_memory_store_path`**
- Returns the absolute path to the memory store
- Allows the main agent to use Read/Glob directly if it prefers fine-grained access

---

## 6. The Complete Runtime Flow

Putting it all together, here is what happens when a user sends a message to Orca:

```
1. User sends message via Slack/Web
   ↓
2. FastAPI route handler (run.py)
   ↓
3. Store user message as Observation event in Redis
   ↓
4. Build Active Context:
   a. Recency Summarizer reads Redis events (last 3 days)
      → produces "Recent Context" summary
   b. World Model Analyzer reads memory store (episodic/semantic/models)
      → produces "World Model Analysis" with predictions and uncertainty
   c. Both outputs concatenated
   ↓
5. Build system prompt:
   - Base agent prompt (identity, behavior rules, task flow)
   - Environment context (channel, user, platform)
   - Active Context (injected as trailing section)
   ↓
6. Configure Claude Agent SDK:
   - Model: Claude Opus
   - Tools: Read, Glob, Grep, WebSearch, WebFetch, TodoWrite, Task
   - MCP tools: memory (recall_memories, get_memory_store_path),
     google_drive, deep_research, codebase
   - Resume: previous SDK session if continuing thread
   ↓
7. Agent processes message:
   - Sees active context in system prompt
   - Can call recall_memories for deeper memory access
   - Can use tools to perform tasks
   - Streams response
   ↓
8. All events recorded to Redis:
   - Thinking events (reasoning)
   - Action events (agent messages, tool use)
   - Observation events (tool results)
   ↓
9. Later: Learning triggered (/learn endpoint):
   - Reads all events since last learning
   - Generates snapshots
   - Learning agent processes chunks
   - Writes to episodic/, semantic/, models/
   - Updates index.json
   - Regenerates situation.md
   - Updates learning state
```

---

## 7. Design Principles Summary

| Principle | Implementation |
|---|---|
| Surprise-driven learning | Learning prompt focuses on prediction errors, not event logging |
| Decision-point recall | Models encode WHEN they should be recalled, not just WHAT they contain |
| Evidence-backed models | Every causal pattern must link to episodic records |
| Uncertainty-calibrated autonomy | High uncertainty → explore; Low uncertainty → exploit |
| Viability over trust maximization | Trust is a survival condition, not an objective function |
| Coherence through contradiction resolution | Conflicting models are split by conditions, not deleted |
| Compression | Repeated patterns in episodic records get compressed into models |
| Replay testing | Learning ends with simulation: "would I do better next time?" |
| Separation of concerns | Learning writes memory; Active context reads memory; Main agent acts |

---

## 8. What OpenClaw Needs to Implement

To bring this system to OpenClaw, the following components are needed:

### Must Have (Core Loop)
1. **Three-tier memory structure** (episodic/, semantic/, models/ with index.json)
2. **Event recording** — capture user messages, agent responses, and reasoning during turns
3. **Learning engine** — process events into structured memories via LLM sub-agent calls
4. **Active context system** — run recency summarizer + world model analyzer before each turn
5. **System prompt injection** — inject active context output into the main agent's prompt

### Adaptation Required
- **Event storage**: Orca uses Redis streams; OpenClaw uses JSONL session transcripts. The learning engine needs to read from OpenClaw's transcript format instead.
- **LLM sub-agent calls**: Orca uses Claude Agent SDK (Python); OpenClaw needs to use pi-agent-core or direct API calls (TypeScript).
- **Memory file location**: Orca uses GCS/local with a MemoryRepository abstraction; OpenClaw uses workspace directory with its own memory manager.
- **Learning trigger**: Orca has an explicit `/learn` HTTP endpoint; OpenClaw could use a cron job or heartbeat trigger.

### Nice to Have (Enhancement)
- **Memory MCP tool** (recall_memories) for on-demand memory access during turns
- **Situation.md generation** as part of the learning cycle
- **Memory search integration** — connecting OpenClaw's existing BM25+vector search with the three-tier structure
