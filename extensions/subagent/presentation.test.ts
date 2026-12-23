import { describe, expect, it } from "vitest";
import type { RunSnapshot } from "./run-manager.js";
import {
  formatCancelReport,
  formatLaunchReport,
  formatMissingRunCard,
  formatReportNotification,
  formatRunState,
  formatSendReport,
  formatStatusCard,
  formatStatusList,
  formatTerminalReport,
  formatUsage,
  MAX_STATUS_CHARS,
  sanitizeText,
  shortPath,
  shortRunId,
  statusColor,
  toRunSummary,
  reportBody,
} from "./presentation.js";

const COMPLETED_RUN_ID = "1063e371-3864-4f21-91d9-1e47886f4236";
const RUNNING_RUN_ID = "54d1769e-0f64-4e57-8ff1-7b0c9a2e5d11";
const ARTIFACT_PATH =
  "/home/tester/.pi/agent/sessions/--home-tester-dev-example-project--/2026-11-07T15-57-58-591Z_01a1b6bb/2026-11-07T15-57-58-591Z_01a1b6bb-call_5195-single-generalist.md";

const usage = {
  input: 52_340,
  output: 6_120,
  cacheRead: 326_000,
  cacheWrite: 0,
  cost: 0.0115,
  contextTokens: 58_460,
  turns: 13,
};

function completedRun(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return {
    id: COMPLETED_RUN_ID,
    agent: "generalist",
    task: "Implement documentation phase 7 only.",
    state: {
      kind: "completed",
      result: {
        status: "completed",
        artifactPath: ARTIFACT_PATH,
        value: {
          usage,
          messages: [],
          displayItems: [{ type: "toolCall", name: "read", args: { path: "/tmp/input.ts" } }],
          modelProvenance: {
            requested: "inherit",
            resolved: [],
            attempted: [],
            dispatch: [],
            response: [],
          },
          preview: "Documentation phase 7 is complete.",
        },
      },
    },
    reports: ["Discovery complete: the repo has a mature inspector store."],
    messages: [
      {
        id: "message-1",
        content: "Include the token refresh path",
        mode: "steer",
        outcome: "accepted-by-child",
      },
    ],
    ...overrides,
  };
}

function runningRun(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return {
    id: RUNNING_RUN_ID,
    agent: "implementer",
    task: "Implement phase 5 lifecycle wiring only.",
    state: { kind: "running" },
    reports: ["Reading the lifecycle module.", "Wiring the queued state."],
    messages: [],
    ...overrides,
  };
}

describe("shortRunId", () => {
  it("keeps the first eight characters of a run UUID", () => {
    expect(shortRunId(COMPLETED_RUN_ID)).toBe("1063e371");
  });

  it("leaves a short identifier unchanged", () => {
    expect(shortRunId("run-1")).toBe("run-1");
  });
});

describe("shortPath", () => {
  it("uses a tilde for the home directory", () => {
    expect(shortPath("/opt/pi/agent/sessions/a.md", { home: "/home/tester" })).toBe(
      "/opt/pi/agent/sessions/a.md",
    );
    expect(shortPath("/home/tester/.pi/agent/sessions/a.md", { home: "/home/tester" })).toBe(
      "~/.pi/agent/sessions/a.md",
    );
  });

  it("elides the middle of a long path within the width limit", () => {
    const shortened = shortPath(ARTIFACT_PATH, { home: "/home/tester", maxWidth: 48 });
    expect(shortened.length).toBeLessThanOrEqual(48);
    expect(shortened.startsWith("~/.pi/")).toBe(true);
    expect(shortened.endsWith(".md")).toBe(true);
    expect(shortened).toContain("...");
  });

  it("keeps a path that already fits", () => {
    expect(shortPath("~/.pi/a.md", { home: "/home/tester", maxWidth: 48 })).toBe("~/.pi/a.md");
  });
});

describe("sanitizeText", () => {
  it("removes ANSI escapes and control characters but keeps line breaks", () => {
    const text = sanitizeText("\u001b[31mred\u001b[0m\u0007 line\nnext\tcell");
    expect(text).toBe("red line\nnext\tcell");
  });
});

describe("formatRunState", () => {
  it.each([
    ["completed", "✓ completed"],
    ["running", "⏳ running"],
    ["timed out", "✗ timed out"],
    ["failed", "✗ failed"],
    ["aborted", "■ aborted"],
  ])("labels %s with a status marker", (status, expected) => {
    expect(formatRunState(status as never)).toBe(expected);
  });
});

