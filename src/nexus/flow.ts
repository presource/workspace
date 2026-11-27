/**
 * Tree → canvas flow adapter (pure, no UI layer).
 *
 * Converts a nexus tree (or a raw NexusNodeMap) into the `{ nodes, edges }`
 * pair a node-graph renderer draws. This module is deliberately UI-free (no
 * React, no renderer package, not even a type-only import) so it can be
 * unit-tested in isolation and reused by any renderer — the shapes below are
 * the renderer contract, owned by the engine.
 *
 * Mapping rules (nexus → flow):
 * - Every nexus node becomes ONE flow node: `id` is the stringified
 *   node id, `type` is `NEXUS_FLOW_NODE_TYPE`, and the FULL node rides in
 *   `data.node`. The node SHELL carries NO connectors — wires never attach
 *   to the node itself (not to the `#id` header, not to anonymous slots);
 *   only values connect.
 * - Every value row carries TWO handles, so every value is connectible TO
 *   and FROM: a target handle (left, id = value key) for inbound wires and a
 *   source handle (right, id = `out-` + value key) for outbound wires.
 * - Every value entry carrying a link (`values[k].link = [sourceId, sourceKey]`)
 *   becomes ONE edge: target = the owning node with targetHandle = the value
 *   key; source = the linked node with sourceHandle = `out-<sourceKey>`.
 * - Position comes from `node.meta.pos` ([x, y] — mirrors ComfyUI's
 *   `WorkflowNode.pos`, packages/underload/comfy/src/comfy/node-structure.ts:207);
 *   absent/invalid positions fall back to a deterministic 3-column grid
 *   (grid slot = enumeration index, so output is stable for a stable tree).
 * - Size comes from `node.meta.size` ([width, height]) seeded into the
 *   node's `style` — the renderer's resizer drags write back through
 *   `nexusFlowPersistSize`, so both pos and size round-trip through `json()`.
 */

import { isFunction, isNumber, objectEach } from '@presource/core';
import {
    isNexusNodeBypassed,
    isNexusNodeLink,
    nexusNodeBypassInput,
    nexusNodeLineage,
    nexusNodeResolver,
    nexusNodeValue,
    type NexusNode,
    type NexusNodeId,
    type NexusNodeLink,
    type NexusNodeResolver,
    type NexusNodeValue,
    type NexusNodeValues,
    type NexusValueType,
} from './node';
import { type NexusNodeMap, type NexusTreeInstance } from './tree';

/** Flow node `type` the renderer registers — matches its `nodeTypes` map key. */
export const NEXUS_FLOW_NODE_TYPE = 'nexus';

/**
 * Source-handle id prefix — a value row's OUTBOUND handle id is `out-` + the
 * value key (the INBOUND/target handle id is the bare key), so every value
 * row is connectible FROM as well as TO.
 * Reversing an id back into its key = prefix-STRIP ONLY (`slice(prefix.length)`),
 * never regex-replace — a key may legitimately contain 'out-'.
 * CAVEAT (reserved handle-id space): a value key beginning with 'out-'
 * collides with the source-handle id space on the same node — do not use one.
 */
export const NEXUS_FLOW_SOURCE_HANDLE_PREFIX = 'out-';

/** Data payload attached to every flow node produced by `nexusFlowAdapter`. */
export type NexusFlowNodeData = {
    /** The FULL nexus node (same object reference held by the tree — live rendering data). */
    node: NexusNode;
    /**
     * Id → node lookup over the ADAPTER'S OWN collected set — the same LIVE
     * node references the tree holds (collectNodes never clones). The node
     * card needs it to resolve a value row's `link` into the actual SOURCE
     * entry (`nexusFlowResolveLink`): linked rows display — and inline-edit —
     * the ORIGINAL source value, with commits writing straight into the
     * source node's own entry (the mutation flows into `tree.json()`).
     */
    resolve: NexusNodeResolver;
    /**
     * EFFECTIVE values — the node's own values layered over its ancestors'
     * (Java-style inheritance via `type` = parent id), produced by the
     * `nexusNodeLineage` walk. For root-typed nodes this equals `node.values`.
     * Rows are rendered from THIS record: inherited entries appear dimmed.
     */
    effective: NexusNodeValues;
    /**
     * Per-key source attribution: which ancestor id supplied each effective
     * entry. `valueSources[k] === node.id` marks the node's own (overriding)
     * entries; any other id marks an inherited one (rendered "from #id").
     */
    valueSources: Record<string, NexusNodeId>;
    /**
     * Present (and true) only when the inheritance walk hit a CYCLE — the
     * adapter refuses to crash render on malformed graphs and fell back to the
     * node's own values instead.
     */
    cycleError?: boolean;
};

/** A canvas point — structurally identical to the renderer's own position record. */
export type NexusFlowPosition = { x: number; y: number };

/**
 * The node/edge size channel: the flow node's `style` is the ONLY place size
 * lives (seeded from `meta.size`, then overwritten by the renderer's resizer).
 * `width`/`height` are declared as `number | string` because that is exactly
 * the CSS box pair the renderer feeds into its element style, which keeps the
 * shapes mutually assignable in both directions.
 */
export type NexusFlowStyle = { width?: number | string; height?: number | string };

