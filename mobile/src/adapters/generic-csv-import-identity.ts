const GENERIC_CSV_NO_ID_PATTERN = /^generic-csv:v1:fingerprint:([0-9a-f]{64}):([1-9][0-9]*)$/u;

export interface GenericCsvImportIdentityEvidence {
  readonly workspaceId: string;
  readonly accountId: string;
  readonly symbol: string;
  readonly assetClass: string;
  readonly stableSourceKey: string;
}

/**
 * No-ID Generic CSV rows are intentionally unable to prove that the same fill
 * changed asset class. Every retained occurrence therefore shares one
 * class-independent identity fence across active, void, and historical state.
 */
export function assertGenericCsvNoIdClassIsolation(
  evidence: readonly GenericCsvImportIdentityEvidence[],
): void {
  const classesByIdentity = new Map<string, string>();
  for (const candidate of evidence) {
    const match = GENERIC_CSV_NO_ID_PATTERN.exec(candidate.stableSourceKey);
    if (match === null) {
      if (candidate.stableSourceKey.startsWith("generic-csv:v1:fingerprint:")) {
        throw new Error("A Generic CSV no-ID source identity is malformed.");
      }
      continue;
    }
    const fingerprint = match[1];
    const ordinal = match[2];
    if (fingerprint === undefined || ordinal === undefined) {
      throw new Error("A Generic CSV no-ID source identity is malformed.");
    }
    const identity = JSON.stringify([
      candidate.workspaceId,
      candidate.accountId,
      candidate.symbol,
      fingerprint,
      ordinal,
    ]);
    const retainedClass = classesByIdentity.get(identity);
    if (retainedClass !== undefined && retainedClass !== candidate.assetClass) {
      throw new Error(
        "A Generic CSV no-ID execution identity is retained under different asset classes.",
      );
    }
    classesByIdentity.set(identity, candidate.assetClass);
  }
}
