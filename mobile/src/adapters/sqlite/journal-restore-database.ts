import {
  canonicalJournalArchiveJson,
  type JournalArchiveJson,
} from "../../application/journal-archive";
import type {
  SqlDatabase,
  SqlParameters,
  SqlRow,
} from "../../application/sql-database";
import { assertGenericCsvNoIdClassIsolation } from "../generic-csv-import-identity";
import {
  SQLITE_JOURNAL_ARCHIVE_TABLES,
  SQLITE_JOURNAL_ARCHIVE_V5_TABLES,
  type SqliteArchiveTable,
} from "./journal-archive";
import type { DecodedSqliteJournalRestoreArchive } from "./journal-restore";

type SqliteJournalArchiveTableName = typeof SQLITE_JOURNAL_ARCHIVE_TABLES[number];

export type SqliteRestoreDestinationState =
  | "empty"
  | "already-restored"
  | "nonempty";

const INSERT_ORDER: readonly SqliteJournalArchiveTableName[] = Object.freeze([
  "currencies",
  "workspaces",
  "accounts",
  "instruments",
  "import_batches",
  "import_source_rows",
  "import_issues",
  "executions",
  "execution_versions",
  "execution_fee_components",
  "execution_heads",
  "execution_sources",
  "import_execution_occurrences",
  "import_receipts",
  "import_rollbacks",
  "manual_execution_submissions",
  "projection_rebuild_runs",
  "trade_subjects",
  "trade_projections",
  "trade_execution_allocations",
  "trade_lot_matches",
  "trade_money_totals",
  "projection_active_state",
  "review_terms",
  "playbooks",
  "playbook_rules",
]);

const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;
const V5_TABLE_NAMES: ReadonlySet<string> = new Set(SQLITE_JOURNAL_ARCHIVE_V5_TABLES);


function asArchiveJson(value: unknown): JournalArchiveJson {
  return value as JournalArchiveJson;
}

function quoteIdentifier(identifier: string): string {
  if (!IDENTIFIER_PATTERN.test(identifier)) {
    throw new Error("The restore payload contains an unsupported SQL identifier.");
  }
  return `"${identifier}"`;
}

export function sqliteRestoreTable(
  tables: readonly SqliteArchiveTable[],
  name: SqliteJournalArchiveTableName,
): SqliteArchiveTable {
  const table = tables.find((candidate) => candidate.name === name);
  if (table === undefined) throw new Error(`Restore table ${name} is missing.`);
  return table;
}

function optionalRestoreTable(
  tables: readonly SqliteArchiveTable[],
  name: SqliteJournalArchiveTableName,
): SqliteArchiveTable | undefined {
  return tables.find((candidate) => candidate.name === name);
}

function portableTableValue(table: SqliteArchiveTable): JournalArchiveJson {
  return asArchiveJson({
    name: table.name,
    columns: table.columns,
    rows: table.rows,
  });
}

export function sqlitePortableTablesEqual(
  left: readonly SqliteArchiveTable[],
  right: readonly SqliteArchiveTable[],
): boolean {
  for (const name of SQLITE_JOURNAL_ARCHIVE_TABLES) {
    if (name === "schema_migrations") continue;
    const leftTable = left.find((candidate) => candidate.name === name);
    const rightTable = right.find((candidate) => candidate.name === name);
    if (leftTable === undefined || rightTable === undefined) {
      const present = leftTable ?? rightTable;
      if (
        V5_TABLE_NAMES.has(name)
        && present !== undefined
        && present.rows.length === 0
      ) {
        continue;
      }
      return false;
    }
    if (
      canonicalJournalArchiveJson(portableTableValue(leftTable))
      !== canonicalJournalArchiveJson(portableTableValue(rightTable))
    ) {
      return false;
    }
  }
  return true;
}

function requiredColumnIndex(table: SqliteArchiveTable, name: string): number {
  const index = table.columns.findIndex((column) => column.name === name);
  if (index < 0) throw new Error(`Restore table ${table.name} is missing column ${name}.`);
  return index;
}

function requiredText(row: readonly (string | null)[], index: number, label: string): string {
  const value = row[index];
  if (typeof value !== "string") throw new Error(`${label} must be text.`);
  return value;
}