/**
 * The engine-owned shape of one flow node — the renderer contract.
 *
 * It deliberately MIRRORS the node record the UI renderer (`@loadscript/
 * workspace`) consumes, so `nexusFlowAdapter(...).nodes` can be handed
 * straight to the canvas with NO mapping layer and NO type cast: the required
 * trio (`id`, `position`, `data`) matches the renderer's node record exactly,
 * and every other field below is an OPTIONAL renderer bookkeeping field that
 * the renderer may add during its own lifecycle (selection, measured size,
 * drag state). Declaring them here — instead of importing the renderer's type
 * — is what keeps the engine dependency-free while staying assignable BOTH
 * ways (engine shape ⇄ renderer shape).
 */
export type NexusFlowNodeShape<Data = NexusFlowNodeData> = {
    /** Stringified nexus node id — the renderer addresses nodes by string key. */
    id: string;
    /** Canvas position (from `meta.pos`, or the deterministic grid fallback). */
    position: NexusFlowPosition;
    /** The engine payload — see `NexusFlowNodeData`. */
    data: Data;
    /** Renderer component key; always `NEXUS_FLOW_NODE_TYPE` for engine output. */
    type?: string;
    /** Size channel — seeded by `styleOf`, rewritten by the renderer's resizer. */
    style?: NexusFlowStyle;
    // ── Renderer-owned, optional bookkeeping (never written by the engine) ──
    className?: string;
    selected?: boolean;
    hidden?: boolean;
    dragging?: boolean;
    draggable?: boolean;
    selectable?: boolean;
    connectable?: boolean;
    deletable?: boolean;
    dragHandle?: string;
    zIndex?: number;
    parentId?: string;
    positionAbsolute?: NexusFlowPosition;
    /** Measured width the renderer reports back after mounting the node. */
    width?: number | null;
    /** Measured height the renderer reports back after mounting the node. */
    height?: number | null;
};

/**
 * The engine-owned shape of one flow edge — the renderer contract, mirroring
 * its edge record so `nexusFlowAdapter(...).edges` drops into the canvas
 * without a cast. Only `id`, `source` and `target` are required; the handle
 * ids name WHICH value row each end attaches to. Renderer-only presentation
 * fields are optional so a live canvas edge stays assignable back into this
 * shape (see `NexusFlowNodeShape` for the same reasoning).
 */
export type NexusFlowEdgeShape = {
    /** `e:<sourceId>:<sourceKey>-><targetId>:<targetKey>` — minted by `nexusFlowEdgeId` (the only definition of the format), unique per wire. */
    id: string;
    /** Source node id (stringified). */
    source: string;
    /** Target node id (stringified). */
    target: string;
    /** `out-<sourceKey>` — the source value row's OUTBOUND handle. */
    sourceHandle?: string | null;
    /** `<targetKey>` — the target value row's INBOUND handle. */
    targetHandle?: string | null;
    // ── Renderer-owned, optional presentation fields ────────────────────────
    type?: string;
    style?: NexusFlowStyle;
    animated?: boolean;
    hidden?: boolean;
    selected?: boolean;
    deletable?: boolean;
    className?: string;
    zIndex?: number;
    data?: unknown;
};

/** The renderer-ready pair: engine-shaped nodes and edges. */
export type NexusFlow = {
    nodes: Array<NexusFlowNodeShape<NexusFlowNodeData>>;
    edges: Array<NexusFlowEdgeShape>;
};

/** Accepted tree handles: a live `nexusTree` instance OR its raw node map. */
export type NexusFlowInput = NexusTreeInstance | NexusNodeMap;

// ── Layout constants: engine-owned numbers ───────────────────────────────────
// SPLIT RULE (what the engine keeps vs. what the renderer keeps): the engine
// owns PERSISTED layout data (`meta.pos` / `meta.size`) plus everything the
// renderer contract depends on — the grid fallback below and the two node
// WIDTH numbers, because `styleOf` seeds the contract's `style` from them.
// The renderer owns how a card is PAINTED: glyph advances, strip heights and
// the per-row height/width budget (`flow-node-geometry.ts` in @loadscript/
// workspace). So the engine does NOT know what a row costs — only what the
// wrapper defaults to and may not shrink below.

/** Grid columns for the fallback auto-layout. */
export const NEXUS_FLOW_GRID_COLUMNS = 3;
/** Horizontal stride between grid columns (node width 208 + gutter 72). */
export const NEXUS_FLOW_GRID_STRIDE_X = 280;
/** Vertical stride between grid rows. */
export const NEXUS_FLOW_GRID_STRIDE_Y = 200;

/**
 * Default node WIDTH when `meta.size` is absent — the width the custom node
 * card was designed at (was previously hardcoded in the card component's
 * `Shell`; it moved here so the canvas wrapper and the card agree).
 */
export const NEXUS_FLOW_NODE_DEFAULT_WIDTH = 208;

/**
 * Minimum width passed to the renderer's node resizer — the engine's floor,
 * so a card is always grabbable. The renderer may raise that floor per node
 * (`nexusNodeRequiredWidth` / `nexusNodeContentHeight` in @loadscript/
 * workspace's `flow-node-geometry.ts`), which is why this number is a floor
 * rather than a layout decision.
 */
export const NEXUS_FLOW_NODE_MIN_WIDTH = 144;

// ── Internals ───────────────────────────────────────────────────────────────

/** Uniform enumeration over both input shapes — array of { id, node } in tree order. */
const collectNodes = (input: NexusFlowInput): Array<{ id: string; node: NexusNode }> => {
    const list: Array<{ id: string; node: NexusNode }> = [];
    if (isFunction((input as NexusTreeInstance).each)) {
        // Live tree instance — its own iteration order/semantics.
        (input as NexusTreeInstance).each(({ id, node }) => {
            list.push({ id, node });
        });
    } else {
        // Raw map (e.g. tree.nodes() or a freshly-loaded json payload).
        objectEach(input as NexusNodeMap, ({ key, value }) => {
            list.push({ id: key as string, node: value });
        });
    }
    return list;
};

