import { nexusFlowAdapter, nexusFlowBreakIncompatibleLinks, nexusFlowConnect, nexusFlowDisconnect, nexusFlowEffectiveValues, nexusFlowEdgeId, nexusFlowEnsureHeight, nexusFlowPersistPosition, nexusFlowPersistSize, nexusFlowRemoveValue, nexusFlowResolveLink, nexusFlowTypesCompatible, nexusFlowWireType, nexusTree, NEXUS_FLOW_GRID_COLUMNS, NEXUS_FLOW_GRID_STRIDE_X, NEXUS_FLOW_GRID_STRIDE_Y, NEXUS_FLOW_NODE_DEFAULT_WIDTH, type NexusNodeResolver } from '@presource/workspace';

// Testing nexusFlowAdapter — the pure tree → canvas { nodes, edges } converter.
describe('Nexus Flow Adapter', () => {
    test('empty tree produces empty flow', () => {
        expect(nexusFlowAdapter(nexusTree())).toEqual({ nodes: [], edges: [] });
    });

    test('a single node maps to one flow node with grid position and no node-level connectors', () => {
        const tree = nexusTree([{ id: 1, name: 'Load Image', values: { image: 'photo.png' } }]);
        const flow = nexusFlowAdapter(tree);
        expect(flow.nodes).toEqual([
            {
                id: '1',
                type: 'nexus',
                position: { x: 0, y: 0 }, // grid slot 0
                // No meta.size → the default-width style channel (React Flow
                // resizes this exact `style` object during NodeResizer drags).
                style: { width: NEXUS_FLOW_NODE_DEFAULT_WIDTH, height: undefined },
                data: {
                    node: tree.get(1),
                    // Live id→node lookup for link resolution (function identity
                    // differs per adapter run, so it is matched by type).
                    resolve: expect.any(Function),
                    // Root node: effective values == own values, sources all own.
                    // NO sourceSlots: every value row carries both handles; the
                    // node shell itself has no connector at all.
                    effective: { image: { value: 'photo.png', link: null, type: 'string' } },
                    valueSources: { image: 1 },
                },
            },
        ]);
        // The default width is pixel-pinned at 208 for strictness.
        expect(NEXUS_FLOW_NODE_DEFAULT_WIDTH).toBe(208);
        expect(flow.edges).toEqual([]);
        // The full nexus node rides in data.node — SAME object the tree holds.
        expect(flow.nodes[0].data.node).toBe(tree.get(1));
    });

    test('meta.pos [x, y] provides the position; invalid pos falls back to the grid', () => {
        const tree = nexusTree([
            { id: 1, name: 'A', meta: { pos: [120, 80] } },
            { id: 2, name: 'B', meta: { pos: ['x', 0] } }, // invalid → grid slot 1
            { id: 3, name: 'C' }, // absent → grid slot 2
            { id: 4, name: 'D' }, // absent → grid slot 3 (wraps to next row)
        ]);
        const positions = nexusFlowAdapter(tree).nodes.map((n) => n.position);
        expect(positions).toEqual([
            { x: 120, y: 80 },
            { x: 1 * NEXUS_FLOW_GRID_STRIDE_X, y: 0 },
            { x: 2 * NEXUS_FLOW_GRID_STRIDE_X, y: 0 },
            {
                x: (3 % NEXUS_FLOW_GRID_COLUMNS) * NEXUS_FLOW_GRID_STRIDE_X,
                y: Math.floor(3 / NEXUS_FLOW_GRID_COLUMNS) * NEXUS_FLOW_GRID_STRIDE_Y,
            },
        ]);
        // Resolve constants to concrete pixels for strictness.
        expect(positions).toEqual([
            { x: 120, y: 80 },
            { x: 280, y: 0 },
            { x: 560, y: 0 },
            { x: 0, y: 200 },
        ]);
    });

    test('linked values become value-to-value edges with key-derived handles on both ends', () => {
        const tree = nexusTree([
            { id: 1, name: 'Load Image', values: { image: 'photo.png' } },
            { id: 2, name: 'Image Scale', values: { image: ['1', 'image'], upscale_method: 'lanczos' } },
            { id: 3, name: 'Preview Image', values: { images: ['2', 'image'] } },
        ]);
        expect(nexusFlowAdapter(tree).edges).toEqual([
            // Only `image` links — `upscale_method` is an unlinked widget.
            // sourceHandle = `out-<sourceValueKey>`, targetHandle = bare target key.
            { id: 'e:1:image->2:image', source: '1', sourceHandle: 'out-image', target: '2', targetHandle: 'image' },
            { id: 'e:2:image->3:images', source: '2', sourceHandle: 'out-image', target: '3', targetHandle: 'images' },
        ]);
    });

    test('nexusFlowEdgeId is the ONE edge-id format — byte-identical to what the adapter emits', () => {
        // F2: the canvas mints edge ids with this SAME helper (`onConnect` in
        // @loadscript/workspace prunes the replaced edge via `edge.id !== id`),
        // so the helper and the adapter's emitted ids must agree byte-for-byte
        // — a UI-side copy of the format would drift and draw duplicate wires.
        const tree = nexusTree([
            { id: 1, name: 'Loader', values: { image: 'a.png', mask: 'm.png' } },
            // Same source node, two distinct source keys → two distinct ids.
            { id: 2, name: 'Consumer', values: { input: ['1', 'image'], region: ['1', 'mask'] } },
        ]);
        // The literal format, pinned so a rename cannot slip through quietly.
        expect(nexusFlowEdgeId(1, 'image', '2', 'input')).toBe('e:1:image->2:input');
        // Numeric tree ids and the string ids React Flow reports collapse to the
        // SAME id — that is what lets a canvas drop match an adapter edge.
        expect(nexusFlowEdgeId('1', 'image', '2', 'input')).toBe(nexusFlowEdgeId(1, 'image', 2, 'input'));
        expect(nexusFlowEdgeId(1, 'image', 2, 'input')).toBe(nexusFlowEdgeId(1, 'image', '2', 'input'));
        // Exact equality with REAL adapter output (only the ids are asserted —
        // the edge shapes themselves are pinned by the tests above).
        expect(nexusFlowAdapter(tree).edges.map((edge) => edge.id)).toEqual([
            nexusFlowEdgeId(1, 'image', 2, 'input'),
            nexusFlowEdgeId(1, 'mask', 2, 'region'),
        ]);
    });

    test('one source value can fan out to many targets (value-to-value only)', () => {
        const tree = nexusTree([
            { id: 1, name: 'CheckpointLoaderSimple', values: { ckpt_name: 'sdxl.safetensors' } },
            {
                id: 2,
                name: 'KSampler',
                // Both wires come FROM the same source VALUE ('ckpt_name').
                values: { model: ['1', 'ckpt_name'], refresher: ['1', 'ckpt_name'] },
            },
        ]);
        expect(nexusFlowAdapter(tree).edges).toEqual([
            { id: 'e:1:ckpt_name->2:model', source: '1', sourceHandle: 'out-ckpt_name', target: '2', targetHandle: 'model' },
            { id: 'e:1:ckpt_name->2:refresher', source: '1', sourceHandle: 'out-ckpt_name', target: '2', targetHandle: 'refresher' },
        ]);
    });

    test('distinct source value keys of one node produce distinct source handles', () => {
        const tree = nexusTree([
            { id: 1, name: 'Loader', values: { image: 'a.png', mask: 0.5 } },
            {
                id: 2,
                name: 'Consumer',
                values: { input: ['1', 'image'], region: ['1', 'mask'] },
            },
        ]);
        expect(nexusFlowAdapter(tree).edges).toEqual([
            { id: 'e:1:image->2:input', source: '1', sourceHandle: 'out-image', target: '2', targetHandle: 'input' },
            { id: 'e:1:mask->2:region', source: '1', sourceHandle: 'out-mask', target: '2', targetHandle: 'region' },
        ]);
    });

    test('accepts a raw node map as well as a tree instance', () => {
        const tree = nexusTree([{ id: 7, name: 'SaveImage' }]);
        // The `resolve` closures are per-run lookup functions (same behavior,
        // DIFFERENT identity per adapter call) — drop them from the
        // structural comparison before diffing the two flows.
        const withoutResolve = (flow: ReturnType<typeof nexusFlowAdapter>) => ({
            edges: flow.edges,
            nodes: flow.nodes.map(({ data: { resolve: _resolve, ...data }, ...node }) => ({ ...node, data })),
        });
        expect(withoutResolve(nexusFlowAdapter(tree.nodes()))).toEqual(withoutResolve(nexusFlowAdapter(tree)));
    });

    test('numeric ids stringify; node order follows tree order', () => {
        const tree = nexusTree([
            { id: 10, name: 'A' },
            { id: 2, name: 'B' },
        ]);
        // Integer-like keys iterate numerically ascending (ECMA object key order).
        expect(nexusFlowAdapter(tree).nodes.map((n) => n.id)).toEqual(['2', '10']);
    });

    test('inheritance (type = another node id) produces NO structural edge — only values connect', () => {
        const tree = nexusTree([
            { id: 1, name: 'Base', values: { steps: 20 } },
            { id: 2, type: '1', name: 'Derived', values: { steps: 50 } },
            { id: 3, name: 'RootTyped' }, // type 'custom' → root; no edges either
        ]);
        // No parent edges: a connector on the node itself would violate the
        // values-only rule, so `type` shows up solely via inherited value rows.
        expect(nexusFlowAdapter(tree).edges).toEqual([]);
    });

    test('an inherited node with a data link yields ONLY the value-to-value edge', () => {
        const tree = nexusTree([
            { id: 1, name: 'A', values: { out: 'x' } },
            { id: 2, type: '1', name: 'B', values: { input: ['1', 'out'] } },
        ]);
        // Inheritance contributes no edge; the data link does.
        expect(nexusFlowAdapter(tree).edges).toEqual([
            { id: 'e:1:out->2:input', source: '1', sourceHandle: 'out-out', target: '2', targetHandle: 'input' },
        ]);
    });

    test('subnodes carry effective (inherited) values with per-key source attribution', () => {
        // 1 ← 2 ← 3: root provides seed+steps, mid overrides steps, leaf adds cfg.
        const tree = nexusTree([
            { id: 1, name: 'Base', values: { seed: 0, steps: 20 } },
            { id: 2, type: '1', name: 'Mid', values: { steps: 50 } },
            { id: 3, type: '2', name: 'Leaf', values: { cfg: 8 } },
        ]);
        const leaf = nexusFlowAdapter(tree).nodes.find((n) => n.id === '3');
        expect(leaf?.data.effective).toEqual({
            // key order mirrors the root → ... → leaf merge layering
            seed: { value: 0, link: null, type: 'number' },
            steps: { value: 50, link: null, type: 'number' }, // mid's override wins
            cfg: { value: 8, link: null, type: 'number' },
        });
        expect(leaf?.data.valueSources).toEqual({ seed: 1, steps: 2, cfg: 3 });
        // Root node attribution: every source is itself.
        const base = nexusFlowAdapter(tree).nodes.find((n) => n.id === '1');
        expect(base?.data.valueSources).toEqual({ seed: 1, steps: 1 });
    });

    test('effective entries share references with the tree nodes (read view)', () => {
        const tree = nexusTree([
            { id: 1, name: 'Base', values: { steps: 20 } },
            { id: 2, type: '1', name: 'Mid', values: { steps: 50 } },
        ]);
        const flow = nexusFlowAdapter(tree);
        const mid = flow.nodes.find((n) => n.id === '2');
        expect(mid?.data.effective.steps).toBe(tree.get(2)?.values.steps);
        const base = flow.nodes.find((n) => n.id === '1');
        expect(base?.data.effective.steps).toBe(tree.get(1)?.values.steps);
    });

    test('inheritance cycles do not crash the adapter — effective falls back to own values + cycleError flag', () => {
        const tree = nexusTree([
            { id: 5, type: '6', name: 'X', values: { a: 1 } },
            { id: 6, type: '5', name: 'Y', values: { b: 2 } },
        ]);
        const flow = nexusFlowAdapter(tree);
        expect(flow.nodes.map((n) => [n.data.cycleError ?? false, n.data.effective, n.data.valueSources])).toEqual([
            [true, { a: { value: 1, link: null, type: 'number' } }, { a: 5 }],
            [true, { b: { value: 2, link: null, type: 'number' } }, { b: 6 }],
        ]);
    });

    // ── meta.size → node.style seeding (resize persistence channel) ────────
    test('meta.size [width, height] seeds the node style; absent size falls back to the 208 default width', () => {
        const tree = nexusTree([
            { id: 1, name: 'Sized', meta: { size: [320, 250] } },
            { id: 2, name: 'Default' },
        ]);
        const styles = nexusFlowAdapter(tree).nodes.map((n) => n.style);
        expect(styles).toEqual([
            { width: 320, height: 250 },
            { width: 208, height: undefined },
        ]);
    });

    test('a partial/invalid meta.size degrades dimension-by-dimension (never crashes adapt)', () => {
        const tree = nexusTree([
            { id: 1, name: 'WidthOnly', meta: { size: [180] } }, // height slot empty
            { id: 2, name: 'JunkWidth', meta: { size: ['x', 120] } }, // non-number width
            { id: 3, name: 'JunkWhole', meta: { size: '320x200' } }, // not a tuple at all
        ]);
        const styles = nexusFlowAdapter(tree).nodes.map((n) => n.style);
        expect(styles).toEqual([
            { width: 180, height: undefined }, // valid width kept, height auto
            { width: 208, height: 120 }, // invalid width → default; valid height kept
            { width: 208, height: undefined }, // non-tuple → full default
        ]);
    });
});