describe("statusColor", () => {
  it("shares one status presentation with the symbol", () => {
    expect(statusColor("completed")).toBe("success");
    expect(statusColor("running")).toBe("warning");
    expect(statusColor("timed out")).toBe("error");
  });
});

describe("formatUsage", () => {
  it("renders turns, tokens, cache reads, and cost compactly", () => {
    expect(formatUsage(usage)).toBe("13 turns ↑52k ↓6.1k R326k $0.0115");
  });

  it("returns an empty string when there is no usage", () => {
    expect(
      formatUsage({
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        cost: 0,
      }),
    ).toBe("");
  });
});

describe("toRunSummary", () => {
  it("drops child tool history and model provenance", () => {
    const summary = toRunSummary(completedRun());
    expect(summary.status).toBe("completed");
    expect(summary.artifactPath).toBe(ARTIFACT_PATH);
    expect(summary.usage).toMatchObject({ turns: 13, cost: 0.0115 });
    expect(summary.preview).toBe("Documentation phase 7 is complete.");
    expect(JSON.stringify(summary)).not.toContain("displayItems");
    expect(JSON.stringify(summary)).not.toContain("modelProvenance");
    expect(JSON.stringify(summary)).not.toContain("toolCall");
  });

  it("reports the active state of a running run", () => {
    const summary = toRunSummary(runningRun());
    expect(summary.status).toBe("running");
    expect(summary.artifactPath).toBeUndefined();
    expect(summary.reportCount).toBe(2);
  });

  it("caps stored report text and records how many reports exist", () => {
    const longReports = Array.from({ length: 20 }, () => "x".repeat(1_000));
    const summary = toRunSummary(runningRun({ reports: longReports }));
    expect(summary.reportCount).toBe(20);
    expect(summary.reports.length).toBeLessThan(20);
    expect(summary.reports.join("").length).toBeLessThanOrEqual(2_000);
  });
});

describe("reportBody", () => {
  it("removes the notification header from a report", () => {
    expect(reportBody(`Subagent scout report (run ${COMPLETED_RUN_ID}):\nBody text`)).toBe(
      "Body text",
    );
  });

  it.each([
    [true, true],
    [false, false],
  ])("asks for a reply only when the report needs one: %s", (needsReply, asksForReply) => {
    const text = formatReportNotification({
      agent: "scout",
      runId: COMPLETED_RUN_ID,
      content: "Which parser should I map?",
      needsReply,
    });
    expect(text.includes("agent_send")).toBe(asksForReply);
    expect(text).toContain(COMPLETED_RUN_ID);
    expect(reportBody(text)).toBe("Which parser should I map?");
  });

  it("leaves text without a notification header unchanged", () => {
    expect(reportBody("Body text")).toBe("Body text");
  });
});

describe("formatStatusList", () => {
  it("lists the full run ID, state, task, and artifact path", () => {
    const text = formatStatusList([toRunSummary(completedRun()), toRunSummary(runningRun())]);
    expect(text).toContain(COMPLETED_RUN_ID);
    expect(text).toContain(RUNNING_RUN_ID);
    expect(text).toContain("✓ completed");
    expect(text).toContain("⏳ running");
    expect(text).toContain("Implement documentation phase 7 only.");
    expect(text).toContain(ARTIFACT_PATH);
    expect(text).toContain("2 reports");
    expect(text).toContain("13 turns");
    expect(text).toContain("Documentation phase 7 is complete.");
  });

  it("does not leak the transport payload", () => {
    const text = formatStatusList([toRunSummary(completedRun())]);
    expect(text).not.toContain("displayItems");
    expect(text).not.toContain("modelProvenance");
    expect(text).not.toContain('"value"');
  });

  it("keeps a fourteen-run report within the cap", () => {
    const runs = Array.from({ length: 14 }, (_, index) =>
      toRunSummary(
        completedRun({
          id: `${index.toString(16).padStart(8, "0")}-3864-4f21-91d9-1e47886f4236`,
          task: "Implement documentation phase 7 only. ".repeat(10),
          reports: Array.from({ length: 20 }, () => "Report text ".repeat(100)),
        }),
      ),
    );
    const text = formatStatusList(runs);
    expect(text.length).toBeLessThanOrEqual(MAX_STATUS_CHARS);
    expect(text).toContain("more runs omitted");
  });

  it("states clearly when there are no runs", () => {
    expect(formatStatusList([])).toBe("No asynchronous runs in this session.");
  });

  it("counts failed runs in the list summary", () => {
    const failed = toRunSummary({
      ...runningRun(),
      id: "9f1c2d3e-0f64-4e57-8ff1-7b0c9a2e5d11",
      state: { kind: "failed", error: "Child exited" },
    });
    expect(formatStatusList([toRunSummary(completedRun()), failed])).toContain(
      "2 runs (0 active, 1 completed, 1 failed)",
    );
  });
});

