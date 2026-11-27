import { isNexusNode, nexusNode, nexusTree } from '@presource/workspace';

// Testing nexusTree — a node collection keyed by unique node id,
// mirroring ComfyUI's ApiPrompt dict (node-structure.ts:529).
describe('Nexus Tree', () => {
    test('creates an empty tree by default', () => {
        expect(nexusTree().nodes()).toEqual({});
    });

    test('seeds from an array of nodes, keyed by each node id', () => {
        const tree = nexusTree([
            nexusNode({ id: 1, name: 'Load Image', values: { image: 'photo.png' } }),
            nexusNode({ id: 2, name: 'Image Scale', values: { image: ['1', 'image'] } }),
        ]);
        expect(tree.nodes()).toEqual({
            '1': {
                id: 1,
                type: 'custom',
                name: 'Load Image',
                values: { image: { value: 'photo.png', link: null, type: 'string' } },
                meta: {},
            },
            '2': {
                id: 2,
                type: 'custom',
                name: 'Image Scale',
                values: { image: { value: undefined, link: ['1', 'image'] } },
                meta: {},
            },
        });
    });

    test('seeds from a map, re-indexed by each node own id (map key ignored)', () => {
        // The incoming key 'stale' is discarded — id 5 is the source of truth.
        const tree = nexusTree({ stale: nexusNode({ id: 5, name: 'VAEDecode' }) });
        expect(Object.keys(tree.nodes())).toEqual(['5']);
        expect(tree.get('stale')).toBeNull();
        expect(tree.get(5)?.name).toBe('VAEDecode');
    });

    test('add normalizes raw specs into nodes', () => {
        const tree = nexusTree();
        const stored = tree.add({ id: 1, name: 'KSampler', values: { steps: 20 } });
        expect(stored).toEqual({
            id: 1,
            type: 'custom',
            name: 'KSampler',
            values: { steps: { value: 20, link: null, type: 'number' } },
            meta: {},
        });
        expect(tree.get(1)).toEqual(stored);
    });

    test('add accepts fully-created nodes (idempotent pass-through)', () => {
        const node = nexusNode({ id: 7, name: 'SaveImage', values: { prefix: 'out' } });
        const tree = nexusTree();
        const stored = tree.add(node);
        expect(stored).toEqual({
            id: 7,
            type: 'custom',
            name: 'SaveImage',
            values: { prefix: { value: 'out', link: null, type: 'string' } },
            meta: {},
        });
        expect(tree.nodes()).toEqual({ '7': stored });
    });

    test('add auto-generates a uuid id for specs without id', () => {
        // Stubbed for determinism — the tree must key the node by that uuid.
        const spy = vi.spyOn(crypto, 'randomUUID').mockReturnValue('auto-uuid-0002');
        try {
            const tree = nexusTree();
            const stored = tree.add({ name: 'PreviewImage' });
            expect(stored.id).toBe('auto-uuid-0002');
            expect(tree.nodes()).toEqual({
                'auto-uuid-0002': { id: 'auto-uuid-0002', type: 'custom', name: 'PreviewImage', values: {}, meta: {} },
            });
        } finally {
            spy.mockRestore();
        }
    });

    test('duplicate ids are replaced — one id maps to exactly one node', () => {
        const tree = nexusTree();
        tree.add({ id: 1, name: 'First' });
        tree.add({ id: 1, name: 'Second' });
        expect(tree.get(1)?.name).toBe('Second');
        expect(Object.keys(tree.nodes())).toEqual(['1']);
    });

    test('get coerces between numeric and string id forms', () => {
        // Object keys are strings: id 1 and id '1' address the same node.
        const tree = nexusTree([nexusNode({ id: 1, name: 'A' })]);
        expect(tree.get(1)?.name).toBe('A');
        expect(tree.get('1')?.name).toBe('A');
        expect(tree.get(2)).toBeNull();
    });

    test('non-integer ids iterate in insertion order', () => {
        // Integer-like keys reorder numerically (ECMA spec) — use string ids
        // where insertion order must be observable.
        const tree = nexusTree([
            nexusNode({ id: 'node-c', name: 'C' }),
            nexusNode({ id: 'node-a', name: 'A' }),
            nexusNode({ id: 'node-b', name: 'B' }),
        ]);
        expect(Object.keys(tree.nodes())).toEqual(['node-c', 'node-a', 'node-b']);
    });

    test('remove deletes an existing node and reports existence', () => {
        const tree = nexusTree([nexusNode({ id: 1, name: 'A' }), nexusNode({ id: 'b', name: 'B' })]);
        expect(tree.remove(1)).toBe(true);
        expect(tree.remove('b')).toBe(true);
        expect(tree.nodes()).toEqual({});
        expect(tree.remove(1)).toBe(false);
        expect(tree.remove('missing')).toBe(false);
    });

    test('each iterates nodes with { id, node, index, nodes }', () => {
        const tree = nexusTree([
            nexusNode({ id: 'a', name: 'A' }),
            nexusNode({ id: 'b', name: 'B', values: { x: 1 } }),
        ]);
        const seen: Array<{ id: string; name: string; index: number }> = [];
        let sameMap: unknown;
        tree.each(({ id, node, index, nodes }) => {
            seen.push({ id, name: node.name, index });
            sameMap = nodes;
        });
        expect(seen).toEqual([
            { id: 'a', name: 'A', index: 0 },
            { id: 'b', name: 'B', index: 1 },
        ]);
        // The `nodes` argument is the live tree map.
        expect(sameMap).toBe(tree.nodes());
    });

    test('add throws a TypeError on invalid input', () => {
        const tree = nexusTree();
        expect(() => tree.add({} as never)).toThrow(TypeError);
        expect(() => tree.add({ id: 1 } as never)).toThrow(TypeError);
        expect(() => tree.add('node' as never)).toThrow(TypeError);
        expect(tree.nodes()).toEqual({});
    });
});

