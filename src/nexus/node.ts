/**
 * Nexus node factory.
 *
 * Creates a node that mimics a ComfyUI node, with these deliberate deviations:
 *
 * 1. **Values are keyed, not an array.** ComfyUI serializes widget state as an
 *    ordered `widgets_values` array (see `WorkflowNode.widgets_values`,
 *    packages/underload/comfy/src/comfy/node-structure.ts:243), which is
 *    index-fragile. Nexus normalizes everything into `{ [id]: { data } }` —
 *    the same shape ComfyUI's execution-time `ApiPromptNode.inputs` uses
 *    (node-structure.ts:519).
 *
 * 2. **Every value doubles as an input AND an output.** ComfyUI splits
 *    `inputs`/`outputs` (connection slots, node-structure.ts:96) from
 *    `widgets_values` and requires a manual "convert widget to input". Nexus
 *    unifies them: each entry carries BOTH the widget-style `value` AND the
 *    `link` connection reference, so any value can receive a wire without
 *    conversion — and any value can also FEED a wire (links reference the
 *    source by `[nodeId, valueKey]`, never by an anonymous slot; the node
 *    itself carries no connectors at all, only values matter).
 *
 * 3. **Every value carries a primitive type.** Each entry's `type` is one of
 *    the primitive kinds ('number' | 'string' | 'boolean' | 'select' |
 *    'eval') — the UI-control kind, mirroring ComfyUI's widget types INT/
 *    FLOAT/STRING/BOOLEAN/COMBO (node-registry/types.ts:15-25). 'select'
 *    mirrors COMBO and requires `options` (mirrors `WidgetDef.options`,
 *    types.ts:47). 'eval' has NO ComfyUI counterpart: its `value` is a
 *    SCRIPT (source text), and its runtime payload is the script's own
 *    EVALUATION result — "the script itself" is run (`nexusValueEval`) and
 *    the completion value is what the entry feeds down its wires. This is
 *    NOT the connection data type (MODEL/IMAGE/...); the runtime type of a
 *    linked input is defined by the source node's output. 'any' is the
 *    WILDCARD kind: its value can take anything and output anything (an
 *    explicit form of "no type declared"). EVERY value therefore has a type:
 *    an entry WITHOUT a `type` key is simply 'any' (see
 *    `nexusValueTypeOf`) — untyped feeds anything and accepts anything.
 *
 * 4. **`id` and `name` are distinct.** `id` is the unique node identifier
 *    (mirrors `WorkflowNode.id`, node-structure.ts:203, and the API prompt
 *    dict key, node-structure.ts:529); `name` is the display name (mirrors
 *    `WorkflowNode.title` / `ApiPromptNode._meta.title`,
 *    node-structure.ts:224 and :523-525). Two nodes may share a name but
 *    never an id.
 *
 * 5. **Every node carries `meta`** — a free-form record of additional data the
 *    user can attach (tags, colors, annotations, editor state...). Mirrors the
 *    metadata pockets ComfyUI reserves on its node shapes: `ApiPromptNode._meta`
 *    (node-structure.ts:522-526) and the open `NodeProperties` signature
 *    (node-structure.ts:154-166). Nexus guarantees the field exists (defaults
 *    to `{}`) so consumers never need a presence check.
 *
 * 6. **Every node carries `type`** — the node's KIND, defaulting to `'custom'`.
 *    Mirrors ComfyUI's `WorkflowNode.type` / `ApiPromptNode.class_type`
 *    (node-structure.ts:205 and :521) — including its SUBGRAPH semantics: a
 *    node whose `type` equals ANOTHER node's `id` is a subnode of that node
 *    (mirrors ComfyUI subgraph instances, whose `type` matches the subgraph
 *    definition's UUID, node-structure.ts:284-291 and :352-354).
 */

// Type guards and object utilities come from @presource/core — the engine's
// ONLY dependency (declared in this package's package.json `dependencies` and
// resolved through the yarn workspace junction node_modules/@presource/core).
// The engine stays free of React/UI imports: @loadscript/workspace is the UI
// that renders on top of this module.
import { isBoolean, isFunction, isInvalid, isNumber, isObject, isString, objectEach, objectFill } from '@presource/core';

/**
 * Node identifier — mirrors ComfyUI `NodeId` (node-structure.ts:30):
 * numeric in most cases, string permitted (e.g. group/subgraph nodes).
 */