function migrationIdentityRows(
  table: SqliteArchiveTable,
): readonly (readonly string[])[] {
  const versionIndex = requiredColumnIndex(table, "version");
  const nameIndex = requiredColumnIndex(table, "name");
  const checksumIndex = requiredColumnIndex(table, "checksum_sha256");
  return Object.freeze(table.rows.map((row) => Object.freeze([
    requiredText(row, versionIndex, "Migration version"),
    requiredText(row, nameIndex, "Migration name"),
    requiredText(row, checksumIndex, "Migration checksum"),
  ])));
}

function migrationBaselinesEqual(
  left: readonly SqliteArchiveTable[],
  right: readonly SqliteArchiveTable[],
): boolean {
  return canonicalJournalArchiveJson(asArchiveJson(migrationIdentityRows(
    sqliteRestoreTable(left, "schema_migrations"),
  ))) === canonicalJournalArchiveJson(asArchiveJson(migrationIdentityRows(
    sqliteRestoreTable(right, "schema_migrations"),
  )));
}

export function classifySqliteRestoreDestination(
  destination: readonly SqliteArchiveTable[],
  source: readonly SqliteArchiveTable[],
): SqliteRestoreDestinationState {
  if (!migrationBaselinesEqual(destination, source)) {
    throw new Error("The destination migration baseline is incompatible with this archive.");
  }
  if (sqlitePortableTablesEqual(destination, source)) return "already-restored";
  const destinationMetrics = sqliteRestoreTable(destination, "metric_definitions");
  const sourceMetrics = sqliteRestoreTable(source, "metric_definitions");
  if (
    canonicalJournalArchiveJson(portableTableValue(destinationMetrics))
    !== canonicalJournalArchiveJson(portableTableValue(sourceMetrics))
  ) {
    throw new Error("The destination metric definitions are incompatible with this archive.");
  }
  const hasUserRows = SQLITE_JOURNAL_ARCHIVE_TABLES.some((name) => (
    name !== "schema_migrations"
    && name !== "metric_definitions"
    && sqliteRestoreTable(destination, name).rows.length > 0
  ));
  return hasUserRows ? "nonempty" : "empty";
}

async function insertRow(
  database: SqlDatabase,
  table: SqliteArchiveTable,
  row: readonly (string | null)[],
): Promise<void> {
  if (row.length !== table.columns.length) {
    throw new Error(`Restore table ${table.name} contains a row with the wrong width.`);
  }
  const columns = table.columns.map((column) => quoteIdentifier(column.name));
  const placeholders = table.columns.map((column) => (
    column.declaredType === "INTEGER" ? "CAST(? AS INTEGER)" : "?"
  ));
  await database.run(
    `INSERT INTO ${quoteIdentifier(table.name)} (${columns.join(", ")})
     VALUES (${placeholders.join(", ")})`,
    row as SqlParameters,
  );
}

async function insertTableRows(
  database: SqlDatabase,
  tables: readonly SqliteArchiveTable[],
  name: SqliteJournalArchiveTableName,
): Promise<void> {
  const table = sqliteRestoreTable(tables, name);
  for (const row of table.rows) await insertRow(database, table, row);
}

interface ReviewVersionRow {
  readonly row: readonly (string | null)[];
  readonly id: string;
  readonly workspaceId: string;
  readonly tradeSubjectId: string;
  readonly version: bigint;
  readonly supersedesId: string | null;
}

function reviewKey(workspaceId: string, tradeSubjectId: string): string {
  return JSON.stringify([workspaceId, tradeSubjectId]);
}