describe("formatStatusCard", () => {
  it("shows the run fields, reports, and message outcomes", () => {
    const text = formatStatusCard(toRunSummary(completedRun()));
    expect(text).toContain(COMPLETED_RUN_ID);
    expect(text).toContain("Agent: generalist");
    expect(text).toContain("State: ✓ completed");
    expect(text).toContain("Artifact: " + ARTIFACT_PATH);
    expect(text).toContain("Reports (1):");
    expect(text).toContain("Discovery complete");
    expect(text).toContain("message-1 steer accepted-by-child");
  });

  it("caps a single-run card and keeps the truncation notice", () => {
    const run = toRunSummary(
      completedRun({
        task: "Review ".repeat(100),
        reports: Array.from({ length: 20 }, () => "Report text ".repeat(100)),
        messages: Array.from({ length: 8 }, (_, index) => ({
          id: `message-${index + 1}`,
          mode: "steer" as const,
          outcome: "accepted-by-child" as const,
          content: "Message text ".repeat(50),
        })),
      }),
    );
    const text = formatStatusCard(run);
    expect(text.length).toBeLessThanOrEqual(MAX_STATUS_CHARS);
    expect(text).toContain("output truncated");
    expect(text).toContain(ARTIFACT_PATH);
  });

  it("flags a partially truncated report in the card", () => {
    const run = toRunSummary(
      completedRun({
        reports: ["Short report.", "x".repeat(3_000)],
      }),
    );
    expect(run.reportsTruncated).toBe(true);
    const text = formatStatusCard(run);
    expect(text).toContain("report text truncated");
    expect(text).toContain("The full text is in the report notification.");
  });

  it("does not flag reports that fit", () => {
    const run = toRunSummary(completedRun());
    expect(run.reportsTruncated).toBe(false);
    const text = formatStatusCard(run);
    expect(text).not.toContain("report text truncated");
  });

  it("flags truncated message content", () => {
    const run = toRunSummary(
      runningRun({
        messages: [
          {
            id: "message-1",
            mode: "steer",
            outcome: "accepted-by-child",
            content: "y".repeat(400),
          },
        ],
      }),
    );
    expect(run.messagesTruncated).toBe(true);
    expect(formatStatusCard(run)).toContain("message text truncated");
  });

  it("describes a running run without an artifact", () => {
    const text = formatStatusCard(toRunSummary(runningRun()));
    expect(text).toContain("State: ⏳ running");
    expect(text).toContain("Artifact: none yet");
  });
});

describe("formatLaunchReport", () => {
  it("lists each started run once and tells the parent how to check progress", () => {
    const text = formatLaunchReport([toRunSummary(runningRun()), toRunSummary(completedRun())]);
    expect(text).toContain("Started 2 asynchronous runs.");
    expect(text).toContain(`- implementer: ${RUNNING_RUN_ID} (running)`);
    expect(text).toContain(`- generalist: ${COMPLETED_RUN_ID} (completed)`);
    expect(text).toContain("Use agent_status to check progress.");
  });
});

describe("formatSendReport", () => {
  it("reports an accepted message", () => {
    expect(
      formatSendReport({
        runId: "1063e371-3864-4f21-91d9-1e47886f4236",
        mode: "steer",
        result: { kind: "accepted", messageId: "message-3", outcome: "pending" },
      }),
    ).toBe(
      "Message message-3 accepted (steer → 1063e371-3864-4f21-91d9-1e47886f4236). Delivery is pending.",
    );
  });

  it("explains a rejection reason", () => {
    expect(
      formatSendReport({
        runId: "1063e371-3864-4f21-91d9-1e47886f4236",
        mode: "follow_up",
        result: { kind: "rejected", reason: "terminal" },
      }),
    ).toBe("Message rejected: run 1063e371-3864-4f21-91d9-1e47886f4236 is already terminal.");
  });
});