// Testing nexusFlowPersistPosition — the drag write-back into node.meta.pos.
describe('Nexus Flow Persist Position', () => {
    test('writes [x, y] into meta.pos on a live tree instance', () => {
        const tree = nexusTree([{ id: 1, name: 'Load Image', meta: { pos: [0, 0] } }]);
        const node = nexusFlowPersistPosition(tree, 1, { x: 340, y: 120 });
        expect(tree.get(1)?.meta.pos).toEqual([340, 120]);
        expect(node).toBe(tree.get(1));
        // The adapter picks the persisted position up on its next run.
        expect(nexusFlowAdapter(tree).nodes[0].position).toEqual({ x: 340, y: 120 });
    });

    test('creates meta.pos even when the node had none', () => {
        const tree = nexusTree([{ id: 2, name: 'A' }]);
        expect(tree.get(2)?.meta).toEqual({});
        nexusFlowPersistPosition(tree, 2, { x: 10, y: 20 });
        expect(tree.get(2)?.meta).toEqual({ pos: [10, 20] });
    });

    test('string id form addresses the same node', () => {
        const tree = nexusTree([{ id: 3, name: 'A' }]);
        nexusFlowPersistPosition(tree, '3', { x: 1, y: 2 });
        expect(tree.get(3)?.meta.pos).toEqual([1, 2]);
    });

    test('works against a raw node map as well', () => {
        const tree = nexusTree([{ id: 5, name: 'VAEDecode' }]);
        nexusFlowPersistPosition(tree.nodes(), 5, { x: 680, y: 40 });
        expect(tree.get(5)?.meta.pos).toEqual([680, 40]);
    });

    test('returns null for unknown ids and does not touch the tree', () => {
        const tree = nexusTree([{ id: 1, name: 'A' }]);
        expect(nexusFlowPersistPosition(tree, 99, { x: 1, y: 1 })).toBeNull();
        expect(tree.get(1)?.meta).toEqual({});
    });

    test('persisted positions survive a json save/load round trip', () => {
        const tree = nexusTree([{ id: 1, name: 'KSampler' }]);
        nexusFlowPersistPosition(tree, 1, { x: 555, y: 333 });
        const restored = nexusTree();
        restored.json(JSON.stringify(tree.json()));
        expect(restored.get(1)?.meta.pos).toEqual([555, 333]);
    });
});

// Testing nexusFlowPersistSize — the NodeResizer write-back into node.meta.size.
describe('Nexus Flow Persist Size', () => {
    test('writes [width, height] into meta.size on a live tree instance', () => {
        const tree = nexusTree([{ id: 1, name: 'KSampler', meta: { size: [208, 98] } }]);
        const node = nexusFlowPersistSize(tree, 1, { width: 320, height: 250 });
        expect(tree.get(1)?.meta.size).toEqual([320, 250]);
        expect(node).toBe(tree.get(1));
        // The adapter picks the persisted size up on its next run.
        expect(nexusFlowAdapter(tree).nodes[0].style).toEqual({ width: 320, height: 250 });
    });

    test('creates meta.size even when the node had none', () => {
        const tree = nexusTree([{ id: 2, name: 'A' }]);
        expect(tree.get(2)?.meta).toEqual({});
        nexusFlowPersistSize(tree, 2, { width: 260, height: 96 });
        expect(tree.get(2)?.meta).toEqual({ size: [260, 96] });
    });

    test('string id form addresses the same node', () => {
        const tree = nexusTree([{ id: 3, name: 'A' }]);
        nexusFlowPersistSize(tree, '3', { width: 180, height: 60 });
        expect(tree.get(3)?.meta.size).toEqual([180, 60]);
    });

    test('works against a raw node map as well', () => {
        const tree = nexusTree([{ id: 5, name: 'VAEDecode' }]);
        nexusFlowPersistSize(tree.nodes(), 5, { width: 260, height: 96 });
        expect(tree.get(5)?.meta.size).toEqual([260, 96]);
    });

    test('returns null for unknown ids and does not touch the tree', () => {
        const tree = nexusTree([{ id: 1, name: 'A' }]);
        expect(nexusFlowPersistSize(tree, 99, { width: 1, height: 1 })).toBeNull();
        expect(tree.get(1)?.meta).toEqual({});
    });

    test('persisted sizes survive a json save/load round trip', () => {
        const tree = nexusTree([{ id: 1, name: 'KSampler' }]);
        nexusFlowPersistSize(tree, 1, { width: 320, height: 250 });
        const restored = nexusTree();
        restored.json(JSON.stringify(tree.json()));
        expect(restored.get(1)?.meta.size).toEqual([320, 250]);
        // ...and the restored tree re-seeds the same canvas size style.
        expect(nexusFlowAdapter(restored).nodes[0].style).toEqual({ width: 320, height: 250 });
    });
});

