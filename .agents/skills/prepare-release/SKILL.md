---
name: prepare-release
description: Prepare a release branch, version bump, and pull request for this project, or publish a prepared release. Use when asked to prepare, tag, or publish a release.
disable-model-invocation: false
---

# Prepare a release

1. Get the release version from the user's request. If it is missing, stop and ask the user for it. Do not infer a version from the current package version or Git history. Accept an optional `v` prefix and use the version without it in `package.json`.
2. Inspect the working tree and current branch. Preserve existing work. If uncommitted changes would interfere with the release, stop and ask the user how to proceed. Fetch the latest `main`, then create `release/v<version>` from the updated `origin/main`. If the branch already exists, stop and ask the user how to proceed.
3. Update the version in `package.json`. Check whether generated package or lock files also need changes, and include them only if applicable.
4. Draft the release notes with `pnpm exec git-cliff --unreleased --tag v<version>`. It reads `cliff.toml`, skips release commits, and groups the commits since the previous tag in the order of `.github/RELEASE_TEMPLATE.md`. Then edit the draft until every PR in the range is accounted for:
   - Add one sentence to each user-facing entry that says what changed for the user.
   - Put every breaking change in the breaking-changes callout with its migration step. git-cliff detects only commits with `!` in the subject or a `BREAKING CHANGE:` footer, so read each PR in the range and add the breaking changes it missed.
   - End with `**Full Changelog**: https://github.com/theoklitosBam7/tb-pi-package/compare/v<previous>...v<version>`.
5. Run the checks in `.github/workflows/quality.yml`. Inspect the diff and confirm that it contains the intended release changes and no unrelated work. If a check fails or cannot run, report it and stop before committing.
6. Commit the release changes with `chore(release): version <version>`. Push the release branch and open a pull request against `main`. Follow the release section of `.github/pull_request_template.md`, include the check results, and put the edited notes under `## Release Notes (<version>)`. If a push or PR operation fails, report what remains to be done.
7. Report the PR URL, version, and check results. Leave merging, tagging, and publishing for a separate request.

## Publish the release

Start only when the user asks to publish, and approves the notes in the release PR.

1. If the release PR is open, confirm that its checks pass, then squash-merge it. Fetch `main` and find the PR's merge commit. Confirm that `package.json` has the release version at that commit, and that the tag `v<version>` does not exist on GitHub. If the tag exists, stop and ask the user how to proceed.
2. Write the approved notes from the PR to a file. Raise each heading one level and point links to files on `main` at the tag.
3. Publish the release. GitHub creates the tag on the target commit. The repository rules block changes to a tag and its deletion, so check the version and the full commit SHA first.

   ```bash
   gh release create v<version> --target <merge-commit-sha> --title v<version> --notes-file <file>
   ```

4. Run `gh release verify v<version>`. Confirm that it passes and that the tag resolves to the merge commit.
5. Report the release URL, the tagged commit, and the verification result.