/** Resolves the canvas position: meta.pos when valid, else the deterministic grid slot. */
const positionOf = (node: NexusNode, index: number): { x: number; y: number } => {
    const pos = node.meta.pos;
    // Only a 2-number tuple qualifies — anything else is user data, not a position.
    if (Array.isArray(pos) && pos.length === 2 && isNumber(pos[0]) && isNumber(pos[1])) {
        return { x: pos[0], y: pos[1] };
    }
    return {
        x: (index % NEXUS_FLOW_GRID_COLUMNS) * NEXUS_FLOW_GRID_STRIDE_X,
        y: Math.floor(index / NEXUS_FLOW_GRID_COLUMNS) * NEXUS_FLOW_GRID_STRIDE_Y,
    };
};

/**
 * Resolves the canvas size into the flow node's `style` (the renderer's node
 * resizer updates `node.style` via `dimensions` changes carrying
 * `updateStyle: true`, so seeding `style` here makes bootstrap and resize use
 * ONE size channel — see the resizer leg of `@loadscript/workspace`'s canvas).
 * `meta.size` is a `[width, height]` number tuple (height optional as
 * `undefined`); the custom card renders at 100% of the wrapper this style sizes.
 * Width falls back to `NEXUS_FLOW_NODE_DEFAULT_WIDTH`; OMITTING/`undefined`
 * height keeps the card content-sized (auto height), so a node only carries a
 * fixed height once it has actually been resized.
 */
const styleOf = (node: NexusNode): { width: number; height?: number } => {
    const size = node.meta.size;
    const sizeWidth = Array.isArray(size) && isNumber(size[0]) ? size[0] : undefined;
    const sizeHeight = Array.isArray(size) && isNumber(size[1]) ? size[1] : undefined;
    return { width: sizeWidth ?? NEXUS_FLOW_NODE_DEFAULT_WIDTH, height: sizeHeight };
};

/**
 * THE edge-id format — `e:<sourceId>:<sourceKey>-><targetId>:<targetKey>`,
 * unique per value-to-value connection (the multi-input case stays unique
 * because the SOURCE tuple is embedded).
 *
 * EXPORTED because the canvas mints the very same ids when the user drops a
 * wire: `onConnect` (the dashboard in `@loadscript/workspace`) prunes the edge
 * it is replacing by comparing `edge.id !== id`, so a hand-rolled UI-side
 * format that silently drifts from this one draws a DUPLICATE wire for a write
 * the tree already replaced. One definition, on the engine side, pinned by
 * `flow.test.ts`. Ids are stringified (`${id}`) so a numeric tree id and the
 * string id React Flow reports address the SAME wire.
 */
export const nexusFlowEdgeId = (source: NexusNodeId, sourceKey: string, target: string, targetKey: string): string =>
    `e:${source}:${sourceKey}->${target}:${targetKey}`;

// ── Effective (inherited) values — shared by the adapter AND live surgery ───

/** The `buildEffective` result: the layered effective record + per-key source attribution (+ cycle flag on malformed graphs). */
export type NexusFlowEffective = {
    effective: NexusNodeValues;
    valueSources: Record<string, NexusNodeId>;
    cycleError?: boolean;
};

/**
 * Computes a node's EFFECTIVE values (own values layered over ancestors',
 * Java-style via `nexusNodeLineage`) and the per-key source attribution.
 *
 * Extracted from the adapter's internal `buildEffective` so the node CARD can
 * rebuild the same layered view after live structural surgery (a drag-out
 * value removal): the adapter-time `data.effective` snapshot cannot follow a
 * deleted key (an ancestor key it shadowed must re-surface), so the card asks
 * for a fresh layering here (the renderer's card `removeOwnValue`).
 *
 * Cycle handling mirrors the adapter: a circular inheritance walk does NOT
 * throw — it degrades to the node's own values plus `cycleError: true`.
 */
export const nexusFlowEffectiveValues = (node: NexusNode, resolve: NexusNodeResolver): NexusFlowEffective => {
    let lineage: Array<NexusNode>;
    try {
        lineage = nexusNodeLineage(node, resolve);
    } catch {
        // Circular inheritance — DO NOT crash: own values only, flagged.
        const sources: Record<string, NexusNodeId> = {};
        objectEach(node.values, ({ key }) => {
            sources[key as string] = node.id;
        });
        return { effective: { ...node.values }, valueSources: sources, cycleError: true };
    }
    const effective: NexusNodeValues = {};
    const valueSources: Record<string, NexusNodeId> = {};
    // Root → ... → node: later (more-derived) ancestors overwrite per key.
    for (const ancestor of lineage) {
        objectEach(ancestor.values, ({ key, value }) => {
            effective[key as string] = value;
            valueSources[key as string] = ancestor.id;
        });
    }
    return { effective, valueSources };
};

/**
 * Persists a dragged position back into the tree:
 * resolves the node (live tree instance via `get`, or raw map by stringified
 * id) and writes `node.meta.pos = [x, y]` (mirrors ComfyUI `WorkflowNode.pos`,
 * node-structure.ts:207). The live mutation flows into `tree.json()` saves.
 * Returns the resolved node, or `null` when the id is unknown (no side effect).
 */
export const nexusFlowPersistPosition = (
    input: NexusFlowInput,
    id: NexusNodeId,
    position: { x: number; y: number },
): NexusNode | null => {
    const node = isFunction((input as NexusTreeInstance).get)
        ? (input as NexusTreeInstance).get(id)
        : ((input as NexusNodeMap)[`${id}`] ?? null);
    if (!node) return null;
    node.meta.pos = [position.x, position.y];
    return node;
};