// Testing nexusFlowEnsureHeight — the grow-on-demand decision the dashboard's
// `ensureHeight` bridge action applies when a card outgrows its wrapper (a
// value row appended to a resize-PINNED card).
describe('Nexus Flow Ensure Height', () => {
    test('auto-height wrappers (no pinned height) never need a grow', () => {
        expect(nexusFlowEnsureHeight(undefined, 182)).toBeNull();
        expect(nexusFlowEnsureHeight({}, 182)).toBeNull();
        expect(nexusFlowEnsureHeight({ width: 208 }, 182)).toBeNull();
    });

    test('a pinned height at or above the floor needs no grow', () => {
        expect(nexusFlowEnsureHeight({ width: 208, height: 182 }, 182)).toBeNull();
        expect(nexusFlowEnsureHeight({ width: 208, height: 300 }, 182)).toBeNull();
    });

    test('a pinned height BELOW the floor grows to exactly the floor, width preserved', () => {
        expect(nexusFlowEnsureHeight({ width: 208, height: 160 }, 182)).toEqual({ width: 208, height: 182 });
        // String-typed style values are honored (height '160px' is pinned).
        expect(nexusFlowEnsureHeight({ width: '208px', height: '160px' }, 182)).toEqual({ width: '208px', height: 182 });
        // A string height that does not parse is treated as unpinned (auto).
        expect(nexusFlowEnsureHeight({ width: 208, height: 'auto' }, 182)).toBeNull();
    });
});

// Testing nexusFlowTypesCompatible — the typed↔typed / untyped↔anything rule
// driving BOTH the drag-time "possible connections" highlight and the
// `isValidConnection` drop gate.
describe('Nexus Flow Types Compatible', () => {
    test('same declared types connect (string→string, number→number, boolean→boolean, select→select, eval→eval)', () => {
        expect(nexusFlowTypesCompatible('string', 'string')).toBe(true);
        expect(nexusFlowTypesCompatible('number', 'number')).toBe(true);
        expect(nexusFlowTypesCompatible('boolean', 'boolean')).toBe(true);
        expect(nexusFlowTypesCompatible('select', 'select')).toBe(true);
        expect(nexusFlowTypesCompatible('eval', 'eval')).toBe(true);
    });

    test('mismatched declared types do NOT connect (string↛number etc.)', () => {
        expect(nexusFlowTypesCompatible('string', 'number')).toBe(false);
        expect(nexusFlowTypesCompatible('number', 'string')).toBe(false);
        expect(nexusFlowTypesCompatible('boolean', 'number')).toBe(false);
        expect(nexusFlowTypesCompatible('select', 'string')).toBe(false);
    });

    test("'eval' is the UNIVERSAL wildcard — compatible with every type in both directions", () => {
        // An eval entry's payload is its script's completion value, which is
        // arbitrary by construction — so it feeds anything and accepts
        // anything. This is also the rule that keeps an eval wire ALIVE when
        // a linked row's type is retargeted (number-eval keeps flowing).
        expect(nexusFlowTypesCompatible('eval', 'eval')).toBe(true);
        expect(nexusFlowTypesCompatible('eval', 'string')).toBe(true);
        expect(nexusFlowTypesCompatible('string', 'eval')).toBe(true);
        expect(nexusFlowTypesCompatible('eval', 'number')).toBe(true);
        expect(nexusFlowTypesCompatible('number', 'eval')).toBe(true);
        expect(nexusFlowTypesCompatible('boolean', 'eval')).toBe(true);
        expect(nexusFlowTypesCompatible('select', 'eval')).toBe(true);
    });

    test("'any' is the UNIVERSAL wildcard in both directions — the explicit form of an undeclared type", () => {
        // 'any' is what an UNDECLARED `type` means (every value has a type;
        // `nexusValueTypeOf`) — the user can also pick it from a value's type
        // dropdown to declare "takes anything, outputs anything".
        expect(nexusFlowTypesCompatible('any', 'any')).toBe(true);
        expect(nexusFlowTypesCompatible('any', 'string')).toBe(true);
        expect(nexusFlowTypesCompatible('string', 'any')).toBe(true);
        expect(nexusFlowTypesCompatible('any', 'number')).toBe(true);
        expect(nexusFlowTypesCompatible('number', 'any')).toBe(true);
        expect(nexusFlowTypesCompatible('any', 'boolean')).toBe(true);
        expect(nexusFlowTypesCompatible('boolean', 'any')).toBe(true);
        expect(nexusFlowTypesCompatible('any', 'select')).toBe(true);
        expect(nexusFlowTypesCompatible('select', 'any')).toBe(true);
        expect(nexusFlowTypesCompatible('any', 'eval')).toBe(true);
        expect(nexusFlowTypesCompatible('eval', 'any')).toBe(true);
    });

    test('an untyped end (undefined) takes anything / feeds anything (undefined = the any kind)', () => {
        // `undefined` = "no type declared" ≡ 'any' — both spellings wire to
        // anything, and mixed spellings agree with each other.
        // Untyped source → any typed target.
        expect(nexusFlowTypesCompatible(undefined, 'string')).toBe(true);
        expect(nexusFlowTypesCompatible(undefined, 'number')).toBe(true);
        expect(nexusFlowTypesCompatible(undefined, 'boolean')).toBe(true);
        expect(nexusFlowTypesCompatible(undefined, 'select')).toBe(true);
        expect(nexusFlowTypesCompatible(undefined, 'eval')).toBe(true);
        expect(nexusFlowTypesCompatible(undefined, 'any')).toBe(true);
        // Typed source → untyped target.
        expect(nexusFlowTypesCompatible('string', undefined)).toBe(true);
        expect(nexusFlowTypesCompatible('number', undefined)).toBe(true);
        expect(nexusFlowTypesCompatible('select', undefined)).toBe(true);
        expect(nexusFlowTypesCompatible('eval', undefined)).toBe(true);
        expect(nexusFlowTypesCompatible('any', undefined)).toBe(true);
        // Untyped ↔ explicit any: the same kind in either order.
        expect(nexusFlowTypesCompatible(undefined, 'any')).toBe(true);
        expect(nexusFlowTypesCompatible('any', undefined)).toBe(true);
        // Both untyped → trivially compatible.
        expect(nexusFlowTypesCompatible(undefined, undefined)).toBe(true);
    });
});

