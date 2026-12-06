import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("./check-pr-title.mjs", import.meta.url));

function check(title: string, body = ""): { passed: boolean; output: string } {
  const result = spawnSync(process.execPath, [SCRIPT], {
    env: { ...process.env, PR_TITLE: title, PR_BODY: body },
    encoding: "utf8",
  });
  return { passed: result.status === 0, output: result.stdout + result.stderr };
}

// Mirrors the Type of Change section of .github/pull_request_template.md.
function typeOfChange(breaking: boolean): string {
  return `## Type of Change\n\n- [x] Bug fix\n- [${breaking ? "x" : " "}] Breaking change\n- [ ] Refactor\n`;
}

describe("check-pr-title", () => {
  it("accepts Conventional Commit titles and rejects other titles", () => {
    expect(check("fix(web-search): handle rate limits").passed).toBe(true);
    expect(check("chore(release): version 0.13.0").passed).toBe(true);
    expect(check("build(deps): bump actions/setup-node from 7.1.0 to 7.2.0").passed).toBe(true);
    for (const title of ["Show subagent thinking levels", "feature: x", "fix:x", "fix(): x"]) {
      expect(check(title).passed, title).toBe(false);
    }
  });

  it("reports a missing title marker with a fix", () => {
    const result = check("fix(web-search): replace the backend", typeOfChange(true));
    expect(result.passed).toBe(false);
    expect(result.output).toContain('title has no "!"');
  });

  // Each body states whether its real "Breaking change" box is checked. A plain title
  // must pass only when it is not, and a title with "!" only when it is.
  const FENCE = "```";
  const BODIES: { name: string; body: string; breaking: boolean }[] = [
    { name: "real box checked", body: typeOfChange(true), breaking: true },
    { name: "real box unchecked", body: typeOfChange(false), breaking: false },
    {
      name: "checked example in a closed fence under Evidence",
      body: `${typeOfChange(false)}\n## Evidence\n\n${FENCE}markdown\n- [x] Breaking change\n${FENCE}\n`,
      breaking: false,
    },
    {
      name: "checked example in an HTML comment inside the section",
      body: `${typeOfChange(false)}<!--\n- [x] Breaking change\n-->\n`,
      breaking: false,
    },
    {
      name: "checked box in another section",
      body: `${typeOfChange(false)}\n## Pre-flight Checklist\n\n- [x] Breaking change\n`,
      breaking: false,
    },
    {
      name: "unclosed fence runs to the end of the body",
      body: `${typeOfChange(false)}\n${FENCE}markdown\n- [x] Breaking change\n`,
      breaking: false,
    },
    {
      name: "fence marker inside an HTML comment above the section",
      body: `<!--\n${FENCE}\n-->\n\n${typeOfChange(true)}`,
      breaking: true,
    },
    {
      name: "fence line with an info string does not close the fence",
      body: `${typeOfChange(false)}\n${FENCE}markdown\ntext\n${FENCE}markdown\n- [x] Breaking change\n${FENCE}\n`,
      breaking: false,
    },
    {
      name: "shorter or other-character marker does not close the fence",
      body: `${typeOfChange(false)}\n~~~~\n~~~\n${FENCE}\n- [x] Breaking change\n~~~~\n`,
      breaking: false,
    },
    {
      name: "checked box in indented code",
      body: `${typeOfChange(false)}\n    - [x] Breaking change\n`,
      breaking: false,
    },
    {
      name: "heading with closing hashes",
      body: "## Type of Change ##\n\n- [x] Breaking change\n",
      breaking: true,
    },
    {
      name: "CRLF line endings from GitHub",
      body: typeOfChange(true).replaceAll("\n", "\r\n"),
      breaking: true,
    },
    { name: "no Type of Change section", body: "- [x] Breaking change\n", breaking: false },
  ];

  it.each(BODIES)("reads the real box: $name", ({ body, breaking }) => {
    expect(check("fix: change", body).passed).toBe(!breaking);
    expect(check("fix!: change", body).passed).toBe(breaking);
  });
});
