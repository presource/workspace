/**
 * The renderer contract — canvas ↔ node-card channel types.
 *
 * These are the SHAPES of the two channels the canvas UI uses to talk to its
 * node cards. They live in the ENGINE on purpose: the data that crosses the
 * boundary is nexus data (a value kind, a node id, a wire drag), and keeping
 * the contract here means the engine and the UI agree on it without either one
 * importing the other's internals.
 *
 * There is deliberately NO `createContext`/`useContext` pair in this module —
 * those are React objects and the engine must stay UI-free (see the package
 * knowledge file). The UI package (`@loadscript/workspace`) wraps these two
 * types in its own contexts and owns their default/provider behaviour.
 */

// Type-only import (erased at runtime): the retype action's target kind.
import type { NexusValueType } from './node';

/** The canvas→cards bridge surface (see the channel description below). */
export type NexusCanvasBridge = {
    /** Monotonic re-render counter — identity changes drive every consuming card's repaint. */
    version: number;
    /** Ask the canvas (and therefore every card) to re-render after a live tree mutation. */
    refresh: () => void;
    /** Delete a node wholesale (tree write-back + flow node/edge pruning), by stringified id. */
    deleteNode: (id: string) => void;
    /** Remove a node's OWN value key + unplug its inbound wires + prune the canvas edges touching it. */
    removeValue: (id: string, key: string) => void;
    /**
     * A value's type changed on this card: sweep the tree for consumer wires
     * the new type invalidated (`nexusFlowBreakIncompatibleLinks`, ./flow.ts)
     * and prune the dead canvas edges. The card already retargeted its own
     * entry (and broke its own link when incompatible) — this is the
     * cross-node half.
     */
    retypeValue: (id: string, key: string, next: NexusValueType) => void;
    /**
     * Grow a node's PINNED wrapper height to at least `minHeight` (the card's
     * content floor after a row add) — a resize-pinned wrapper does not follow
     * content on its own. Auto-height nodes need nothing: the canvas no-ops.
     */
    ensureHeight: (id: string, minHeight: number) => void;
};

/**
 * No-op fallback — isolated cards (no provider) commit locally only.
 *
 * WHY a default exists: the flow node/edge arrays the canvas holds are
 * adapter-time snapshots, and a card's local re-render never reaches its
 * siblings, so a card rendered OUTSIDE a canvas (unit test, isolated story)
 * must still be fully functional — it just cannot notify anybody else. The
 * six members mirror exactly what the canvas does in response to a live tree
 * mutation: `refresh` bumps `version`, `deleteNode` owns the flow state,
 * `removeValue` pairs `nexusFlowRemoveValue` with edge pruning, `retypeValue`
 * pairs the card-local retarget with the tree-wide
 * `nexusFlowBreakIncompatibleLinks` sweep, and `ensureHeight` grows a
 * resize-pinned wrapper via `nexusFlowEnsureHeight`.
 */
export const NEXUS_CANVAS_BRIDGE_DEFAULT: NexusCanvasBridge = {
    version: 0,
    refresh: () => {},
    deleteNode: () => {},
    removeValue: () => {},
    retypeValue: () => {},
    ensureHeight: () => {},
};

/**
 * What an in-flight connection drag looks like, in nexus terms.
 *
 * The canvas renderer marks only the handle UNDER THE POINTER during a wire
 * drag; nothing on the canvas ever lists WHICH handles across the whole graph
 * could accept the wire. To highlight "all possible connections" the canvas
 * records the drag start into this record (cleared when the drag ends) and
 * every card restyles its handles accordingly — compatible ones highlighted,
 * incompatible ones hidden. The type rules behind `valueType` are the engine's
 * (`nexusFlowWireType` / `nexusFlowTypesCompatible`, ./flow.ts).
 */
export type NexusConnectionDrag = {
    /** The node the drag started on (string id form, as the canvas reports it). */
    fromNodeId: string;
    /** Which END the drag started on — 'source' (out-<key>) or 'target' (bare key). */
    fromHandleType: 'source' | 'target';
    /**
     * The type of the dragged VALUE at the drag's OWN end, resolved at drag
     * start against the node's EFFECTIVE (inherited) values. For a SOURCE
     * handle (out-<key>) this is the wire's PAYLOAD type (`nexusFlowWireType`,
     * ./flow.ts): a linked (mirror/relay) row is judged by its resolved
     * TERMINAL entry's declared kind — never the link-only entry's own
     * undeclared wildcard, which would make a chained string wire look like
     * 'any'. For a TARGET handle (the dragged input) this is the row's
     * DECLARED type — the wire's ACCEPTING end. `undefined` = untyped/
     * unresolvable (≡ 'any', the wildcard kind) — per `nexusFlowTypesCompatible`
     * an untyped, 'any' or 'eval' end connects to anything.
     */
    valueType: NexusValueType | undefined;
};