// Testing the canvas → tree connection write-backs (wire draw / wire removal).
describe('Nexus Flow Connect/Disconnect', () => {
    const makeTree = () =>
        nexusTree([
            // Two outbound values (out + alt) so reconnect tests switch between REAL source values.
            { id: 1, name: 'Source', values: { out: 'x', alt: 'y' } },
            { id: 2, name: 'Target', values: { input: 'hello', seed: 42 } },
            { id: 3, type: '2', name: 'Child' }, // inherits input + seed from 2
        ]);

    test('connect writes the link onto an existing own entry, preserving its value', () => {
        const tree = makeTree();
        const entry = nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 2, targetKey: 'input' });
        expect(entry).toEqual({ value: 'hello', link: [1, 'out'], type: 'string' });
        // Live tree mutation — the entry the tree holds IS the returned one.
        expect(tree.get(2)?.values.input).toBe(entry);
        expect(tree.get(2)?.values.input.link).toEqual([1, 'out']);
    });

    test('connect to an INHERITED key creates an overriding entry on the child only', () => {
        const tree = makeTree();
        // `input` is inherited from node 2 as a STRING — the type gate (same
        // rule as the canvas drop gate) accepts the string source `out`.
        nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 3, targetKey: 'input' });
        // Child gains a fresh linked entry (value undefined until set, type
        // undeclared — link-only entries carry no type key)...
        expect(tree.get(3)?.values.input).toEqual({ value: undefined, link: [1, 'out'] });
        // ...the ancestor stays untouched (override, not leakage upwards).
        expect(tree.get(2)?.values.input).toEqual({ value: 'hello', link: null, type: 'string' });
    });

    test('reconnecting replaces the previous link (single-link per key)', () => {
        const tree = makeTree();
        nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 2, targetKey: 'input' });
        expect(tree.get(2)?.values.input.link).toEqual([1, 'out']);
        // Same target key, different source value — the link is a scalar, so this replaces.
        nexusFlowConnect(tree, { source: 1, sourceKey: 'alt', target: 2, targetKey: 'input' });
        expect(tree.get(2)?.values.input.link).toEqual([1, 'alt']);
    });

    test('connect to an unknown key creates a normalized fresh entry', () => {
        const tree = makeTree();
        const entry = nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 2, targetKey: 'new_key' });
        expect(entry).toEqual({ value: undefined, link: [1, 'out'] });
        expect(tree.get(2)?.values.new_key).toBe(entry);
    });

    test('connect returns null for unknown target nodes and touches nothing', () => {
        const tree = makeTree();
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 99, targetKey: 'input' })).toBeNull();
        expect(tree.get(2)?.values.input.link).toBeNull();
    });

    test('disconnect clears the link; the literal value persists', () => {
        const tree = makeTree();
        nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 2, targetKey: 'input' });
        const entry = nexusFlowDisconnect(tree, { target: 2, targetKey: 'input' });
        expect(entry).toEqual({ value: 'hello', link: null, type: 'string' });
        expect(tree.get(2)?.values.input).toBe(entry);
    });

    test('disconnect returns null for unknown target or unknown key', () => {
        const tree = makeTree();
        expect(nexusFlowDisconnect(tree, { target: 99, targetKey: 'input' })).toBeNull();
        expect(nexusFlowDisconnect(tree, { target: 2, targetKey: 'nope' })).toBeNull();
    });

    test('connect/disconnect work against a raw node map as well (the type gate applies too)', () => {
        const tree = makeTree();
        const map = tree.nodes();
        // The gate refuses the string source `out` on the numeric `seed` slot
        // … and the entry stays byte-for-byte untouched by the refusal.
        expect(nexusFlowConnect(map, { source: '1', sourceKey: 'out', target: '2', targetKey: 'seed' })).toBeNull();
        expect(tree.get(2)?.values.seed).toEqual({ value: 42, link: null, type: 'number' });
        // … but accepts the same wire on the string slot `input`.
        nexusFlowConnect(map, { source: '1', sourceKey: 'out', target: '2', targetKey: 'input' });
        expect(tree.get(2)?.values.input.link).toEqual(['1', 'out']);
        nexusFlowDisconnect(map, { target: '2', targetKey: 'input' });
        expect(tree.get(2)?.values.input.link).toBeNull();
    });

    test('connect/disconnect round-trip through json save/load', () => {
        const tree = makeTree();
        nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 2, targetKey: 'input' });
        const restored = nexusTree();
        restored.json(JSON.stringify(tree.json()));
        // NOTE: numeric source ids stay numeric through JSON (link [1, 'out']).
        expect(restored.get(2)?.values.input).toEqual({ value: 'hello', link: [1, 'out'], type: 'string' });
    });

    test('a scalar unlink naming a DIFFERENT source is a no-op (stale canvas wires never clear live ones)', () => {
        const tree = makeTree();
        nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 2, targetKey: 'input' });
        // Stale edge claims to be 'alt'-sourced — the live wire is 'out'-sourced.
        nexusFlowDisconnect(tree, { target: 2, targetKey: 'input', source: 1, sourceKey: 'alt' });
        expect(tree.get(2)?.values.input.link).toEqual([1, 'out']); // untouched
        // The MATCHING source unlinks for real.
        nexusFlowDisconnect(tree, { target: 2, targetKey: 'input', source: 1, sourceKey: 'out' });
        expect(tree.get(2)?.values.input.link).toBeNull();
    });
});