/**
 * Persists a canvas resize back into the tree as `node.meta.size =
 * [width, height]` (mirrors `nexusFlowPersistPosition`'s `meta.pos` write; the
 * tuple mirrors `meta.size`'s format on load — both ride the `meta` pocket
 * through `tree.json()`). The live mutation flows into `json()` saves.
 * Returns the resolved node, or `null` when the id is unknown (no side effect).
 */
export const nexusFlowPersistSize = (
    input: NexusFlowInput,
    id: NexusNodeId,
    size: { width: number; height: number },
): NexusNode | null => {
    const node = isFunction((input as NexusTreeInstance).get)
        ? (input as NexusTreeInstance).get(id)
        : ((input as NexusNodeMap)[`${id}`] ?? null);
    if (!node) return null;
    node.meta.size = [size.width, size.height];
    return node;
};

/**
 * Grow-on-demand decision for a node wrapper's `style` when a card OUTGREW
 * its boundary (the footer "+" appending a value row — the resizer's
 * `minHeight` floor only constrains FUTURE resizer gestures; it never grows
 * the wrapper). A card's height channel is the wrapper's `style.height`:
 * - `undefined` height → the wrapper is AUTO-SIZED to content (styleOf omits
 *   height until the first resize) and follows appends on its own → `null`;
 * - pinned height ≥ `minHeight` → already tall enough → `null`;
 * - pinned height < `minHeight` → the new row would sit outside the card
 *   boundary → the style with `height: minHeight` and width untouched.
 * Pure: the caller (the dashboard's `ensureHeight` bridge action) applies
 * the returned style and persists it through `nexusFlowPersistSize`.
 */
export const nexusFlowEnsureHeight = (
    style: { width?: number | string; height?: number | string } | undefined,
    minHeight: number,
): { width?: number | string; height: number } | null => {
    const raw = style?.height;
    const height = typeof raw === 'number' ? raw : raw !== undefined ? Number.parseFloat(raw) : undefined;
    if (height === undefined || Number.isNaN(height) || height >= minHeight) return null;
    return { ...(style ?? {}), height: minHeight };
};

/**
 * Wire-type compatibility rule for connection drops (canvas-side companion of
 * the `type` documentation in `./node.ts`'s `NexusNodeValue`):
 * - BOTH ends typed → types must match exactly (string → string,
 *   number → number, ...).
 * - EITHER end untyped OR `'any'` → compatible with ANYTHING: a link-only
 *   entry carries no `type` key (its runtime type comes from the linked
 *   source output) and an untyped or `'any'` source value feeds anything.
 *   `'any'` is the explicit wildcard spelling of "no type declared"
 *   (`nexusValueTypeOf`, ./node.ts) — the user can pick it from a
 *   value's type dropdown to declare "takes anything, outputs anything".
 * - EITHER end 'eval' → compatible with ANYTHING: an eval entry's runtime
 *   payload is its script's completion value (`nexusNodeValueEval`,
 *   ./node.ts), which is arbitrary — so eval feeds ANY target
 *   and accepts ANY source (eval-eval, number-eval, string-eval, ... all
 *   wire). This wildcard is also what keeps a wire ALIVE when a linked row's
 *   type badge is retargeted (`nexusFlowBreakIncompatibleLinks` / the card's
 *   `changeValueType`): changing an eval-linked row to number must not break
 *   the link, while string→number does.
 * `undefined` signals "no type declared" (≡ 'any') on either side — callers
 * pass the entry's `type` directly without pre-coercion.
 */
export const nexusFlowTypesCompatible = (
    sourceType: NexusValueType | undefined,
    targetType: NexusValueType | undefined,
): boolean =>
    sourceType === undefined ||
    targetType === undefined ||
    sourceType === 'any' ||
    targetType === 'any' ||
    sourceType === targetType ||
    sourceType === 'eval' ||
    targetType === 'eval';

/**
 * The type a WIRE CARRIES OUT OF `entry` — as opposed to the type the entry
 * DECLARES. THIS is the source-end input of every connection gate (`nexusFlow-
 * TypesCompatible` is then fed the target's DECLARED type — its acceptance
 * rule):
 * - a missing entry (unknown source node/key) → `undefined` (the wildcard —
 *   a dangling source is untypeable and a dangling link is legal data;
 *   `nexusFlowResolveLink` reports it, the adapter keeps such edges unrendered).
 * - a declared 'eval' → 'eval': the wire's payload is the script's completion
 *   value — arbitrary by construction (`nexusNodeValueEval`,
 *   ./node.ts) — so the entry's own kind stays the wire's
 *   universal-wildcard type.
 * - a LINKED (mirror) entry → the wire's payload is the RESOLVED terminal
 *   value (the `nexusFlowResolveLink` walk follows link CHAINS and BYPASS
 *   passthroughs alike), so the wire's type is the TERMINAL entry's DECLARED
 *   type — the exact type the row's badge displays (the card's
 *   `badgeText`). It is NEVER the link-only entry's own (usually undeclared)
 *   type: reading that declares every chained relay row a wildcard, silently
 *   re-opening the string↛number hole on any relay row (the badge says
 *   'string', the gate said 'any').
 * - an UNRESOLVABLE link (dangling/cyclic) → fallback to the entry's own
 *   declared type — a link-only entry declares none (undefined ≡ 'any'), and
 *   a hand-typed entry keeps its declared kind.
 * - an UNLINKED entry → its own declared type (undefined when undeclared).
 */
