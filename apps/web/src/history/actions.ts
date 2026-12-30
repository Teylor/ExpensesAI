import {
  type CommandActor,
  type CommandEnvelope,
  commandEnvelopeSchema,
  formatCommandActionSummary,
  type UserPreferences,
} from "@agenticf/domain";
import type { CommandHistoryItemDto } from "../api/client.js";
import type { OutboxEntry } from "../offline/db.js";

export type HistoryItemStatus = "pending" | "synced" | "failed" | "undone";
export type HistoryItemSource = "local" | "server";
export type HistoryFilter = "all" | "active" | "undone";

/** One row of the unified actions history (local outbox + server history). */
export interface HistoryActionItem {
  commandId: string;
  source: HistoryItemSource;
  status: HistoryItemStatus;
  actor: CommandActor;
  /** The command type (for iconography); e.g. `"transaction.record"`. */
  commandType: CommandEnvelope["type"];
  /** When the action was created (local: enqueuedAt, server: createdAt). */
  timestamp: string;
  undoneAt: string | null;
  /** Localized one-line summary for the command (T1 `formatCommandActionSummary`). */
  summary: string;
  /** Parsed original command envelope when available (used by Redo). */
  envelope: CommandEnvelope | null;
  canUndo: boolean;
  /** True when undoing this item requires a successful round-trip to the server. */
  requiresOnlineToUndo: boolean;
  /** True when this undone action can be re-applied via CommandBus. */
  canRedo: boolean;
  /** True when this undone row was already redone on this device. */
  isRedone: boolean;
}

export interface HistoryProjectionInput {
  localEntries: readonly OutboxEntry[];
  serverItems: readonly CommandHistoryItemDto[];
  preferences: UserPreferences;
  filter: HistoryFilter;
  redoneCommandIds?: ReadonlySet<string>;
}

export interface HistoryProjection {
  items: HistoryActionItem[];
  /** Always computed over the full deduplicated set, regardless of `filter`. */
  counts: { all: number; active: number; undone: number };
}

export interface BuildRedoEnvelopeOptions {
  readonly commandId: string;
  readonly issuedAtUtc: string;
  readonly generateEntityId: () => string;
  readonly existingAccountIds?: ReadonlySet<string>;
}

export interface RedoPreconditionState {
  readonly accountIds: ReadonlySet<string>;
  readonly transactionIds: ReadonlySet<string>;
  readonly categoryIds: ReadonlySet<string>;
  readonly recurringRuleIds: ReadonlySet<string>;
  readonly investmentIds: ReadonlySet<string>;
  readonly netWorthItemIds: ReadonlySet<string>;
}

function undoFlagsFor(status: HistoryItemStatus): {
  canUndo: boolean;
  requiresOnlineToUndo: boolean;
} {
  switch (status) {
    case "pending":
      // Undoable offline: the optimistic snapshot is reverted locally.
      return { canUndo: true, requiresOnlineToUndo: false };
    case "synced":
      // Already applied on the server: undo needs the remote undo endpoint.
      return { canUndo: true, requiresOnlineToUndo: true };
    case "failed":
    case "undone":
      return { canUndo: false, requiresOnlineToUndo: false };
  }
}

function redoFlagsFor(
  commandId: string,
  status: HistoryItemStatus,
  envelope: CommandEnvelope | null,
  redoneCommandIds: ReadonlySet<string>,
): { canRedo: boolean; isRedone: boolean } {
  if (status !== "undone") {
    return { canRedo: false, isRedone: false };
  }
  const isRedone = redoneCommandIds.has(commandId);
  const canRedo =
    !isRedone && envelope !== null && envelope.type !== "command.undo";
  return { canRedo, isRedone };
}

function projectLocalEntry(
  entry: OutboxEntry,
  preferences: UserPreferences,
  redoneCommandIds: ReadonlySet<string>,
): HistoryActionItem {
  const status: HistoryItemStatus =
    entry.status === "syncing" ? "pending" : entry.status;
  return {
    commandId: entry.commandId,
    source: "local",
    status,
    actor: entry.envelope.actor,
    commandType: entry.envelope.type,
    timestamp: entry.enqueuedAt,
    undoneAt: entry.status === "undone" ? (entry.undoneAt ?? null) : null,
    summary:
      entry.summary ?? formatCommandActionSummary(entry.envelope, preferences),
    envelope: entry.envelope,
    ...undoFlagsFor(status),
    ...redoFlagsFor(entry.commandId, status, entry.envelope, redoneCommandIds),
  };
}

function projectServerItem(
  item: CommandHistoryItemDto,
  preferences: UserPreferences,
  redoneCommandIds: ReadonlySet<string>,
): HistoryActionItem {
  const rawEnvelope = {
    commandId: item.commandId,
    actor: item.actor,
    issuedAtUtc: item.createdAt,
    type: item.commandType,
    payload: item.payload,
  };
  const parsed = commandEnvelopeSchema.safeParse({
    ...rawEnvelope,
    commandId: "00000000-0000-4000-8000-000000000000",
  });
  const envelope = parsed.success
    ? ({ ...parsed.data, commandId: item.commandId } as CommandEnvelope)
    : null;
  const status: HistoryItemStatus = item.undoneAt ? "undone" : "synced";
  return {
    commandId: item.commandId,
    source: "server",
    status,
    actor: item.actor,
    commandType: item.commandType as CommandEnvelope["type"],
    timestamp: item.createdAt,
    undoneAt: item.undoneAt,
    summary: formatCommandActionSummary(
      (envelope ?? rawEnvelope) as CommandEnvelope,
      preferences,
    ),
    envelope,
    ...undoFlagsFor(status),
    ...redoFlagsFor(item.commandId, status, envelope, redoneCommandIds),
  };
}