export type NexusNodeId = string | number;

/**
 * Link reference — a VALUE-TO-VALUE connection: `[sourceNodeId, sourceValueKey]`.
 * Deliberate deviation from the API prompt link format (node-structure.ts:496),
 * which uses a numeric output slot: nexus has NO anonymous output slots — only
 * values exist, and every value doubles as a SOURCE (output) as well as a
 * TARGET (input). The second tuple element therefore names WHICH value of the
 * source node feeds the wire. When a value entry carries a link, its runtime
 * data is sourced from the linked node value instead of its local `value`.
 */
export type NexusNodeLink = [source: NexusNodeId, key: string];

/**
 * Primitive value kinds supported by nexus entries. 'select' mirrors ComfyUI's
 * COMBO widget and additionally carries `options` on the entry. 'eval' carries
 * a SCRIPT string in `value`: resolving the entry runs the script
 * (`nexusValueEval`) and yields its completion value as the runtime payload.
 * 'any' is the WILDCARD kind (no ComfyUI counterpart): the value can take
 * anything and output anything — it is also what an UNDECLARED type means
 * (an entry without a `type` key behaves exactly like `type: 'any'`;
 * `nexusValueTypeOf` returns the explicit form).
 */
export type NexusValueType = 'number' | 'string' | 'boolean' | 'select' | 'eval' | 'any';

/**
 * A single node value entry. Doubles as an input slot by construction:
 * - `value`   — widget-style state (mirrors `widgets_values`, node-structure.ts:243).
 * - `link`    — value-to-value connection reference (`NexusNodeLink`:
 *               `[sourceNodeId, sourceValueKey]`); `null` when unconnected.
 * - `type`    — primitive value kind; inferred for scalars AND for structured
 *               entries that declare none; absent when only a link is given.
 *               An undefined `type` BEHAVES AS `'any'` (the wildcard — every
 *               value effectively carries a type; `nexusValueTypeOf` returns
 *               the explicit form).
 * - `options` — selectable choices for 'select' entries (mirrors
 *               `WidgetDef.options`, node-registry/types.ts:47).
 *
 * The index signature mirrors `NodeInput`'s openness (node-structure.ts:103):
 * custom nodes may attach arbitrary extra fields.
 */
export interface NexusNodeValue<Value = unknown> {
    value: Value;
    link: NexusNodeLink | null;
    /**
     * MULTI-INPUT wire list — only meaningful on entries whose `value` is an
     * ARRAY (the `[]` array type): such entries accept MULTIPLE inbound wires
     * instead of the single scalar `link` (ComfyUI's one-link-per-input rule
     * is relaxed for collections). Every element is one wire; the runtime
     * payload is the collected array of the wires' resolved source values.
     * `nexusFlowConnect` appends here (./flow.ts) instead of
     * replacing `link` whenever the target entry carries an array `value`.
     */
    links?: NexusNodeLink[];
    type?: NexusValueType;
    options?: string[];
    [key: string]: unknown;
}

/**
 * Node values — a record keyed by entry id, never an array
 * (mirrors `ApiPromptNode.inputs`, node-structure.ts:519).
 */
export type NexusNodeValues = Record<string, NexusNodeValue>;

/**
 * Free-form metadata record attached to a node — additional user data.
 * Mirrors the extensibility ComfyUI grants via `ApiPromptNode._meta`
 * (node-structure.ts:522-526) and the open `NodeProperties` index signature
 * (node-structure.ts:165).
 */
export type NexusNodeMeta = Record<string, unknown>;

/**
 * The node's kind — NOT its identity. `type` is orthogonal to `id` (many nodes
 * share one type); when `type` equals ANOTHER node's `id`, the node is a
 * subnode of that node. Defaults to `NEXUS_NODE_TYPE_CUSTOM`.
 * Mirrors `WorkflowNode.type` / `ApiPromptNode.class_type`
 * (node-structure.ts:205 and :521).
 */
export type NexusNodeType = string;

/** Default node kind assigned when the spec omits `type`. */
export const NEXUS_NODE_TYPE_CUSTOM: NexusNodeType = 'custom';

