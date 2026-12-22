import { test } from "node:test";
import assert from "node:assert/strict";
import { migrate, options } from "./migrate-contacts.mjs";
import { createClient } from "@sanity/client";

const env = {
  SANITY_MIGRATION_PROJECT_ID: "mock",
  SANITY_MIGRATION_DATASET: "fixture",
  SANITY_MIGRATION_TOKEN: "fixture",
};
const sample = {
  _id: "abc",
  _type: "contactMessage",
  _rev: "before",
  name: "Fixture",
  message: "Test",
  extra: { preserve: true },
};
function fixture({ doc = sample, refs = 0, mismatch = false } = {}) {
  const commits = [];
  const sdk = createClient({
    projectId: "mock",
    dataset: "fixture",
    apiVersion: "2025-07-10",
    useCdn: false,
  });
  return {
    commits,
    async fetch(query) {
      if (query.includes("references")) return refs;
      if (query.startsWith("count(")) return commits.length === 2 ? 0 : 1;
      return [doc];
    },
    async getDocuments(ids) {
      return [
        {
          ...doc,
          _id: ids[0],
          _rev: "copied",
          message: mismatch ? "Different" : doc.message,
        },
      ];
    },
    transaction() {
      // Use the real SDK mutation serializer with an offline commit.
      const tx = sdk.transaction();
      tx.commit = async () => commits.push(tx.serialize());
      return tx;
    },
  };
}
test("default only counts and apply requires exact confirmation", async () => {
  const { expected } = options([], env);
  assert.equal(expected, undefined);
  const result = await migrate(
    {
      fetch: async (query) => {
        assert.match(query, /^count\(/);
        return 7;
      },
    },
    expected,
  );
  assert.deepEqual(result, { dryRun: true, candidates: 7 });
  for (const args of [
    ["--apply"],
    ["--apply", "mock/other", "1"],
    ["--apply", "mock/fixture", "0"],
  ])
    assert.throws(() => options(args, env));
  assert.equal(options(["--apply", "mock/fixture", "1"], env).expected, 1);
});
test("refuses changed count, references and private IDs before copying", async () => {
  for (const [client, n] of [
    [fixture(), 2],
    [fixture({ refs: 1 }), 1],
    [fixture({ doc: { ...sample, _id: "drafts.abc" } }), 1],
  ]) {
    await assert.rejects(migrate(client, n));
    assert.equal(client.commits.length, 0);
  }
});
test("a mismatched copy prevents removal", async () => {
  const client = fixture({ mismatch: true });
  await assert.rejects(migrate(client, 1));
  assert.equal(client.commits.length, 1);
});
test("preserves fields, guards both revisions and deletes only the root", async () => {
  const client = fixture();
  assert.equal((await migrate(client, 1)).moved, 1);
  const [[copy], [original, guard, remove]] = client.commits;
  assert.deepEqual(copy.createIfNotExists, {
    ...sampleWithoutRevision(),
    _id: "contact.legacy.abc",
  });
  assert.equal(original.patch.ifRevisionID, "before");
  assert.equal(guard.patch.ifRevisionID, "copied");
  assert.deepEqual(remove, { delete: { id: "abc" } });
});
function sampleWithoutRevision() {
  const data = { ...sample };
  delete data._rev;
  return data;
}