export const nexusFlowWireType = (
    entry: NexusNodeValue | undefined,
    resolve: NexusNodeResolver,
): NexusValueType | undefined => {
    if (!entry) return undefined;
    if (entry.type === 'eval') return 'eval';
    // Mirror row — the wire carries the terminal's value, so its type is the
    // terminal's declared kind; a dangling chain resolves to nothing and the
    // row's own (undeclared) kind stands in.
    const terminal = nexusFlowResolveLink(entry, resolve)?.entry;
    return (terminal ?? entry).type;
};

// ── Link resolution (entry → its ORIGINAL source value) ────────────────────

/** The terminal end of a resolved link chain: the node + key + LIVE entry the chain ends at. */
export type NexusFlowLinkResolution = {
    /** The node holding the terminal (non-linked) entry. */
    node: NexusNode;
    /** The terminal entry's value key on that node. */
    key: string;
    /**
     * The terminal entry itself — the SAME live object the source node's
     * `values` record holds. Writing `entry.value = x` edits the ORIGINAL
     * node value (flows into `tree.json()`), never an intermediate linking
     * entry.
     */
    entry: NexusNodeValue;
};

/**
 * Resolves an entry's `link` to the entry actually carrying the runtime
 * value: links may CHAIN (A links to B's value, which itself links to C's),
 * so the walk follows `link` chains until the TERMINAL (non-linked) entry.
 *
 * BYPASS PASSTHROUGH: a terminal entry found on a BYPASSED node
 * (`isNexusNodeBypassed` — its header eye, @loadscript/workspace's card)
 * is NOT the final answer: a bypassed node does no work, so the walk
 * continues THROUGH it — the node's own input link (`nexusNodeBypassInput`,
 * the first wired own value) is followed exactly like a chained link, and
 * its resolution is what every reader of the bypassed node's outputs
 * receives ("the input link passes along to the output link"). A bypassed
 * node with NO linked input has nothing to pass along — its terminal stands
 * (local values flow out unchanged). Bypass chains compose naturally
 * (two bypassed nodes in a row forward through both), and the `seen` guard
 * catches passthrough cycles the same way it catches link cycles.
 *
 * Returns `null` when resolution is impossible:
 * - the entry itself carries no link (it IS a local value);
 * - the source id or key is unknown (dangling link);
 * - the chain loops back on itself (link/passthrough cycle — can never
 *   produce a value).
 *
 * The `resolve` lookup is the adapter-provided snapshot (`NexusFlowNodeData.
 * resolve`); its nodes are the tree's LIVE objects, so the returned entry is
 * the original value's storage, not a copy.
 */
export const nexusFlowResolveLink = (entry: NexusNodeValue, resolve: NexusNodeResolver): NexusFlowLinkResolution | null => {
    let link = entry.link;
    // Visited "id⌁key" stops ('⌁' unit separator — cannot collide with
    // ids/keys in practice) — a repeated stop means the chain loops forever.
    // Bypass continuation stops join the same set (they are ordinary
    // `[nodeId, key]` hops), so a passthrough loop cannot spin.
    const seen = new Set<string>();
    while (isNexusNodeLink(link)) {
        const [sourceId, sourceKey] = link;
        const stop = `${sourceId}⌁${sourceKey}`;
        if (seen.has(stop)) return null;
        seen.add(stop);
        const node = resolve(sourceId);
        const sourceEntry = node?.values[sourceKey];
        // Missing node or missing key — the link dangles.
        if (!node || !sourceEntry) return null;
        // Linked entry — an ordinary chain hop (never a bypass check: the
        // entry forwards its own wire regardless of the node's mode).
        if (isNexusNodeLink(sourceEntry.link)) {
            link = sourceEntry.link;
            continue;
        }
        // Terminal reached. BYPASS: a bypassed node does no work — skip its
        // terminal and continue the walk through the node's own INPUT link,
        // passing that value straight through to this output. A bypassed
        // node with no wired input has nothing to pass: the terminal stands.
        if (isNexusNodeBypassed(node)) {
            const input = nexusNodeBypassInput(node);
            if (input !== null) {
                link = [node.id, input];
                continue;
            }
        }
        return { node, key: sourceKey, entry: sourceEntry };
    }
    return null;
};

// ── Connection write-backs (canvas → tree) ─────────────────────────────────
//
// Mirror of the ComfyUI single-link rule with ONE relaxation: a NORMAL value
// entry carries EXACTLY ONE scalar link (`NodeInput.link`, flat scalar —
// node-structure.ts:99), so connecting to an occupied key REPLACES its
// current link; an entry whose `value` is an ARRAY (the `[]` array type) is a
// MULTI-INPUT slot instead — wires COLLECT into its `links` list and coexist.
//
// Java-override interaction: linking an INHERITED key does not mutate the
// ancestor — a fresh linked entry is created ON THE CHILD (member override).

/** A connection drawn on the canvas, in nexus-tree terms (value → value). */
export type NexusFlowConnection = {
    /** Source node id (wire start). */
    source: NexusNodeId;
    /** The source's VALUE key (parsed from the `out-<key>` source-handle id). */
    sourceKey: string;
    /** Target node id (wire end). */
    target: NexusNodeId;
    /** The value key receiving the link (target handle id = value key). */
    targetKey: string;
};

