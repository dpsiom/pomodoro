import { describe, expect, it, vi } from "vitest";
import { planRelease, registryClient, settleRelease, validateIdentity } from "../scripts/registry-release.mjs";

const sha = "a".repeat(40);
const newer = "b".repeat(40);
const digest = `sha256:${"c".repeat(64)}`;
const differentDigest = `sha256:${"d".repeat(64)}`;
const identity = validateIdentity({ image: "ghcr.io/dpsiom/pomodoro", tag: "v2027.01.05.2", sha });
const stable = { digest, revision: sha, version: identity.tag };

function mockRegistry(aliases = {}) {
  const tags = { ...aliases };
  const client = { descriptor: vi.fn(async (tag) => tags[tag] || null) };
  const writeAlias = vi.fn(async (tag, targetDigest) => {
    tags[tag] = { ...stable, digest: targetDigest };
  });
  return { client, writeAlias, tags };
}
const noDelay = async () => {};

describe("immutable image release publication", () => {
  it("builds only a new current main source and holds unpublished historical runs", async () => {
    const { client } = mockRegistry();
    await expect(planRelease(client, identity, sha)).resolves.toEqual({ skip: false, build: true, digest: "" });
    await expect(planRelease(client, identity, newer)).resolves.toEqual({ skip: true, build: false, digest: "" });
  });

  it("validates a digest-only build before the first stable aliases are assigned", async () => {
    const { client, writeAlias } = mockRegistry({ [digest]: stable });
    const writeGitTag = vi.fn();
    await expect(settleRelease(client, identity, {
      currentMain: async () => sha, writeAlias, writeGitTag,
      builtDigest: digest, delay: noDelay,
    })).resolves.toEqual({ digest, promoted: true });
    expect(writeAlias.mock.calls).toEqual([
      [identity.tag, digest], [identity.shaTag, digest], ["latest", digest],
    ]);
    const bad = mockRegistry({ [digest]: { ...stable, revision: newer } });
    await expect(settleRelease(bad.client, identity, {
      currentMain: async () => sha, writeAlias: bad.writeAlias, writeGitTag,
      builtDigest: digest, delay: noDelay,
    })).rejects.toThrow(/refusing to overwrite/);
    expect(bad.writeAlias).not.toHaveBeenCalled();
  });

  it("reuses exact existing release, repairs only missing aliases, and promotes main", async () => {
    const { client, writeAlias, tags } = mockRegistry({ [identity.tag]: stable });
    const writeGitTag = vi.fn();
    await expect(planRelease(client, identity, sha)).resolves.toEqual({ skip: false, build: false, digest });
    await expect(settleRelease(client, identity, {
      currentMain: async () => sha, writeAlias, writeGitTag, delay: noDelay,
    })).resolves.toEqual({ digest, promoted: true });
    expect(writeAlias.mock.calls).toEqual([[identity.shaTag, digest], ["latest", digest]]);
    expect(tags[identity.tag]).toEqual(stable);
    expect(writeGitTag).toHaveBeenCalledOnce();
    writeAlias.mockClear();
    await settleRelease(client, identity, { currentMain: async () => sha, writeAlias, writeGitTag, delay: noDelay });
    expect(writeAlias).not.toHaveBeenCalled();
  });

  it("never makes a stale retry Latest, even if main advances during final promotion", async () => {
    const { client, writeAlias, tags } = mockRegistry({
      [identity.shaTag]: stable,
      latest: { digest: differentDigest, revision: newer, version: "v2027.01.06" },
    });
    const writeGitTag = vi.fn();
    await expect(settleRelease(client, identity, {
      currentMain: async () => newer, writeAlias, writeGitTag, delay: noDelay,
    })).resolves.toEqual({ digest, promoted: false });
    expect(writeAlias.mock.calls).toEqual([[identity.tag, digest]]);
    expect(tags.latest.digest).toBe(differentDigest);
    writeAlias.mockClear();
    const currentMain = vi.fn().mockResolvedValueOnce(sha).mockResolvedValueOnce(newer);
    await expect(settleRelease(client, identity, {
      currentMain, writeAlias, writeGitTag, delay: noDelay,
    })).resolves.toEqual({ digest, promoted: false });
    expect(writeAlias).not.toHaveBeenCalled();
  });

  it("refuses to rewrite either conflicting stable alias", async () => {
    for (const aliases of [
      { [identity.tag]: { ...stable, revision: newer } },
      { [identity.shaTag]: { ...stable, version: "3.5.2" } },
      { [identity.tag]: stable, [identity.shaTag]: { ...stable, digest: differentDigest } },
    ]) {
      const { client, writeAlias } = mockRegistry(aliases);
      await expect(planRelease(client, identity, sha)).rejects.toThrow(/refusing to overwrite|different image digests/);
      expect(writeAlias).not.toHaveBeenCalled();
    }
  });

  it("distinguishes explicit missing manifests from registry/auth errors and reads OCI config labels", async () => {
    const configDigest = `sha256:${"e".repeat(64)}`;
    const manifestDigest = `sha256:${"f".repeat(64)}`;
    const json = (body, status = 200, headers = {}) =>
      new Response(JSON.stringify(body), { status, headers });
    const request = vi.fn()
      .mockResolvedValueOnce(json({ token: "synthetic-test-token" }))
      .mockResolvedValueOnce(json({ errors: [{ code: "MANIFEST_UNKNOWN" }] }, 404))
      .mockResolvedValueOnce(json({ errors: [{ code: "DENIED" }] }, 403))
      .mockResolvedValueOnce(json({
        manifests: [
          { digest: manifestDigest, platform: { os: "linux", architecture: "amd64" } },
          { digest: differentDigest, platform: { os: "unknown", architecture: "unknown" } },
        ],
      }, 200, { "docker-content-digest": digest }))
      .mockResolvedValueOnce(json({ config: { digest: configDigest } }, 200, { "docker-content-digest": manifestDigest }))
      .mockResolvedValueOnce(json({
        config: { Labels: { "org.opencontainers.image.revision": sha, "org.opencontainers.image.version": identity.tag } },
      }));
    const client = await registryClient(identity.image, { request, actor: null, credential: null });
    await expect(client.descriptor("missing")).resolves.toBeNull();
    await expect(client.descriptor("denied")).rejects.toThrow(/HTTP 403/);
    await expect(client.descriptor(identity.tag)).resolves.toEqual(stable);
  });
});
