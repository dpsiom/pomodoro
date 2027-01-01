// Publish stable GHCR aliases once. Reuse an existing, verified digest on
// retries; never replace a conflicting date or source alias.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateReleaseVersion } from "./release-version.mjs";

const DIGEST = /^sha256:[a-f0-9]{64}$/;
const SHA = /^[a-f0-9]{40}$/;
const IMAGE = /^ghcr\.io\/[a-z0-9_.-]+\/[a-z0-9_.-]+$/;
const ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

function checkDigest(value) {
  if (!DIGEST.test(value)) throw new Error("Invalid registry manifest digest");
  return value;
}

export function validateIdentity({ image, tag, sha }) {
  if (!IMAGE.test(image)) throw new Error("Invalid GHCR image name");
  if (typeof tag !== "string" || !tag.startsWith("v")) throw new Error("Expected prefixed calendar tag");
  validateReleaseVersion(tag.slice(1));
  if (!SHA.test(sha)) throw new Error("Invalid source commit SHA");
  return { image, tag, sha, shaTag: `sha-${sha.slice(0, 7)}` };
}

export async function registryClient(image, {
  actor = process.env.GITHUB_ACTOR,
  credential = process.env.GH_TOKEN,
  request = fetch,
} = {}) {
  if (!IMAGE.test(image)) throw new Error("Invalid GHCR image name");
  const name = image.slice("ghcr.io/".length);
  const tokenUrl = new URL("https://ghcr.io/token");
  tokenUrl.search = new URLSearchParams({ service: "ghcr.io", scope: `repository:${name}:pull` });
  const headers = credential
    ? { Authorization: `Basic ${Buffer.from(`${actor}:${credential}`).toString("base64")}` }
    : {};
  const tokenResponse = await request(tokenUrl, { headers });
  if (!tokenResponse.ok) throw new Error(`Registry authentication failed (HTTP ${tokenResponse.status})`);
  const { token } = await tokenResponse.json();
  if (!token) throw new Error("Registry response omitted its pull token");

  async function read(kind, ref, { allowMissing = false } = {}) {
    const response = await request(`https://ghcr.io/v2/${name}/${kind}/${encodeURIComponent(ref)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: ACCEPT },
    });
    if (allowMissing && response.status === 404) {
      const body = await response.json().catch(() => ({}));
      if (body.errors?.some(({ code }) => code === "MANIFEST_UNKNOWN" || code === "NAME_UNKNOWN")) {
        return null;
      }
    }
    if (!response.ok) throw new Error(`Registry ${kind} lookup failed (HTTP ${response.status})`);
    return {
      digest: kind === "manifests" ? checkDigest(response.headers.get("docker-content-digest")) : null,
      body: await response.json(),
    };
  }

  async function descriptor(ref) {
    const result = await read("manifests", ref, { allowMissing: true });
    if (!result) return null;
    const { body, digest } = result;
    const manifests = body.manifests
      ? body.manifests.filter(({ platform }) =>
        platform?.os === "linux" && platform?.architecture === "amd64")
      : null;
    if (manifests && manifests.length !== 1) {
      throw new Error("Expected one linux/amd64 image manifest distinct from attestations");
    }
    const imageManifest = manifests
      ? (await read("manifests", checkDigest(manifests[0].digest))).body
      : body;
    const config = await read("blobs", checkDigest(imageManifest.config?.digest));
    const labels = config.body.config?.Labels || {};
    return {
      digest,
      revision: labels["org.opencontainers.image.revision"],
      version: labels["org.opencontainers.image.version"],
    };
  }

  return { descriptor };
}

function checkStableAlias(descriptor, identity, tag) {
  if (descriptor && (
    descriptor.revision !== identity.sha || descriptor.version !== identity.tag
  )) {
    throw new Error(`Existing stable alias ${tag} belongs to another release; refusing to overwrite`);
  }
  return descriptor;
}

export async function stableAliases(client, identity) {
  const calendar = checkStableAlias(await client.descriptor(identity.tag), identity, identity.tag);
  const source = checkStableAlias(await client.descriptor(identity.shaTag), identity, identity.shaTag);
  if (calendar && source && calendar.digest !== source.digest) {
    throw new Error("Stable calendar and SHA aliases refer to different image digests");
  }
  return { calendar, source, digest: calendar?.digest || source?.digest || "" };
}

export async function planRelease(client, identity, currentMain) {
  const aliases = await stableAliases(client, identity);
  // A historical run which never published a stable alias remains held rather
  // than manufacturing an unnecessary backfill after main moved on.
  const skip = !aliases.digest && currentMain !== identity.sha;
  return { skip, build: !skip && !aliases.digest, digest: aliases.digest };
}

export async function settleRelease(client, identity, {
  currentMain,
  writeAlias,
  writeGitTag,
  builtDigest = "",
  delay = (ms) => new Promise((done) => setTimeout(done, ms)),
}) {
  const aliases = await stableAliases(client, identity);
  const digest = aliases.digest || checkDigest(builtDigest);
  if (!aliases.digest) {
    // The new build was pushed by digest only, never to mutable stable aliases.
    // Verify provenance labels from the registry before assigning any alias.
    let uploaded;
    for (let attempt = 0; attempt < 5 && !uploaded; attempt += 1) {
      uploaded = checkStableAlias(await client.descriptor(digest), identity, digest);
      if (!uploaded) await delay(2_000);
    }
    if (!uploaded || uploaded.digest !== digest) throw new Error("New release digest could not be verified");
  }
  // An interrupted first push may have left one stable alias missing. Copy the
  // original immutable digest rather than rebuilding or changing an existing tag.
  for (const tag of [identity.tag, identity.shaTag]) {
    const existing = checkStableAlias(await client.descriptor(tag), identity, tag);
    if (existing && existing.digest !== digest) throw new Error("Stable alias changed during publication");
    if (!existing) await writeAlias(tag, digest);
  }
  // Registry alias reads may lag immediately after a push.
  let verified;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    verified = await stableAliases(client, identity);
    if (verified.calendar && verified.source) break;
    await delay(2_000);
  }
  if (!verified?.calendar || !verified?.source || verified.digest !== digest) {
    throw new Error("Stable registry aliases did not resolve to the verified image");
  }
  await writeGitTag();
  // Latest remains a mutable channel, but only the current verified main SHA
  // is eligible. This is checked just before promotion, not before the build.
  if (await currentMain() === identity.sha) {
    const latest = await client.descriptor("latest");
    if (latest?.digest !== digest) {
      if (await currentMain() !== identity.sha) return { digest, promoted: false };
      await writeAlias("latest", digest);
      let latestVerified;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        latestVerified = (await client.descriptor("latest"))?.digest === digest;
        if (latestVerified) break;
        await delay(2_000);
      }
      if (!latestVerified) throw new Error("Latest did not resolve to the verified image digest");
    }
    return { digest, promoted: true };
  }
  return { digest, promoted: false };
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

function remoteMain() {
  const line = git("ls-remote", "origin", "refs/heads/main");
  const sha = line.split("\t")[0];
  if (!SHA.test(sha)) throw new Error("Unable to verify current main revision");
  return sha;
}

function remoteGitTag(tag) {
  const refs = git("ls-remote", "--tags", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`);
  if (!refs) return null;
  const lines = refs.split("\n").map((line) => line.split("\t"));
  return lines.find(([, ref]) => ref.endsWith("^{}"))?.[0] || lines[0][0];
}

function checkGitTag(identity) {
  const existing = remoteGitTag(identity.tag);
  if (existing && existing !== identity.sha) {
    throw new Error("Existing Git CalVer tag refers to another source; refusing to overwrite");
  }
  return existing;
}

function verifySource(identity) {
  if (git("rev-parse", "HEAD") !== identity.sha) throw new Error("Checked out source SHA changed");
  if (git("rev-parse", "--is-shallow-repository") !== "false") throw new Error("Complete Git history required");
  const main = remoteMain();
  // A new main commit can arrive after checkout. Fetch only when necessary.
  try {
    git("cat-file", "-e", `${main}^{commit}`);
  } catch {
    git("fetch", "--no-tags", "origin", main);
  }
  git("merge-base", "--is-ancestor", identity.sha, main);
  checkGitTag(identity);
  return main;
}

async function cli() {
  const identity = validateIdentity({
    image: process.env.RELEASE_IMAGE,
    tag: process.env.RELEASE_TAG,
    sha: process.env.RELEASE_SHA,
  });
  const main = verifySource(identity);
  const client = await registryClient(identity.image);
  if (process.argv[2] === "plan") {
    const result = await planRelease(client, identity, main);
    appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(result).map(([key, value]) => `${key}=${value}\n`).join(""));
    console.log(result.skip ? "Historical unpublished source held" :
      (result.build ? "New immutable release image required" : "Reuse existing immutable image digest"));
  } else if (process.argv[2] === "finish") {
    const result = await settleRelease(client, identity, {
      currentMain: remoteMain,
      builtDigest: process.env.BUILT_DIGEST || "",
      writeAlias(tag, digest) {
        // The source is addressed by digest; --prefer-index=false preserves a
        // single manifest, while an existing OCI index is copied unchanged.
        execFileSync("docker", [
          "buildx", "imagetools", "create", "--prefer-index=false",
          "--tag", `${identity.image}:${tag}`, `${identity.image}@${checkDigest(digest)}`,
        ], { stdio: "inherit" });
      },
      writeGitTag() {
        if (!checkGitTag(identity)) {
          try {
            git("push", "origin", `${identity.sha}:refs/tags/${identity.tag}`);
          } catch (error) {
            if (!checkGitTag(identity)) throw error;
          }
          if (!checkGitTag(identity)) throw new Error("Calendar Git tag missing after push");
        }
      },
    });
    console.log(`Verified ${identity.tag} at ${result.digest}; Latest promoted: ${result.promoted}`);
  } else {
    throw new Error("Expected registry release mode plan or finish");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await cli();
}
