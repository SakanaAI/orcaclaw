/**
 * Learning trigger — decides when to run the Sleep & Learn engine.
 *
 * Listens to heartbeat events and triggers learning when appropriate.
 * Can also be called manually or from cron jobs.
 *
 * Trigger conditions (any of):
 * - Time since last learning exceeds threshold (default: 1 hour)
 * - Number of unlearned episodes exceeds threshold (default: 10)
 *
 * The trigger is non-blocking: it starts the learning process in the
 * background and returns immediately.
 */

import { createSubsystemLogger } from "../logging/subsystem.js";
import type { OpenClawConfig } from "../config/config.js";
import { SleepAndLearnEngine, resolveLearningConfig } from "./learning-engine.js";
import { EventStore } from "./event-store.js";
import { MemoryStore } from "./memory-store.js";

const log = createSubsystemLogger("learning-trigger");

// ---------------------------------------------------------------------------
// Trigger state (per agent)
// ---------------------------------------------------------------------------

const triggerState = new Map<
  string,
  {
    running: boolean;
    lastTriggeredAt: number;
  }
>();

// Default: trigger learning if 1 hour has passed since last learning
const DEFAULT_COOLDOWN_MS = 60 * 60 * 1000;
// Default: trigger learning if there are at least 5 unlearned episodes
const DEFAULT_EPISODE_THRESHOLD = 5;

// ---------------------------------------------------------------------------
// Main trigger
// ---------------------------------------------------------------------------

/**
 * Check if learning should run for this agent, and if so, start it.
 * Returns immediately — learning runs in the background.
 */
export async function triggerLearningIfNeeded(params: {
  agentId: string;
  workspaceDir: string;
  cfg?: OpenClawConfig;
  agentDir?: string;
  /** Override cooldown period in ms. */
  cooldownMs?: number;
  /** Override minimum unlearned episodes to trigger. */
  episodeThreshold?: number;
}): Promise<{ triggered: boolean; reason?: string }> {
  const {
    agentId,
    workspaceDir,
    cfg,
    agentDir,
    cooldownMs = DEFAULT_COOLDOWN_MS,
    episodeThreshold = DEFAULT_EPISODE_THRESHOLD,
  } = params;

  // Check if learning is enabled
  const config = resolveLearningConfig(cfg, agentId);
  if (!config.enabled) {
    return { triggered: false, reason: "learning disabled" };
  }

  // Check if already running
  const state = triggerState.get(agentId) ?? { running: false, lastTriggeredAt: 0 };
  if (state.running) {
    return { triggered: false, reason: "already running" };
  }

  // Check cooldown
  const timeSinceLastTrigger = Date.now() - state.lastTriggeredAt;
  if (timeSinceLastTrigger < cooldownMs) {
    return { triggered: false, reason: "cooldown" };
  }

  // Check if there are enough unlearned episodes
  const eventStore = new EventStore(agentId);
  const memoryStore = new MemoryStore(workspaceDir);
  const learningState = await memoryStore.readLearningState();
  const unlearnedEpisodes = await eventStore.getUnlearnedEpisodes(
    learningState.lastLearningEpisodeId,
  );

  if (unlearnedEpisodes.length < episodeThreshold) {
    return {
      triggered: false,
      reason: `only ${unlearnedEpisodes.length}/${episodeThreshold} unlearned episodes`,
    };
  }

  // Trigger learning in background
  state.running = true;
  state.lastTriggeredAt = Date.now();
  triggerState.set(agentId, state);

  log.info("Triggering Sleep & Learn", {
    agentId,
    unlearnedEpisodes: unlearnedEpisodes.length,
  });

  // Run in background (don't await)
  runLearningBackground(agentId, workspaceDir, config, cfg, agentDir).finally(() => {
    const s = triggerState.get(agentId);
    if (s) {
      s.running = false;
    }
  });

  return {
    triggered: true,
    reason: `${unlearnedEpisodes.length} unlearned episodes`,
  };
}

async function runLearningBackground(
  agentId: string,
  workspaceDir: string,
  config: ReturnType<typeof resolveLearningConfig>,
  cfg?: OpenClawConfig,
  agentDir?: string,
): Promise<void> {
  try {
    const engine = new SleepAndLearnEngine({
      agentId,
      workspaceDir,
      config,
      cfg,
      agentDir,
    });

    const outputs = await engine.evolve();

    // Log summary
    const done = outputs.find((o) => o.type === "done");
    if (done && done.type === "done") {
      log.info("Sleep & Learn completed", {
        agentId,
        memoriesCreated: done.memoriesCreated,
        durationSeconds: done.durationSeconds,
      });
    }

    const errors = outputs.filter((o) => o.type === "error");
    for (const err of errors) {
      if (err.type === "error") {
        log.warn(`Learning error: ${err.message}`, { agentId });
      }
    }
  } catch (err) {
    log.error(`Sleep & Learn failed: ${err}`, { agentId });
  }
}

/**
 * Check if learning is currently running for an agent.
 */
export function isLearningRunning(agentId: string): boolean {
  return triggerState.get(agentId)?.running ?? false;
}
