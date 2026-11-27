/**
 * Nexus tree — a collection of nexus nodes keyed by unique node id.
 *
 * Mirrors ComfyUI's API prompt structure (`ApiPrompt`,
 * packages/underload/comfy/src/comfy/node-structure.ts:529): a flat dict
 * `Record<string, node>` where the node id is the key. Uniqueness is therefore
 * structural — one id maps to exactly one node; adding another node under an
 * existing id REPLACES it (upsert semantics, mirroring the upsert branch of
 * `jsonTable.add` in core's json/table.ts).
 *
 * Storage is a plain record (NOT an array), so the tree serializes directly
 * into an ApiPrompt-shaped dict via `nodes()`. Note JS key ordering:
 * integer-like id keys iterate in ASCENDING numeric order regardless of
 * insertion order (ECMA spec), non-integer ids iterate in insertion order.
 * This matches ApiPrompt's integer-keyed iteration order in ComfyUI itself.
 */

// Type guards, object utilities, and dataClone (deep clone for save payloads)
// come from @presource/core — the engine's only dependency, resolved via the
// node_modules/@presource/core workspace junction.
import { dataClone, isInvalid, isNumber, isObject, isString, objectEach } from '@presource/core';
// `./node` is the sibling module of the same engine area (no cycle).
import { isNexusSubnode, nexusNode, type NexusNode, type NexusNodeId, type NexusNodeSpec } from './node';

/**
 * The tree's underlying storage: node id (stringified) → node.
 * Shape mirrors `ApiPrompt` (node-structure.ts:529).
 */
export type NexusNodeMap = Record<string, NexusNode>;

/**
 * Argument object passed to `tree.each` iteration callbacks.
 * Field names mirror `objectEach`'s argument (packages/presource/core/src/object/each.ts) with
 * domain names: `key` → `id`, `value` → `node`, `object` → `nodes`.
 */
export type NexusTreeEachData = {
    /** The node's id as the tree key (always the stringified form). */
    id: string;
    /** The stored node (live reference). */
    node: NexusNode;
    /** Zero-based iteration index. */
    index: number;
    /** The live underlying node map. */
    nodes: NexusNodeMap;
};

/** Callback invoked for each node during `tree.each` iteration. */
export type NexusTreeEachCallback = (data: NexusTreeEachData) => any;

/** The nexus tree container API. */
export type NexusTreeInstance = {
    /** Returns the LIVE underlying node map — serialization-ready (ApiPrompt-shaped). */
    nodes: () => NexusNodeMap;
    /**
     * Looks up a node by id. Numeric ids coerce to their string form since
     * object keys are strings (`get(1)` and `get('1')` address the same node).
     * Returns `null` for missing ids, mirroring the miss branch of `jsonTable.get`
     * (core's json/table.ts returns null when the id is not in its index).
     */
    get: (id: NexusNodeId) => NexusNode | null;
    /**
     * Upserts a node under its id. Accepts full nodes AND raw specs — input is
     * passed through `nexusNode`, so specs gain auto-generated ids and their
     * values are normalized. Re-normalizing an existing node is idempotent,
     * so re-adding a node is safe.
     * Throws a TypeError when the input is not an object with a string `name`.
     */
    add: (input: NexusNode | NexusNodeSpec) => NexusNode;
    /** Deletes a node by id; reports whether the node existed. */
    remove: (id: NexusNodeId) => boolean;
    /** Iterates nodes. Key order is the map's own: insertion order for non-integer ids, ascending numeric for integer-like ids (module header). */
    each: (callback: NexusTreeEachCallback) => void;
    /**
     * Direct children of a node — all nodes whose `type` equals this id
     * (Java-style `extends`). One level only; recurse for deeper descendants.
     * Id form (1) and string form ('1') address the same parent.
     */
    subnodes: (id: NexusNodeId) => NexusNode[];
    /**
     * Save/load accessor (polymorphic, mirroring the type-switched accessor that
     * core's `objectRegistry` returns, core object/registry.ts):
     * - `json()`        → SAVE: the ApiPrompt-shaped node map as a detached
     *                     deep clone (no references shared with the live tree),
     *                     ready for `JSON.stringify`.
     * - `json(input)`   → LOAD: replaces ALL current nodes with the payload —
     *                     accepts the map itself or its JSON string. Loading
     *                     never merges: a restore must not leave stale nodes.
     *                     Every entry passes through `add` (normalize/validate).
     * Throws a TypeError when the input is neither a node map nor a JSON string.
     */
    json: {
        (): NexusNodeMap;
        (input: NexusNodeMap | string): NexusNodeMap;
    };
};

