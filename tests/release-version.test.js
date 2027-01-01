import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  resolveReleaseVersion,
  sourceReleaseVersion,
  validateReleaseVersion,
} from "../scripts/release-version.mjs";

const paths = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "pomodoro-calver-"));
  paths.push(dir);
  return dir;
};
afterEach(() => {
  while (paths.length) rmSync(paths.pop(), { force: true, recursive: true });
});

function git(cwd, args, env = {}) {
  return execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  }).trim();
}

function repo() {
  const dir = temp();
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.name", "Offline CalVer Test"]);
  git(dir, ["config", "user.email", "test@example.invalid"]);
  return dir;
}

function commit(dir, timestamp, message = "fixture") {
  git(dir, ["commit", "--allow-empty", "-qm", message], {
    GIT_AUTHOR_DATE: timestamp,
    GIT_COMMITTER_DATE: timestamp,
  });
  return git(dir, ["rev-parse", "HEAD"]);
}

describe("UTC source calendar version", () => {
  it("uses UTC dates and stable first-parent same-day ordinals", () => {
    const dir = repo();
    const first = commit(dir, "2027-01-01T00:15:00+02:00");
    expect(sourceReleaseVersion(dir)).toBe("2026.12.31");
    const second = commit(dir, "2027-01-01T00:20:00Z");
    expect(sourceReleaseVersion(dir)).toBe("2027.01.01");
    git(dir, ["switch", "-c", "side"]);
    commit(dir, "2027-01-01T01:00:00Z", "side commit");
    git(dir, ["switch", "main"]);
    git(dir, ["merge", "--no-ff", "-m", "main merge", "side"], {
      GIT_AUTHOR_DATE: "2027-01-01T03:00:00Z",
      GIT_COMMITTER_DATE: "2027-01-01T03:00:00Z",
    });
    expect(sourceReleaseVersion(dir)).toBe("2027.01.01.2");
    commit(dir, "2027-01-01T09:00:00Z");
    expect(sourceReleaseVersion(dir)).toBe("2027.01.01.3");
    commit(dir, "2027-01-02T00:00:00Z");
    expect(sourceReleaseVersion(dir)).toBe("2027.01.02");
    // Later history cannot change an earlier source's version.
    expect(sourceReleaseVersion(dir, first)).toBe("2026.12.31");
    expect(sourceReleaseVersion(dir, second)).toBe("2027.01.01");
  });

  it("fails on shallow history and works when Amplify fetches full ancestry", () => {
    const dir = repo();
    commit(dir, "2027-01-05T08:00:00Z");
    commit(dir, "2027-01-05T09:00:00Z");
    const shallow = temp();
    git(shallow, ["clone", "--depth=1", "--no-tags", `file://${dir}`, "."]);
    expect(() => sourceReleaseVersion(shallow)).toThrow(/complete Git history/);
    git(shallow, ["fetch", "--unshallow", "--no-tags", "origin"]);
    expect(sourceReleaseVersion(shallow)).toBe("2027.01.05.2");
  });

  it("accepts only canonical, real calendar dates and rejects mismatched overrides", () => {
    for (const value of ["2027.1.1", "2027.01.01.1", "2027.02.29", "2027.01.01.02", "v2027.01.01"]) {
      expect(() => validateReleaseVersion(value)).toThrow();
    }
    expect(validateReleaseVersion("2028.02.29.10")).toBe("2028.02.29.10");
    const dir = repo();
    commit(dir, "2027-01-05T08:00:00Z");
    expect(() => resolveReleaseVersion({ cwd: dir, override: "2027.01.06" })).toThrow(/differs/);
    expect(resolveReleaseVersion({ cwd: dir, override: "2027.01.05" })).toBe("2027.01.05");
    const dockerContext = temp();
    expect(() => resolveReleaseVersion({ cwd: dockerContext, override: "" })).toThrow(/Provide POMODORO_RELEASE_VERSION/);
    expect(resolveReleaseVersion({ cwd: dockerContext, override: "2027.01.05.2" })).toBe("2027.01.05.2");
  });
});