function decodeReviewVersions(
  table: SqliteArchiveTable,
): ReadonlyMap<string, readonly ReviewVersionRow[]> {
  const idIndex = requiredColumnIndex(table, "id");
  const workspaceIndex = requiredColumnIndex(table, "workspace_id");
  const subjectIndex = requiredColumnIndex(table, "trade_subject_id");
  const versionIndex = requiredColumnIndex(table, "version_number");
  const supersedesIndex = requiredColumnIndex(table, "supersedes_version_id");
  const grouped = new Map<string, ReviewVersionRow[]>();
  for (const row of table.rows) {
    const workspaceId = requiredText(row, workspaceIndex, "Review workspace");
    const tradeSubjectId = requiredText(row, subjectIndex, "Review trade subject");
    const versionText = requiredText(row, versionIndex, "Review version");
    const supersedesId = row[supersedesIndex];
    if (supersedesId !== null && typeof supersedesId !== "string") {
      throw new Error("Review predecessor must be text or null.");
    }
    const value: ReviewVersionRow = {
      row,
      id: requiredText(row, idIndex, "Review id"),
      workspaceId,
      tradeSubjectId,
      version: BigInt(versionText),
      supersedesId,
    };
    const key = reviewKey(workspaceId, tradeSubjectId);
    const values = grouped.get(key) ?? [];
    values.push(value);
    grouped.set(key, values);
  }
  for (const [key, values] of grouped) {
    values.sort((left, right) => left.version < right.version ? -1 : left.version > right.version ? 1 : 0);
    values.forEach((value, index) => {
      const expectedVersion = BigInt(index + 1);
      const expectedPredecessor = index === 0 ? null : values[index - 1]?.id ?? null;
      if (
        value.version !== expectedVersion
        || value.supersedesId !== expectedPredecessor
      ) {
        throw new Error("Review versions do not form one contiguous immutable chain.");
      }
    });
    grouped.set(key, values);
  }
  return grouped;
}

interface ReviewHeadRow {
  readonly row: readonly (string | null)[];
  readonly workspaceId: string;
  readonly tradeSubjectId: string;
  readonly reviewVersionId: string;
  readonly changedAtMs: string;
}

function decodeReviewHeads(
  table: SqliteArchiveTable,
): ReadonlyMap<string, ReviewHeadRow> {
  const workspaceIndex = requiredColumnIndex(table, "workspace_id");
  const subjectIndex = requiredColumnIndex(table, "trade_subject_id");
  const versionIndex = requiredColumnIndex(table, "review_version_id");
  const changedIndex = requiredColumnIndex(table, "changed_at_ms");
  const heads = new Map<string, ReviewHeadRow>();
  for (const row of table.rows) {
    const value: ReviewHeadRow = {
      row,
      workspaceId: requiredText(row, workspaceIndex, "Review-head workspace"),
      tradeSubjectId: requiredText(row, subjectIndex, "Review-head trade subject"),
      reviewVersionId: requiredText(row, versionIndex, "Review-head version"),
      changedAtMs: requiredText(row, changedIndex, "Review-head timestamp"),
    };
    const key = reviewKey(value.workspaceId, value.tradeSubjectId);
    if (heads.has(key)) throw new Error("Restore payload contains duplicate review heads.");
    heads.set(key, value);
  }
  return heads;
}

async function insertTemporaryReviewHead(
  database: SqlDatabase,
  table: SqliteArchiveTable,
  head: ReviewHeadRow,
  reviewVersionId: string,
): Promise<void> {
  const versionIndex = requiredColumnIndex(table, "review_version_id");
  const temporary = [...head.row];
  temporary[versionIndex] = reviewVersionId;
  await insertRow(database, table, temporary);
}

async function advanceReviewHead(
  database: SqlDatabase,
  head: ReviewHeadRow,
  reviewVersionId: string,
): Promise<void> {
  const result = await database.run(
    `UPDATE "trade_review_heads"
        SET "review_version_id" = ?, "changed_at_ms" = CAST(? AS INTEGER)
      WHERE "workspace_id" = ? AND "trade_subject_id" = ?`,
    [reviewVersionId, head.changedAtMs, head.workspaceId, head.tradeSubjectId],
  );
  if (result.changes !== 1) throw new Error("Restore could not advance one review head.");
}