/**
 * Pure projection that unifies the local outbox rows with the server command
 * history into a single newest-first list.
 *
 * - Deduplicates by `commandId`; the local entry always wins (it is the most
 *   up-to-date lifecycle state for commands this device created).
 * - `counts` always reflects the full deduplicated set, not the filtered view.
 */
export function projectHistory(
  input: HistoryProjectionInput,
): HistoryProjection {
  const redoneCommandIds = input.redoneCommandIds ?? new Set<string>();
  const merged = new Map<string, HistoryActionItem>();

  for (const item of input.serverItems) {
    merged.set(
      item.commandId,
      projectServerItem(item, input.preferences, redoneCommandIds),
    );
  }
  for (const entry of input.localEntries) {
    merged.set(
      entry.commandId,
      projectLocalEntry(entry, input.preferences, redoneCommandIds),
    );
  }

  const all = [...merged.values()].sort((a, b) => {
    if (a.timestamp !== b.timestamp) {
      return a.timestamp < b.timestamp ? 1 : -1;
    }
    return a.commandId < b.commandId ? -1 : 1;
  });

  const items = all.filter((item) => {
    if (input.filter === "all") return true;
    if (input.filter === "undone") return item.status === "undone";
    return item.status !== "undone";
  });

  return {
    items,
    counts: {
      all: all.length,
      active: all.filter((item) => item.status !== "undone").length,
      undone: all.filter((item) => item.status === "undone").length,
    },
  };
}

/**
 * Builds a fresh, safe CommandEnvelope to re-apply an undone action via the
 * CommandBus without primary-key collisions:
 *
 * - `transaction.record` / `transaction.transfer`: generates a fresh
 *   `transactionId` because backend Undo soft-deletes rows in `transactions`.
 * - `account.create`: preserves the original `accountId` when deleted (so
 *   chained redos on transactions referencing it still match), or allocates a
 *   fresh UUID if an active account already uses that ID.
 * - `*.upsert` / `*.update` / `*.archive` / `*.delete`: preserves target IDs.
 * - `command.undo`: returns `null` (not redoable).
 */
export function buildRedoEnvelope(
  source: CommandEnvelope,
  options: BuildRedoEnvelopeOptions,
): CommandEnvelope | null {
  const baseMeta = {
    commandId: options.commandId,
    actor: "manual" as const,
    issuedAtUtc: options.issuedAtUtc,
  };

  switch (source.type) {
    case "command.undo":
      return null;

    case "account.create": {
      const originalId = source.payload.accountId;
      const accountId =
        originalId && !options.existingAccountIds?.has(originalId)
          ? originalId
          : options.generateEntityId();
      return {
        ...baseMeta,
        type: "account.create",
        payload: {
          ...source.payload,
          accountId,
        },
      };
    }

    case "transaction.record":
      return {
        ...baseMeta,
        type: "transaction.record",
        payload: {
          ...source.payload,
          transactionId: options.generateEntityId(),
        },
      };

    case "transaction.transfer":
      return {
        ...baseMeta,
        type: "transaction.transfer",
        payload: {
          ...source.payload,
          transactionId: options.generateEntityId(),
        },
      };

    default:
      return {
        ...source,
        ...baseMeta,
      };
  }
}

/**
 * Validates that entities referenced by a redo envelope still exist locally
 * before dispatching, preventing silent no-ops or broken-parent errors.
 */
export function validateRedoPreconditions(
  envelope: CommandEnvelope,
  state: RedoPreconditionState,
): boolean {
  switch (envelope.type) {
    case "command.undo":
      return false;
    case "account.create":
    case "category.upsert":
    case "investment.upsert":
    case "networth.upsert":
      return true;
    case "account.update":
    case "account.archive":
      return state.accountIds.has(envelope.payload.accountId);
    case "transaction.record":
    case "recurring.upsert":
      return state.accountIds.has(envelope.payload.accountId);
    case "transaction.transfer":
      return (
        state.accountIds.has(envelope.payload.fromAccountId) &&
        state.accountIds.has(envelope.payload.toAccountId)
      );
    case "transaction.delete":
      return state.transactionIds.has(envelope.payload.transactionId);
    case "transaction.update":
      return (
        state.transactionIds.has(envelope.payload.transactionId) &&
        (!envelope.payload.accountId ||
          state.accountIds.has(envelope.payload.accountId))
      );
    case "category.delete":
      return state.categoryIds.has(envelope.payload.categoryId);
    case "recurring.delete":
      return state.recurringRuleIds.has(envelope.payload.ruleId);
    case "investment.delete":
      return state.investmentIds.has(envelope.payload.investmentId);
    case "networth.delete":
      return state.netWorthItemIds.has(envelope.payload.itemId);
  }
}
