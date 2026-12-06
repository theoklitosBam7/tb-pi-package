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
// The checked "Breaking change" item under "## Type of Change" in
// .github/pull_request_template.md.
const BREAKING_CHECKBOX = /^\s*-\s*\[[xX]\]\s*Breaking change\s*$/m;
// A fence without a closer runs to the end of the body, as GitHub renders it.
const FENCED_BLOCK = /^ {0,3}(`{3,}|~{3,})[^\n]*[\s\S]*?(?:\n {0,3}\1[^\n]*$|(?![\s\S]))/gm;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;

/**
 * Returns the text of the "## Type of Change" section, without fenced blocks and
 * HTML comments, so examples and template hints elsewhere in the body cannot
 * count as the real checkbox.
 */
function typeOfChangeSection(body) {
  const visible = body.replaceAll("\r\n", "\n").replace(FENCED_BLOCK, "").replace(HTML_COMMENT, "");
  const section = /^##\s+Type of Change\s*$([\s\S]*?)(?=^#{1,2}\s|(?![\s\S]))/m.exec(visible);
  return section ? section[1] : "";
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
  const bodyIsBreaking = BREAKING_CHECKBOX.test(typeOfChangeSection(body));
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