// Testing the nexusFlowConnect TYPE GATE — the data-model backstop of the
// canvas's `isValidConnection` drop gate and the drag-time handle highlight
// (all three surfaces run the same `nexusFlowTypesCompatible` rule): typed↔typed
// ends must match; an undeclared type (≡ 'any'), 'any' and 'eval' are universal
// wildcards in both directions. A refused wire must leave the tree byte-for-byte
// untouched — exactly the rule: any - string (valid), string - any (valid),
// string - number (invalid).
describe('nexusFlowConnect type gate', () => {
    // Full rule matrix: node 1 holds one source value of each kind of
    // interest (incl. a link-only entry whose type is undeclared); node 2
    // holds one declared target slot per kind (plus an untyped entry, a
    // hand-typed collector and the untyped `[]` collector default); node 3
    // inherits node 2's values, so its rows exercise the gate's EFFECTIVE-type
    // lookup (inherited rows judged by the ancestor's type, like the canvas).
    const makeTypedTree = () =>
        nexusTree([
            {
                id: 1,
                name: 'Source',
                values: {
                    str: { value: 's', type: 'string' },
                    num: { value: 1, type: 'number' },
                    anything: { value: 'wild', type: 'any' },
                    script: { value: 'input / 2', type: 'eval' },
                    ghost: ['99', 'missing'], // link-only source: NO declared type (undefined ≡ 'any')
                },
            },
            {
                id: 2,
                name: 'Target',
                values: {
                    str: { value: '', type: 'string' },
                    num: { value: 0, type: 'number' },
                    anything: { value: undefined, type: 'any' },
                    script: { value: '', type: 'eval' },
                    raw: { value: undefined, link: null }, // untyped — no type key at all
                    typedPool: { value: [], type: 'string' }, // hand-typed collector ('string')
                    pool: { value: [] }, // untyped collector (the [] default — accepts anything)
                },
            },
            { id: 3, type: '2', name: 'Child' },
        ]);

    test('same declared kinds connect (string → string, number → number)', () => {
        const tree = makeTypedTree();
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'str', target: 2, targetKey: 'str' })).toEqual({
            value: '',
            link: [1, 'str'],
            type: 'string',
        });
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'num', target: 2, targetKey: 'num' })).toEqual({
            value: 0,
            link: [1, 'num'],
            type: 'number',
        });
    });

    test('mismatched declared kinds are REFUSED in both directions (typed entries left untouched)', () => {
        const tree = makeTypedTree();
        // The user's canonical invalid pair: string - number.
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'str', target: 2, targetKey: 'num' })).toBeNull();
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'num', target: 2, targetKey: 'str' })).toBeNull();
        // Both target entries byte-for-byte untouched (value, type, link).
        expect(tree.get(2)?.values.num).toEqual({ value: 0, link: null, type: 'number' });
        expect(tree.get(2)?.values.str).toEqual({ value: '', link: null, type: 'string' });
        // A MISSING target key is not refusable: the fresh entry created for it
        // is UNDECLARED (≡ 'any'), so it accepts any source kind (the canvas
        // cannot reach this case — only effective (existing) rows carry handles).
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'num', target: 2, targetKey: 'nowhere' })).toEqual({
            value: undefined,
            link: [1, 'num'],
        });
        expect(tree.get(2)?.values.nowhere).toEqual({ value: undefined, link: [1, 'num'] });
    });

    test("'any' is the universal wildcard in BOTH directions (any → number, number → any, any → any)", () => {
        const tree = makeTypedTree();
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'anything', target: 2, targetKey: 'num' })).toEqual({
            value: 0,
            link: [1, 'anything'],
            type: 'number',
        });
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'num', target: 2, targetKey: 'anything' })).toEqual({
            value: undefined,
            link: [1, 'num'],
            type: 'any',
        });
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'anything', target: 2, targetKey: 'anything' })).toEqual({
            value: undefined,
            link: [1, 'anything'],
            type: 'any',
        });
    });

    test("'eval' is the universal wildcard in BOTH directions (eval → number, number → eval, eval → eval)", () => {
        const tree = makeTypedTree();
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'script', target: 2, targetKey: 'num' })).toEqual({
            value: 0,
            link: [1, 'script'],
            type: 'number',
        });
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'num', target: 2, targetKey: 'script' })).toEqual({
            value: '',
            link: [1, 'num'],
            type: 'eval',
        });
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'script', target: 2, targetKey: 'script' })).toEqual({
            value: '',
            link: [1, 'script'],
            type: 'eval',
        });
    });

    test('an UNDECLARED type end is the wildcard: typed sources feed untyped targets (and DANGLING link-only sources feed typed ones)', () => {
        const tree = makeTypedTree();
        // The target's `raw` slot carries no `type` key — a string source is accepted.
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'str', target: 2, targetKey: 'raw' })).toEqual({
            value: undefined,
            link: [1, 'str'],
        });
        // `ghost` is a link-only entry whose wire DANGLS (node 99 unknown) —
        // unresolvable, so it keeps its undeclared (≡ 'any') wire type and
        // feeds a NUMBER target. A RESOLVABLE link-only source instead rides
        // its terminal's declared type (see the chained-source test below).
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'ghost', target: 2, targetKey: 'num' })).toEqual({
            value: 0,
            link: [1, 'ghost'],
            type: 'number',
        });
    });

    test('a DANGLING source (unknown node or key) is untyped-unknown — its wire is legal, never refused', () => {
        const tree = makeTypedTree();
        // Unknown source node: type unknowable → wildcard.
        expect(nexusFlowConnect(tree, { source: 99, sourceKey: 'whatever', target: 2, targetKey: 'num' })).toEqual({
            value: 0,
            link: [99, 'whatever'],
            type: 'number',
        });
        // Known node, unknown key: the same rule.
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'nope', target: 2, targetKey: 'str' })).toEqual({
            value: '',
            link: [1, 'nope'],
            type: 'string',
        });
    });

    test('the gate reads EFFECTIVE (inherited) types: inherited number row refuses string; inherited string row accepts it', () => {
        const tree = makeTypedTree();
        // Node 3 owns NEITHER key — both rows inherit from node 2 (num = number,
        // str = string). The gate compares against those inherited types exactly
        // like the canvas's `isValidConnection`, so tree and canvas agree.
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'str', target: 3, targetKey: 'num' })).toBeNull();
        // The compatible inherited link creates an override entry on the child…
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'str', target: 3, targetKey: 'str' })).toEqual({
            value: undefined,
            link: [1, 'str'],
        });
        // …and the ancestor (which holds the inherited entry) stays untouched.
        expect(tree.get(2)?.values.str).toEqual({ value: '', link: null, type: 'string' });
    });

    test('a hand-TYPED collector honors the rule; the UNtyped collector accepts any wire', () => {
        const tree = makeTypedTree();
        // The 'string'-typed `[]` collector accepts a STRING wire…
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'str', target: 2, targetKey: 'typedPool' })?.links).toEqual([
            [1, 'str'],
        ]);
        // …but REFUSES a number wire — the links list the refusal did not touch.
        expect(nexusFlowConnect(tree, { source: 1, sourceKey: 'num', target: 2, targetKey: 'typedPool' })).toBeNull();
        expect(tree.get(2)?.values.typedPool).toEqual({ value: [], type: 'string', link: null, links: [[1, 'str']] });
        // The untyped collector collects both kinds.
        nexusFlowConnect(tree, { source: 1, sourceKey: 'str', target: 2, targetKey: 'pool' });
        nexusFlowConnect(tree, { source: 1, sourceKey: 'num', target: 2, targetKey: 'pool' });
        expect(tree.get(2)?.values.pool.links).toEqual([
            [1, 'str'],
            [1, 'num'],
        ]);
    });

    test('a CHAINED source rides its TERMINAL type: a string terminal refuses a number slot, feeds a string one', () => {
        const tree = nexusTree([
            { id: 1, name: 'TextSource', values: { text: { value: 'hello', type: 'string' } } },
            // The relay row is a PURE link — it declares no type of its own.
            // Judged by its undeclared type it would read as the 'any'
            // wildcard and the string payload would sail onto the number slot;
            // judged by the wire's payload (the terminal's 'string' — what the
            // row's badge displays) it is refused, like the direct case.
            { id: 2, name: 'Relay', values: { chain: ['1', 'text'] } },
            { id: 3, name: 'Sink', values: { num: { value: 0, type: 'number' }, str: { value: '', type: 'string' } } },
        ]);
        // The relay's string payload is refused on the number slot…
        expect(nexusFlowConnect(tree, { source: 2, sourceKey: 'chain', target: 3, targetKey: 'num' })).toBeNull();
        expect(tree.get(3)?.values.num).toEqual({ value: 0, link: null, type: 'number' });
        // …and lands on the string slot (link written, relay entry untouched).
        expect(nexusFlowConnect(tree, { source: 2, sourceKey: 'chain', target: 3, targetKey: 'str' })).toEqual({
            value: '',
            link: [2, 'chain'],
            type: 'string',
        });
        expect(tree.get(2)?.values.chain).toEqual({ value: undefined, link: ['1', 'text'] });
    });

    test('a DEEPER chain (relay of a relay) still rides the final terminal type', () => {
        const tree = nexusTree([
            { id: 1, name: 'TextSource', values: { text: { value: 'hello', type: 'string' } } },
            { id: 2, name: 'RelayA', values: { chain: ['1', 'text'] } },
            { id: 3, name: 'RelayB', values: { chain: ['2', 'chain'] } },
            { id: 4, name: 'Sink', values: { num: { value: 0, type: 'number' }, str: { value: '', type: 'string' } } },
        ]);
        expect(nexusFlowConnect(tree, { source: 3, sourceKey: 'chain', target: 4, targetKey: 'num' })).toBeNull();
        expect(tree.get(4)?.values.num).toEqual({ value: 0, link: null, type: 'number' });
        expect(nexusFlowConnect(tree, { source: 3, sourceKey: 'chain', target: 4, targetKey: 'str' })).toEqual({
            value: '',
            link: [3, 'chain'],
            type: 'string',
        });
    });

    test('an UNDECLARED terminal behind a relay keeps the wildcard (undefined never refuses)', () => {
        const tree = nexusTree([
            // Object value → nexusValueType infers NO kind → the entry is
            // genuinely undeclared (a scalar like 'x' would be typed 'string').
            { id: 1, name: 'RawSource', values: { raw: { value: {}, link: null } } },
            { id: 2, name: 'Relay', values: { chain: ['1', 'raw'] } },
            { id: 3, name: 'Sink', values: { num: { value: 0, type: 'number' } } },
        ]);
        // Terminal declares nothing ≡ 'any' → the relay's wire feeds the number slot.
        expect(nexusFlowConnect(tree, { source: 2, sourceKey: 'chain', target: 3, targetKey: 'num' })).toEqual({
            value: 0,
            link: [2, 'chain'],
            type: 'number',
        });
    });
});

// Testing nexusFlowWireType — the SOURCE-end type of a wire: the kind the
// value CARRIES out of its row (terminal-resolved for mirror rows — what the
// row's badge displays — declared otherwise). This is the input the three
// connection gates feed `nexusFlowTypesCompatible` alongside the target's
// DECLARED type.
describe('nexusFlowWireType', () => {
    // Adapter-lookup convention (all flow nodes of one adapter run share the
    // same live-reference snapshot resolver).
    const resolverOf = (tree: ReturnType<typeof nexusTree>): NexusNodeResolver => {
        const first = nexusFlowAdapter(tree).nodes[0];
        if (!first) throw new Error('tree produced no flow nodes');
        return first.data.resolve;
    };

    test('an UNLINKED entry carries its own DECLARED type (undefined when undeclared)', () => {
        const tree = nexusTree([
            {
                id: 1,
                name: 'A',
                values: {
                    num: { value: 1, type: 'number' },
                    raw: { value: {}, link: null }, // object value → normalization infers no kind
                    anything: { value: undefined, type: 'any' },
                },
            },
        ]);
        const resolve = resolverOf(tree);
        expect(nexusFlowWireType(tree.get(1)!.values.num, resolve)).toBe('number');
        expect(nexusFlowWireType(tree.get(1)!.values.raw, resolve)).toBeUndefined();
        expect(nexusFlowWireType(tree.get(1)!.values.anything, resolve)).toBe('any');
    });

    test('a MIRROR row carries the RESOLVED terminal type — even across multiple relays (never its own undeclared link-only type)', () => {
        const tree = nexusTree([
            { id: 1, name: 'Source', values: { text: { value: 'hello', type: 'string' } } },
            { id: 2, name: 'RelayA', values: { chain: ['1', 'text'] } },
            { id: 3, name: 'RelayB', values: { pass: ['2', 'chain'] } },
        ]);
        const resolve = resolverOf(tree);
        // One relay hop: the terminal is node 1's `text` ('string')…
        expect(nexusFlowWireType(tree.get(2)!.values.chain, resolve)).toBe('string');
        // …a relay OF a relay still rides the final terminal's kind.
        expect(nexusFlowWireType(tree.get(3)!.values.pass, resolve)).toBe('string');
    });

    test('a mirror row onto an UNDECLARED terminal reads the wildcard (undefined)', () => {
        const tree = nexusTree([
            // Object value → the terminal is genuinely undeclared (a scalar
            // like 'x' would be inferred 'string').
            { id: 1, name: 'Source', values: { raw: { value: {}, link: null } } },
            { id: 2, name: 'Relay', values: { chain: ['1', 'raw'] } },
        ]);
        expect(nexusFlowWireType(tree.get(2)!.values.chain, resolverOf(tree))).toBeUndefined();
    });

    test('a DANGLING or CYCLIC chain falls back to the entry own declared type', () => {
        const tree = nexusTree([
            {
                id: 2,
                name: 'Dangler',
                values: {
                    ghost: ['99', 'nope'], // link-only, dangling → own (undeclared) kind
                    typedGhost: { value: 'x', type: 'boolean', link: ['99', 'nope'] }, // hand-typed, dangling
                },
            },
            { id: 10, name: 'LoopA', values: { x: ['11', 'y'] } },
            { id: 11, name: 'LoopB', values: { y: ['10', 'x'] } },
        ]);
        const resolve = resolverOf(tree);
        // Untyped dangling → wildcard in both spellings…
        expect(nexusFlowWireType(tree.get(2)!.values.ghost, resolve)).toBeUndefined();
        // …a hand-typed dangling keeps its declared kind…
        expect(nexusFlowWireType(tree.get(2)!.values.typedGhost, resolve)).toBe('boolean');
        // …and a cyclic chain resolves to nothing → own (undeclared) kind.
        expect(nexusFlowWireType(tree.get(10)!.values.x, resolve)).toBeUndefined();
    });

    test("an 'eval' row's wire keeps the 'eval' wildcard even when it also carries a wire", () => {
        const tree = nexusTree([
            { id: 1, name: 'Source', values: { text: { value: 'hello', type: 'string' } } },
            { id: 2, name: 'Script', values: { calc: { value: 'input + 1', type: 'eval', link: ['1', 'text'] } } },
        ]);
        // The eval payload is the script's completion value — arbitrary by
        // construction — so the row's own kind is the wire's kind (its
        // string wire is only the script's `input`, never the output type).
        expect(nexusFlowWireType(tree.get(2)!.values.calc, resolverOf(tree))).toBe('eval');
    });

    test('a missing entry (unknown source node/key) is the wildcard unknown', () => {
        const tree = nexusTree([{ id: 1, name: 'A', values: { out: 'x' } }]);
        expect(nexusFlowWireType(undefined, resolverOf(tree))).toBeUndefined();
    });
});

