import { sha256Hex } from "./checksum";

export const V6_MIGRATION_VERSION = 6;
export const V6_MIGRATION_NAME = "generic_csv_asset_class_runtime_fence";

/**
 * Parser v2 gives imported executions durable Stock/ETF semantics without
 * changing the v1 table layout. A migration receipt is still required: it
 * prevents an older parser-v1 runtime from opening and reinterpreting the same
 * live database after this runtime has written parser-v2 state.
 */
export const V6_MIGRATION_BODY: readonly string[] = Object.freeze([]);

export function v6MigrationChecksumInput(): string {
  return JSON.stringify({
    toVersion: V6_MIGRATION_VERSION,
    name: V6_MIGRATION_NAME,
    statements: V6_MIGRATION_BODY,
  });
}

export const V6_MIGRATION_CHECKSUM_SHA256 = sha256Hex(v6MigrationChecksumInput());

const migrationReceiptStatement = `INSERT INTO schema_migrations (
    version, name, checksum_sha256, applied_at_ms
  ) VALUES (
    ${V6_MIGRATION_VERSION},
    '${V6_MIGRATION_NAME}',
    '${V6_MIGRATION_CHECKSUM_SHA256}',
    CAST(unixepoch() AS INTEGER) * 1000
  ) ON CONFLICT(version) DO NOTHING`;

export const V6_MIGRATION_STATEMENTS: readonly string[] = Object.freeze([
  migrationReceiptStatement,
]);
