import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import type { UsageTotals, UsageTotalsWithTurns } from "../lib/usage.js";
import {
  formatInheritedModel,
  formatInlineReport,
  MAX_INLINE_REPORT_CHARS,
  sanitizeText,
} from "./presentation.js";
import { getSubagentThinkingLabel, type SubagentThinkingLevel } from "./agents/agents.js";

interface AbortableProcess {
  kill(signal: NodeJS.Signals): boolean;
}

export function installAbortHandler(options: {
  signal: AbortSignal;
  process: AbortableProcess;
  isClosed: () => boolean;
  timeoutMs?: number;
  onAbort?: () => void;
}): () => void {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutMs = options.timeoutMs ?? 5000;
  const abort = () => {
    options.onAbort?.();
    options.process.kill("SIGTERM");
    timeout = setTimeout(() => {
      if (!options.isClosed()) options.process.kill("SIGKILL");
    }, timeoutMs);
  };

  if (options.signal.aborted) abort();
  else options.signal.addEventListener("abort", abort, { once: true });

  return () => {
    if (timeout !== undefined) clearTimeout(timeout);
    options.signal.removeEventListener("abort", abort);
  };
}

export interface UsageStats extends UsageTotalsWithTurns {
  contextTokens: number;
}

export interface ResultDisplayItem {
  type: "toolCall";
  name: string;
  args: Record<string, unknown>;
}

export interface WatchdogTermination {
  kind: "watchdog";
  deadline: "idle" | "tool" | "task";
  limitSeconds: number;
  elapsedSeconds: number;
  activeTool?: string;
  toolElapsedSeconds?: number;
  lastProgressAgeSeconds: number;
  cleanup: "unknown";
}

export type SubagentTermination = WatchdogTermination | { kind: "abort"; cleanup: "unknown" };

export interface ModelProvenance {
  requested?: string;
  resolved: Array<string | null>;
  attempted: Array<string | null>;
  dispatch: string[];
  response: string[];
}

export function formatModelProvenance(provenance: ModelProvenance): string[] {
  return [
    `Requested selection: ${provenance.requested ?? "not specified"}`,
    `Resolved selections: ${provenance.resolved.map((model) => model ?? "child default").join(", ") || "none"}`,
    `Attempted selections: ${provenance.attempted.map((model) => model ?? "child default").join(", ") || "none"}`,
    `Observed dispatch: ${provenance.dispatch.join(", ") || "not observed"}`,
    `Provider response model ID: ${provenance.response.join(", ") || "not supplied by Pi"}`,
  ];
}

interface SingleResultData {
  agent: string;
  agentSource: "user" | "project" | "unknown";
  task: string;
  exitCode: number;
  messages: Message[];
  stderr: string;
  usage: UsageStats;
  descendantUsage?: UsageTotals;
  descendantRuns?: number;
  model?: string;
  /** True when the run used the parent model because nothing else selected a model. */
  modelInherited?: boolean;
  modelProvenance?: ModelProvenance;
  systemPromptOverridden?: boolean;
  stopReason?: string;
  errorMessage?: string;
  termination?: SubagentTermination;
  step?: number;
  outputPath?: string;
  displayItems?: ResultDisplayItem[];
  preview?: string;
}

export type ResultThinking =
  | { thinkingKind: "configured"; thinking: SubagentThinkingLevel }
  | { thinkingKind: "default"; thinking?: never }
  | { thinkingKind: "not-run"; thinking?: never };

export type SingleResult = SingleResultData & ResultThinking;

function sanitizeArtifactName(value: string): string {
  return value.replace(/[^\w.-]+/g, "_");
}

export function buildArtifactPath(options: {
  sessionFile: string;
  toolCallId: string;
  mode: "single" | "parallel" | "chain";
  index?: number;
  agent: string;
}): string {
  const sessionStem = path.basename(options.sessionFile, path.extname(options.sessionFile));
  const artifactDir = path.join(path.dirname(options.sessionFile), sessionStem);
  const index = options.index === undefined ? "" : `-${options.index.toString().padStart(2, "0")}`;
  const fileName = `${sanitizeArtifactName(options.toolCallId)}-${options.mode}${index}-${sanitizeArtifactName(options.agent)}.md`;
  return path.join(artifactDir, fileName);
}

function getResultSummaryStatus(
  result: Pick<SingleResult, "exitCode" | "stopReason" | "termination">,
): "completed" | "failed" | "aborted" | "timed out" {
  if (result.termination?.kind === "watchdog") return "timed out";
  if (result.stopReason === "aborted") return "aborted";
  return getResultStatus(result) === "completed" ? "completed" : "failed";
}

function formatResultThinking(result: SingleResult): string {
  switch (result.thinkingKind) {
    case "configured":
      return getSubagentThinkingLabel(result.thinking);
    case "default":
      return getSubagentThinkingLabel(undefined);
    case "not-run":
      return "not run";
    default: {
      const _exhaustive: never = result;
      return _exhaustive;
    }
  }
}