// Testing nexusFlowResolveLink — the link → ORIGINAL terminal-value resolver
// backing the node card's linked-row display/edit (@loadscript/workspace).
describe('Nexus Flow Resolve Link', () => {
    // The resolver the adapter hands every node card — grabbed from any flow
    // node's data (all nodes of one adapter run share the same lookup).
    const resolverOf = (tree: ReturnType<typeof nexusTree>): NexusNodeResolver => {
        const first = nexusFlowAdapter(tree).nodes[0];
        if (!first) throw new Error('tree produced no flow nodes');
        return first.data.resolve;
    };

    test('the adapter resolve lookup returns the LIVE tree nodes (same references)', () => {
        const tree = nexusTree([{ id: 1, name: 'A', values: { out: 'x' } }]);
        const resolve = resolverOf(tree);
        expect(resolve(1)).toBe(tree.get(1)); // live reference — edits through it hit the tree
        expect(resolve('1')).toBe(tree.get(1)); // string/numeric id forms both address it
        expect(resolve(99)).toBeNull(); // unknown id
    });

    test('a direct link resolves to the source node key and its LIVE entry', () => {
        const tree = nexusTree([
            { id: 1, name: 'Loader', values: { image: 'photo.png' } },
            { id: 2, name: 'Scale', values: { input: ['1', 'image'] } },
        ]);
        const resolve = resolverOf(tree);
        const linkEntry = tree.get(2)!.values.input;
        const resolved = nexusFlowResolveLink(linkEntry, resolve);
        expect(resolved).not.toBeNull();
        expect(resolved!.node).toBe(tree.get(1));
        expect(resolved!.key).toBe('image');
        // The terminal entry IS the object node 1 holds — NOT a copy (the
        // card's inline edits write through it).
        expect(resolved!.entry).toBe(tree.get(1)!.values.image);
        expect(resolved!.entry.value).toBe('photo.png');
    });

    test('a CHAINED link resolves through intermediate links to the final terminal value', () => {
        const tree = nexusTree([
            { id: 1, name: 'Base', values: { seed: 42 } },
            { id: 2, name: 'Mid', values: { samples: ['1', 'seed'] } },
            { id: 3, name: 'Leaf', values: { images: ['2', 'samples'] } },
        ]);
        const resolve = resolverOf(tree);
        const resolved = nexusFlowResolveLink(tree.get(3)!.values.images, resolve);
        // 3.images → 2.samples (itself linked) → 1.seed (the terminal).
        expect(resolved!.node).toBe(tree.get(1));
        expect(resolved!.key).toBe('seed');
        expect(resolved!.entry).toBe(tree.get(1)!.values.seed);
        expect(resolved!.entry.value).toBe(42);
    });

    test('an unlinked entry resolves to null (it IS a local value)', () => {
        const tree = nexusTree([{ id: 1, name: 'A', values: { out: 'x' } }]);
        expect(nexusFlowResolveLink(tree.get(1)!.values.out, resolverOf(tree))).toBeNull();
    });

    test('dangling links (unknown source id or key) resolve to null', () => {
        const tree = nexusTree([
            { id: 1, name: 'A', values: { ghost: ['99', 'nope'], missing_key: ['1', 'nope'] } },
        ]);
        const resolve = resolverOf(tree);
        expect(nexusFlowResolveLink(tree.get(1)!.values.ghost, resolve)).toBeNull(); // no node 99
        expect(nexusFlowResolveLink(tree.get(1)!.values.missing_key, resolve)).toBeNull(); // no key 'nope' on node 1
    });

    test('a link CYCLE resolves to null (the chain loops forever without a value)', () => {
        const tree = nexusTree([
            { id: 10, name: 'LoopA', values: { x: ['11', 'y'] } },
            { id: 11, name: 'LoopB', values: { y: ['10', 'x'] } },
        ]);
        const resolve = resolverOf(tree);
        expect(nexusFlowResolveLink(tree.get(10)!.values.x, resolve)).toBeNull();
        expect(nexusFlowResolveLink(tree.get(11)!.values.y, resolve)).toBeNull();
    });
});

// Testing the BYPASS extension of nexusFlowResolveLink: a terminal reached
// on a BYPASSED node (meta.bypassed === true) is skipped — the walk
// continues through the node's own input link (`nexusNodeBypassInput`),
// passing the input value straight through to every reader of its outputs.
describe('Nexus Flow Resolve Link — node bypass', () => {
    // Same adapter-lookup convention as the base resolver describe above.
    const resolverOf = (tree: ReturnType<typeof nexusTree>): NexusNodeResolver => {
        const first = nexusFlowAdapter(tree).nodes[0];
        if (!first) throw new Error('tree produced no flow nodes');
        return first.data.resolve;
    };

    // Shared shape: A.out → B(bypassed, in).result(local) ; C links [B, result].
    // Flipping the flag must flip the resolution target END TO END.
    const bypassedTree = (bypassed: boolean) =>
        nexusTree([
            { id: 1, name: 'Loader', values: { image: { value: 'photo.png', type: 'string' } } },
            {
                id: 2,
                name: 'Scale',
                values: { in: ['1', 'image'], result: { value: 42, type: 'number' } },
                meta: { bypassed },
            },
            { id: 3, name: 'Consumer', values: { seed: ['2', 'result'] } },
        ]);

    test('a BYPASSED terminal is skipped — the consumer resolves the node\'s INPUT value', () => {
        const tree = bypassedTree(true);
        const resolved = nexusFlowResolveLink(tree.get(3)!.values.seed, resolverOf(tree));
        // C.seed → 2.result — but 2 is bypassed, so the walk continues
        // through 2's input link (in → 1.image) and ends at the ORIGINAL.
        expect(resolved!.node).toBe(tree.get(1));
        expect(resolved!.key).toBe('image');
        // The terminal entry IS node 1's live object (edits write through).
        expect(resolved!.entry).toBe(tree.get(1)!.values.image);
        expect(resolved!.entry.value).toBe('photo.png');
    });

    test('with the flag OFF the SAME graph resolves to the bypassed node\'s own terminal (control case)', () => {
        const tree = bypassedTree(false);
        const resolved = nexusFlowResolveLink(tree.get(3)!.values.seed, resolverOf(tree));
        expect(resolved!.node).toBe(tree.get(2));
        expect(resolved!.key).toBe('result');
        expect(resolved!.entry).toBe(tree.get(2)!.values.result);
        expect(resolved!.entry.value).toBe(42);
    });

    test('a bypassed node with NO linked input leaves its local terminal value standing', () => {
        const tree = nexusTree([
            { id: 2, name: 'Isolated', values: { result: { value: 42, type: 'number' } }, meta: { bypassed: true } },
            { id: 3, name: 'Consumer', values: { seed: ['2', 'result'] } },
        ]);
        const resolved = nexusFlowResolveLink(tree.get(3)!.values.seed, resolverOf(tree));
        // Nothing to pass along — bypass is a passthrough, not an eraser.
        expect(resolved!.node).toBe(tree.get(2));
        expect(resolved!.entry).toBe(tree.get(2)!.values.result);
        expect(resolved!.entry.value).toBe(42);
    });

    test('the FIRST insertion-order wired input is the passthrough source', () => {
        const tree = nexusTree([
            { id: 1, name: 'A', values: { a: 'va' } },
            { id: 9, name: 'B', values: { z: 'vz' } },
            {
                id: 2,
                name: 'Multi',
                values: { first: ['1', 'a'], second: ['9', 'z'], result: 'local' },
                meta: { bypassed: true },
            },
            { id: 3, name: 'Consumer', values: { k: ['2', 'result'] } },
        ]);
        const resolved = nexusFlowResolveLink(tree.get(3)!.values.k, resolverOf(tree));
        expect(resolved!.node).toBe(tree.get(1)); // 'first' wins, never 'second'
        expect(resolved!.entry.value).toBe('va');
    });

    test('nested bypass: two bypassed nodes in a row forward through BOTH', () => {
        const tree = nexusTree([
            { id: 1, name: 'Base', values: { out: 'v' } },
            { id: 2, name: 'Mid', values: { in: ['1', 'out'], result: 'm' }, meta: { bypassed: true } },
            { id: 3, name: 'Leaf', values: { in: ['2', 'result'], result: 'l' }, meta: { bypassed: true } },
            { id: 4, name: 'Consumer', values: { k: ['3', 'result'] } },
        ]);
        const resolved = nexusFlowResolveLink(tree.get(4)!.values.k, resolverOf(tree));
        // 4.k → 3.result (bypassed → 3.in → 2.result) → 2.result (bypassed → 2.in → 1.out).
        expect(resolved!.node).toBe(tree.get(1));
        expect(resolved!.key).toBe('out');
        expect(resolved!.entry).toBe(tree.get(1)!.values.out);
    });

    test('a bypass passthrough CYCLE resolves to null (self-feeding passthrough loops forever)', () => {
        // B bypassed with input wiring back INTO the very output being read:
        // 4.k → 2.result → bypass → [2, in] → 2.in.link = [2, result] → seen.
        const tree = nexusTree([
            { id: 2, name: 'Loop', values: { in: ['2', 'result'], result: 'x' }, meta: { bypassed: true } },
            { id: 4, name: 'Consumer', values: { k: ['2', 'result'] } },
        ]);
        expect(nexusFlowResolveLink(tree.get(4)!.values.k, resolverOf(tree))).toBeNull();
    });

    test('a bypassed node\'s PASSTHROUGH still dangles when its input link dangles', () => {
        const tree = nexusTree([
            { id: 2, name: 'Half', values: { in: ['99', 'ghost'], result: 'x' }, meta: { bypassed: true } },
            { id: 4, name: 'Consumer', values: { k: ['2', 'result'] } },
        ]);
        // The walk continues through [2, in] → [99, ghost] — unknown node.
        expect(nexusFlowResolveLink(tree.get(4)!.values.k, resolverOf(tree))).toBeNull();
    });

    test('the bypass flag survives the clipboard/JSON channels (first-class meta data)', () => {
        const tree = bypassedTree(true);
        const restored = nexusTree();
        restored.json(JSON.stringify(tree.json()));
        expect(restored.get(2)?.meta.bypassed).toBe(true);
        // …and the restored tree resolves identically through the adapter.
        const resolved = nexusFlowResolveLink(restored.get(3)!.values.seed, resolverOf(restored));
        expect(resolved!.node).toBe(restored.get(1));
        expect(resolved!.entry.value).toBe('photo.png');
    });
});