async function restoreReviewChains(
  database: SqlDatabase,
  tables: readonly SqliteArchiveTable[],
): Promise<void> {
  const versionTable = sqliteRestoreTable(tables, "trade_review_versions");
  const headTable = sqliteRestoreTable(tables, "trade_review_heads");
  const versionsByKey = decodeReviewVersions(versionTable);
  const headsByKey = decodeReviewHeads(headTable);
  for (const key of headsByKey.keys()) {
    if (!versionsByKey.has(key)) {
      throw new Error("Restore payload contains a review head without review history.");
    }
  }
  for (const key of [...versionsByKey.keys()].sort()) {
    const versions = versionsByKey.get(key);
    if (versions === undefined || versions.length === 0) continue;
    const head = headsByKey.get(key);
    const first = versions[0];
    if (first === undefined) continue;
    await insertRow(database, versionTable, first.row);
    if (head === undefined) {
      throw new Error("A review history is missing its current head.");
    }
    const last = versions.at(-1);
    if (last === undefined || head.reviewVersionId !== last.id) {
      throw new Error("A review head does not point to its latest immutable version.");
    }
    if (versions.length === 1) {
      await insertRow(database, headTable, head.row);
      continue;
    }
    await insertTemporaryReviewHead(database, headTable, head, first.id);
    for (let index = 1; index < versions.length; index += 1) {
      const version = versions[index];
      if (version === undefined) throw new Error("A review chain is incomplete.");
      await insertRow(database, versionTable, version.row);
      await advanceReviewHead(database, head, version.id);
    }
  }
}

interface PlaybookDefinitionRestoreVersion {
  readonly row: readonly (string | null)[];
  readonly id: string;
  readonly playbookId: string;
  readonly version: bigint;
  readonly normalizedName: string;
  readonly state: string;
}

interface PlaybookDefinitionRestoreHead {
  readonly row: readonly (string | null)[];
  readonly workspaceId: string;
  readonly playbookId: string;
  readonly definitionVersionId: string;
  readonly changedAtMs: string;
}

