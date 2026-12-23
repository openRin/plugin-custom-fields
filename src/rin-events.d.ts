import "@openrin/plugin-kernel";
import type { RinD1Database } from "@openrin/contracts";

declare module "@openrin/plugin-kernel" {
  interface Events {
    "entry:write-batch": (payload: {
      readonly db?: RinD1Database;
      readonly entryId: number;
      readonly entrySlug?: string;
      readonly isNew: boolean;
      readonly body: Record<string, unknown>;
      readonly pluginMeta?: Readonly<Record<string, unknown>>;
      readonly nowIso: string;
      readonly statements: unknown[];
    }) => void | Promise<void>;
    "entry:hydrate-batch-plan": (payload: {
      readonly db: RinD1Database;
      readonly entryIds?: readonly number[];
      readonly whereClause?: string;
      readonly whereArgs?: readonly unknown[];
      readonly statements: unknown[];
      readonly applyResults: Array<
        (
          results: ReadonlyArray<{ results?: unknown[] }>,
          offset: number,
          entries: Array<Record<string, unknown>>,
        ) => number
      >;
    }) => void | Promise<void>;
    "public:entries-contributors": (contributors: unknown[]) => unknown[] | Promise<unknown[]>;
    "public:entry-contributors": (contributors: unknown[]) => unknown[] | Promise<unknown[]>;
  }
}