// Testing the MULTI-INPUT relaxation of the single-link rule: entries whose
// `value` is an ARRAY (`[]` array type) collect wires in `links`.
describe('Nexus Flow multi-input ([] array) entries', () => {
    const makeCollectorTree = () =>
        nexusTree([
            { id: 1, name: 'A', values: { out: 'x' } },
            { id: 2, name: 'B', values: { out: 'y' } },
            { id: 3, name: 'Collector', values: { imgs: [] } },
        ]);

    test('connecting to an array-valued entry APPENDS to links — the scalar link and the array stay untouched', () => {
        const tree = makeCollectorTree();
        const entry = nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 3, targetKey: 'imgs' });
        expect(entry?.links).toEqual([[1, 'out']]);
        expect(entry?.link).toBeNull(); // scalar link not used — wires live in `links`
        nexusFlowConnect(tree, { source: 2, sourceKey: 'out', target: 3, targetKey: 'imgs' });
        expect(tree.get(3)?.values.imgs.links).toEqual([
            [1, 'out'],
            [2, 'out'],
        ]);
        expect(tree.get(3)?.values.imgs.value).toEqual([]); // the array literal is the widget state
    });

    test('re-drawing the SAME source wire is a no-op (deduped by string-coerced (source, key))', () => {
        const tree = makeCollectorTree();
        nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 3, targetKey: 'imgs' });
        // String-id twin of the same wire — 1 and '1' address one source node.
        nexusFlowConnect(tree, { source: '1', sourceKey: 'out', target: '3', targetKey: 'imgs' });
        expect(tree.get(3)?.values.imgs.links).toEqual([[1, 'out']]);
    });

    test('every collected wire becomes its OWN edge — same target handle, unique ids', () => {
        const tree = makeCollectorTree();
        nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 3, targetKey: 'imgs' });
        nexusFlowConnect(tree, { source: 2, sourceKey: 'out', target: 3, targetKey: 'imgs' });
        expect(nexusFlowAdapter(tree).edges).toEqual([
            { id: 'e:1:out->3:imgs', source: '1', sourceHandle: 'out-out', target: '3', targetHandle: 'imgs' },
            { id: 'e:2:out->3:imgs', source: '2', sourceHandle: 'out-out', target: '3', targetHandle: 'imgs' },
        ]);
    });

    test('disconnect with a source removes ONLY the matching wire — the others keep flowing', () => {
        const tree = makeCollectorTree();
        nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 3, targetKey: 'imgs' });
        nexusFlowConnect(tree, { source: 2, sourceKey: 'out', target: 3, targetKey: 'imgs' });
        const entry = nexusFlowDisconnect(tree, { target: 3, targetKey: 'imgs', source: 1, sourceKey: 'out' });
        expect(entry?.links).toEqual([[2, 'out']]);
        expect(nexusFlowAdapter(tree).edges).toEqual([
            { id: 'e:2:out->3:imgs', source: '2', sourceHandle: 'out-out', target: '3', targetHandle: 'imgs' },
        ]);
    });

    test('collected wires survive a json save/load round trip', () => {
        const tree = makeCollectorTree();
        nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 3, targetKey: 'imgs' });
        nexusFlowConnect(tree, { source: 2, sourceKey: 'out', target: 3, targetKey: 'imgs' });
        const restored = nexusTree();
        restored.json(JSON.stringify(tree.json()));
        expect(restored.get(3)?.values.imgs.links).toEqual([
            [1, 'out'],
            [2, 'out'],
        ]);
    });
});