async function restorePlaybookDefinitionChains(
  database: SqlDatabase,
  tables: readonly SqliteArchiveTable[],
): Promise<void> {
  const definitionTable = optionalRestoreTable(tables, "playbook_definitions");
  if (definitionTable === undefined) return;
  const versionTable = sqliteRestoreTable(tables, "playbook_definition_versions");
  const ruleTable = sqliteRestoreTable(tables, "playbook_definition_rules");
  const headTable = sqliteRestoreTable(tables, "playbook_definition_heads");
  await insertTableRows(database, tables, "playbook_definitions");

  const versionIdIndex = requiredColumnIndex(versionTable, "id");
  const versionPlaybookIndex = requiredColumnIndex(versionTable, "playbook_id");
  const versionNumberIndex = requiredColumnIndex(versionTable, "version_number");
  const versionNameIndex = requiredColumnIndex(versionTable, "normalized_name");
  const versionStateIndex = requiredColumnIndex(versionTable, "state");
  const versionsByPlaybook = new Map<string, PlaybookDefinitionRestoreVersion[]>();
  for (const row of versionTable.rows) {
    const playbookId = requiredText(
      row,
      versionPlaybookIndex,
      "Playbook-definition version playbook",
    );
    const versions = versionsByPlaybook.get(playbookId) ?? [];
    versions.push({
      row,
      id: requiredText(row, versionIdIndex, "Playbook-definition version id"),
      playbookId,
      version: BigInt(requiredText(
        row,
        versionNumberIndex,
        "Playbook-definition version number",
      )),
      normalizedName: requiredText(
        row,
        versionNameIndex,
        "Playbook-definition normalized name",
      ),
      state: requiredText(row, versionStateIndex, "Playbook-definition state"),
    });
    versionsByPlaybook.set(playbookId, versions);
  }
  for (const [playbookId, versions] of versionsByPlaybook) {
    versions.sort((left, right) => (
      left.version < right.version ? -1 : left.version > right.version ? 1 : 0
    ));
    versionsByPlaybook.set(playbookId, versions);
  }

  const ruleVersionIndex = requiredColumnIndex(ruleTable, "definition_version_id");
  const rulesByVersion = new Map<string, (readonly (string | null)[])[]>();
  for (const row of ruleTable.rows) {
    const versionId = requiredText(row, ruleVersionIndex, "Playbook-definition rule version");
    const rules = rulesByVersion.get(versionId) ?? [];
    rules.push(row);
    rulesByVersion.set(versionId, rules);
  }

  const headWorkspaceIndex = requiredColumnIndex(headTable, "workspace_id");
  const headPlaybookIndex = requiredColumnIndex(headTable, "playbook_id");
  const headVersionIndex = requiredColumnIndex(headTable, "definition_version_id");
  const headChangedIndex = requiredColumnIndex(headTable, "changed_at_ms");
  const headByPlaybook = new Map<string, PlaybookDefinitionRestoreHead>();
  for (const row of headTable.rows) {
    const playbookId = requiredText(row, headPlaybookIndex, "Playbook-definition head id");
    headByPlaybook.set(playbookId, {
      row,
      workspaceId: requiredText(
        row,
        headWorkspaceIndex,
        "Playbook-definition head workspace",
      ),
      playbookId,
      definitionVersionId: requiredText(
        row,
        headVersionIndex,
        "Playbook-definition head version",
      ),
      changedAtMs: requiredText(
        row,
        headChangedIndex,
        "Playbook-definition head timestamp",
      ),
    });
  }

  const insertVersion = async (version: PlaybookDefinitionRestoreVersion): Promise<void> => {
    await insertRow(database, versionTable, version.row);
    for (const rule of rulesByVersion.get(version.id) ?? []) {
      await insertRow(database, ruleTable, rule);
    }
  };
  for (const playbookId of [...versionsByPlaybook.keys()].sort()) {
    const versions = versionsByPlaybook.get(playbookId);
    const first = versions?.[0];
    const latest = versions?.at(-1);
    const head = headByPlaybook.get(playbookId);
    if (
      versions === undefined
      || first === undefined
      || latest === undefined
      || head === undefined
      || head.definitionVersionId !== latest.id
    ) {
      throw new Error("A playbook-definition history is missing its current head.");
    }
    await insertVersion(first);
    if (versions.length === 1) {
      await insertRow(database, headTable, head.row);
      continue;
    }
    const temporaryHead = [...head.row];
    temporaryHead[headVersionIndex] = first.id;
    temporaryHead[requiredColumnIndex(headTable, "normalized_current_name")]
      = first.normalizedName;
    temporaryHead[requiredColumnIndex(headTable, "current_state")] = first.state;
    await insertRow(database, headTable, temporaryHead);
    for (let index = 1; index < versions.length; index += 1) {
      const version = versions[index];
      if (version === undefined) {
        throw new Error("A playbook-definition chain is incomplete.");
      }
      await insertVersion(version);
      const result = await database.run(
        `UPDATE "playbook_definition_heads"
            SET "definition_version_id" = ?, "normalized_current_name" = ?,
                "current_state" = ?, "changed_at_ms" = CAST(? AS INTEGER)
          WHERE "workspace_id" = ? AND "playbook_id" = ?`,
        [
          version.id,
          version.normalizedName,
          version.state,
          head.changedAtMs,
          head.workspaceId,
          head.playbookId,
        ],
      );
      if (result.changes !== 1) {
        throw new Error("Restore could not advance one playbook-definition head.");
      }
    }
  }
}
interface DailyEntryVersionRow {
  readonly row: readonly (string | null)[];
  readonly id: string;
  readonly workspaceId: string;
  readonly isoDate: string;
  readonly version: bigint;
  readonly supersedesId: string | null;
}

function dailyEntryKey(workspaceId: string, isoDate: string): string {
  return JSON.stringify([workspaceId, isoDate]);
}

