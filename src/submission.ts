import { createHmac } from "node:crypto";
import { schemaStats } from "./schemaStats.ts";
import { analyzeDocument } from "./analyze.ts";
import type { loadSchemaSnapshot } from "./load.ts";

import { submissionKey } from "./localKey.ts";

type Snapshot = ReturnType<typeof loadSchemaSnapshot>;

// Fixed-width prefixes stay stable when the same document appears in another sample.
const publicIdLength = 16;

function registerId(digest: string, known: Map<string, string>) {
  const prefix = digest.slice(0, publicIdLength);
  const previous = known.get(prefix);
  if (previous !== undefined && previous !== digest) {
    throw new Error("Public ID prefix collision. Use a different GRAPHQL_STATS_KEY and regenerate the submission.");
  }
  known.set(prefix, digest);
  return { prefix, isNew: previous === undefined };
}

export class Submission {
  private readonly key: string;
  private readonly omitSensitive: boolean;
  private readonly snapshots = new WeakMap<Snapshot, string>();
  private readonly documentDigests = new Map<string, string>();
  private readonly schemaDigests = new Map<string, string>();
  readonly schemas: ({ schemaId: string } & Partial<ReturnType<typeof schemaStats>>)[] = [];
  readonly documents: ReturnType<typeof documentRow>[] = [];
  readonly operations: ReturnType<typeof operationRow>[] = [];

  constructor(key = submissionKey(), omitSensitive = false) {
    this.key = key;
    this.omitSensitive = omitSensitive;
  }

  private id(...parts: string[]) {
    const mac = createHmac("sha512", this.key);
    for (const part of parts) {
      const length = Buffer.alloc(8);
      length.writeBigUInt64BE(BigInt(Buffer.byteLength(part)));
      mac.update(length).update(part);
    }
    return mac.digest("hex");
  }

  add(body: string, snapshot?: Snapshot) {
    let schemaId = snapshot && this.snapshots.get(snapshot);
    if (snapshot && !schemaId) {
      schemaId = this.id("schema-v1", snapshot.source);
      const { prefix, isNew } = registerId(schemaId, this.schemaDigests);
      this.snapshots.set(snapshot, schemaId);
      if (isNew) {
        this.schemas.push({ schemaId: prefix, ...(this.omitSensitive ? {} : schemaStats(snapshot.schema)) });
      }
    }
    const documentId = this.id("document-v2", schemaId ?? "", body);
    const { prefix, isNew } = registerId(documentId, this.documentDigests);
    if (!isNew) return;
    const stats = analyzeDocument(body, { schema: snapshot?.schema, omitSensitive: this.omitSensitive });
    this.documents.push(documentRow(stats, prefix, schemaId?.slice(0, publicIdLength) ?? null));
    stats.ops.forEach((op, index) => {
      const operationId = this.id("operation-v2", documentId, String(index));
      this.operations.push(operationRow(op, prefix, operationId));
    });
    return stats;
  }
}

function documentRow(d: ReturnType<typeof analyzeDocument>, documentId: string, schemaId: string | null) {
  const l = d.lexical;
  const parsed = d.parseError === null;
  const total = l && l.tokens + l.ignoredTokens;
  return {
    _documentId: documentId,
    schemaId,
    validationStatus: !parsed ? "parseFailure" : d.validationErrors === null ? (schemaId ? "undetermined" : "schemaless") : d.validationErrors ? "invalid" : "valid",
    astNodeCount: d.writtenShape?.astNodeCount ?? null,
    maxAstDepth: d.writtenShape?.maxAstDepth ?? null,
    writtenSpreadCount: d.writtenShape?.writtenSpreadCount ?? null,
    maxWrittenSelectionSetWidth: d.writtenShape?.maxWrittenSelectionSetWidth ?? null,
    maxWrittenSelectionSetDepth: d.writtenShape?.maxWrittenSelectionSetDepth ?? null,
    maxOperationNameLength: d.writtenShape?.maxOperationNameLength ?? null,
    maxFragmentNameLength: d.writtenShape?.maxFragmentNameLength ?? null,
    maxLexicalTokenLength: l?.maxLexicalTokenLength ?? null, maxCommentLength: l?.maxCommentLength ?? null,
    documentByteLength: d.documentByteLength, lexicalTokenCount: l?.tokens ?? null,
    ignoredTokenCount: l?.ignoredTokens ?? null, ignoredByteLength: l?.ignoredBytes ?? null,
    ignoredTokenFraction: l && total ? l.ignoredTokens / total : null,
    numberOfLines: l?.lines ?? null, commentCount: l?.comments ?? null,
    queryOperationCount: parsed ? d.queries : null, mutationOperationCount: parsed ? d.mutations : null,
    subscriptionOperationCount: parsed ? d.subscriptions : null, anonymousOperationCount: parsed ? d.anonymousOperations : null,
    namedFragmentCount: parsed ? d.fragmentDefinitions : null, unusedFragmentCount: parsed ? d.unusedFragments : null,
    writtenDirectiveCount: parsed ? d.directiveUsagesWritten : null,
    validationErrorCount: d.validationErrors, validationErrorsTruncated: d.validationErrorsTruncated,
  };
}

function operationRow(o: ReturnType<typeof analyzeDocument>["ops"][number], documentId: string, operationId: string) {
  return {
    _documentId: documentId,
    _operationId: operationId,
    ...o.shape,
    unusedVariableDefinitionCount: o.expansionTruncated ? null : o.shape.unusedVariableDefinitionCount,
    operationKind: o.type, expansionTruncated: o.expansionTruncated,
    fieldOccurrenceCount: o.totalFields, maxFieldDepth: o.maxFieldDepth, maxSelectionSetDepth: o.maxSelectionSetDepth,
    aliasOccurrenceCount: o.totalAliases, maxAliasesPerField: o.maxAliasesPerField,
    fragmentSpreadCount: o.totalFragmentSpreads, reachableFragmentCount: o.totalFragments,
    variableDefinitionCount: o.totalVariables, directiveApplicationCount: o.totalDirectiveUsages,
    conditionalDirectiveCount: o.conditionalDirectiveCount, conditionVariableCount: o.conditionVariableCount,
    maxConditionalDirectiveDepth: o.maxConditionalDirectiveDepth, inlineFragmentCount: o.totalInlineFragments,
    typenameFieldCount: o.typenameFields, maxListFieldDepth: o.maxListFieldDepth,
    fieldCountByListDepth: o.fieldCountByListDepth, maxSelectionSetDepthByListDepth: o.maxSelectionSetDepthByListDepth,
    maxTypeRepetitions: o.maxSelfReferentialDepth, deprecatedFieldOccurrenceCount: o.deprecatedFieldUsages,
    mergedMeasurementComplete: o.mergedMeasurementComplete,
    mergedRootFieldCount: o.mergedMeasurementComplete ? o.rootFields : null,
    maxMergedSiblingWidth: o.mergedMeasurementComplete ? o.maxFieldsPerSelectionSet : null,
    maxMergedFieldCount: o.mergedMeasurementComplete ? o.maxMergedFieldCount : null,
  };
}