/** A wire removal, reduced to what the tree needs. */
export type NexusFlowDisconnection = {
    target: NexusNodeId;
    targetKey: string;
    /**
     * The removed wire's SOURCE end (node id + value key) — optional. Needed
     * to pick ONE wire out of a multi-input entry's `links` list (which wire
     * died is otherwise unknowable). Also guards scalar unlinks: when given
     * and the entry's scalar link points ELSEWHERE, the unlink is a no-op
     * (a stale canvas never clears a wire it did not draw).
     */
    source?: NexusNodeId;
    sourceKey?: string;
};

/** Shared node lookup (tree instance's get, or raw-map key) — same duck-type
 *  convention as `nexusFlowPersistPosition`. */
const nodeOf = (input: NexusFlowInput, id: NexusNodeId): NexusNode | null =>
    isFunction((input as NexusTreeInstance).get)
        ? (input as NexusTreeInstance).get(id)
        : ((input as NexusNodeMap)[`${id}`] ?? null);

/**
 * Applies a drawn wire to the tree: `target.values[targetKey].link = [source, sourceKey]`
 * — a value-to-value link (the wire comes FROM the source node's `sourceKey`
 * value, into the target node's `targetKey` value).
 * TYPE GATE (the data-model backstop of the canvas's `isValidConnection`
 * drop gate and the drag-time handle highlight — ONE rule, three surfaces,
 * all on `nexusFlowTypesCompatible`): if the two ends' types are
 * incompatible, the link is REFUSED — `null` is returned and NOTHING is
 * written (the target entry, value and link all stay untouched). The rule:
 * typed↔typed must match exactly; an UNDECLARED type (≡ 'any'), an explicit
 * `'any'` or an `'eval'` end is a universal wildcard (eval's payload is its
 * script's completion value — arbitrary, so eval feeds/accepts anything).
 * Each END's entry is read from the node's EFFECTIVE (inherited) values — the
 * exact same records the canvas gate (`isValidConnection`, the canvas in
 * @loadscript/workspace) and the drag highlight read (`data.effective`), so
 * tree and canvas can never disagree: INHERITED rows carry the ANCESTOR's
 * type (a child linking an inherited key is judged against the type that
 * row actually displays), and a cycle-degraded node falls back to its own
 * values (the same degradation the adapter shows, `nexusFlowEffectiveValues`).
 * The SOURCE end is not the entry's DECLARED type but the wire's PAYLOAD
 * type (`nexusFlowWireType`): a LINKED source value (a mirror/relay row)
 * carries its resolved terminal's value, so it is judged by the terminal's
 * declared kind — the badge the user sees — never by the link-only entry's
 * own undeclared wildcard (reading that would let a chained STRING wire drop
 * on a NUMBER slot through any relay node). The TARGET end keeps its
 * DECLARED type: that is the row's own acceptance (undeclared ≡ accepts
 * anything).
 * A source node or key that is missing altogether (dangling wire) reads
 * `undefined` → the wildcard, so it is never refused here (a dangling link
 * is legal data — `nexusFlowResolveLink` reports it; the adapter keeps such
 * edges unrendered). A target key absent from the effective record is not
 * refusable either (a fresh untyped entry is created — accepts anything).
 * - Existing OWN entry → link set in place; its literal `value` is KEPT
 *   (disconnect restores the widget state, and previews prefer the link).
 * - ARRAY-VALUED entry (`[]` multi-input) → the wire is APPENDED to `links`
 *   (deduped by (source, sourceKey): re-drawing an existing wire is a no-op —
 *   one wire per source value, never a duplicate edge id downstream). A
 *   HAND-TYPED collector's declared type is honored by the gate like any
 *   other entry's; the untyped collector (the `[]` default) accepts anything.
 * - INHERITED key → a fresh linked entry is created on the child (override);
 *   the ancestor stays untouched.
 * Returns the final entry, or `null` when the target node is unknown OR the
 * type gate refuses the wire — both are no-ops on the tree.
 */
export const nexusFlowConnect = (input: NexusFlowInput, connection: NexusFlowConnection): NexusNodeValue | null => {
    const target = nodeOf(input, connection.target);
    if (!target) return null;
    const link: NexusNodeLink = [connection.source, connection.sourceKey];
    // TYPE GATE — run BEFORE any mutation so a refused wire leaves the tree
    // byte-for-byte untouched (value, link, links list all as before). One
    // resolver serves BOTH ends' effective lookups (same duck-typed
    // tree-instance/raw-map shapes as `nodeOf`).
    const resolveInput = nexusNodeResolver(input);
    const sourceNode = nodeOf(input, connection.source);
    // SOURCE end: the wire's PAYLOAD type, not the entry's declared one — a
    // linked (mirror/relay) source carries its terminal's value and is judged
    // by the terminal's declared kind (see `nexusFlowWireType`); a missing
    // source node/key stays `undefined` ≡ wildcard (dangling never refused).
    const sourceEntry = sourceNode ? nexusFlowEffectiveValues(sourceNode, resolveInput).effective[connection.sourceKey] : undefined;
    const sourceType = nexusFlowWireType(sourceEntry, resolveInput);
    // TARGET end: the row's DECLARED acceptance type (undeclared ≡ 'any').
    const targetType = nexusFlowEffectiveValues(target, resolveInput).effective[connection.targetKey]?.type;
    if (!nexusFlowTypesCompatible(sourceType, targetType)) {
        return null;
    }
    const existing = target.values[connection.targetKey];
    if (existing) {
        // MULTI-INPUT: an array `value` marks the entry as a collector — wires
        // accumulate into `links` instead of replacing a scalar `link`.
        if (Array.isArray(existing.value)) {
            const links = existing.links ?? (existing.links = []);
            // One wire per (source id, source key) — string-coerced id compare
            // so 1 and '1' address the same source node.
            const duplicate = links.some((wire) => `${wire[0]}` === `${connection.source}` && wire[1] === connection.sourceKey);
            if (!duplicate) links.push(link);
            return existing;
        }
        // In-place link set (`values` of the tree node only ever holds OWN
        // entries, so any existing entry here IS the child's own — in-place
        // mutation is always correct).
        existing.link = link;
        return existing;
    }
    // Unknown/inherited key → normalized fresh entry (value undefined until set).
    const entry = nexusNodeValue({ link });
    target.values[connection.targetKey] = entry;
    return entry;
};