function decodeDailyEntryVersions(
  table: SqliteArchiveTable,
): ReadonlyMap<string, readonly DailyEntryVersionRow[]> {
  const idIndex = requiredColumnIndex(table, "id");
  const workspaceIndex = requiredColumnIndex(table, "workspace_id");
  const dateIndex = requiredColumnIndex(table, "journal_date");
  const versionIndex = requiredColumnIndex(table, "version_number");
  const supersedesIndex = requiredColumnIndex(table, "supersedes_version_id");
  const grouped = new Map<string, DailyEntryVersionRow[]>();
  for (const row of table.rows) {
    const workspaceId = requiredText(row, workspaceIndex, "Daily-entry workspace");
    const isoDate = requiredText(row, dateIndex, "Daily-entry date");
    const supersedesId = row[supersedesIndex];
    if (supersedesId !== null && typeof supersedesId !== "string") {
      throw new Error("Daily-entry predecessor must be text or null.");
    }
    const value: DailyEntryVersionRow = {
      row,
      id: requiredText(row, idIndex, "Daily-entry id"),
      workspaceId,
      isoDate,
      version: BigInt(requiredText(row, versionIndex, "Daily-entry version")),
      supersedesId,
    };
    const key = dailyEntryKey(workspaceId, isoDate);
    const values = grouped.get(key) ?? [];
    values.push(value);
    grouped.set(key, values);
  }
  for (const [key, values] of grouped) {
    values.sort((left, right) => (
      left.version < right.version ? -1 : left.version > right.version ? 1 : 0
    ));
    values.forEach((value, index) => {
      if (
        value.version !== BigInt(index + 1)
        || value.supersedesId !== (index === 0 ? null : values[index - 1]?.id ?? null)
      ) {
        throw new Error("Daily-entry versions do not form one contiguous immutable chain.");
      }
    });
    grouped.set(key, values);
  }
  return grouped;
}

interface DailyEntryHeadRow {
  readonly row: readonly (string | null)[];
  readonly workspaceId: string;
  readonly isoDate: string;
  readonly entryVersionId: string;
  readonly changedAtMs: string;
}

function decodeDailyEntryHeads(
  table: SqliteArchiveTable,
): ReadonlyMap<string, DailyEntryHeadRow> {
  const workspaceIndex = requiredColumnIndex(table, "workspace_id");
  const dateIndex = requiredColumnIndex(table, "journal_date");
  const versionIndex = requiredColumnIndex(table, "entry_version_id");
  const changedIndex = requiredColumnIndex(table, "changed_at_ms");
  const heads = new Map<string, DailyEntryHeadRow>();
  for (const row of table.rows) {
    const value: DailyEntryHeadRow = {
      row,
      workspaceId: requiredText(row, workspaceIndex, "Daily-entry-head workspace"),
      isoDate: requiredText(row, dateIndex, "Daily-entry-head date"),
      entryVersionId: requiredText(row, versionIndex, "Daily-entry-head version"),
      changedAtMs: requiredText(row, changedIndex, "Daily-entry-head timestamp"),
    };
    const key = dailyEntryKey(value.workspaceId, value.isoDate);
    if (heads.has(key)) throw new Error("Restore payload contains duplicate daily-entry heads.");
    heads.set(key, value);
  }
  return heads;
}

async function insertTemporaryDailyEntryHead(
  database: SqlDatabase,
  table: SqliteArchiveTable,
  head: DailyEntryHeadRow,
  entryVersionId: string,
): Promise<void> {
  const versionIndex = requiredColumnIndex(table, "entry_version_id");
  const temporary = [...head.row];
  temporary[versionIndex] = entryVersionId;
  await insertRow(database, table, temporary);
}

async function advanceDailyEntryHead(
  database: SqlDatabase,
  head: DailyEntryHeadRow,
  entryVersionId: string,
): Promise<void> {
  const result = await database.run(
    `UPDATE "daily_journal_entry_heads"
        SET "entry_version_id" = ?, "changed_at_ms" = CAST(? AS INTEGER)
      WHERE "workspace_id" = ? AND "journal_date" = ?`,
    [entryVersionId, head.changedAtMs, head.workspaceId, head.isoDate],
  );
  if (result.changes !== 1) {
    throw new Error("Restore could not advance one daily-entry head.");
  }
}