/**
 * A nexus node: unique `id`, its kind `type`, display `name`, keyed `values`,
 * and user `meta`.
 * `id` mirrors `WorkflowNode.id` (node-structure.ts:203);
 * `type` mirrors `WorkflowNode.type` (node-structure.ts:205);
 * `name` mirrors `WorkflowNode.title` / `ApiPromptNode._meta.title`
 * (node-structure.ts:224 and :523-525);
 * `meta` mirrors the `_meta` pocket (node-structure.ts:522-526).
 */
export interface NexusNode<Values extends NexusNodeValues = NexusNodeValues> {
    id: NexusNodeId;
    type: NexusNodeType;
    name: string;
    values: Values;
    meta: NexusNodeMeta;
}

/**
 * Creation spec for `nexusNode`. Raw `values` entries may be given as:
 * - scalars (`20`, `'lanczos'`)           → normalized to `{ value, link: null, type: inferred }`
 * - link refs (`['1', 'image']`)           → normalized to `{ value: undefined, link: ['1', 'image'] }`
 * - partial entries (`{ value: 20, options: [...] }`) → defaults filled, custom fields preserved
 *
 * `id` may be omitted — a uuid is generated in that case (mirrors the auto-id
 * branch of `jsonTable.add` in core's json/table.ts).
 *
 * `meta` may be omitted — defaults to `{}`. The record is shallow-copied into
 * the node, so later mutation of the spec's meta does not leak into the node.
 *
 * `type` may be omitted — defaults to `NEXUS_NODE_TYPE_CUSTOM` ('custom').
 * Set it to another node's `id` to declare the node a subnode of that node.
 */
export interface NexusNodeSpec<Values extends Record<string, unknown> = Record<string, unknown>> {
    id?: NexusNodeId;
    type?: NexusNodeType;
    name: string;
    values?: Values;
    meta?: NexusNodeMeta;
}

/**
 * Infers the primitive `NexusValueType` of a raw value.
 * Returns `undefined` for non-primitives (objects, arrays, null, undefined) —
 * those cannot be typed from the value alone and need an explicit `type`.
 */
export const nexusValueType = (value: unknown): NexusValueType | undefined => {
    if (isNumber(value)) return 'number';
    if (isString(value)) return 'string';
    if (isBoolean(value)) return 'boolean';
    return undefined;
};

/**
 * The EFFECTIVE type of an entry: its declared `type`, or `'any'` when the
 * key is absent — "every value has a type": an undeclared one IS the
 * wildcard `'any'` (accepts anything, outputs anything; `nexusFlowTypesCompatible`
 * in ./flow.ts wires either end of it to anything). Callers
 * that DISPLAY or COMPARE an entry's type use this so `undefined` and
 * `'any'` read identically (the dashboard's badge renders both as `any`).
 */
export const nexusValueTypeOf = (entry: NexusNodeValue): NexusValueType => entry.type ?? 'any';

