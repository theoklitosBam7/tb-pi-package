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

  it("requires the breaking-change box and the title marker to agree", () => {
    expect(check("fix(web-search)!: replace the backend", typeOfChange(true)).passed).toBe(true);
    expect(check("fix(web-search): replace the backend", typeOfChange(false)).passed).toBe(true);
    const missingMarker = check("fix(web-search): replace the backend", typeOfChange(true));
    expect(missingMarker.passed).toBe(false);
    expect(missingMarker.output).toContain('title has no "!"');
    expect(check("fix(web-search)!: replace the backend", typeOfChange(false)).passed).toBe(false);
  });

  it("reads the box only from the Type of Change section, outside fences and comments", () => {
    const decoys = [
      // A checked example inside a fence under Evidence.
      "## Evidence\n\n```markdown\n- [x] Breaking change\n```\n",
      // A checked example inside an HTML comment, still inside Type of Change.
      "<!--\n- [x] Breaking change\n-->\n",
      // A checked box in another section.
      "## Pre-flight Checklist\n\n- [x] Breaking change\n",
      // An unclosed fence: GitHub renders it as code through the end of the body.
      "```markdown\n- [x] Breaking change\n",
    ];
    for (const decoy of decoys) {
      const body = `${typeOfChange(false)}\n${decoy}`;
      expect(check("fix: normal change", body).passed, decoy).toBe(true);
      expect(check("fix!: normal change", body).passed, decoy).toBe(false);
    }
  });

  it("reads a GitHub body with CRLF line endings", () => {
    const body = typeOfChange(true).replaceAll("\n", "\r\n");
    expect(check("feat!: drop the old flag", body).passed).toBe(true);
    expect(check("feat: drop the old flag", body).passed).toBe(false);
  });
});
