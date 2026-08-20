import * as lancedb from "@lancedb/lancedb";
import * as arrow from "apache-arrow";
import { loadConfig } from "../config";

/**
 * LanceDB connection and schemas.
 *
 * Embedded — a directory of files, no server and no Docker, with prebuilt binaries for
 * win32-x64. Two tables live here:
 *
 *   `chunks`  the knowledge-base corpus, rebuilt by `pnpm ingest`
 *   `memory`  past exchanges, appended forever as you use the assistant
 *
 * The split matters. The corpus is a fixed set rebuilt wholesale; memory grows without
 * bound and is written one row at a time from a request handler. A flat file was fine
 * for the first and is wrong for the second — appending to a packed Float32Array from
 * concurrent requests means rewriting the whole file under a lock.
 *
 * One property of the API to keep in mind everywhere below: LanceDB returns cosine
 * *distance*, while every threshold in this project is expressed as cosine
 * *similarity*. `similarity = 1 - distance`. Mixing them up silently inverts the
 * evidence gate, so the conversion is centralised in `toSimilarity`.
 */

/** Dimension of `Xenova/bge-small-en-v1.5`. Changing the embedder changes this. */
export const VECTOR_DIM = 384;

export const TABLES = {
  chunks: "chunks",
  memory: "memory",
} as const;

let connection: Promise<lancedb.Connection> | null = null;

export function db(): Promise<lancedb.Connection> {
  connection ??= lancedb.connect(loadConfig().lanceDir);
  return connection;
}

/** Test seam: drop the cached handle after pointing DATA_DIR somewhere else. */
export function resetConnection(): void {
  connection = null;
}

function vectorField(): arrow.Field {
  return new arrow.Field(
    "vector",
    new arrow.FixedSizeList(VECTOR_DIM, new arrow.Field("item", new arrow.Float32(), true)),
    true,
  );
}

const utf8 = (name: string) => new arrow.Field(name, new arrow.Utf8(), true);
const f64 = (name: string) => new arrow.Field(name, new arrow.Float64(), true);
const bool = (name: string) => new arrow.Field(name, new arrow.Bool(), true);

export function chunkSchema(): arrow.Schema {
  return new arrow.Schema([
    utf8("id"),
    utf8("source"),
    f64("page"),
    utf8("section"),
    utf8("text"),
    utf8("method"),
    bool("degraded"),
    f64("chars"),
    vectorField(),
  ]);
}

export function memorySchema(): arrow.Schema {
  return new arrow.Schema([
    utf8("id"),
    utf8("sessionId"),
    utf8("question"),
    utf8("answer"),
    /** Compact "source p.N" list, so recall can point back without re-retrieving. */
    utf8("sources"),
    bool("refused"),
    f64("createdAt"),
    vectorField(),
  ]);
}

/** Opens a table, creating it empty if this is the first run. */
export async function openTable(
  name: string,
  schema: arrow.Schema,
): Promise<lancedb.Table> {
  const connected = await db();
  const existing = await connected.tableNames();
  if (existing.includes(name)) return connected.openTable(name);
  return connected.createEmptyTable(name, schema);
}

export async function tableExists(name: string): Promise<boolean> {
  const connected = await db();
  return (await connected.tableNames()).includes(name);
}

/**
 * LanceDB reports cosine distance; the rest of this project speaks similarity.
 * Clamped because floating-point error can push an identical vector to -1e-8.
 */
export function toSimilarity(distance: number | undefined): number {
  if (distance === undefined || Number.isNaN(distance)) return 0;
  return Math.min(1, Math.max(-1, 1 - distance));
}

/**
 * Arrow returns fixed-size list columns as a Vector object, not a JS array.
 * `Array.from` on it works but allocates; this keeps the conversion in one place.
 */
export function toFloat32Array(value: unknown): Float32Array | null {
  if (value instanceof Float32Array) return value;
  if (Array.isArray(value)) return Float32Array.from(value as number[]);
  if (value && typeof (value as { toArray?: () => unknown }).toArray === "function") {
    const array = (value as { toArray: () => ArrayLike<number> }).toArray();
    return array instanceof Float32Array ? array : Float32Array.from(array);
  }
  return null;
}

/** Escapes a string for a LanceDB SQL predicate. Only ever used with our own ids. */
export function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
