import { createClient } from "@sanity/client";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";

// Root-level IDs are publicly readable in public datasets. Leave all paths alone.
const roots = '*[_type == "contactMessage" && _id in path("*")]';
const count = "count(" + roots + ")";
const metadata = new Set(["_id", "_rev", "_createdAt", "_updatedAt"]);
function content(doc) {
  return Object.fromEntries(
    Object.entries(doc).filter(([key]) => !metadata.has(key)),
  );
}

export async function migrate(client, expected) {
  const total = await client.fetch(count);
  if (expected === undefined) return { dryRun: true, candidates: total };
  if (
    !Number.isSafeInteger(expected) ||
    expected < 1 ||
    expected !== total ||
    total > 100
  )
    throw new Error("Count mismatch or unsafe batch size");
  const docs = await client.fetch(roots + "[0...101]");
  if (docs.length !== total) throw new Error("Changed set");
  const ids = docs.map((d) => d._id);
  if (
    docs.some(
      (d) =>
        d._type !== "contactMessage" ||
        !/^[A-Za-z0-9_-]{1,110}$/.test(d._id) ||
        typeof d.name !== "string" ||
        !d._rev,
    )
  )
    throw new Error("Unexpected document");
  if (
    await client.fetch("count(*[references($ids) || _id in $drafts])", {
      ids,
      drafts: ids.map((id) => "drafts." + id),
    })
  )
    throw new Error("Review references or drafts first");
  const copies = docs.map((d) => ({
    ...content(d),
    _id: "contact.legacy." + d._id,
  }));
  // Never overwrite an existing private document. A retry after a partial run
  // can reuse copies only if every user field still matches.
  const tx = client.transaction();
  for (const copy of copies) tx.createIfNotExists(copy);
  await tx.commit({ visibility: "sync" });
  const saved = await client.getDocuments(copies.map((c) => c._id));
  const remove = client.transaction();
  for (const [i, doc] of docs.entries()) {
    const copy = saved[i];
    if (
      !copy?._rev ||
      copy._id !== copies[i]._id ||
      !isDeepStrictEqual(content(copy), content(doc))
    )
      throw new Error("Copy verification failed");
    // Guard both revisions in the same atomic transaction as the deletes.
    for (const item of [doc, copy]) {
      remove.patch(item._id, (patch) =>
        patch.ifRevisionId(item._rev).set({ name: item.name }),
      );
    }
    remove.delete(doc._id);
  }
  await remove.commit({ visibility: "sync" });
  if ((await client.fetch(count)) !== 0)
    throw new Error("Recheck remaining records");
  return { dryRun: false, moved: total };
}

export function options(args, env) {
  const {
    SANITY_MIGRATION_PROJECT_ID: projectId,
    SANITY_MIGRATION_DATASET: dataset,
    SANITY_MIGRATION_TOKEN: token,
  } = env;
  if (!projectId || !dataset || !token)
    throw new Error("Missing migration environment");
  if (
    args.length &&
    (args.length !== 3 ||
      args[0] !== "--apply" ||
      args[1] !== projectId + "/" + dataset ||
      !/^[1-9]\d*$/.test(args[2]))
  )
    throw new Error("Unexpected arguments");
  return {
    config: {
      projectId,
      dataset,
      token,
      apiVersion: "2025-07-10",
      useCdn: false,
      perspective: "raw",
      maxRetries: 0,
    },
    expected: args.length ? Number(args[2]) : undefined,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const { config, expected } = options(process.argv.slice(2), process.env);
    console.log(await migrate(createClient(config), expected));
  } catch {
    console.error(
      "Migration stopped. Check target, permissions, count, references and private copies. Re-run dry-run before retrying.",
    );
    process.exitCode = 1;
  }
}
