# Agent definitions

Agents are Markdown files with frontmatter. The `agent` tool, `list_agents`, and `/agents` read them from two locations:

- `~/.pi/agent/agents` holds user agents. They are available in every project.
- The nearest `.pi/agents` directory holds project agents. Pi walks up from the working directory to find it.

Both locations are searched recursively, including subdirectories. Only `.md` files load. Each file needs `name` and `description` in its frontmatter.

## Frontmatter

| Field           | Required | Behavior                                                                                                                                           |
| --------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`          | yes      | Agent name used by the `agent` tool and `/agents`.                                                                                                 |
| `description`   | yes      | Shown in agent listings.                                                                                                                           |
| `tools`         | no       | Comma-separated tool names, for example `read, rg`.                                                                                                |
| `exclude_tools` | no       | Comma-separated names of tools to remove from the agent's set.                                                                                     |
| `skills`        | no       | Comma-separated names of the only skills the agent loads. An empty string (`""`) loads none. Without it, the agent loads every skill Pi discovers. |
| `model`         | no       | Model as `provider/id`. Without it, the agent uses the parent's model.                                                                             |
| `thinking`      | no       | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`.                                                                                      |
| `subagent_type` | no       | Type label for selection through `subagent_type`.                                                                                                  |

The Markdown body below the frontmatter is the agent's system prompt. An invalid `thinking` value, a YAML list in `skills` or `exclude_tools`, or a skill that the parent session has not loaded stops that agent before it starts. `/agents` and `list_agents` show the error and still list the other agents. Settings overrides replace frontmatter values; see [Subagent overrides](subagent-overrides.md).

Every tool and skill adds text to each request the agent sends. Use `exclude_tools` for tools the agent must not use, such as `agent` or `ask_user`. Set `skills` only when you know which skills the agent needs, because it cannot see the others.

## Example

```md
---
name: reviewer
description: Reviews changes
tools: read, rg
thinking: high
---

Review changes for correctness and test coverage.
```

## Built-in agents

The package ships six agents in `agents/`. Each selects its own model and thinking level, so none of them uses the parent's model by default. Copy the files you want to `~/.pi/agent/agents`; a package update does not change your copies. Each agent has a role and a tool set:

| Agent         | Type             | Tools                                                       | Role                                                                        |
| ------------- | ---------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| `generalist`  | `generalist`     | Pi defaults, without delegation tools or `ask_user`         | Carries out a bounded task when no specialist fits                          |
| `oracle`      | `oracle`         | `read`, `rg`, `fd`, `ls`, `bash`, `web_search`, `web_fetch` | Advises on blockers and uncertain solutions                                 |
| `scout`       | `exploration`    | `read`, `rg`, `fd`, `ls`, `bash`                            | Maps files, execution paths, tests, constraints, and unknowns               |
| `researcher`  | `research`       | `read`, `rg`, `fd`, `ls`, `bash`, `web_search`, `web_fetch` | Answers external technical questions with traceable primary-source evidence |
| `implementer` | `implementation` | Pi defaults, without delegation tools or `ask_user`         | Implements a bounded task and reports tests and validation                  |
| `reviewer`    | `review`         | `read`, `rg`, `fd`, `ls`, `bash`                            | Independently reviews diffs, plans, solutions, and bounded code areas       |

The delegation tools are `agent`, `agent_status`, `agent_send`, `agent_cancel`, and `list_agents`.
