import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { getPackageDir } from "@earendil-works/pi-coding-agent";
import { isRecord } from "./is-record.js";
import type { SubagentTermination, WatchdogTermination } from "./result.js";
import { createRpcPeer } from "./rpc/rpc-peer.js";
import type { RunContext } from "./run-manager.js";

const STOP_GRACE_MS = 5_000;
const STOP_CLOSE_WAIT_MS = 1_000;
/** Longer than the full stop sequence, so a caller that waits this long sees the child's outcome. */
export const CHILD_STOP_TIMEOUT_MS = STOP_GRACE_MS + STOP_CLOSE_WAIT_MS + 1_000;
const MAX_STDOUT_LINE_LENGTH = 1024 * 1024;
const MAX_STDERR_LENGTH = 64 * 1024;

export interface WatchdogConfig {
  idleSeconds: number | null;
  toolSeconds: number | null;
  taskSeconds: number | null;
}

/** Child activity that the event handler reports to move the watchdog deadlines. */
export interface ChildActivity {
  progress(): void;
  /** Returns false when the tool call is already active. */
  toolStarted(toolId: string, name: string): boolean;
  toolUpdated(toolId: string, update: string): void;
  toolEnded(toolId: string): void;
}

export interface ChildProcessOptions {
  args: string[];
  cwd: string;
  signal: AbortSignal;
  watchdog: WatchdogConfig;
  /** Start of the task on the `performance.now()` clock. Model fallback attempts share it. */
  taskStartedAt: number;
  /** Controls the child over RPC. Without it, the child reads no stdin. */
  rpc?: {
    prompt: string;
    environment: Record<string, string>;
    registerControl: RunContext["registerControl"];
  };
  /** Receives each JSON object from stdout that is not an RPC response. */
  onEvent(event: Record<string, unknown>, activity: ChildActivity): void;
  /** Receives all stderr text, including text past the retention limit. */
  onStderr(text: string): void;
  /** Receives the stderr text to keep: bounded child output, RPC errors, and truncation notes. */
  appendStderr(text: string): void;
}

export interface ChildProcessOutcome {
  exitCode: number;
  /** Set when the watchdog or an abort stopped the child. */
  termination?: SubagentTermination;
}

function getPiInvocation(args: string[]): { command: string; args: string[] } {
  const packageDir = getPackageDir();
  const cliScript = path.join(packageDir, "dist", "cli.js");
  const bundledCliScript = path.join(packageDir, "dist", "bundle", "cli.js");
  const sourceCliScript = path.join(packageDir, "src", "cli.ts");
  const currentScript = process.argv[1];
  if (currentScript && fs.existsSync(currentScript)) {
    const resolvedScript = fs.realpathSync(currentScript);
    const isPiCli = [cliScript, bundledCliScript, sourceCliScript].some(
      (candidate) => fs.existsSync(candidate) && fs.realpathSync(candidate) === resolvedScript,
    );
    if (isPiCli) return { command: process.execPath, args: [currentScript, ...args] };
  }

  const execName = path.basename(process.execPath).toLowerCase();
  const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
  if (!isGenericRuntime) {
    return { command: process.execPath, args };
  }

  if (fs.existsSync(cliScript)) {
    return { command: process.execPath, args: [cliScript, ...args] };
  }

  return { command: "pi", args };
}

function sanitizeWatchdogToolName(name: string): string {
  return /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(name) ? name : "redacted";
}

