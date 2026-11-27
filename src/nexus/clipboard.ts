/**
 * Node clipboard — copy/paste of nexus trees (pure, no React / no DOM).
 *
 * Mirrors the tree → flow adapter's purity convention (`./flow.ts`): the
 * clipboard payload is derived and re-integrated here, React-free, so it is
 * unit-testable in isolation and reusable by any host (canvas, menu, toolbar).
 *
 * PAYLOAD FORMAT — a plain `NexusNodeMap` JSON string (the SAME shape
 * `nexusTree.json`'s save branch emits in ./tree.ts): `{ "<id>": <NexusNode>, ... }`.
 * Multi-node copy serializes a SUBSET map of every selected node. No wrapper
 * envelope — the clipboard text is directly diffable/persistable, and a
 * hand-written blob of the same shape pastes as-is.
 *
 * PASTE RESTRUCTURING — a paste MUST never collide with existing nodes, so
 * every pasted node receives a FRESH id and every intra-payload reference is
 * remapped (`nexusClipboardPaste`):
 * - `id`            → freshly allocated (next free integer for numeric/integer-
 *                     like ids, `crypto.randomUUID()` for string ids — mirrors
 *                     `nexusNode`'s auto-id branch in ./node.ts);
 * - value `link`s   → source ids inside the payload are remapped to the new
 *                     ids; links pointing OUTSIDE the payload keep their
 *                     original source (a pasted subgraph stays wired to the
 *                     rest of the tree it was cut from);
 * - `type` ancestry → same rule: an in-payload parent id follows the remap
 *                     (Java-style inheritance survives duplication), an
 *                     external parent id is kept;
 * - `meta.pos`      → shifted by a caller-supplied offset (default
 *                     `NEXUS_CLIPBOARD_DEFAULT_OFFSET`) so pasted duplicates
 *                     do not stack pixel-perfectly on their originals.
 * BOTH payload order and integer allocation are deterministic for a stable
 * payload + tree, so the result of a paste is exactly reproducible.
 */

import { dataClone, isNumber, isObject, isString, objectEach } from '@presource/core';
import {
    isNexusNodeLink,
    nexusNode,
    type NexusNode,
    type NexusNodeId,
    type NexusNodeSpec,
} from './node';
import { type NexusNodeMap, type NexusTreeInstance } from './tree';
// The input-shape union (live tree instance | raw node map) and the duck-typed
// node lookup convention are shared with the adapter module.
import type { NexusFlowInput } from './flow';

/** Options accepted by `nexusClipboardPaste`. */
export type NexusClipboardPasteOptions = {
    /**
     * Pixel offset applied to every pasted node's `meta.pos` (only when the
     * copied node carries a valid `[x, y]` position tuple). Offsetless nodes
     * keep falling back to the adapter's grid layout.
     */
    offset?: { x: number; y: number };
};

/**
 * Default paste offset — 24px down-right (1.5× the canvas `Background` gap of
 * 16px — deliberately NOT grid-aligned so a pasted duplicate is
 * visibly shifted rather than snapping onto a grid diagonal).
 */
export const NEXUS_CLIPBOARD_DEFAULT_OFFSET = { x: 24, y: 24 } as const;

/** Shared node lookup — the same duck-type convention as `./flow.ts`'s `nodeOf`. */
const nodeOf = (input: NexusFlowInput, id: NexusNodeId): NexusNode | null =>
    typeof (input as NexusTreeInstance).get === 'function'
        ? (input as NexusTreeInstance).get(id)
        : ((input as NexusNodeMap)[`${id}`] ?? null);

/**
 * A node's id counts as integer-shaped when it is an integer number OR an
 * all-digits string (ComfyUI-style ApiPrompt keys serialize their numeric ids as
 * digit strings, and the JS key-ordering note in the ./tree.ts module
 * header covers both forms). Both participate in the same `max + 1` allocation
 * space so pasted integer ids feel native on either.
 */
const isIntegerId = (id: NexusNodeId): boolean =>
    // Number.isInteger covers the numeric form; all-digits strings are the
    // serialized form of the same space (see above).
    isNumber(id) ? Number.isInteger(id) : /^\d+$/.test(id);

/**
 * Allocates a collision-free id for a pasted node, MUTATING `taken` (the full
 * key-space of existing tree ids plus every id this paste already handed out):
 * - integer-shaped source → `max(existing integer keys) + 1` (starts at 1 for
 *   an empty space), mirroring ComfyUI's "next node id" allocation;
 * - anything else → `crypto.randomUUID()` (the same auto-id branch `nexusNode`
 *   uses in ./node.ts),
 *   re-rolled in the astronomically unlikely event of a collision.
 */
const allocateId = (sourceId: NexusNodeId, taken: Set<string>): NexusNodeId => {
    if (isIntegerId(sourceId)) {
        let max = 0;
        for (const key of taken) {
            if (/^\d+$/.test(key)) max = Math.max(max, parseInt(key, 10));
        }
        const fresh = max + 1;
        taken.add(`${fresh}`);
        return fresh;
    }
    let fresh = crypto.randomUUID();
    while (taken.has(fresh)) fresh = crypto.randomUUID();
    taken.add(fresh);
    return fresh;
};