/**
 * Clears a wire: `target.values[targetKey].link = null` — or, for a
 * multi-input (array) entry, removes the ONE matching element from `links`.
 * The entry (and any literal value) persists — ComfyUI's unconnected-input
 * state. Returns the entry, or `null` when target/key are unknown.
 */
export const nexusFlowDisconnect = (input: NexusFlowInput, disconnection: NexusFlowDisconnection): NexusNodeValue | null => {
    const target = nodeOf(input, disconnection.target);
    if (!target) return null;
    const entry = target.values[disconnection.targetKey];
    if (!entry) return null;
    const { source, sourceKey } = disconnection;
    // Multi-input: remove JUST the matching wire; the others keep flowing.
    if (Array.isArray(entry.links) && source !== undefined) {
        entry.links = entry.links.filter((wire) => !(`${wire[0]}` === `${source}` && wire[1] === sourceKey));
        return entry;
    }
    // Scalar: a source-qualified unlink only fires when it names the CURRENT
    // wire — otherwise the canvas asked to remove a wire the tree no longer has.
    if (source !== undefined && isNexusNodeLink(entry.link) && (`${entry.link[0]}` !== `${source}` || entry.link[1] !== sourceKey)) {
        return entry;
    }
    entry.link = null;
    return entry;
};

/**
 * TYPE-CHANGE LINK BREAKING — the tree-wide half of the value badge's type
 * retarget (the card-local half is `changeValueType` in the card component in
 * @loadscript/workspace): after the value (source, sourceKey) was
 * retargeted to `sourceType`, every OTHER entry wired FROM it is rechecked
 * against `nexusFlowTypesCompatible`, and wires whose CONSUMER entry declares
 * a now-incompatible type are BROKEN — scalar `link` nulled, and any
 * matching tuple dropped from a multi-input `links` list. The change NEVER
 * propagates INTO consumers (their values/types stay exactly as declared —
 * only dead wires are unplugged, mirroring `nexusFlowRemoveValue`'s sweep).
 *
 * Kept wires: untyped consumers (an untyped end ≡ 'any' accepts anything)
 * and any 'eval' / 'any' end (the universal wildcards — an eval payload is
 * its script's completion value, arbitrary by construction). String-coerced id compare
 * throughout, so 1 and '1' address the same source node (the
 * `nexusFlowConnect` dedupe convention).
 *
 * Returns the broken wires' TARGET ends (consumer node id + value key) so
 * the DASHBOARD can prune the matching canvas edges — the source end of
 * every broken wire is always (source, sourceKey) itself, so the caller
 * already has it (the canvas's own `retypeValue`).
 */
export const nexusFlowBreakIncompatibleLinks = (
    input: NexusFlowInput,
    source: NexusNodeId,
    sourceKey: string,
    sourceType: NexusValueType | undefined,
): Array<{ target: NexusNodeId; targetKey: string }> => {
    const broken: Array<{ target: NexusNodeId; targetKey: string }> = [];
    // Every node is scanned — the retargeted value may feed scalar links AND
    // multi-input collections anywhere, including its own node via self-links
    // (the `nexusFlowRemoveValue` sweep convention).
    for (const { node } of collectNodes(input)) {
        objectEach(node.values, ({ key, value: entry }) => {
            let entryBroke = false;
            // Scalar link: one wire; break it when the consumer's declared
            // type no longer accepts the new payload type.
            if (
                isNexusNodeLink(entry.link) &&
                `${entry.link[0]}` === `${source}` &&
                entry.link[1] === sourceKey &&
                !nexusFlowTypesCompatible(sourceType, entry.type)
            ) {
                entry.link = null;
                entryBroke = true;
            }
            // MULTI-INPUT (array collector): drop ONLY the tuples wired from
            // (source, sourceKey) — the others keep flowing. Collectors are
            // untyped in practice (any wire survives); a hand-declared
            // collector `type` is honored the same way.
            if (Array.isArray(entry.links)) {
                const kept = entry.links.filter(
                    (wire) =>
                        !(`${wire[0]}` === `${source}` && wire[1] === sourceKey) ||
                        nexusFlowTypesCompatible(sourceType, entry.type),
                );
                if (kept.length !== entry.links.length) {
                    entry.links = kept;
                    entryBroke = true;
                }
            }
            // Bare-body callback (a non-undefined return would SHORT-CIRCUIT
            // objectEach — core's object/each.ts) — the
            // per-entry report is captured by push instead. ONE tuple per
            // entry even when both a scalar link and list elements broke
            // (their canvas edges share the target ends).
            if (entryBroke) broken.push({ target: node.id, targetKey: key as string });
        });
    }
    return broken;
};

