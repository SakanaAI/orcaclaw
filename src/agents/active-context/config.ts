/**
 * Active Context configuration resolution.
 *
 * Merges global defaults with per-agent overrides and applies sensible
 * fallback values for any unset fields.
 */

import type { OpenClawConfig } from "../../config/config.js";
import type { ActiveContextConfig } from "../../config/types.agent-defaults.js";

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEFAULT_ACTIVE_CONTEXT_CONFIG: Required<ActiveContextConfig> = {
  enabled: false,
  recencyModel: "anthropic/claude-sonnet-4-20250514",
  analyzerModel: "anthropic/claude-sonnet-4-20250514",
  timeoutMs: 30_000,
  recencyDays: 3,
  recencyMaxTokens: 50_000,
  memoryMaxChars: 30_000,
  language: "en",
};

export type ResolvedActiveContextConfig = Required<ActiveContextConfig>;

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/**
 * Resolve active context config by merging:
 * 1. Hardcoded defaults
 * 2. Global `agents.defaults.activeContext`
 * 3. Per-agent `agents.list[].activeContext`
 */
export function resolveActiveContextConfig(
  cfg: OpenClawConfig | undefined,
  agentId: string,
): ResolvedActiveContextConfig {
  const globalDefaults = cfg?.agents?.defaults?.activeContext ?? {};
  const agentList = cfg?.agents?.list ?? [];
  const agentEntry = agentList.find((a) => a.id === agentId);
  const agentOverrides = agentEntry?.activeContext ?? {};

  return {
    ...DEFAULT_ACTIVE_CONTEXT_CONFIG,
    ...globalDefaults,
    ...agentOverrides,
  };
}