function formatArtifactMarkdown(options: {
  agent: string;
  status: "completed" | "failed" | "aborted" | "timed out";
  model?: string;
  modelProvenance?: ModelProvenance;
  thinkingLabel: string;
  exitCode: number;
  stopReason?: string;
  termination?: SubagentTermination;
  taskLabel: string;
  startedAt: string;
  finishedAt: string;
  output: string;
  errorMessage?: string;
  stderr?: string;
}): string {
  const lines = [
    "# Subagent result",
    "",
    `- Agent: ${options.agent}`,
    `- Status: ${options.status}`,
    `- Model: ${options.model ?? "unknown"}`,
    ...(options.modelProvenance
      ? formatModelProvenance(options.modelProvenance).map((line) => `- ${line}`)
      : []),
    `- Thinking: ${options.thinkingLabel}`,
    `- Exit code: ${options.exitCode}`,
    ...(options.stopReason ? [`- Stop reason: ${options.stopReason}`] : []),
    ...(options.termination?.kind === "watchdog"
      ? [
          `- Watchdog: ${options.termination.deadline} deadline (${options.termination.limitSeconds}s); cleanup ${options.termination.cleanup}`,
        ]
      : options.termination?.kind === "abort"
        ? ["- Cleanup: unknown"]
        : []),
    `- Task: ${options.taskLabel}`,
    `- Started: ${options.startedAt}`,
    `- Finished: ${options.finishedAt}`,
    "",
    "## Result",
    "",
    options.output || "(no output)",
    "",
  ];
  if (options.errorMessage || options.stderr) {
    lines.push("## Failure diagnostics", "");
    if (options.errorMessage) {
      lines.push("### Error message", "", options.errorMessage, "");
    }
    if (options.stderr) {
      lines.push("### Stderr", "", options.stderr, "");
    }
  }
  return lines.join("\n");
}

function getToolCallDisplayItems(messages: Message[]): ResultDisplayItem[] {
  const items: ResultDisplayItem[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.content) {
      if (part.type === "toolCall") {
        items.push({
          type: "toolCall",
          name: part.name,
          args: part.arguments,
        });
      }
    }
  }
  return items;
}

export function formatModelLabel(
  result: Pick<SingleResult, "model" | "modelInherited">,
): string | undefined {
  return result.model && result.modelInherited ? formatInheritedModel(result.model) : result.model;
}

export function getFinalOutput(messages: Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role === "assistant") {
      const text = msg.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n\n");
      if (text) return text;
    }
  }
  return "";
}

type SummaryResult = Pick<
  SingleResult,
  "exitCode" | "stopReason" | "termination" | "preview" | "model" | "modelInherited"
>;

export interface ParallelSummaryItem extends SummaryResult {
  agent: string;
  outputPath: string;
  report?: string;
}

function cleanupSummary(termination?: SubagentTermination): string {
  return termination?.kind === "abort" ? " Cleanup: unknown." : "";
}

function inheritedModelSummary(result: SummaryResult): string {
  return result.modelInherited ? ` Model: ${formatModelLabel(result)}.` : "";
}

function formatCompletedReport(
  result: SummaryResult,
  report: string | undefined,
  maxChars = MAX_INLINE_REPORT_CHARS,
): string | undefined {
  if (report === undefined || getResultStatus(result) !== "completed") return undefined;
  return formatInlineReport(report, maxChars);
}

function formatReportOrPath(
  result: SummaryResult,
  outputPath: string,
  inlineReport: string | undefined,
): string {
  if (inlineReport) return `Artifact: ${outputPath}\n${inlineReport}`;
  const readInstruction = `Read this file before continuing: ${outputPath}`;
  if (!result.preview || getResultStatus(result) !== "completed") return readInstruction;
  return `${readInstruction}\nPreview: ${sanitizeText(result.preview)}`;
}

export function formatSingleSummary(
  result: SummaryResult,
  outputPath: string,
  report?: string,
): string {
  const inlineReport = formatCompletedReport(result, report);
  const reportOrPath = formatReportOrPath(result, outputPath, inlineReport);
  return `Agent ${getResultSummaryStatus(result)}.${cleanupSummary(result.termination)}${inheritedModelSummary(result)} ${reportOrPath}`;
}

/** Only the last step can include its report. Earlier output already went to the next step. */
export function formatChainSummary(
  results: Array<SummaryResult & Pick<SingleResult, "outputPath">>,
  finalReport?: string,
): string {
  return results
    .map((result, index) => {
      const isFinal = index === results.length - 1;
      const reportOrPath = isFinal
        ? formatReportOrPath(result, result.outputPath!, formatCompletedReport(result, finalReport))
        : `Artifact: ${result.outputPath}`;
      const marker = isFinal ? " (final)" : "";
      return `Step ${index + 1} ${getResultSummaryStatus(result)}${marker}.${cleanupSummary(result.termination)}${inheritedModelSummary(result)} ${reportOrPath}`;
    })
    .join("\n");
}