/**
 * Removes a value OUTRIGHT (drag-out-of-card gesture in the node card):
 * deletes the OWN entry `values[targetKey]` when present AND unplugs every
 * wire in the tree pointing AT the removed key (scalar links nulled,
 * multi-input `links` elements dropped), so no dangling references remain —
 * inbound consumers fall back to their own local values instead of ghost
 * refs.
 *
 * The UNPLUG runs even when the entry is already gone: the node card deletes
 * its own key BEFORE delegating here (`removeOwnValue`), so a "false" return
 * must never skip the wire sweep.
 *
 * Returns `true` when an own entry existed and was removed.
 */
export const nexusFlowRemoveValue = (input: NexusFlowInput, target: NexusNodeId, targetKey: string): boolean => {
    const targetNode = nodeOf(input, target);
    let removed = false;
    if (targetNode && targetKey in targetNode.values) {
        delete targetNode.values[targetKey];
        removed = true;
    }
    // Tree-wide unplug: every node is scanned (the removed key may feed
    // scalar links AND multi-input collections anywhere, including the
    // removing node itself via self-links).
    for (const { node } of collectNodes(input)) {
        objectEach(node.values, ({ value: entry }) => {
            if (isNexusNodeLink(entry.link) && `${entry.link[0]}` === `${target}` && entry.link[1] === targetKey) {
                entry.link = null;
            }
            if (Array.isArray(entry.links)) {
                entry.links = entry.links.filter((wire) => !(`${wire[0]}` === `${target}` && wire[1] === targetKey));
            }
        });
    }
    return removed;
};

// ── Adapter ─────────────────────────────────────────────────────────────────

/**
 * Converts a nexus tree into the renderer-ready `{ nodes, edges }` pair.
 *
 * Passes 1 and 2 run over the same collected list: edges are derived FIRST
 * (they depend only on link refs), then nodes are built with their complete
 * value payloads — every rendered value row carries both handle directions,
 * so every edge's sourceHandle/targetHandle is guaranteed to exist.
 *
 * Edges pointing at ids not present in the tree are KEPT (the canvas simply
 * does not render them) — the tree's data is mirrored faithfully, not censored.
 *
 * NO structural parent edges: `type`-based inheritance shows up ONLY through
 * the effective (inherited) value rows — never as a wire onto the node
 * itself, because only values carry connectors.
 */
export const nexusFlowAdapter = (input: NexusFlowInput): NexusFlow => {
    const entries = collectNodes(input);

    // Local resolver over the ADAPTER'S OWN snapshot — inheritance is resolved
    // strictly inside `entries` (never against the live tree), keeping this
    // function pure w.r.t. its input.
    const snapshots: Record<string, NexusNode> = {};
    for (const { id, node } of entries) snapshots[id] = node;
    const resolveSnapshot = (id: NexusNodeId): NexusNode | null => snapshots[`${id}`] ?? null;

    // Effective (inherited) values + per-key source attribution for one node.
    // Root-typed nodes degenerate to their own values (sources = own id).
    // Delegates to the exported `nexusFlowEffectiveValues` — the SAME layering
    // the node card uses for live structural rebuilds, so canvas bootstrap and
    // card surgery can never disagree about the effective shape.
    const buildEffective = (node: NexusNode): NexusFlowEffective => nexusFlowEffectiveValues(node, resolveSnapshot);

    // ── Pass 1: value-to-value edges ───────────────────────────────────────
    const edges: Array<NexusFlowEdgeShape> = [];
    // Shared per-wire edge builder (scalar `link` AND array `links` elements
    // both map to the exact same edge shape — only the source tuple differs).
    const pushEdge = (source: NexusNodeId, sourceKey: string, targetId: string, targetKey: string) => {
        edges.push({
            id: nexusFlowEdgeId(source, sourceKey, targetId, targetKey),
            source: `${source}`,
            // The wire comes FROM the source's `sourceKey` value row.
            sourceHandle: `${NEXUS_FLOW_SOURCE_HANDLE_PREFIX}${sourceKey}`,
            target: targetId,
            targetHandle: targetKey,
        });
    };
    for (const { id: targetId, node } of entries) {
        objectEach(node.values, ({ key, value: entry }) => {
            // Scalar link: one edge. Unlinked entries are pure widgets.
            if (isNexusNodeLink(entry.link)) pushEdge(entry.link[0], entry.link[1], targetId, key as string);
            // MULTI-INPUT (array-typed entry): every collected wire in `links`
            // is its own edge — multiple wires may land on the SAME target
            // handle (edge ids stay unique: they embed the source tuple).
            if (Array.isArray(entry.links)) {
                for (const wire of entry.links) {
                    if (isNexusNodeLink(wire)) pushEdge(wire[0], wire[1], targetId, key as string);
                }
            }
        });
    }

    // ── Pass 2: nodes (positions + size style + effective values) ──────────
    // Typed as the engine-owned renderer contract (`NexusFlowNodeShape`), so
    // `flow.nodes` is directly assignable to the canvas' node state — the data
    // payload below is exactly `NexusFlowNodeData`, no mapping needed.
    const nodes: Array<NexusFlowNodeShape<NexusFlowNodeData>> = entries.map(({ id, node }, index) => ({
        id,
        type: NEXUS_FLOW_NODE_TYPE,
        position: positionOf(node, index),
        // `style` is the node's size channel: seeded from meta.size (default
        // width 208), overwritten by NodeResizer `dimensions`+`updateStyle`
        // changes during a drag. The custom card fills this style exactly.
        style: styleOf(node),
        data: {
            node,
            // The snapshot lookup the card resolves value links against (its
            // nodes are the tree's LIVE references — see NexusFlowNodeData).
            resolve: resolveSnapshot,
            ...buildEffective(node), // effective + valueSources (+cycleError)
        },
    }));

    return { nodes, edges };
};