// Testing the tree's save/load accessor — json() returns the ApiPrompt-shaped
// structure for saving; json(input) restores it for loading.
describe('Nexus Tree JSON (save/load)', () => {
    // Shared fixture: a two-node graph with meta and a linked value.
    const seedTree = () =>
        nexusTree([
            nexusNode({ id: 1, name: 'Load Image', values: { image: 'photo.png' }, meta: { x: 0, y: 0 } }),
            nexusNode({ id: 2, name: 'Image Scale', values: { image: ['1', 'image'], upscale_method: 'lanczos' } }),
        ]);

    test('json() returns the full node map as a detached deep clone', () => {
        const tree = seedTree();
        const saved = tree.json();
        // Content identical to the live map...
        expect(saved).toEqual(tree.nodes());
        expect(saved).toEqual({
            '1': {
                id: 1,
                type: 'custom',
                name: 'Load Image',
                values: { image: { value: 'photo.png', link: null, type: 'string' } },
                meta: { x: 0, y: 0 },
            },
            '2': {
                id: 2,
                type: 'custom',
                name: 'Image Scale',
                values: {
                    image: { value: undefined, link: ['1', 'image'] },
                    upscale_method: { value: 'lanczos', link: null, type: 'string' },
                },
                meta: {},
            },
        });
        // ...but shares no references: mutating the payload leaves the tree intact.
        expect(saved).not.toBe(tree.nodes());
        expect(saved['1']).not.toBe(tree.get(1));
        (saved['1'].meta as Record<string, unknown>).x = 99;
        saved['1'].values.image.value = 'changed.png';
        expect(tree.get(1)?.meta).toEqual({ x: 0, y: 0 });
        expect(tree.get(1)?.values.image.value).toBe('photo.png');
    });

    test('json(map) loads, replacing ALL existing nodes', () => {
        const tree = seedTree();
        // Load returns the live map (post-load state).
        const loaded = tree.json({ '7': { id: 7, name: 'SaveImage' } });
        expect(loaded).toBe(tree.nodes());
        // Replace semantics: nodes 1 and 2 are gone.
        expect(Object.keys(tree.nodes())).toEqual(['7']);
        expect(tree.get(1)).toBeNull();
        expect(tree.get(2)).toBeNull();
    });

    test('load normalizes raw specs inside the payload', () => {
        const tree = nexusTree();
        // Entries in a payload may be raw specs — they are upgraded via add().
        tree.json({ '3': { id: 3, name: 'KSampler', values: { steps: 20 } } });
        expect(tree.get(3)).toEqual({
            id: 3,
            type: 'custom',
            name: 'KSampler',
            values: { steps: { value: 20, link: null, type: 'number' } },
            meta: {},
        });
    });

    test('json(string) parses and loads a serialized payload', () => {
        const blob = JSON.stringify(seedTree().json());
        const tree = nexusTree();
        tree.json(blob);
        expect(tree.get(1)?.name).toBe('Load Image');
        // Numeric node ids survive the string round-trip (key "1" → id 1).
        expect(tree.get(1)?.id).toBe(1);
        expect(tree.get(2)?.values.image.link).toEqual(['1', 'image']);
    });

    test('round trip: save → stringify → parse → load preserves everything', () => {
        const saved = seedTree().json();
        // Start from a dirty tree to prove replacement, then restore.
        const tree = nexusTree([nexusNode({ id: 99, name: 'Stale' })]);
        tree.json(JSON.parse(JSON.stringify(saved)));
        expect(tree.json()).toEqual(saved);
    });

    test('json(invalid) throws a TypeError and leaves the tree untouched', () => {
        const tree = seedTree();
        expect(() => tree.json(42 as never)).toThrow(TypeError);
        expect(() => tree.json(true as never)).toThrow(TypeError);
        expect(() => tree.json([] as never)).toThrow(TypeError);
        expect(Object.keys(tree.nodes())).toEqual(['1', '2']);
    });
});

