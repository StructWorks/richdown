// A throwaway Git repository for the AI review marks: docs/guide.md with a
// commit by a person and one co-authored by Claude.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export function git(cwd, args, options = {}) {
  return execFileSync("git", args, { cwd, encoding: "utf8", ...options });
}

export function isGitAvailable() {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch (error) {
    return false;
  }
}

export function createAgentRepository(base, name = "repo") {
  const repo = path.join(base, name);
  fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.name", "Ada"]);
  git(repo, ["config", "user.email", "ada@example.com"]);
  git(repo, ["config", "commit.gpgsign", "false"]);
  fs.writeFileSync(path.join(repo, "docs/guide.md"), "# Guide\n\nhuman line\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-q", "-m", "Start the guide"]);
  fs.writeFileSync(
    path.join(repo, "docs/guide.md"),
    "# Guide\n\nhuman line\nclaude line\nclaude second\n",
  );
  git(repo, [
    "commit",
    "-q",
    "-a",
    "-m",
    "Add the agent lines\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>",
  ]);
  return repo;
}