// =============================================================================
// Eval values ('eval' type): the entry `value` IS a script; its runtime
// payload is the script's OWN evaluation result — "the script itself" runs.
// =============================================================================
//
// Semantics:
// - The script is the RAW source text stored in the entry's `value`
//   (nexusNodeValue inference NEVER implies 'eval' — a string stays 'string';
//   eval-ness is always an explicit declaration, like 'select' is marked by
//   `options`).
// - Evaluation is GLOBAL scope and TWO-PASSED. Pass 1 is INDIRECT `(0, eval)`
//   — the script cannot see this module's locals (deterministic, hermetic-ish)
//   and the payload is the script's COMPLETION value (the value of its last
//   evaluated statement — `eval('1 + 2')` → 3, `eval('let x = 2; x * 3')` → 6).
//   Pass 2 fires ONLY when Pass 1 throws a SyntaxError — i.e. the script uses a
//   top-level `return` (a Script, as indirect eval runs, ILLEGALLY permits
//   no top-level return). It re-runs the same source as a FUNCTION body via
//   `new Function`, where a top-level `return` is legal: so BOTH `input / 2`
//   (completion value, Pass 1) and `return input / 2` (explicit return, Pass 2)
//   work. A genuinely malformed script fails BOTH passes → the first error is
//   rethrown (loud, unchanged policy).
// - PRECEDENT: reviving stringified code through eval is an established
//   codebase pattern — @presource/utility's `nodePipelineHelperResolve` evals
//   `attributes.script` back into a callable in the `script` branch of its inner
//   `resolve` helper (packages/presource/utility/src/pipeline/helpers/node-resolve.ts);
//   nexus generalizes that "script node" idea to any single value entry.
// - WIRED input binding: an 'eval' entry that carries a LINK computes on its
//   wire — `nexusNodeValueEval(entry, input)` hands the wire's RESOLVED
//   terminal value to `nexusValueEval`, which exposes it to the script as the
//   `input` identifier: Pass 1 binds it as a TEMPORARY `globalThis` property
//   (restored/removed afterwards — no leak into sibling scripts), and Pass 2
//   passes it as the `new Function('input', ...)` PARAMETER (which shadows the
//   global). `input` is a RESERVED identifier — a user script must not declare
//   its own `let/var input`. When `input` is not supplied (no wire), it stays
//   unbound in both passes, so a reference to it throws ReferenceError (Pass 2
//   is then built WITHOUT the `input` parameter) — the loud-failure policy for
//   user scripts applies.
// - FAILURE PROPAGATES: a SyntaxError (parse) or ReferenceError/TypeError
//   (runtime) is the USER script's failure, not a structural one — hiding it
//   as `undefined` would make a broken script indistinguishable from a script
//   that honestly yields nothing. Callers that must not crash wrap the call
//   themselves (the same contract ComfyUI's loud execution errors follow).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Evaluates a script string in GLOBAL scope and returns its result. TWO PASSES:
 * Pass 1 is INDIRECT `(0, eval)` — module locals stay invisible and the payload
 * is the script's COMPLETION value (`1 + 2` → 3, `const x = 4; x * 2` → 8).
 * Pass 2 runs ONLY when Pass 1 throws a SyntaxError (the script uses a
 * TOP-LEVEL `return`, which a Script — as indirect eval runs — rejects), and it
 * re-runs the source as a `new Function` FUNCTION body where `return` is legal
 * (`return input / 2` → 5). `input` (optional) is the wire's RESOLVED value for
 * a LINKED eval row: Pass 1 binds it as a TEMPORARY `globalThis` property
 * (restored afterwards, no leak), Pass 2 passes it as the function's `input`
 * PARAMETER (shadowing the global). When `input` is not supplied the identifier
 * stays unbound in both passes, so referencing it throws (loud failure).
 * A non-string script is NOT a script and passes through verbatim. A genuinely
 * malformed script (fails both passes) rethrows Pass 1's error.
 */
export const nexusValueEval = (script: unknown, input?: unknown): unknown => {
    if (!isString(script)) return script;
    // Indirect eval: copying the intrinsic to a local breaks the engine's
    // direct-eval recognition, so the script runs in the global scope instead
    // of capturing nexusValueEval's own module locals.
    const indirectEval: (source: string) => unknown = eval;
    const hasInput = input !== undefined;
    // Bind `input` on the global scope for the eval's DURATION ONLY: capture
    // whether the property pre-existed so the finally restores the exact prior
    // state (restore the previous value, or delete the property outright) —
    // sibling scripts and host code never observe the binding.
    const root = globalThis as Record<string, unknown>;
    let hadInput = false;
    let previous: unknown;
    if (hasInput) {
        hadInput = 'input' in root;
        previous = root.input;
        root.input = input;
    }
    try {
        try {
            // PASS 1: indirect eval — completion-value semantics for the common
            // case (expressions / multi-statement scripts with no top-level return).
            return indirectEval(script);
        } catch (pass1) {
            // A NON-Syntax throw (ReferenceError/TypeError) is a runtime failure
            // of the script — rethrow immediately, do NOT run a second pass.
            if (!(pass1 instanceof SyntaxError)) throw pass1;
            try {
                // PASS 2: the script uses a top-level `return` (a Script rejects
                // it). Re-run as a FUNCTION body where `return` is legal; the
                // wired `input` is a real PARAMETER (shadowing the global bind);
                // with no wire it is omitted so `input` stays a loud ReferenceError.
                return hasInput ? new Function('input', script)(input) : new Function(script)();
            } catch {
                // Both passes failed → the source is genuinely malformed (not just a
                // top-level return); surface the FIRST error for the user.
                throw pass1;
            }
        }
    } finally {
        if (hasInput) {
            if (hadInput) root.input = previous;
            else delete root.input;
        }
    }
};

