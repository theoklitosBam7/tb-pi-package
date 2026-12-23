import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { discoverAgents } from "./agents.js";
import { resolveAgentOptions } from "./overrides.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("discoverAgents", () => {
  it("loads a thinking level from agent frontmatter", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-agents-"));
    temporaryDirectories.push(cwd);
    const agentsDir = path.join(cwd, ".pi", "agents");
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(
      path.join(agentsDir, "reviewer.md"),
      "---\nname: reviewer\ndescription: Reviews changes\nthinking: high\n---\nReview carefully.\n",
    );

    const result = discoverAgents(cwd, "project");

    expect(result.agents).toHaveLength(1);
    expect(result.agents[0]).toMatchObject({ name: "reviewer", thinking: "high" });
  });

  it("records an invalid thinking level as an agent configuration error", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-agents-"));
    temporaryDirectories.push(cwd);
    const agentsDir = path.join(cwd, ".pi", "agents");
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(
      path.join(agentsDir, "reviewer.md"),
      "---\nname: reviewer\ndescription: Reviews changes\nthinking: HIGH\n---\nReview carefully.\n",
    );

    const result = discoverAgents(cwd, "project");
    const agent = result.agents[0];

    expect(agent).toMatchObject({
      name: "reviewer",
      configError: `${agent.filePath}: thinking must be one of off, minimal, low, medium, high, xhigh, max.`,
    });
  });
});

describe("agent skills and excluded tools", () => {
  function loadAgent(frontmatter: string) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-agents-"));
    temporaryDirectories.push(cwd);
    const agentsDir = path.join(cwd, ".pi", "agents");
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(
      path.join(agentsDir, "worker.md"),
      `---\nname: worker\ndescription: Works\n${frontmatter}---\nWork.\n`,
    );
    return discoverAgents(cwd, "project").agents[0];
  }

  it("loads skill names and excluded tools from frontmatter", () => {
    expect(loadAgent("skills: tdd, web-search\nexclude_tools: agent, ask_user\n")).toMatchObject({
      skills: ["tdd", "web-search"],
      excludeTools: ["agent", "ask_user"],
    });
  });

  it("separates an empty skills list from an absent one", () => {
    expect(loadAgent('skills: ""\n').skills).toEqual([]);
    expect(loadAgent("").skills).toBeUndefined();
  });

  it.each(["skills", "exclude_tools"])("rejects a YAML list in %s", (field) => {
    const agent = loadAgent(`${field}:\n  - one\n`);
    expect(agent.configError).toBe(`${agent.filePath}: ${field} must be a comma-separated string.`);
  });
});

describe("packaged agents", () => {
  function loadPackagedAgents() {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-agents-"));
    temporaryDirectories.push(cwd);
    fs.mkdirSync(path.join(cwd, ".pi"));
    fs.cpSync(
      fileURLToPath(new URL("../../../agents", import.meta.url)),
      path.join(cwd, ".pi", "agents"),
      { recursive: true },
    );
    return discoverAgents(cwd, "project").agents;
  }

  it("do not offer delegation or user questions to agents with Pi's default tools", () => {
    for (const agent of loadPackagedAgents().filter(({ tools }) => tools === undefined)) {
      expect(agent.excludeTools, agent.name).toEqual([
        "agent",
        "agent_status",
        "agent_send",
        "agent_cancel",
        "list_agents",
        "ask_user",
      ]);
    }
  });

  it("never select the parent model by default", () => {
    const agents = loadPackagedAgents();

    expect(agents.map((agent) => agent.name).sort()).toEqual([
      "generalist",
      "implementer",
      "oracle",
      "researcher",
      "reviewer",
      "scout",
    ]);
    for (const agent of agents) {
      const options = resolveAgentOptions(agent, undefined, { parentModel: "parent/expensive" });
      expect(options.effectiveModelSource, agent.name).toBe("frontmatter");
    }
  });
});
