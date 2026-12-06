// Checks a pull request title before it becomes the squash commit subject.
// git-cliff builds the release notes from those subjects (see cliff.toml), so the
// title must be a Conventional Commit, and a breaking change must carry "!".
// Usage: PR_TITLE="..." PR_BODY="..." node scripts/check-pr-title.mjs

const TYPES = [
  "feat",
  "fix",
  "docs",
  "chore",
  "build",
  "ci",
  "refactor",
  "perf",
  "test",
  "style",
  "revert",
];
const TITLE_PATTERN = new RegExp(`^(${TYPES.join("|")})(\\([\\w./-]+\\))?(!)?: \\S`);
// The checked "Breaking change" item of .github/pull_request_template.md. A list item
// indented four or more spaces is code or a nested item, never the real box.
const BREAKING_CHECKBOX = /^ {0,3}[-*+][ \t]+\[[xX]\][ \t]+Breaking change[ \t]*$/;
// GFM fence opener: three or more backticks or tildes, indented at most three spaces.
// A backtick info string cannot contain backticks.
const FENCE_OPENER = /^ {0,3}(`{3,}(?!.*`)|~{3,})/;
// GFM ATX heading, with optional closing hashes.
const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;

/**
 * Reports whether the body checks "Breaking change" under "## Type of Change".
 * One pass over the lines tracks fenced code and HTML comments in order, as GitHub
 * renders them, so examples and template hints cannot count as the real box:
 * - A fence closes only on a line of the same character, at least as long, with
 *   nothing after it. A fence without a closer runs to the end of the body.
 * - An HTML comment hides everything up to "-->", or to the end of the body.
 * - The section ends at the next level-1 or level-2 heading.
 */
function bodyMarksBreaking(body) {
  let fence;
  let inComment = false;
  let inSection = false;
  for (const rawLine of body.replaceAll("\r\n", "\n").split("\n")) {
    if (fence) {
      const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(rawLine)?.[1];
      if (closer && closer[0] === fence[0] && closer.length >= fence.length) fence = undefined;
      continue;
    }

    // Remove complete comments, then hide the rest of the line after an open one.
    let line = rawLine;
    if (inComment) {
      const end = line.indexOf("-->");
      if (end === -1) continue;
      inComment = false;
      line = line.slice(end + 3);
    }
    line = line.replace(/<!--[\s\S]*?-->/g, "");
    const open = line.indexOf("<!--");
    if (open !== -1) {
      inComment = true;
      line = line.slice(0, open);
    }

    const opener = FENCE_OPENER.exec(line)?.[1];
    if (opener) {
      fence = opener;
      continue;
    }
    const heading = ATX_HEADING.exec(line);
    if (heading && heading[1].length <= 2) {
      inSection = heading[1] === "##" && (heading[2] ?? "").trim() === "Type of Change";
      continue;
    }
    if (inSection && BREAKING_CHECKBOX.test(line)) return true;
  }
  return false;
}

const title = process.env.PR_TITLE ?? "";
const body = process.env.PR_BODY ?? "";
const errors = [];

const match = TITLE_PATTERN.exec(title);
if (!match) {
  errors.push(
    `The title must be a Conventional Commit, such as "fix(web-search): handle rate limits". ` +
      `Allowed types: ${TYPES.join(", ")}.`,
  );
} else {
  const titleIsBreaking = match[3] === "!";
  const bodyIsBreaking = bodyMarksBreaking(body);
  if (bodyIsBreaking && !titleIsBreaking) {
    errors.push(
      'The PR is marked as a breaking change, but the title has no "!". ' +
        'Add "!" before the colon, such as "fix(web-search)!: ...", so the release notes list it.',
    );
  }
  if (titleIsBreaking && !bodyIsBreaking) {
    errors.push(
      'The title has "!", but "Breaking change" is not checked in the PR body. ' +
        'Check it, or remove the "!".',
    );
  }
}

if (errors.length > 0) {
  console.error(`PR title: ${title}`);
  for (const error of errors) console.error(`::error::${error}`);
  process.exit(1);
}
console.log(`PR title is valid: ${title}`);