/**
 * The RUNTIME payload of a single entry: an 'eval'-typed entry's payload is
 * its script's evaluation result (`nexusValueEval`); every other kind's
 * payload is its literal `value` untouched (the `input` argument is ignored
 * for non-eval kinds — only scripts compute on a wire). `input` is the wire's
 * resolved value for a LINKED eval row (the value its wire carries — what the
 * script's `input` identifier reads); graph executors pass the value
 * `nexusFlowResolveLink` (./flow.ts) resolves for the entry's
 * link. Structural plumbing resolves the LINK but never evaluates — as
 * opposed to this runtime seam, which produces the actual data.
 */
export const nexusNodeValueEval = (entry: NexusNodeValue, input?: unknown): unknown =>
    entry.type === 'eval' ? nexusValueEval(entry.value, input) : entry.value;

/**
 * Checks whether a value is a link reference.
 * Mirrors the shape check of ComfyUI's `isApiLinkRef` (node-structure.ts:658)
 * but on the nexus value-to-value format: `[sourceNodeId, sourceValueKey]`
 * with the second element a STRING (the source's value key) rather than a
 * numeric slot. Numeric node ids are accepted as the source, matching the
 * `NodeId` union used by workflow nodes.
 */
export const isNexusNodeLink = (value: unknown): value is NexusNodeLink =>
    Array.isArray(value) &&
    value.length === 2 &&
    (isString(value[0]) || isNumber(value[0])) &&
    isString(value[1]);

/**
 * Normalizes a single raw entry into a full `NexusNodeValue`.
 * Structured input is shallow-copied first so the caller's spec is never mutated.
 * Type resolution: explicit `type` wins → `options` presence implies 'select' →
 * otherwise inferred from the value's primitive constructor.
 */
export const nexusNodeValue = <Value = unknown>(input: unknown): NexusNodeValue<Value> => {
    // Link ref tuple → connected input; the type is defined by the source node's
    // output and cannot be inferred locally, so no `type` key is attached.
    if (isNexusNodeLink(input)) {
        return { value: undefined as Value, link: [input[0], input[1]] };
    }
    // Structured entry → fill { value, link } defaults; custom fields survive.
    if (isObject(input)) {
        const entry = objectFill({ ...input }, { value: undefined, link: null });
        if (entry.type === undefined) {
            // `options` marks the entry as a select; otherwise infer from value.
            const inferred = Array.isArray(entry.options) ? 'select' : nexusValueType(entry.value);
            // Skip assignment when unresolvable so no dangling `type: undefined` key appears.
            if (inferred !== undefined) entry.type = inferred;
        }
        return entry as NexusNodeValue<Value>;
    }
    // Scalar → widget-style value with its primitive type inferred.
    return { value: input as Value, link: null, type: nexusValueType(input) };
};

/**
 * Creates a nexus node from an `id`, a display `name`, and raw keyed values.
 *
 * Every entry is normalized through `nexusNodeValue`, so the returned node
 * always has the uniform `{ value, link, type?, ... }` shape — each value
 * usable as a widget and as an input slot at the same time. When `id` is
 * omitted, a uuid is generated (same auto-id strategy as `jsonTable`).
 *
 * Usage:
 *   const node = nexusNode({
 *       id: 2,
 *       name: 'Image Scale',
 *       values: { image: ['1', 'image'], upscale_method: 'lanczos' },
 *   });
 *   node.id                     // 2
 *   node.name                   // 'Image Scale'
 *   node.values.image           // { value: undefined, link: ['1', 'image'] }
 *   node.values.upscale_method  // { value: 'lanczos', link: null, type: 'string' }
 *   node.meta                   // {}
 */
export const nexusNode = <Values extends Record<string, unknown> = Record<string, unknown>>(
    spec: NexusNodeSpec<Values>,
): NexusNode<{ [Key in keyof Values]: NexusNodeValue }> => {
    const { id, type, name, values, meta } = spec;
    // Auto-generate the id when absent — `isInvalid` covers both null and undefined.
    const resolvedId: NexusNodeId = isInvalid(id) ? crypto.randomUUID() : id;
    // Default kind — `??` (not `||`) so an explicit empty-string type survives.
    const resolvedType: NexusNodeType = type ?? NEXUS_NODE_TYPE_CUSTOM;
    // Build a fresh record — insertion order follows the spec's key order, so
    // output is deterministic and serialization-stable.
    const normalized: Record<string, NexusNodeValue> = {};
    // `values` is optional; `objectEach` iterates own enumerable keys only.
    if (values) {
        objectEach(values, ({ key, value }) => {
            normalized[key as string] = nexusNodeValue(value);
        });
    }
    // Shallow-copy `meta` (spreading undefined yields {}) so the node owns its
    // metadata record — post-creation mutation of the spec cannot leak in.
    // Double assertion: the mapped output type tracks the spec's keys, which a
    // plain Record cannot prove to the compiler.
    return {
        id: resolvedId,
        type: resolvedType,
        name,
        values: normalized as unknown as { [Key in keyof Values]: NexusNodeValue },
        meta: { ...meta },
    };
};