export function formatParallelSummary(results: ParallelSummaryItem[]): string {
  const successCount = results.filter((result) => getResultStatus(result) === "completed").length;
  let remainingChars = MAX_INLINE_REPORT_CHARS;
  const lines = results.map((result) => {
    const inlineReport = formatCompletedReport(result, result.report, remainingChars);
    remainingChars -= inlineReport?.length ?? 0;
    const reportOrPath = formatReportOrPath(result, result.outputPath, inlineReport);
    return `[${result.agent}] ${getResultSummaryStatus(result)}.${cleanupSummary(result.termination)}${inheritedModelSummary(result)} ${reportOrPath}`;
  });
  return `Parallel: ${successCount}/${results.length} succeeded\n\n${lines.join("\n")}`;
}

export function getResultOutput(result: Pick<SingleResult, "messages" | "outputPath">): string {
  if (result.outputPath) {
    try {
      return fs.readFileSync(result.outputPath, "utf-8");
    } catch {
      return `Artifact unavailable: ${result.outputPath}`;
    }
  }
  return getFinalOutput(result.messages);
}

export function getResultStatus(
  result: Pick<SingleResult, "exitCode" | "stopReason" | "termination">,
): "running" | "completed" | "failed" {
  if (result.exitCode === -1) return "running";
  if (
    result.exitCode !== 0 ||
    result.stopReason === "error" ||
    result.stopReason === "aborted" ||
    result.termination?.kind === "watchdog"
  ) {
    return "failed";
  }
  return "completed";
}

export function isCompletedResult(result: Pick<SingleResult, "exitCode" | "stopReason">): boolean {
  return getResultStatus(result) === "completed";
}

const MAX_PREVIEW_CHARS = 400;
const MAX_STORED_STDERR_CHARS = 4_000;

function buildPreview(text: string): string {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3);
  const joined = lines.join("\n");
  return joined.length <= MAX_PREVIEW_CHARS ? joined : `${joined.slice(0, MAX_PREVIEW_CHARS - 1)}…`;
}

/**
 * Reduce a result to what a custom message needs: status facts, usage, artifact path, and a
 * short preview. Child tool history and model provenance stay in the artifact.
 */
export function slimResultForMessage(result: SingleResult): SingleResult {
  return {
    ...result,
    messages: [],
    stderr:
      result.stderr.length > MAX_STORED_STDERR_CHARS
        ? `${result.stderr.slice(0, MAX_STORED_STDERR_CHARS - 1)}…`
        : result.stderr,
    displayItems: undefined,
    modelProvenance: undefined,
  };
}

function getFailureDiagnostics(result: Pick<SingleResult, "errorMessage" | "stderr">): {
  errorMessage?: string;
  stderr?: string;
} {
  return {
    errorMessage: result.errorMessage || undefined,
    stderr: result.stderr || undefined,
  };
}

/** Write the artifact, move the result to its stored form, and return the text for the parent. */
export async function writeResultArtifact(options: {
  result: SingleResult;
  outputPath: string;
  taskLabel: string;
  startedAt: string;
}): Promise<string> {
  const { result, outputPath } = options;
  const status = getResultSummaryStatus(result);
  const finalOutput = getFinalOutput(result.messages);
  const displayItems = getToolCallDisplayItems(result.messages);
  const diagnostics = status === "completed" ? {} : getFailureDiagnostics(result);
  const markdown = formatArtifactMarkdown({
    agent: result.agent,
    status,
    model: formatModelLabel(result),
    modelProvenance: result.modelProvenance,
    thinkingLabel: formatResultThinking(result),
    exitCode: result.exitCode,
    stopReason: result.stopReason,
    termination: result.termination,
    taskLabel: options.taskLabel,
    startedAt: options.startedAt,
    finishedAt: new Date().toISOString(),
    output: finalOutput,
    ...diagnostics,
  });
  const artifactDir = path.dirname(outputPath);
  const tempPath = path.join(
    artifactDir,
    `.${path.basename(outputPath)}.${crypto.randomUUID()}.tmp`,
  );
  await fs.promises.mkdir(artifactDir, { recursive: true, mode: 0o700 });
  await withFileMutationQueue(outputPath, async () => {
    try {
      await fs.promises.writeFile(tempPath, markdown, { encoding: "utf-8", mode: 0o600 });
      await fs.promises.rename(tempPath, outputPath);
    } catch (error) {
      await fs.promises.rm(tempPath, { force: true });
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Unable to write subagent artifact ${outputPath}: ${message}`);
    }
  });
  result.outputPath = outputPath;
  result.displayItems = displayItems;
  result.messages = [];
  const diagnosticText = [diagnostics.errorMessage, diagnostics.stderr]
    .filter(Boolean)
    .join("\n\n");
  result.preview = buildPreview(finalOutput || diagnosticText);
  const report = finalOutput || diagnosticText || "(no output)";
  return result.stopReason === "length"
    ? `${report}\n\n[The report stopped at the model's output token limit.]`
    : report;
}