/**
 * COPY: serializes the given nodes (by id) into the clipboard payload — a
 * detached `NexusNodeMap` JSON string (`dataClone` first, so the payload
 * shares NO references with the live tree even before `JSON.stringify`
 * detaches implicitly). Unknown ids are skipped (a stale selection entry
 * must not fail the whole copy). Returns `null` when NOTHING resolved —
 * the dashboard treats null as "no clipboard write" (an empty Ctrl+C leaves
 * the user's clipboard untouched).
 */
export const nexusClipboardCopy = (input: NexusFlowInput, ids: Array<NexusNodeId>): string | null => {
    const map: NexusNodeMap = {};
    for (const id of ids) {
        const node = nodeOf(input, id);
        if (node) map[`${node.id}`] = dataClone(node);
    }
    return Object.keys(map).length === 0 ? null : JSON.stringify(map);
};

/**
 * PASTE: restructures and inserts a clipboard payload into the tree.
 *
 * `payload` accepts the JSON string (as read from the OS clipboard) or an
 * already-parsed map; both funnel into the same pipeline:
 *   parse → validate (ALL-or-NOTHING: one malformed entry rejects the whole
 *   paste, so a partial graph never lands) → normalize through `nexusNode`
 *   (idempotent for already-normalized nodes, upgrades loose `{name, values}`
 *   specs) → fresh-id allocation → link/type remap → `meta.pos` offset →
 *   insert through `tree.add` (the single normalization path in ./tree.ts) or
 *   direct map assignment for raw-map inputs.
 *
 * Returns the INSERTED nodes (the tree's own stored copies, in payload order)
 * so the caller can select/scroll to them; `null` for an unusable payload,
 * `[]` for a valid-but-empty one (`{}` pastes nothing, by design).
 */
export const nexusClipboardPaste = (
    input: NexusFlowInput,
    payload: string | NexusNodeMap,
    options?: NexusClipboardPasteOptions,
): NexusNode[] | null => {
    const offset = options?.offset ?? NEXUS_CLIPBOARD_DEFAULT_OFFSET;

    // Parse — clipboard text is untrusted; JSON.parse may throw on non-JSON.
    let source: unknown = payload;
    if (isString(payload)) {
        try {
            source = JSON.parse(payload);
        } catch {
            return null;
        }
    }
    if (!isObject(source)) return null;

    // Validate + normalize every entry FIRST (all-or-nothing). `dataClone`
    // detaches nested value objects from the caller's map before insertion.
    const drafts: NexusNode[] = [];
    let failed = false;
    objectEach(source as Record<string, unknown>, ({ value }) => {
        if (failed) return;
        // The minimal node contract mirrors the `name` guard at the top of
        // `nexusTree.add` (./tree.ts).
        if (!isObject(value) || !isString((value as NexusNodeSpec).name)) {
            failed = true;
            return;
        }
        drafts.push(nexusNode(dataClone(value as NexusNodeSpec)));
    });
    if (failed) return null;

    // Fresh-id allocation. `taken` = every existing tree key; each allocation
    // immediately joins it so two pasted nodes can never share a fresh id.
    const taken = new Set<string>();
    // Bare-body callbacks — a non-undefined return (Set.add returns the Set!)
    // would SHORT-CIRCUIT objectEach/each after the first entry (core's
    // object/each.ts breaks on any non-undefined callback result, and
    // nexusTree.each / subnodes in ./tree.ts keep their callback bodies
    // bare for the same reason).
    if (typeof (input as NexusTreeInstance).each === 'function') {
        (input as NexusTreeInstance).each(({ id }) => {
            taken.add(id);
        });
    } else {
        objectEach(input as NexusNodeMap, ({ key }) => {
            taken.add(key as string);
        });
    }
    const remap = new Map<string, NexusNodeId>();
    for (const draft of drafts) {
        remap.set(`${draft.id}`, allocateId(draft.id, taken));
    }

    // Restructure: identity, ancestry, and link references all follow the map.
    for (const draft of drafts) {
        const freshId = remap.get(`${draft.id}`) as NexusNodeId;
        draft.id = freshId;
        // In-payload parent → its fresh id (kept as a STRING — `type` is the
        // ancestry field and string-keys the tree). External parents survive.
        const remappedType = remap.get(draft.type);
        if (remappedType !== undefined) draft.type = `${remappedType}`;
        objectEach(draft.values, ({ value: entry }) => {
            if (!isNexusNodeLink(entry.link)) return;
            const remappedSource = remap.get(`${entry.link[0]}`);
            // In-payload link source → fresh id (original numeric/string form,
            // NOT forced to a string like `type` — links are NexusNodeId).
            if (remappedSource !== undefined) entry.link = [remappedSource, entry.link[1]];
        });
        // Shift valid position tuples so duplicates unstack; anything else
        // (absent/invalid pos) is left for the adapter's grid fallback.
        const pos = draft.meta.pos;
        if (Array.isArray(pos) && pos.length === 2 && isNumber(pos[0]) && isNumber(pos[1])) {
            draft.meta.pos = [pos[0] + offset.x, pos[1] + offset.y];
        }
    }

    // Insert — a live tree instance goes through `add` (its normalization is
    // idempotent on already-normalized drafts); a raw map takes direct keys.
    const inserted: NexusNode[] = [];
    const asTree = input as NexusTreeInstance;
    const asMap = input as NexusNodeMap;
    const useTree = typeof asTree.add === 'function';
    for (const draft of drafts) {
        inserted.push(useTree ? asTree.add(draft) : (asMap[`${draft.id}`] = draft));
    }
    return inserted;
};
