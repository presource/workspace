# @presource/workspace Knowledge

Two surfaces in one package: the workspace discovery helpers, and the nexus
node-flow ENGINE (nodes, inheritance, wiring, canvas flow, clipboard) that
`@loadscript/workspace` renders.

> **Last verified:** 2026-11-28
> **Package name:** `@presource/workspace`
> **Dependencies:** `@presource/core` (runtime, `"*"`) — nothing UI: no react,
> no react-dom, no reactflow, not even as a type-only import.
> **Engine/UI boundary:** this package owns the data model and the renderer
> contract (`src/nexus/`); the canvas UI lives in `@loadscript/workspace` and
> consumes this package as its engine.

---

## How to Update This File

1. Read `src/index.ts` to find current exports (it re-exports `./workspace`
   and `./nexus`; `src/nexus/index.ts` lists the engine areas)
2. Verify function signatures against source files
3. Update the "Last verified" date

---

## Index

### Workspace Root
- [findWorkspaceRoot](#findworkspaceroot) — Find the nearest package.json that declares workspaces

### Nexus Engine — Nodes (`src/nexus/node.ts`)
- [nexusNode](#nexusnode) / [nexusNodeValue](#nexusnodevalue) — Build a node, normalize one value entry
- [nexusValueEval / nexusNodeValueEval](#nexusvalueeval--nexusnodevalueeval) — Run an 'eval' entry's script
- [nexusValueTypeOf](#nexustypeof) — Effective value type (`undefined` ≡ `'any'`)
- [Inheritance](#inheritance) — `nexusNodeParent`, `isNexusSubnode`, `nexusNodeResolver`, `nexusNodeLineage`, `nexusNodeInherit`
- [Bypass](#bypass) — `isNexusNodeBypassed`, `setNexusNodeBypassed`, `nexusNodeBypassInput`

### Nexus Engine — Tree (`src/nexus/tree.ts`)
- [nexusTree](#nexustree) — The node collection keyed by node id (ApiPrompt-shaped)

### Nexus Engine — Flow (`src/nexus/flow.ts`)
- [nexusFlowAdapter](#nexusflowadapter) — Tree → `{ nodes, edges }`
- [NexusFlowNodeShape / NexusFlowEdgeShape](#nexusflownodeshape--nexusflowedgeshape) — The renderer contract
- [nexusFlowEdgeId](#nexusflowedgeid) — The one edge-id format
- [nexusFlowEffectiveValues](#nexusfloweffectivevalues) — Layered effective values + source attribution
- [nexusFlowPersistPosition / nexusFlowPersistSize / nexusFlowEnsureHeight](#nexusflowpersistposition) — Canvas → tree write-backs
- [nexusFlowConnect / nexusFlowDisconnect](#nexusflowconnect) — Wire a value to a value
- [nexusFlowResolveLink](#nexusflowresolvelink) — Link chain → terminal entry
- [nexusFlowBreakIncompatibleLinks / nexusFlowRemoveValue](#nexusflowbreakincompatiblelinks) — Tree-wide surgery
- [nexusFlowTypesCompatible / nexusFlowWireType](#nexusflowtypescompatible) — The type gate

### Nexus Engine — Clipboard (`src/nexus/clipboard.ts`)
- [nexusClipboardCopy / nexusClipboardPaste](#nexusclipboardcopy) — Copy/paste with fresh ids and remapped refs

### Nexus Engine — Editing (`src/nexus/editing.ts`)
- [nexusReorderKeys / nexusReorderValues / nexusRenameKey / nexusNewValueKey](#nexusreorderkeys) — Key-order and key-identity surgery
- [nexusCoerceValueForType / nexusValueTypeChoices](#nexuscoercevaluefortype) — Type retarget rules

### Nexus Engine — Renderer Contract (`src/nexus/bridge.ts`)
- [NexusCanvasBridge / NEXUS_CANVAS_BRIDGE_DEFAULT](#nexuscanvasbridge) — Canvas → card action channel (types only)
- [NexusConnectionDrag](#nexusconnectiondrag) — In-flight wire drag

---

## Workspace Root

### findWorkspaceRoot

Walks up from `start` (default `process.cwd()`) and returns the absolute path
of the nearest directory whose `package.json` declares a `workspaces` field.
Returns `undefined` when the filesystem root is reached first.

```ts
import { findWorkspaceRoot } from '@presource/workspace';

const root = findWorkspaceRoot();
```

**Key concepts:**
- The search starts at `start` itself, so passing the workspace root returns it.
- A `package.json` without a `workspaces` field does not stop the walk.
- Both workspace manifest shapes are accepted: `string[]` and `{ packages: string[] }`.

---

## Nexus Engine

The engine is pure TypeScript: no React, no canvas library, no DOM. Its state
is a `NexusNode` record, its public entry point is `nexusTree`, and everything
the canvas draws is DERIVED from that state by `nexusFlowAdapter`. Mutation
helpers write into the live tree, so `tree.json()` is the single save format
(positions and sizes ride along in `node.meta`).

### nexusNode

```ts
const node = nexusNode({ id: 2, name: 'Image Scale', values: { image: ['1', 'image'], steps: 20 } });
```

Every value entry is normalized into `{ value, link, type?, options? }`, so
each value is a widget AND a connection slot at the same time. `id` is identity
(auto uuid when omitted), `name` is display-only, `type` is ANCESTRY (another
node's id, or `NEXUS_NODE_TYPE_CUSTOM` = root), `meta` is a free-form record.

### nexusNodeValue

The single normalization seam: scalars → `{ value, link: null, type: inferred }`,
link tuples `['1', 'image']` → `{ value: undefined, link: ['1', 'image'] }`,
partial entries → defaults filled with custom fields preserved. `options`
presence implies `'select'`.

### nexusValueEval / nexusNodeValueEval

An `'eval'` entry's `value` IS a script and its runtime payload is the script's
completion value. `nexusValueEval` runs it in two passes: indirect `(0, eval)`
(global scope, completion value), then — only on a `SyntaxError`, i.e. a
top-level `return` — `new Function`. A wired `input` is bound as a temporary
`globalThis` property in pass 1 and as the function parameter in pass 2. A
genuinely malformed script rethrows the first error. `nexusNodeValueEval` is
the per-entry seam: it evaluates only `'eval'` entries and returns any other
entry's literal `value`.

### nexusValueTypeOf

The EFFECTIVE type of an entry: its declared `type`, or `'any'` when the key is
absent. An undeclared type IS the wildcard — it feeds and accepts anything.

### Inheritance

`type` is the node's superclass (another node's `id`); `NEXUS_NODE_TYPE_CUSTOM`
ends the chain.

- `nexusNodeParent(node)` → parent id or `null`.
- `isNexusSubnode(node, parent)` → direct `extends` check (string-coerced).
- `nexusNodeResolver(input)` → `NexusNodeResolver` over a tree instance OR a raw node map.
- `nexusNodeLineage(node, resolve)` → `[root, ..., node]`; throws `TypeError` on a cycle.
- `nexusNodeInherit(node, resolve)` → the effective node: `values`/`meta` layered root → node, most-derived key wins, identity fields always the node's own.

### Bypass

`meta.bypassed === true` (strict) means the node does no work:
`isNexusNodeBypassed`, `setNexusNodeBypassed(node, boolean)` (writes the live
node), and `nexusNodeBypassInput(node)` → the first OWN value key carrying a
scalar `link`, which is the wire passed straight through to the node's outputs
by `nexusFlowResolveLink`.

### nexusTree

```ts
const tree = nexusTree([{ id: 1, name: 'Load Image', values: { image: 'photo.png' } }]);
tree.add({ id: 2, name: 'KSampler', values: { steps: 20 } });
tree.get(2).values.steps;   // { value: 20, link: null, type: 'number' }
tree.subnodes(1);           // nodes whose `type` === '1'
tree.json();                // SAVE: detached deep clone
tree.json(payload);         // LOAD: replaces every node
```

`nodes()` hands out the LIVE map (ApiPrompt-shaped); `add` is the only
normalization/validation path and is idempotent; `remove(id)` reports whether
the node existed. Integer-like ids iterate in ascending numeric order (JS
record semantics), which matches ApiPrompt's key order.

### nexusFlowAdapter

```ts
const { nodes, edges } = nexusFlowAdapter(tree);   // tree instance OR raw node map
```

One flow node per nexus node (`id` = stringified node id, `type` =
`NEXUS_FLOW_NODE_TYPE`, the full node rides in `data.node` alongside
`resolve` / `effective` / `valueSources` / `cycleError`). One edge per value
`link` AND per element of a multi-input `links` list. Position comes from
`meta.pos`, else a deterministic 3-column grid (`NEXUS_FLOW_GRID_COLUMNS`,
`NEXUS_FLOW_GRID_STRIDE_X`, `NEXUS_FLOW_GRID_STRIDE_Y`). Size is seeded into
`style` from `meta.size` (default `NEXUS_FLOW_NODE_DEFAULT_WIDTH` 208, minimum
`NEXUS_FLOW_NODE_MIN_WIDTH` 144). Edges to ids outside the tree are KEPT.

### NexusFlowNodeShape / NexusFlowEdgeShape

The engine-owned RENDERER CONTRACT. They mirror the node/edge record the UI's
canvas library uses, so `flow.nodes` / `flow.edges` pass straight into it with
NO mapping layer and NO cast — which is exactly why the engine holds no
canvas-library type. Required fields are `id` / `position` / `data` (nodes) and
`id` / `source` / `target` (edges); everything else is optional renderer
bookkeeping, declared so a live canvas element stays assignable back into the
engine shape. Handle ids: a value row's inbound handle is the bare value key,
its outbound handle is `NEXUS_FLOW_SOURCE_HANDLE_PREFIX` (`'out-'`) + key.

### nexusFlowEdgeId

`nexusFlowEdgeId(source, sourceKey, target, targetKey)` mints the edge id —
`e:<sourceId>:<sourceKey>-><targetId>:<targetKey>`, with both node ids
stringified (`${id}`) so a numeric tree id and the string id the canvas reports
address the SAME wire. It is the ONLY definition of the format: the adapter
builds its edges with it, and so does the UI's `onConnect` when it draws a
dropped wire — the replace-dedupe there compares `edge.id !== id`, so a
UI-side copy of the format that drifts would draw duplicate wires. Pinned by
`src/nexus/flow.test.ts`.

### nexusFlowEffectiveValues

`{ effective, valueSources, cycleError? }` — the node's own values layered over
its ancestors' plus which ancestor supplied each key. A cycle does NOT throw:
it degrades to own values with `cycleError: true`. The adapter and the node
card share this one implementation.

### nexusFlowPersistPosition

`nexusFlowPersistPosition(input, id, { x, y })` writes `meta.pos`;
`nexusFlowPersistSize(input, id, { width, height })` writes `meta.size`. Both
return the resolved node or `null` (unknown id, no side effect).
`nexusFlowEnsureHeight(style, minHeight)` is the grow-on-demand decision for a
resize-pinned wrapper: `null` when the node is auto-height or already tall
enough, otherwise the style with `height: minHeight`.

### nexusFlowConnect

`nexusFlowConnect(input, { source, sourceKey, target, targetKey })` writes
`target.values[targetKey].link = [source, sourceKey]`. An ARRAY-valued entry is
a multi-input collector: the wire is appended to `links` (deduped by
`(source, sourceKey)`). Linking an INHERITED key creates a fresh entry on the
child (override); the ancestor is untouched. Returns the final entry, or `null`
when the target is unknown OR the type gate refuses the wire — both are no-ops.
`nexusFlowDisconnect(input, { target, targetKey, source?, sourceKey? })` clears
one wire (a source-qualified scalar unlink is a no-op when it names a different
wire).

### nexusFlowResolveLink

Follows `link` chains to the TERMINAL entry, continuing THROUGH bypassed nodes
via their input link. Returns `{ node, key, entry }` — the LIVE entry, so
writing `entry.value` edits the original source — or `null` when the entry has
no link, the link dangles, or the chain cycles.

### nexusFlowBreakIncompatibleLinks

After a value's type is retargeted, every consumer wire from
`(source, sourceKey)` is rechecked and the now-incompatible ones are broken
(scalar `link` nulled, matching `links` tuples dropped). Returns the broken
wires' `{ target, targetKey }` ends so the canvas can prune them. It never
propagates values or types into consumers. `nexusFlowRemoveValue(input, target,
targetKey)` deletes an OWN entry and unplugs every wire pointing at it
tree-wide, returning whether the entry existed.

### nexusFlowTypesCompatible

The one connection rule both the canvas gate and the tree write-back use:
typed↔typed must match exactly; an UNDECLARED type, an explicit `'any'` or an
`'eval'` end is a universal wildcard. `nexusFlowWireType(entry, resolve)` is
the SOURCE-side input: for a linked (relay) row it reports the resolved
TERMINAL's declared type, never the relay's own undeclared wildcard.

### nexusClipboardCopy

`nexusClipboardCopy(input, ids)` serializes the selected nodes into a detached
`NexusNodeMap` JSON string — no envelope; unknown ids are skipped and `null`
means "write nothing".

`nexusClipboardPaste(input, payload, options?)` re-inserts it with FRESH ids
(integer-shaped → `max + 1`, otherwise `crypto.randomUUID()`), remapping
in-payload `link`s and `type` ancestry while external references survive, and
shifts `meta.pos` by `options.offset` (default `NEXUS_CLIPBOARD_DEFAULT_OFFSET`
= `{ x: 24, y: 24 }`). Payload order and integer allocation are deterministic.
Returns the inserted nodes, `null` for an unusable payload (validation is
all-or-nothing), `[]` for an empty one.

### nexusReorderKeys

Pure key splicing (`before`/`after` a target); no-ops return the INPUT array by
identity. `nexusReorderValues` rebuilds the values record in the new key order
(values carried by reference; the record identity survives on a no-op).
`nexusRenameKey(record, oldKey, nextKey)` renames one key in place, preserving
insertion order and entry references, and bails (identity) on same key, missing
key, or an already-taken new key. `nexusNewValueKey(taken, base = 'value')`
picks the first free auto key: `value`, `value_2`, `value_3`, ...

### nexusCoerceValueForType

The deterministic coercion when a row's type is retargeted: `any` → identity;
`string`/`eval` → `String(value)` (null/undefined → `''`); `number` →
`numberEnsures`; `boolean` → `Boolean(value)`; `select` → the value if it is in
`options`, else the first option. `nexusValueTypeChoices(entry)` lists the
badge's choices: `'string' | 'number' | 'boolean' | 'eval' | 'any'`, plus
`'select'` only when the entry carries options.

### NexusCanvasBridge

The canvas → node-card action channel (types only — the React contexts live in
`@loadscript/workspace`): `version`, `refresh()`, `deleteNode(id)`,
`removeValue(id, key)`, `retypeValue(id, key, next)`, `ensureHeight(id,
minHeight)`. `NEXUS_CANVAS_BRIDGE_DEFAULT` is the no-op fallback so a card
rendered outside a canvas still works locally.

### NexusConnectionDrag

The snapshot of an in-flight wire drag: `fromNodeId`, `fromHandleType`
(`'source' | 'target'`) and the dragged value's `valueType` (`undefined` ≡
`'any'`). Cards use it, with `nexusFlowTypesCompatible`, to highlight every
handle that could accept the wire.
