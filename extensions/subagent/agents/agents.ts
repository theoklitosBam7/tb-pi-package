/**
 * Agent discovery and configuration
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";

export type AgentScope = "user" | "project" | "both";
export type SubagentThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export const DEFAULT_SUBAGENT_THINKING_LABEL = "child default (no explicit level passed)";

export function getSubagentThinkingLabel(thinking: SubagentThinkingLevel | undefined): string {
  return thinking ?? DEFAULT_SUBAGENT_THINKING_LABEL;
}

export function parseSubagentThinkingLevel(value: unknown): SubagentThinkingLevel | undefined {
  switch (value) {
    case "off":
    case "minimal":
    case "low":
    case "medium":
    case "high":
    case "xhigh":
    case "max":
      return value;
    default:
      return undefined;
  }
}

export interface AgentConfig {
  name: string;
  description: string;
  tools?: string[];
  /** Tools removed from the child's set. */
  excludeTools?: string[];
  /** Skills the child loads. An empty list loads none; undefined keeps Pi's discovery. */
  skills?: string[];
  model?: string;
  thinking?: SubagentThinkingLevel;
  configError?: string;
  subagentType?: string;
  systemPrompt: string;
  source: "user" | "project";
  filePath: string;
}

export interface AgentDiscoveryResult {
  agents: AgentConfig[];
  projectAgentsDir: string | null;
}

/** Split a comma-separated frontmatter value. An empty string gives an empty list. */
function parseNameList(value: unknown): string[] | undefined {
  if (typeof value !== "string") return undefined;
  return value
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}

function loadAgentsFromDir(dir: string, source: "user" | "project"): AgentConfig[] {
  const agents: AgentConfig[] = [];

  if (!fs.existsSync(dir)) {
    return agents;
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return agents;
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);

    // Recurse into subdirectories (real dirs or symlinks to dirs)
    if (isDirectory(fullPath)) {
      agents.push(...loadAgentsFromDir(fullPath, source));
      continue;
    }

    if (!entry.name.endsWith(".md")) continue;
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;

    let content: string;
    try {
      content = fs.readFileSync(fullPath, "utf-8");
    } catch {
      continue;
    }

    const { frontmatter, body } = parseFrontmatter<Record<string, string>>(content);

    if (!frontmatter.name || !frontmatter.description) {
      continue;
    }

    const tools = frontmatter.tools
      ?.split(",")
      .map((t: string) => t.trim())
      .filter(Boolean);
    const thinking = parseSubagentThinkingLevel(frontmatter.thinking);
    const configErrors = [
      frontmatter.thinking !== undefined && thinking === undefined
        ? `${fullPath}: thinking must be one of off, minimal, low, medium, high, xhigh, max.`
        : undefined,
      ...["skills", "exclude_tools"].map((field) => {
        const value: unknown = frontmatter[field];
        return value === undefined || value === null || typeof value === "string"
          ? undefined
          : `${fullPath}: ${field} must be a comma-separated string.`;
      }),
    ].filter((error) => error !== undefined);

    agents.push({
      name: frontmatter.name,
      description: frontmatter.description,
      tools: tools && tools.length > 0 ? tools : undefined,
      excludeTools: parseNameList(frontmatter.exclude_tools),
      skills: parseNameList(frontmatter.skills),
      model: frontmatter.model,
      thinking,
      configError: configErrors.length > 0 ? configErrors.join("; ") : undefined,
      subagentType: frontmatter.subagent_type,
      systemPrompt: body,
      source,
      filePath: fullPath,
    });
  }

  return agents;
}

function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function findNearestProjectAgentsDir(cwd: string): string | null {
  let currentDir = cwd;
  while (true) {
    const candidate = path.join(currentDir, ".pi", "agents");
    if (isDirectory(candidate)) return candidate;

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) return null;
    currentDir = parentDir;
  }
}

export function discoverAgents(cwd: string, scope: AgentScope): AgentDiscoveryResult {
  const userDir = path.join(getAgentDir(), "agents");
  const projectAgentsDir = findNearestProjectAgentsDir(cwd);

  const userAgents = scope === "project" ? [] : loadAgentsFromDir(userDir, "user");
  const projectAgents =
    scope === "user" || !projectAgentsDir ? [] : loadAgentsFromDir(projectAgentsDir, "project");

  const agentMap = new Map<string, AgentConfig>();

  if (scope === "both") {
    for (const agent of userAgents) agentMap.set(agent.name, agent);
    for (const agent of projectAgents) agentMap.set(agent.name, agent);
  } else if (scope === "user") {
    for (const agent of userAgents) agentMap.set(agent.name, agent);
  } else {
    for (const agent of projectAgents) agentMap.set(agent.name, agent);
  }

  return { agents: Array.from(agentMap.values()), projectAgentsDir };
}

export function formatAgentList(
  agents: AgentConfig[],
  maxItems: number,
): { text: string; remaining: number } {
  if (agents.length === 0) return { text: "none", remaining: 0 };
  const listed = agents.slice(0, maxItems);
  const remaining = agents.length - listed.length;
  return {
    text: listed
      .map((a) => {
        const type = a.subagentType ? ` [type:${a.subagentType}]` : "";
        return `${a.name} (${a.source})${type}: ${a.description}`;
      })
      .join("; "),
    remaining,
  };
}