// =============================================================================
// Inheritance (Java-style): `type` is the node's SUPERCLASS — another node's id.
// =============================================================================
//
// Semantics, mirroring Java class inheritance:
// - Every node EXTENDS exactly one node: the one whose `id` equals this node's
//   `type`. `NEXUS_NODE_TYPE_CUSTOM` ('custom') is the sentinel ROOT marker —
//   the `java.lang.Object` of nexus: it ends the chain ("extends nothing").
//   CAVEAT: consequently a node id of 'custom' is degenerate (can never be
//   inherited from) — do not use it.
// - `id` is identity, `type` is ancestry — orthogonal (Java: object vs class).
// - Chains can be arbitrarily deep: C extends B extends A.
// - EFFECTIVE node (nexusNodeInherit): values/meta layered root → ... → node;
//   later (more-derived) keys WIN per key (Java member overriding).
// - Cycles are compile-time errors in Java and TypeError throws here.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The node's parent id — its `type`, unless the type is the root sentinel
 * ('custom'), in which case there is no parent (`null`).
 */
export const nexusNodeParent = (node: NexusNode): NexusNodeId | null =>
    node.type === NEXUS_NODE_TYPE_CUSTOM ? null : node.type;

/**
 * Checks whether `node` directly extends `parent` — i.e. its `type` equals the
 * parent's id (string-coerced both sides: node.type '1' extends id 1).
 * Accepts the parent as a node or as a bare id. Transitive (grandparent etc.)
 * relations need `nexusNodeLineage`, not this.
 *
 * The root sentinel ('custom') can NEVER act as a parent here: a custom-typed
 * node extends NOTHING, regardless of whether some node literally carries
 * id === 'custom' (that id is degenerate by design).
 */
export const isNexusSubnode = (node: NexusNode, parent: NexusNodeId | NexusNode): boolean => {
    // Sentinel guard — a root extends nothing, so it matches no parent.
    if (node.type === NEXUS_NODE_TYPE_CUSTOM) return false;
    // Structural id extraction — CANNOT reuse tree.ts's isNexusNode guard here
    // because tree.ts imports node.ts at runtime (a cycle); a bare shape check
    // is sufficient for the id.
    const parentId = isObject(parent) && (isString(parent.id) || isNumber(parent.id)) ? parent.id : parent;
    return node.type === `${parentId}`;
};

/**
 * Resolves node ids to nodes. The resolver is the seam between the per-node
 * inheritance helpers (which live here in node.ts) and any container — a live
 * tree instance, a raw node map, or a hand-written lookup fn all qualify.
 */
export type NexusNodeResolver = (id: NexusNodeId) => NexusNode | null;

/**
 * Builds a `NexusNodeResolver` over a live tree instance (`.get` path) or a
 * raw `NexusNodeMap` (direct key lookup). Detection is duck-typed on `.get`
 * being a function — the two accepted shapes never collide.
 */
export const nexusNodeResolver = (
    input: { get: (id: NexusNodeId) => NexusNode | null } | Record<string, NexusNode>,
): NexusNodeResolver =>
    isFunction((input as { get?: unknown }).get)
        ? (id) => (input as { get: (id: NexusNodeId) => NexusNode | null }).get(id)
        : (id) => (input as Record<string, NexusNode>)[`${id}`] ?? null;

/**
 * The node's ancestry chain, ROOT FIRST: `[root, ..., node]`. Java equivalent:
 * the class hierarchy from Object down to this node's class.
 *
 * Walk: node → parent via `nexusNodeParent` → resolve(parent) → ... until a
 * root (type 'custom') or a MISSING parent (dangling type — walk stops there
 * gracefully, treating the orphan as the effective root).
 *
 * CYCLE detection: ids are tracked as visited; a repeated id (including a
 * node whose `type` points back into its own chain — self-loop A extends A
 * included) throws a TypeError, mirroring Java's compile-time
 * "circular inheritance" error.
 */