// Testing nexusFlowBreakIncompatibleLinks — the tree-wide half of a value
// type change: wires wired FROM the retargeted value whose consumer entries
// declare a now-incompatible type break; consumers themselves are never
// otherwise touched (no value/type propagation).
describe('nexusFlowBreakIncompatibleLinks', () => {
    test('a typed consumer with a mismatched declared type loses its wire; untyped and eval consumers keep theirs', () => {
        const tree = nexusTree([
            { id: 1, name: 'Source', values: { out: { value: 'x', type: 'string' } } },
            { id: 2, name: 'TypedConsumer', values: { input: { value: 'y', type: 'string', link: ['1', 'out'] } } },
            { id: 3, name: 'UntypedConsumer', values: { ghost: ['1', 'out'] } },
            { id: 4, name: 'EvalConsumer', values: { script: { value: '1 + 1', type: 'eval', link: ['1', 'out'] } } },
        ]);
        // string → number: the string-typed consumer breaks; the untyped
        // consumer (accepts anything) and the eval consumer (wildcard) stay.
        expect(nexusFlowBreakIncompatibleLinks(tree, 1, 'out', 'number')).toEqual([{ target: 2, targetKey: 'input' }]);
        // The broken entry is unplugged ONLY — value and type stand (no propagation).
        expect(tree.get(2)?.values.input).toEqual({ value: 'y', type: 'string', link: null });
        expect(tree.get(3)?.values.ghost).toEqual({ value: undefined, link: ['1', 'out'] });
        expect(tree.get(4)?.values.script).toEqual({ value: '1 + 1', type: 'eval', link: ['1', 'out'] });
        // The adapter derives no edge for the broken wire anymore.
        expect(nexusFlowAdapter(tree).edges).toEqual([
            { id: 'e:1:out->3:ghost', source: '1', sourceHandle: 'out-out', target: '3', targetHandle: 'ghost' },
            { id: 'e:1:out->4:script', source: '1', sourceHandle: 'out-out', target: '4', targetHandle: 'script' },
        ]);
    });

    test('a compatible retype (string → string) breaks nothing — returns empty and unwires nothing', () => {
        const tree = nexusTree([
            { id: 1, name: 'Source', values: { out: { value: 'x', type: 'string' } } },
            { id: 2, name: 'Consumer', values: { input: { value: 'y', type: 'string', link: ['1', 'out'] } } },
        ]);
        expect(nexusFlowBreakIncompatibleLinks(tree, 1, 'out', 'string')).toEqual([]);
        expect(tree.get(2)?.values.input.link).toEqual(['1', 'out']);
    });

    test('an eval-sourced retype keeps EVERY wire (eval feeds any consumer type)', () => {
        const tree = nexusTree([
            { id: 1, name: 'Script', values: { out: { value: '42', type: 'eval' } } },
            { id: 2, name: 'NumberConsumer', values: { input: { value: 0, type: 'number', link: ['1', 'out'] } } },
            { id: 3, name: 'StringConsumer', values: { input: { value: '', type: 'string', link: ['1', 'out'] } } },
        ]);
        expect(nexusFlowBreakIncompatibleLinks(tree, 1, 'out', 'eval')).toEqual([]);
        expect(tree.get(2)?.values.input.link).toEqual(['1', 'out']);
        expect(tree.get(3)?.values.input.link).toEqual(['1', 'out']);
    });

    test('string-coerced id compare: 1 and \'1\' address the same source node', () => {
        const tree = nexusTree([
            { id: 1, name: 'Source', values: { out: { value: 'x', type: 'string' } } },
            { id: 2, name: 'Consumer', values: { input: { value: 'y', type: 'string', link: [1, 'out'] } } },
        ]);
        expect(nexusFlowBreakIncompatibleLinks(tree, '1', 'out', 'number')).toEqual([{ target: 2, targetKey: 'input' }]);
        expect(tree.get(2)?.values.input.link).toBeNull();
    });

    test('SELF-wires (the consumer entry sits on the SAME node) break like any other', () => {
        const tree = nexusTree([
            { id: 1, name: 'Self', values: { out: { value: 'x', type: 'string' }, sink: { value: '', type: 'string', link: [1, 'out'] } } },
        ]);
        expect(nexusFlowBreakIncompatibleLinks(tree, 1, 'out', 'number')).toEqual([{ target: 1, targetKey: 'sink' }]);
        expect(tree.get(1)?.values.sink).toEqual({ value: '', type: 'string', link: null });
    });

    test('untyped MULTI-INPUT collectors keep every wire; a hand-TYPED collector drops only the incompatible tuples', () => {
        const tree = nexusTree([
            { id: 1, name: 'A', values: { out: { value: 'x', type: 'string' } } },
            { id: 2, name: 'B', values: { out: { value: 'y', type: 'string' } } },
            { id: 3, name: 'Collector', values: { imgs: { value: [], links: [['1', 'out'], ['2', 'out']] } } },
            { id: 4, name: 'TypedCollector', values: { texts: { value: [], type: 'string', links: [['1', 'out'], ['2', 'out']] } } },
        ]);
        // Retyping A string→number: the untyped collector keeps both wires
        // (accepts anything); the string-typed collector drops ONLY A's tuple
        // (number↛string) and keeps B's (B is still a string source).
        expect(nexusFlowBreakIncompatibleLinks(tree, 1, 'out', 'number')).toEqual([{ target: 4, targetKey: 'texts' }]);
        expect(tree.get(3)?.values.imgs.links).toEqual([
            ['1', 'out'],
            ['2', 'out'],
        ]);
        expect(tree.get(4)?.values.texts.links).toEqual([['2', 'out']]);
        expect(nexusFlowAdapter(tree).edges).toEqual([
            { id: 'e:1:out->3:imgs', source: '1', sourceHandle: 'out-out', target: '3', targetHandle: 'imgs' },
            { id: 'e:2:out->3:imgs', source: '2', sourceHandle: 'out-out', target: '3', targetHandle: 'imgs' },
            { id: 'e:2:out->4:texts', source: '2', sourceHandle: 'out-out', target: '4', targetHandle: 'texts' },
        ]);
    });

    test('works against a raw node map as well', () => {
        const tree = nexusTree([
            { id: 1, name: 'Source', values: { out: { value: 'x', type: 'string' } } },
            { id: 2, name: 'Consumer', values: { input: { value: 'y', type: 'string', link: ['1', 'out'] } } },
        ]);
        expect(nexusFlowBreakIncompatibleLinks(tree.nodes(), 1, 'out', 'number')).toEqual([{ target: 2, targetKey: 'input' }]);
        expect(tree.get(2)?.values.input.link).toBeNull();
    });
});

// Testing nexusFlowRemoveValue — the drag-out-of-card tree surgery.
describe('nexusFlowRemoveValue', () => {
    test('deletes the own entry and unplugs every wire pointing at it (scalar AND collector)', () => {
        const tree = nexusTree([
            { id: 1, name: 'Source', values: { out: 'x', keep: 'k' } },
            { id: 2, name: 'Scalar', values: { input: ['1', 'out'] } },
            { id: 3, name: 'Collector', values: { imgs: [] } },
        ]);
        nexusFlowConnect(tree, { source: 1, sourceKey: 'out', target: 3, targetKey: 'imgs' });
        nexusFlowConnect(tree, { source: 1, sourceKey: 'keep', target: 3, targetKey: 'imgs' });

        expect(nexusFlowRemoveValue(tree, 1, 'out')).toBe(true);
        expect(tree.get(1)?.values.out).toBeUndefined(); // entry gone
        expect(tree.get(1)?.values.keep).toBeDefined(); // siblings untouched
        // Inbound consumers unplug — entries themselves persist (fallback values).
        expect(tree.get(2)?.values.input.link).toBeNull();
        expect(tree.get(3)?.values.imgs.links).toEqual([[1, 'keep']]); // only the dead wire dropped
        // The adapter now derives no edge for the removed value.
        expect(nexusFlowAdapter(tree).edges).toEqual([
            { id: 'e:1:keep->3:imgs', source: '1', sourceHandle: 'out-keep', target: '3', targetHandle: 'imgs' },
        ]);
    });

    test('the unplug sweep runs even when the key is ALREADY gone (the card deletes first)', () => {
        const tree = nexusTree([
            { id: 1, name: 'Source', values: { out: 'x' } },
            { id: 2, name: 'Scalar', values: { input: ['1', 'out'] } },
        ]);
        // The card deleted its own key BEFORE the dashboard ran the sweep.
        delete tree.get(1)!.values.out;
        expect(nexusFlowRemoveValue(tree, 1, 'out')).toBe(false); // nothing owned to delete…
        expect(tree.get(2)?.values.input.link).toBeNull(); // …but the wire still got unplugged
    });

    test('returns false for unknown nodes/keys and touches nothing', () => {
        const tree = nexusTree([{ id: 1, name: 'A', values: { out: 'x' } }]);
        expect(nexusFlowRemoveValue(tree, 99, 'out')).toBe(false);
        expect(nexusFlowRemoveValue(tree, 1, 'nope')).toBe(false);
        expect(tree.get(1)?.values.out.value).toBe('x');
    });
});

// Testing nexusFlowEffectiveValues — the exported layering the card reuses
// after live structural surgery (drag-out removal).
describe('nexusFlowEffectiveValues', () => {
    test('re-derives the layered view after an own-entry deletion (a shadowed ancestor key re-surfaces)', () => {
        const tree = nexusTree([
            { id: 1, name: 'Base', values: { seed: 1, steps: 10 } },
            { id: 2, type: '1', name: 'Child', values: { steps: 50 } }, // shadows Base.steps
        ]);
        const child = tree.get(2);
        if (!child) throw new Error('child missing');
        const resolve: NexusNodeResolver = (id) => tree.get(id);

        // The override shadows the ancestor BEFORE the deletion…
        expect(nexusFlowEffectiveValues(child, resolve).effective.steps).toBe(child.values.steps);

        // …deleting the OWN entry re-surfaces the ancestor's — cardinality AND
        // order follow the lineage layering (Base first).
        delete child.values.steps;
        const rebuilt = nexusFlowEffectiveValues(child, resolve);
        expect(Object.keys(rebuilt.effective)).toEqual(['seed', 'steps']);
        expect(rebuilt.effective.steps).toBe(tree.get(1)?.values.steps);
        expect(rebuilt.valueSources).toEqual({ seed: 1, steps: 1 });
        expect(rebuilt.cycleError).toBeUndefined();
    });

    test('inheritance cycles degrade to own values + cycleError (never throws)', () => {
        const tree = nexusTree([
            { id: 5, type: '6', name: 'X', values: { a: 1 } },
            { id: 6, type: '5', name: 'Y', values: { b: 2 } },
        ]);
        const nodeX = tree.get(5);
        if (!nodeX) throw new Error('node missing');
        const rebuilt = nexusFlowEffectiveValues(nodeX, (id) => tree.get(id));
        expect(rebuilt.cycleError).toBe(true);
        expect(rebuilt.effective).toEqual({ a: { value: 1, link: null, type: 'number' } });
        expect(rebuilt.valueSources).toEqual({ a: 5 });
    });
});
