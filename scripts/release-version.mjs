// Source-derived UTC CalVer: deterministic for Amplify and Docker independently.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const releasePattern = /^(\d{4})\.(\d{2})\.(\d{2})(?:\.([2-9]|[1-9][0-9]+))?$/;

export function validateReleaseVersion(version) {
  const match = releasePattern.exec(version);
  if (!match) throw new Error("Expected UTC CalVer YYYY.MM.DD or YYYY.MM.DD.N (N >= 2)");
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error("Invalid calendar release date");
  }
  return version;
}

export function sourceReleaseVersion(cwd = repository, ref = "HEAD") {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  if (git("rev-parse", "--is-shallow-repository") !== "false") {
    throw new Error("CalVer requires complete Git history; fetch --unshallow before building");
  }
  const timestamps = git("log", "--first-parent", "--format=%ct", ref, "--").split("\n");
  const dayOf = (timestamp) => {
    if (!/^\d+$/.test(timestamp)) throw new Error("Missing or invalid source commit timestamp");
    return new Date(Number(timestamp) * 1_000).toISOString().slice(0, 10);
  };
  const day = dayOf(timestamps[0]);
  const sequence = timestamps.filter((timestamp) => dayOf(timestamp) === day).length;
  const date = day.replaceAll("-", ".");
  return validateReleaseVersion(sequence === 1 ? date : `${date}.${sequence}`);
}

// Docker receives an explicit source version because .git is intentionally
// excluded from the build context. A real checkout must not accept a mismatched
// override, nor silently fall back to package.json after a shallow clone.
export function resolveReleaseVersion({
  cwd = repository,
  override = process.env.POMODORO_RELEASE_VERSION,
} = {}) {
  if (override) {
    validateReleaseVersion(override);
    if (existsSync(resolve(cwd, ".git")) && sourceReleaseVersion(cwd) !== override) {
      throw new Error("Explicit build CalVer differs from the checked-out source");
    }
    return override;
  }
  if (!existsSync(resolve(cwd, ".git"))) {
    throw new Error("Provide POMODORO_RELEASE_VERSION when building without Git history");
  }
  return sourceReleaseVersion(cwd);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(resolveReleaseVersion());
}