async function restoreDailyEntryChains(
  database: SqlDatabase,
  tables: readonly SqliteArchiveTable[],
): Promise<void> {
  const versionTable = sqliteRestoreTable(tables, "daily_journal_entry_versions");
  const headTable = sqliteRestoreTable(tables, "daily_journal_entry_heads");
  const versionsByKey = decodeDailyEntryVersions(versionTable);
  const headsByKey = decodeDailyEntryHeads(headTable);
  for (const key of headsByKey.keys()) {
    if (!versionsByKey.has(key)) {
      throw new Error("Restore payload contains a daily-entry head without history.");
    }
  }
  for (const key of [...versionsByKey.keys()].sort()) {
    const versions = versionsByKey.get(key);
    if (versions === undefined || versions.length === 0) continue;
    const first = versions[0];
    const head = headsByKey.get(key);
    if (first === undefined || head === undefined) {
      throw new Error("A daily-entry history is missing its current head.");
    }
    const last = versions.at(-1);
    if (last === undefined || head.entryVersionId !== last.id) {
      throw new Error("A daily-entry head does not point to its latest immutable version.");
    }
    await insertRow(database, versionTable, first.row);
    if (versions.length === 1) {
      await insertRow(database, headTable, head.row);
      continue;
    }
    await insertTemporaryDailyEntryHead(database, headTable, head, first.id);
    for (let index = 1; index < versions.length; index += 1) {
      const version = versions[index];
      if (version === undefined) throw new Error("A daily-entry chain is incomplete.");
      await insertRow(database, versionTable, version.row);
      await advanceDailyEntryHead(database, head, version.id);
    }
  }
}

/**
 * Replays only a decoder-produced archive. Keeping the validated envelope in
 * the signature prevents structural table objects from becoming a SQL input.
 */
export async function restoreSqliteJournalTables(
  database: SqlDatabase,
  source: DecodedSqliteJournalRestoreArchive,
): Promise<void> {
  const tables = source.tables;
  for (const name of INSERT_ORDER) await insertTableRows(database, tables, name);
  await restorePlaybookDefinitionChains(database, tables);
  await restoreReviewChains(database, tables);
  await insertTableRows(database, tables, "trade_review_term_assignments");
  await insertTableRows(database, tables, "trade_review_rule_results");
  if (
    optionalRestoreTable(tables, "trade_review_playbook_definition_links")
    !== undefined
  ) {
    await insertTableRows(database, tables, "trade_review_playbook_definition_links");
  }
  await restoreDailyEntryChains(database, tables);
  await insertTableRows(database, tables, "daily_journal_entry_term_assignments");
}

export async function assertSqliteRestoreDatabaseHealthy(
  database: SqlDatabase,
): Promise<void> {
  const foreignKeys = await database.query<SqlRow>("PRAGMA foreign_keys");
  if (foreignKeys.length !== 1 || foreignKeys[0]?.["foreign_keys"] !== 1) {
    throw new Error("SQLite foreign-key enforcement is unavailable during restore.");
  }
  const violations = await database.query<SqlRow>("PRAGMA foreign_key_check");
  if (violations.length !== 0) {
    throw new Error("The restored journal violates a foreign-key constraint.");
  }
  const retainedSources = await database.query<SqlRow>(
    `SELECT source.workspace_id, execution.account_id, instrument.symbol,
            instrument.asset_class, source.stable_source_key
       FROM execution_sources AS source
       JOIN execution_versions AS version ON version.id = source.execution_version_id
       JOIN executions AS execution ON execution.id = version.execution_id
       JOIN instruments AS instrument ON instrument.id = execution.instrument_id`,
  );
  assertGenericCsvNoIdClassIsolation(retainedSources.map((row) => {
    const workspaceId = row["workspace_id"];
    const accountId = row["account_id"];
    const symbol = row["symbol"];
    const assetClass = row["asset_class"];
    const stableSourceKey = row["stable_source_key"];
    if (
      typeof workspaceId !== "string"
      || typeof accountId !== "string"
      || typeof symbol !== "string"
      || typeof assetClass !== "string"
      || typeof stableSourceKey !== "string"
    ) {
      throw new Error("The restored journal contains malformed Generic CSV identity evidence.");
    }
    return { workspaceId, accountId, symbol, assetClass, stableSourceKey };
  }));
  const integrity = await database.query<SqlRow>("PRAGMA quick_check");
  const values = integrity[0] === undefined ? [] : Object.values(integrity[0]);
  if (integrity.length !== 1 || values.length !== 1 || values[0] !== "ok") {
    throw new Error("SQLite could not verify the restored journal.");
  }
}
