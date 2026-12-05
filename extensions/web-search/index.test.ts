import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import extension from "./index.js";
import { guardedRequest, GuardedRequestError } from "./guardedRequest.js";

vi.mock("./guardedRequest.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./guardedRequest.js")>()),
  guardedRequest: vi.fn(),
}));

beforeEach(() => {
  vi.stubEnv("EXA_API_KEY", "test-exa-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function exaResponse(body: unknown) {
  return {
    url: "https://api.exa.ai/search",
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(body),
    downloadTruncated: false,
  };
}

type RegisteredTool = Pick<ToolDefinition, "execute">;

function tools(): Record<string, RegisteredTool> {
  const registered: Record<string, RegisteredTool> = {};
  extension({
    registerTool(tool) {
      registered[tool.name] = tool;
    },
  });
  return registered;
}

async function run(
  tool: RegisteredTool,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<AgentToolResult<unknown>> {
  // The registered tools do not use ctx. Call with the arguments under test, then check the result.
  const result: unknown = await Reflect.apply(tool.execute, undefined, ["test", params, signal]);
  if (
    typeof result !== "object" ||
    result === null ||
    !("content" in result) ||
    !Array.isArray(result.content) ||
    !result.content.every(
      (item: unknown) =>
        typeof item === "object" &&
        item !== null &&
        "type" in item &&
        item.type === "text" &&
        "text" in item &&
        typeof item.text === "string",
    )
  ) {
    throw new Error("Expected text tool result");
  }
  return { content: result.content, details: "details" in result ? result.details : undefined };
}

function resultText(result: AgentToolResult<unknown>): string {
  const content = result.content[0];
  if (!content || content.type !== "text") throw new Error("Expected text result");
  return content.text;
}

describe("web-search tool execution", () => {
  it("rejects invalid arguments before sending a request", async () => {
    vi.mocked(guardedRequest).mockClear();
    const { web_search, web_fetch } = tools();
    for (const value of [0, -1, 1.5, 21, NaN, Infinity]) {
      await expect(run(web_search, { query: "test", max_results: value })).rejects.toThrow();
    }
    for (const value of [0, -1, 1.5, 200001, NaN, Infinity]) {
      await expect(
        run(web_fetch, { url: "https://example.com", max_length: value }),
      ).rejects.toThrow();
    }
    for (const value of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(run(web_fetch, { url: "https://example.com", offset: value })).rejects.toThrow();
    }
    await expect(run(web_search, { query: "  " })).rejects.toThrow();
    await expect(run(web_fetch, { url: "file:///etc/passwd" })).rejects.toThrow();
    expect(guardedRequest).not.toHaveBeenCalled();
  });

  it("searches Exa and maps the first highlight to the snippet", async () => {
    vi.mocked(guardedRequest)
      .mockReset()
      .mockResolvedValueOnce(
        exaResponse({
          results: [
            {
              title: "First",
              url: "https://example.com/1",
              highlights: ["Top highlight", "Second highlight"],
              text: "Ignored text",
            },
            { title: "Second", url: "https://example.com/2", text: "Page text" },
          ],
        }),
      );
    const result = await run(tools().web_search, { query: "  example ", max_results: 3 });
    expect(guardedRequest).toHaveBeenCalledWith("https://api.exa.ai/search", {
      signal: undefined,
      maxBytes: 1048576,
      allowedHosts: ["api.exa.ai"],
      headers: { "x-api-key": "test-exa-key" },
      json: {
        query: "example",
        type: "auto",
        numResults: 3,
        contents: { highlights: { maxCharacters: 500 } },
      },
    });
    expect(result.details).toEqual({
      query: "example",
      results: [
        { title: "First", url: "https://example.com/1", snippet: "Top highlight" },
        { title: "Second", url: "https://example.com/2", snippet: "" },
      ],
    });
    expect(resultText(result)).toBe(
      "1. First\n   https://example.com/1\n   Top highlight\n\n" +
        "2. Second\n   https://example.com/2\n   ",
    );
  });

  it("cuts a snippet over 500 characters without splitting a surrogate pair", async () => {
    vi.mocked(guardedRequest)
      .mockReset()
      .mockResolvedValueOnce(
        exaResponse({
          results: [
            {
              title: "Exact",
              url: "https://example.com/exact",
              highlights: [`${"b".repeat(499)}😀`],
            },
            { title: "Long", url: "https://example.com/long", highlights: ["a".repeat(1482)] },
            {
              title: "Emoji at cut",
              url: "https://example.com/emoji",
              highlights: [`${"c".repeat(498)}😀${"d".repeat(10)}`],
            },
          ],
        }),
      );
    const result = await run(tools().web_search, { query: "long" });
    expect(result.details).toMatchObject({
      results: [
        { snippet: `${"b".repeat(499)}😀` },
        { snippet: `${"a".repeat(499)}…` },
        { snippet: `${"c".repeat(498)}😀…` },
      ],
    });
  });

  it("skips results without a title or an HTTP(S) URL and keeps the others", async () => {
    vi.mocked(guardedRequest)
      .mockReset()
      .mockResolvedValueOnce(
        exaResponse({
          results: [
            { title: "No URL", highlights: ["missing"] },
            { title: "Script", url: "javascript:alert(1)" },
            { title: "Not a URL", url: "not a url" },
            "not an object",
            { url: "https://example.com/untitled", highlights: ["untitled"] },
            { title: "   ", url: "https://example.com/blank", highlights: ["blank"] },
            { title: "Kept", url: "http://example.com/kept", highlights: ["kept"] },
          ],
        }),
      );
    const result = await run(tools().web_search, { query: "mixed", max_results: 1 });
    expect(result.details).toEqual({
      query: "mixed",
      results: [{ title: "Kept", url: "http://example.com/kept", snippet: "kept" }],
    });
  });

  it("refuses to search without EXA_API_KEY", async () => {
    vi.stubEnv("EXA_API_KEY", "");
    vi.mocked(guardedRequest).mockReset();
    await expect(run(tools().web_search, { query: "test" })).rejects.toThrow("EXA_API_KEY");
    expect(guardedRequest).not.toHaveBeenCalled();
  });

  it("reports only a successful empty response as no results", async () => {
    vi.mocked(guardedRequest)
      .mockReset()
      .mockResolvedValueOnce(exaResponse({ results: [] }));
    const result = await run(tools().web_search, { query: "nothing" });
    expect(resultText(result)).toBe("No results found.");
    expect(result.details).toEqual({ query: "nothing", results: [] });
  });

  it("reports Exa auth, allowance, and rate limit failures without the key", async () => {
    vi.stubEnv("EXA_API_KEY", "secret-exa-key");
    const cases: [number, RegExp][] = [
      [401, /EXA_API_KEY.*HTTP 401/],
      [402, /allowance.*HTTP 402/],
      [429, /rate limit.*HTTP 429/],
    ];
    for (const [status, message] of cases) {
      vi.mocked(guardedRequest)
        .mockReset()
        .mockRejectedValueOnce(new GuardedRequestError(`HTTP ${status}`, status));
      const failure = run(tools().web_search, { query: "test" });
      await expect(failure).rejects.toThrow(message);
      await expect(failure).rejects.not.toThrow(/secret-exa-key/);
    }
  });

  it("refuses a malformed or capped Exa response", async () => {
    for (const response of [
      { ...exaResponse({}), body: "<html>not json</html>" },
      exaResponse({ error: "no results field" }),
      exaResponse({
        results: [{ title: "No URL" }, { url: "https://example.com/untitled" }],
      }),
      { ...exaResponse({ results: [] }), downloadTruncated: true },
    ]) {
      vi.mocked(guardedRequest).mockReset().mockResolvedValueOnce(response);
      await expect(run(tools().web_search, { query: "test" })).rejects.toThrow(/Exa/);
    }
  });

  it("passes cancellation to the Exa request", async () => {
    vi.mocked(guardedRequest)
      .mockReset()
      .mockRejectedValueOnce(Object.assign(new Error("Request cancelled"), { name: "AbortError" }));
    const controller = new AbortController();
    controller.abort();
    await expect(
      run(tools().web_search, { query: "test" }, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(vi.mocked(guardedRequest).mock.calls[0][1].signal).toBe(controller.signal);
  });

  it("returns the HTML title in details without adding a heading", async () => {
    vi.mocked(guardedRequest).mockReset().mockResolvedValueOnce({
      url: "https://example.com/final",
      status: 200,
      contentType: "text/html",
      body: "<html><head><title>Page title</title></head><body><p>Body</p></body></html>",
      downloadTruncated: false,
    });
    const result = await run(tools().web_fetch, { url: "https://example.com/start" });
    expect(result.details).toMatchObject({ title: "Page title", url: "https://example.com/final" });
    expect(resultText(result)).toContain("Body");
    expect(resultText(result)).not.toContain("# Page title");
  });

  it("paginates only within the downloaded prefix and identifies the cap", async () => {
    vi.mocked(guardedRequest).mockReset().mockResolvedValue({
      url: "https://example.com/page",
      status: 200,
      contentType: "text/plain",
      body: "abcdef",
      downloadTruncated: true,
    });
    const result = await run(tools().web_fetch, {
      url: "https://example.com/page",
      max_length: 2,
      offset: 4,
    });
    expect(result.details).toMatchObject({
      url: "https://example.com/page",
      totalLength: 6,
      offset: 4,
      chunkLength: 2,
      truncated: false,
      downloadTruncated: true,
    });
    expect(resultText(result)).toContain("download cap");
    expect(resultText(result)).not.toContain("offset=6 to continue");
  });
});