// Testing the tree-level inheritance query: direct children by parent id.
describe('Nexus Tree subnodes', () => {
    test('returns the direct children of a node (type = parent id)', () => {
        const tree = nexusTree([
            { id: 1, name: 'Base' },
            { id: 2, type: '1', name: 'ChildA' },
            { id: 3, type: '1', name: 'ChildB' },
            { id: 4, type: '2', name: 'GrandChild' }, // NOT a direct child of 1
            { id: 5, name: 'Unrelated' },
        ]);
        // Integer keys: numeric-ascending iteration regardless of insertion.
        expect(tree.subnodes(1).map((n) => n.id)).toEqual([2, 3]);
        expect(tree.subnodes(2).map((n) => n.id)).toEqual([4]);
        expect(tree.subnodes(3)).toEqual([]);
        expect(tree.subnodes(5)).toEqual([]);
        expect(tree.subnodes('missing')).toEqual([]);
    });

    test('string and numeric parent id forms match identically', () => {
        const tree = nexusTree([{ id: 1, name: 'Base' }, { id: 2, type: '1', name: 'Child' }]);
        expect(tree.subnodes('1').map((n) => n.id)).toEqual([2]);
    });

    test('children of custom-typed nodes: a node id of "custom" is degenerate (never a parent)', () => {
        // Documented sentinel caveat: 'custom' is the root marker, so even a
        // node literally carrying id 'custom' is not treated as a parent.
        const tree = nexusTree([{ id: 'custom', name: 'Weird' }, { id: 2, type: 'custom', name: 'Root' }]);
        expect(tree.subnodes('custom')).toEqual([]);
    });
});

// Testing the nexus node shape guard.
describe('isNexusNode', () => {
    test('accepts fully-formed nodes', () => {
        expect(isNexusNode(nexusNode({ id: 1, name: 'A' }))).toBe(true);
        expect(isNexusNode({ id: 'a', type: 'custom', name: 'A', values: {}, meta: {} })).toBe(true);
    });

    test('rejects specs and malformed shapes', () => {
        // A spec without id is not a node yet.
        expect(isNexusNode({ name: 'A', values: {} })).toBe(false);
        expect(isNexusNode({ id: 1, values: {} })).toBe(false);
        expect(isNexusNode({ id: 1, name: 'A', values: 'oops' })).toBe(false);
        expect(isNexusNode({ id: 1, name: 'A' })).toBe(false);
        // Missing type or meta record.
        expect(isNexusNode({ id: 'a', name: 'A', values: {}, meta: {} })).toBe(false);
        expect(isNexusNode({ id: 'a', type: 'custom', name: 'A', values: {} })).toBe(false);
        expect(isNexusNode([1, 'A', {}])).toBe(false);
        expect(isNexusNode(null)).toBe(false);
        expect(isNexusNode('node')).toBe(false);
    });
});