function createWatchdog(options: {
  limits: WatchdogConfig;
  taskStartedAt: number;
  onExpire(termination: WatchdogTermination): void;
}): ChildActivity & { cancel(): void } {
  const { limits, taskStartedAt } = options;
  const runStartedAt = performance.now();
  let lastProgressAt = runStartedAt;
  const activeTools = new Map<string, { name: string; startedAt: number; update: string }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const cancel = () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  };

  const schedule = () => {
    if (stopped) return;
    if (timer !== undefined) clearTimeout(timer);
    const deadlines: Array<{
      deadline: WatchdogTermination["deadline"];
      dueAt: number;
      limitSeconds: number;
      toolId?: string;
    }> = [];
    if (limits.idleSeconds !== null)
      deadlines.push({
        deadline: "idle",
        dueAt: lastProgressAt + limits.idleSeconds * 1000,
        limitSeconds: limits.idleSeconds,
      });
    if (limits.taskSeconds !== null)
      deadlines.push({
        deadline: "task",
        dueAt: taskStartedAt + limits.taskSeconds * 1000,
        limitSeconds: limits.taskSeconds,
      });
    if (limits.toolSeconds !== null) {
      for (const [toolId, tool] of activeTools)
        deadlines.push({
          deadline: "tool",
          dueAt: tool.startedAt + limits.toolSeconds * 1000,
          limitSeconds: limits.toolSeconds,
          toolId,
        });
    }
    if (deadlines.length === 0) return;
    const priority = { task: 0, tool: 1, idle: 2 };
    deadlines.sort((a, b) => a.dueAt - b.dueAt || priority[a.deadline] - priority[b.deadline]);

    const expire = () => {
      const expiredAt = performance.now();
      const expired = deadlines.find((deadline) => deadline.dueAt <= expiredAt);
      if (!expired) return schedule();
      cancel();
      const active = expired.toolId
        ? activeTools.get(expired.toolId)
        : activeTools.values().next().value;
      const secondsSince = (time: number) => Math.max(0, Math.round((expiredAt - time) / 1000));
      options.onExpire({
        kind: "watchdog",
        deadline: expired.deadline,
        limitSeconds: expired.limitSeconds,
        elapsedSeconds: secondsSince(runStartedAt),
        ...(active
          ? {
              activeTool: sanitizeWatchdogToolName(active.name),
              toolElapsedSeconds: secondsSince(active.startedAt),
            }
          : {}),
        lastProgressAgeSeconds: secondsSince(lastProgressAt),
        cleanup: "unknown",
      });
    };
    timer = setTimeout(expire, Math.max(0, deadlines[0].dueAt - performance.now()));
  };

  const progress = () => {
    if (stopped) return;
    lastProgressAt = performance.now();
    schedule();
  };

  schedule();

  return {
    progress,
    toolStarted(toolId, name) {
      if (activeTools.has(toolId)) return false;
      activeTools.set(toolId, { name, startedAt: performance.now(), update: "" });
      progress();
      return true;
    },
    toolUpdated(toolId, update) {
      const tool = activeTools.get(toolId);
      const boundedUpdate = update.slice(-8_000);
      if (!tool || !boundedUpdate || boundedUpdate === tool.update) return;
      tool.update = boundedUpdate;
      progress();
    },
    toolEnded(toolId) {
      if (activeTools.delete(toolId)) progress();
    },
    cancel,
  };
}

/**
 * Run one Pi child process until it closes or its stop sequence ends.
 *
 * The watchdog, an abort, and an RPC failure all stop the child the same way: SIGTERM, then SIGKILL
 * after a grace period, then a bounded wait for `close`. The timers, the abort listener, and the RPC
 * control are released before the returned promise resolves.
 */