export const nexusNodeLineage = (node: NexusNode, resolve: NexusNodeResolver): NexusNode[] => {
    const chain: NexusNode[] = [];
    const seen = new Set<string>();
    let current: NexusNode | null = node;
    while (current) {
        const key = `${current.id}`;
        if (seen.has(key)) {
            throw new TypeError(`nexusNodeLineage: circular inheritance detected at node '${key}'`);
        }
        seen.add(key);
        chain.unshift(current);
        const parentId = nexusNodeParent(current);
        // Root (null) or dangling parent (resolve → null) both end the walk.
        current = parentId === null ? null : resolve(parentId);
    }
    return chain;
};

/**
 * The node's EFFECTIVE (fully-inherited) form — Java equivalent: an instance
 * carrying all inherited members with overrides applied.
 *
 * `values` and `meta` are layered root → ... → node; per KEY the most-derived
 * entry wins (member overriding). Identity fields (`id`, `type`, `name`) are
 * always the node's OWN — ancestry never overrides identity.
 *
 * NOTE: entry objects are SHARED REFERENCES into the ancestor nodes (a read
 * view, not a copy) — mutating an inherited entry touches the ancestor.
 */
export const nexusNodeInherit = <N extends NexusNode>(node: N, resolve: NexusNodeResolver): N => {
    const values: NexusNodeValues = {};
    const meta: NexusNodeMeta = {};
    for (const ancestor of nexusNodeLineage(node, resolve)) {
        // Record-level layering: an ancestor key is replaced wholesale by a
        // more-derived one (no merging INTO value entries).
        objectEach(ancestor.values, ({ key, value }) => {
            values[key as string] = value;
        });
        Object.assign(meta, ancestor.meta);
    }
    return { ...node, values, meta } as N;
};

// =============================================================================
// Bypass (ComfyUI "mute/bypass" mode): `meta.bypassed === true`.
// =============================================================================
//
// A BYPASSED node does no work: it is skipped at RESOLUTION time, so anything
// reading one of its values receives the value the node itself CONSUMED — the
// first linked input is passed straight through to every output link. The
// node card's header carries the eye toggle (the renderer's card component in
// @loadscript/workspace); `nexusFlowResolveLink` (./flow.ts)
// performs the actual passthrough. The flag lives in the `meta` pocket, so it
// rides `tree.json()` save/load and clipboard copies untouched (the save branch
// of `nexusTree.json` deep-clones the whole map, and clipboard.ts copies through
// `dataClone`) — first-class tree data, like positions/sizes.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Checks whether a node is BYPASSED: `meta.bypassed` strictly `true`.
 * STRICT boolean test on purpose — JSON round-trips real booleans, so a
 * truthy non-boolean (`1`, `'true'`) is user data, never the flag.
 */
export const isNexusNodeBypassed = (node: NexusNode): boolean => node.meta.bypassed === true;

/**
 * Sets/unsets the node's bypass flag (writes `meta.bypassed` on the LIVE
 * node). Returns the node for chaining.
 */
export const setNexusNodeBypassed = <N extends NexusNode>(node: N, bypassed: boolean): N => {
    node.meta.bypassed = bypassed;
    return node;
};

/**
 * The value key a BYPASSED node forwards: its first OWN value (in insertion
 * order) carrying a valid scalar `link` — "the input link" whose resolution
 * is passed straight through to every reader of this node's outputs. OWN
 * values only: link chain resolution (`nexusFlowResolveLink`) never consults
 * inherited rows, so the passthrough scan deliberately matches that view.
 *
 * Returns `null` when no own value is wired — a bypassed node with no input
 * link has nothing to pass along (its local values flow out unchanged).
 *
 * MULTI-INPUT collectors (`links` arrays) never qualify: passthrough is a
 * single-wire semantic, and a collected list has no canonical wire.
 */
export const nexusNodeBypassInput = (node: NexusNode): string | null => {
    let found: string | null = null;
    // Bare-body callback — a non-undefined return would SHORT-CIRCUIT
    // objectEach (core's object/each.ts), so the hit
    // is captured into `found` and later candidates are ignored.
    objectEach(node.values, ({ key, value }) => {
        if (found === null && isNexusNodeLink(value.link)) found = key as string;
    });
    return found;
};
