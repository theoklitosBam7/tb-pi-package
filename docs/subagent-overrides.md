# Subagent overrides

Set persistent overrides by agent name in Pi's global `settings.json`. Pi normally stores this file at `~/.pi/agent/settings.json`. If you configure a different agent directory, the extension reads `settings.json` from that directory instead.

```json
{
  "subagents": {
    "agentOverrides": {
      "researcher": {
        "model": "openai-codex/gpt-6-luna",
        "thinking": "medium",
        "systemPrompt": "Use primary sources and report unknowns."
      },
      "reviewer": {
        "model": "another-provider/model-1",
        "thinking": "xhigh",
        "tools": ["read", "rg"]
      }
    }
  }
}
```

Each override supports these fields:

| Field          | Type     | Behavior                                                                                            |
| -------------- | -------- | --------------------------------------------------------------------------------------------------- |
| `model`        | string   | Adds a model choice after the tool input and before agent frontmatter in the fallback order.        |
| `thinking`     | string   | Accepts `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`.                               |
| `tools`        | string[] | Replaces frontmatter tools. Use a non-empty list of names without commas or surrounding whitespace. |
| `excludeTools` | string[] | Replaces frontmatter `exclude_tools`. An empty list excludes no tools.                              |
| `skills`       | string[] | Replaces frontmatter `skills`. An empty list loads no skills.                                       |
| `systemPrompt` | string   | Replaces the agent's Markdown body. An empty string removes the agent-specific prompt.              |

The model order is tool input, settings override, agent frontmatter, then the parent model. Thinking uses the same order: tool input, settings override, frontmatter, then the parent's current level, including `off`. Explicit `model: "inherit"` and `thinking: "inherit"` use the parent values ahead of settings and frontmatter. Settings `tools` replaces frontmatter tools. If neither is set, Pi uses its default tools. By default, the extension tries the next model after a model or API-key failure. Set `modelFallback: "none"` on the tool call to disable model fallback. See [Subagent tool](subagent-tool.md) for per-item overrides. Pi limits the configured thinking level to what the selected model supports.

`systemPrompt` replaces only the agent-specific prompt. The child process still receives Pi's standard system prompt, context files, tool guidance, and the skills that `skills` allows.

Names in `excludeTools` and `skills` follow the same rules as `tools`: no commas or surrounding whitespace. If neither settings nor frontmatter sets `skills`, the child loads every skill Pi discovers.

The extension reads one settings snapshot at the start of each `agent` or `list_agents` call. File changes apply on the next call without `/reload`. Overrides match the resolved agent's exact name, including agents selected through `subagent_type`. Unknown agent names are ignored.

Invalid per-agent settings, invalid frontmatter values, or a skill that the parent session has not loaded stop the affected agent before it starts. `/agents` and `list_agents` show per-agent errors while listing other agents. A malformed `settings.json` prevents the listing. The commands report whether a settings prompt override is active, but do not print the prompt text.