export function runChildProcess(options: ChildProcessOptions): Promise<ChildProcessOutcome> {
  const { signal, rpc } = options;
  return new Promise((resolve) => {
    const invocation = getPiInvocation(options.args);
    const childEnv = { ...process.env };
    delete childEnv.SUBAGENT_REPORT_SOCKET;
    delete childEnv.SUBAGENT_REPORT_TOKEN;
    delete childEnv.SUBAGENT_REPORT_RUN_ID;
    if (rpc) Object.assign(childEnv, rpc.environment, { SUBAGENT_MANAGED_CHILD: "1" });
    const proc = spawn(invocation.command, invocation.args, {
      cwd: options.cwd,
      shell: false,
      stdio: [rpc ? "pipe" : "ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      env: childEnv,
    });
    const rpcPeer =
      rpc && proc.stdin
        ? createRpcPeer({ stdin: proc.stdin, commandTimeoutMs: 10_000 })
        : undefined;

    let termination: SubagentTermination | undefined;
    let closed = false;
    let directChildExited = false;
    let rpcSettled = false;
    let rpcFailed = false;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    let settledExitTimer: ReturnType<typeof setTimeout> | undefined;
    let unregisterControl: (() => void) | undefined;

    const sendSignal = (signalName: NodeJS.Signals) => {
      // After the direct child exits, its process group ID can belong to another process.
      if (closed || directChildExited) return;
      if (process.platform !== "win32" && typeof proc.pid === "number" && proc.pid > 0) {
        try {
          process.kill(-proc.pid, signalName);
          return;
        } catch {
          // Fall back to the ChildProcess handle, which identifies this child.
        }
      }
      try {
        proc.kill(signalName);
      } catch {
        // Cleanup remains unknown when the operating system rejects a signal.
      }
    };

    // A second stop request sends SIGTERM again but keeps the first request's deadlines.
    const stop = () => {
      stopTimer ??= setTimeout(() => {
        stopTimer = setTimeout(() => finish(1), STOP_CLOSE_WAIT_MS);
        sendSignal("SIGKILL");
      }, STOP_GRACE_MS);
      sendSignal("SIGTERM");
    };

    const watchdog = createWatchdog({
      limits: options.watchdog,
      taskStartedAt: options.taskStartedAt,
      onExpire: (expired) => {
        termination = expired;
        stop();
      },
    });

    const onAbort = () => {
      if (termination) return;
      termination = { kind: "abort", cleanup: "unknown" };
      watchdog.cancel();
      stop();
    };

    const failRpc = (error: unknown) => {
      if (closed || termination || rpcFailed) return;
      rpcFailed = true;
      options.appendStderr(
        `\nRPC error: ${error instanceof Error ? error.message : String(error)}`,
      );
      stop();
    };

    const processLine = (line: string) => {
      if (!line.trim()) return;
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (!isRecord(event)) return;
      if (rpcPeer?.acceptLine(event) === "consumed") return;
      options.onEvent(event, watchdog);
    };

    const stdoutDecoder = new StringDecoder("utf8");
    let buffer = "";
    let discardingLine = false;
    let stdoutTruncated = false;
    const consumeStdout = (text: string) => {
      let offset = 0;
      while (offset < text.length) {
        const newline = text.indexOf("\n", offset);
        const end = newline === -1 ? text.length : newline;
        if (!discardingLine) {
          if (buffer.length + end - offset > MAX_STDOUT_LINE_LENGTH) {
            buffer = "";
            discardingLine = true;
            stdoutTruncated = true;
          } else {
            buffer += text.slice(offset, end);
          }
        }
        if (newline === -1) break;
        if (!discardingLine) processLine(buffer);
        buffer = "";
        discardingLine = false;
        offset = newline + 1;
      }
    };

    const stderrDecoder = new StringDecoder("utf8");
    let retainedStderrLength = 0;
    let stderrTruncated = false;
    const consumeStderr = (text: string) => {
      options.onStderr(text);
      if (stderrTruncated) return;
      const remaining = MAX_STDERR_LENGTH - retainedStderrLength;
      if (text.length <= remaining) {
        retainedStderrLength += text.length;
        options.appendStderr(text);
        return;
      }
      let prefix = text.slice(0, remaining);
      if (prefix.length > 0 && /[\uD800-\uDBFF]/.test(prefix[prefix.length - 1])) {
        prefix = prefix.slice(0, -1);
      }
      options.appendStderr(prefix);
      stderrTruncated = true;
    };

    const finish = (exitCode: number) => {
      if (closed) return;
      closed = true;
      watchdog.cancel();
      if (stopTimer !== undefined) clearTimeout(stopTimer);
      if (settledExitTimer !== undefined) clearTimeout(settledExitTimer);
      signal.removeEventListener("abort", onAbort);
      unregisterControl?.();
      rpcPeer?.close();
      consumeStderr(stderrDecoder.end());
      if (stderrTruncated) options.appendStderr("\n[stderr truncated]");
      if (stdoutTruncated) options.appendStderr("\n[stdout line truncated]");
      resolve({ exitCode, termination });
    };

    proc.stdout?.on("data", (data) => {
      if (closed) return;
      consumeStdout(typeof data === "string" ? data : stdoutDecoder.write(data));
    });
    proc.stderr?.on("data", (data) => {
      if (closed) return;
      consumeStderr(typeof data === "string" ? data : stderrDecoder.write(data));
    });
    proc.on("exit", () => {
      directChildExited = true;
    });
    proc.on("close", (code, signalName) => {
      if (closed) return;
      consumeStdout(stdoutDecoder.end());
      if (!discardingLine && buffer.trim()) processLine(buffer);
      if (rpc && (!rpcSettled || rpcFailed) && !termination) {
        options.appendStderr("\nRPC child exited before settlement.");
        finish(1);
        return;
      }
      finish(signalName ? 1 : (code ?? 1));
    });
    proc.on("error", () => {
      directChildExited = true;
      finish(1);
    });

    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });

    if (!rpc || !rpcPeer) return;
    unregisterControl = rpc.registerControl(async (message) => {
      await rpcPeer.send({ type: message.mode, message: message.content });
    });
    void rpcPeer
      .waitForSettled()
      .then(() => {
        rpcSettled = true;
        proc.stdin?.end();
        if (closed) return;
        settledExitTimer = setTimeout(
          () => failRpc(new Error("RPC child did not exit after settlement.")),
          STOP_GRACE_MS,
        );
      })
      .catch(failRpc);
    void rpcPeer
      .send({ type: "prompt", message: rpc.prompt })
      .then((response) => {
        if (isRecord(response.data) && response.data.disposition === "handled") {
          failRpc(new Error("RPC prompt was handled without starting a run."));
        }
      })
      .catch(failRpc);
  });
}
