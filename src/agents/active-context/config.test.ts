import { describe, expect, it } from "vitest";
import { resolveActiveContextConfig } from "./config.js";
import type { OpenClawConfig } from "../../config/config.js";

describe("resolveActiveContextConfig", () => {
  it("returns defaults when no config provided", () => {
    const result = resolveActiveContextConfig(undefined, "main");
    expect(result.enabled).toBe(false);
    expect(result.recencyModel).toBe("anthropic/claude-sonnet-4-20250514");
    expect(result.analyzerModel).toBe("anthropic/claude-sonnet-4-20250514");
    expect(result.timeoutMs).toBe(30_000);
    expect(result.recencyDays).toBe(3);
    expect(result.recencyMaxTokens).toBe(50_000);
    expect(result.memoryMaxChars).toBe(30_000);
    expect(result.language).toBe("en");
  });

  it("applies global defaults", () => {
    const cfg = {
      agents: {
        defaults: {
          activeContext: {
            enabled: true,
            language: "ja" as const,
            timeoutMs: 20_000,
          },
        },
      },
    } as OpenClawConfig;

    const result = resolveActiveContextConfig(cfg, "main");
    expect(result.enabled).toBe(true);
    expect(result.language).toBe("ja");
    expect(result.timeoutMs).toBe(20_000);
    // Defaults still apply for unset fields
    expect(result.recencyDays).toBe(3);
  });

  it("applies per-agent overrides on top of global defaults", () => {
    const cfg = {
      agents: {
        defaults: {
          activeContext: {
            enabled: true,
            language: "ja" as const,
          },
        },
        list: [
          {
            id: "agent-1",
            activeContext: {
              language: "en" as const,
              timeoutMs: 15_000,
            },
          },
        ],
      },
    } as OpenClawConfig;

    const result = resolveActiveContextConfig(cfg, "agent-1");
    expect(result.enabled).toBe(true); // from global
    expect(result.language).toBe("en"); // overridden by agent
    expect(result.timeoutMs).toBe(15_000); // overridden by agent
  });

  it("ignores agent overrides for non-matching agentId", () => {
    const cfg = {
      agents: {
        defaults: {
          activeContext: {
            enabled: true,
          },
        },
        list: [
          {
            id: "agent-1",
            activeContext: {
              enabled: false,
            },
          },
        ],
      },
    } as OpenClawConfig;

    const result = resolveActiveContextConfig(cfg, "agent-2");
    expect(result.enabled).toBe(true); // global, not overridden
  });
});