describe("formatCancelReport", () => {
  it("reports a successful cancellation", () => {
    expect(formatCancelReport("1063e371-3864-4f21-91d9-1e47886f4236", true)).toBe(
      "Run 1063e371-3864-4f21-91d9-1e47886f4236 canceled.",
    );
  });

  it("reports a cancellation that did not apply", () => {
    expect(formatCancelReport("1063e371-3864-4f21-91d9-1e47886f4236", false)).toBe(
      "Run 1063e371-3864-4f21-91d9-1e47886f4236 could not be canceled: not found or already terminal.",
    );
  });
});

describe("formatTerminalReport", () => {
  it("names the run ID once and includes the artifact, usage, and other-run counts", () => {
    const text = formatTerminalReport({
      run: toRunSummary(completedRun()),
      otherRuns: { active: 3, completed: 11, failed: 0 },
    });
    expect(text.match(new RegExp(COMPLETED_RUN_ID, "g"))?.length).toBe(1);
    expect(text).toContain("✓ subagent generalist completed");
    expect(text).toContain("Artifact  " + ARTIFACT_PATH);
    expect(text).toContain("13 turns");
    expect(text).toContain("Other runs: 3 active, 11 completed");
  });

  it("includes a completed report and points to the artifact when it is too long", () => {
    const otherRuns = { active: 0, completed: 0, failed: 0 };
    const run = toRunSummary(completedRun());

    expect(formatTerminalReport({ run, otherRuns, report: "All checks pass." })).toContain(
      "<subagent_report>\nAll checks pass.\n</subagent_report>",
    );

    const long = formatTerminalReport({ run, otherRuns, report: "x".repeat(16_001) });
    expect(long).not.toContain("xxx");
    expect(long).toContain("Read the artifact before continuing.");
    expect(long).toContain("Documentation phase 7 is complete.");
  });

  it("names the model only when the run inherited it from the parent", () => {
    const otherRuns = { active: 0, completed: 0, failed: 0 };
    const report = (value: Record<string, unknown>) =>
      formatTerminalReport({
        run: toRunSummary(
          completedRun({ state: { kind: "completed", result: { status: "completed", value } } }),
        ),
        otherRuns,
      });

    expect(report({ model: "openai/gpt-5", modelInherited: true })).toContain(
      "openai/gpt-5 (inherited from the parent)",
    );
    expect(report({ model: "openai/gpt-5" })).not.toContain("openai/gpt-5");
  });

  it("omits the other-run line when the run is the only one", () => {
    const text = formatTerminalReport({
      run: toRunSummary(completedRun()),
      otherRuns: { active: 0, completed: 0, failed: 0 },
    });
    expect(text).not.toContain("Other runs:");
  });
});

describe("formatMissingRunCard", () => {
  it("renders a missing run as a status card", () => {
    expect(formatMissingRunCard("run-missing")).toBe(
      "agent_status: run-missing\nState: ✗ not found",
    );
    expect(formatMissingRunCard(COMPLETED_RUN_ID)).toContain(`agent_status: ${COMPLETED_RUN_ID}`);
  });
});

describe("formatTerminalReport failure safety", () => {
  it("does not repeat a failure message that embeds the artifact path", () => {
    const run = {
      ...toRunSummary(completedRun()),
      status: "failed" as const,
      artifactPath: undefined,
      error: `Unable to write subagent artifact ${ARTIFACT_PATH}: EISDIR`,
    };
    const text = formatTerminalReport({
      run,
      otherRuns: { active: 0, completed: 0, failed: 1 },
    });
    expect(text).not.toContain(ARTIFACT_PATH);
    expect(text).toContain("failed");
  });
});

describe("compact status formatting", () => {
  it("shortens run IDs and paths for the transcript but not for the model", () => {
    const summary = toRunSummary(completedRun());
    const forModel = formatStatusList([summary]);
    const forDisplay = formatStatusList([summary], { compact: true });

    expect(forModel).toContain(COMPLETED_RUN_ID);
    expect(forModel).toContain(ARTIFACT_PATH);
    expect(forDisplay).not.toContain(COMPLETED_RUN_ID);
    expect(forDisplay).toContain("1063e371");
    expect(forDisplay).not.toContain(ARTIFACT_PATH);
  });

  it("shortens the run ID and path in a single run card", () => {
    const summary = toRunSummary(completedRun());
    const forDisplay = formatStatusCard(summary, { compact: true });
    expect(forDisplay).toContain("agent_status: 1063e371");
    expect(forDisplay).not.toContain(ARTIFACT_PATH);
  });
});