/**
 * Checks whether a value is a fully-formed nexus node:
 * valid id (string|number), string `type` (its kind / parent reference),
 * string `name`, an object `values` record, and an object `meta` record.
 * Loose specs (missing `id`/`type`/`meta`, raw values) do NOT qualify —
 * they become nodes only by passing through `nexusNode`.
 */
export const isNexusNode = (value: unknown): value is NexusNode =>
    isObject(value) &&
    (isString(value.id) || isNumber(value.id)) &&
    isString(value.type) &&
    isString(value.name) &&
    isObject(value.values) &&
    isObject(value.meta);

/**
 * Creates a nexus tree, optionally seeded with nodes.
 *
 * Seeds may be an array of nodes/specs OR an already-keyed `NexusNodeMap`.
 * Map seeds are re-indexed by each node's OWN id field — the incoming map key
 * is ignored, so the node record is the single source of truth for identity.
 *
 * Usage:
 *   const tree = nexusTree([nodeA, nodeB]);
 *   tree.add({ id: 3, name: 'KSampler', values: { steps: 20 } });
 *   tree.get(3).values.steps;   // { value: 20, link: null, type: 'number' }
 */
export const nexusTree = (
    initial: Array<NexusNode | NexusNodeSpec> | NexusNodeMap = [],
): NexusTreeInstance => {
    // Underlying storage — the ONLY node map. `nodes()` hands out this live
    // reference (mirrors `jsonTable.memory()`, which likewise returns core's live
    // memory object rather than a copy).
    const map: NexusNodeMap = {};

    const instance: NexusTreeInstance = {
        nodes: () => map,

        get: (id) => map[`${id}`] ?? null,

        add: (input) => {
            // Minimal node contract before normalization: an object carrying a
            // string `name`. `nexusNode` supplies the rest (auto-id, values).
            if (!isObject(input) || !isString(input.name)) {
                throw new TypeError(
                    'nexusTree.add: input must be an object with a string `name` (a NexusNode or NexusNodeSpec)',
                );
            }
            // Idempotent pass-through: normalized nodes come out unchanged
            // (nexusNodeValue preserves {value, link, type} entries), specs are
            // upgraded to nodes with auto-generated ids.
            const node = nexusNode(input);
            // String key coercion — JS object keys; ids are stored under `${id}`.
            map[`${node.id}`] = node;
            return node;
        },

        remove: (id) => {
            const key = `${id}`;
            // Distinguish "absent" from "present" so the boolean report is exact.
            if (!(key in map)) return false;
            delete map[key];
            return true;
        },

        each: (callback) =>
            objectEach(map, ({ key, value, index, object }) =>
                callback({ id: key as string, node: value, index, nodes: object as NexusNodeMap }),
            ),

        subnodes: (id) => {
            const children: NexusNode[] = [];
            // Bare-body callback — a non-undefined return would SHORT-CIRCUIT
            // objectEach (core's object/each.ts).
            objectEach(map, ({ value }) => {
                // isNexusSubnode compares the child's `type` against `${id}`,
                // so numeric and string parent ids match identically.
                if (isNexusSubnode(value, id)) children.push(value);
            });
            return children;
        },

        json: ((input?: NexusNodeMap | string): NexusNodeMap => {
            // SAVE path — no argument (undefined) or explicit null. Deep clone:
            // the returned payload must survive mutation of the live tree.
            if (isInvalid(input)) return dataClone(map);
            // String payload → parse first; the save format IS plain JSON, so
            // a serialized file/localStorage blob loads directly.
            const source = isString(input) ? JSON.parse(input) : input;
            if (!isObject(source)) {
                throw new TypeError('nexusTree.json: input must be a node map or its JSON string');
            }
            // LOAD path — REPLACE semantics: wipe every existing node before
            // repopulating, otherwise stale nodes would survive a restore.
            for (const key of Object.keys(map)) delete map[key];
            // Repopulate exclusively through `add` — the single normalization
            // and validation path for anything entering the tree.
            // CRITICAL: the callback body must NOT return add()'s node —
            // objectEach short-circuits on any non-undefined callback return
            // (core's object/each.ts), which would
            // silently truncate the load after the first entry.
            objectEach(source, ({ value }) => {
                instance.add(value);
            });
            return map;
        }) as NexusTreeInstance['json'],
    };

    // Seeding goes through `add` so specs are normalized and auto-id'd exactly
    // like runtime additions — one code path for anything entering the tree.
    const seeds = Array.isArray(initial) ? initial : Object.values(initial);
    for (const seed of seeds) instance.add(seed);

    return instance;
};
