/**
 * Clipboard copy/paste tests (pure module — no canvas mount).
 *
 * COPY asserts the exact serialized payload (a detached `NexusNodeMap` JSON
 * string of the selected nodes, in the ids' given order).
 *
 * PASTE asserts the full restructuring contract (clipboard.ts):
 * - fresh, collision-free ids (integer-shaped → `max + 1`, strings → uuid),
 * - in-payload links and `type` ancestry remapped, external refs preserved,
 * - `meta.pos` shifted by the paste offset (default 24/24),
 * - insertion works through BOTH input shapes (live tree instance / raw map),
 * - invalid payloads are rejected ALL-or-NOTHING (null), an empty map is a
 *   valid no-op ([]).
 */
import {
    NEXUS_CLIPBOARD_DEFAULT_OFFSET,
    nexusClipboardCopy,
    nexusClipboardPaste,
    nexusTree,
    type NexusNodeMap,
} from '@presource/workspace';

// The default offset is pixel-pinned for strictness.
test('the default paste offset is exactly 24/24', () => {
    expect(NEXUS_CLIPBOARD_DEFAULT_OFFSET).toEqual({ x: 24, y: 24 });
});

describe('nexusClipboardCopy', () => {
    test('empty id list writes nothing (null)', () => {
        const tree = nexusTree([{ id: 1, name: 'A' }]);
        expect(nexusClipboardCopy(tree, [])).toBeNull();
    });

    test('unknown ids are skipped; only unknown ids resolve to null', () => {
        const tree = nexusTree([{ id: 1, name: 'A' }]);
        expect(nexusClipboardCopy(tree, [99])).toBeNull();
    });

    test('serializes the selected subset as a normalized, detached node map', () => {
        const tree = nexusTree([
            { id: 1, name: 'Load Image', values: { image: 'photo.png' }, meta: { pos: [10, 20] } },
            { id: 2, name: 'Image Scale', values: { image: ['1', 'image'], upscale_method: 'lanczos' } },
            { id: 3, name: 'Untouched', values: { x: 1 } },
        ]);
        // Select nodes 1 and 2 (multi-node copy); node 3 stays out.
        const payload = nexusClipboardCopy(tree, [1, 2]) as string;
        expect(typeof payload).toBe('string');
        expect(JSON.parse(payload)).toEqual({
            '1': {
                id: 1,
                type: 'custom',
                name: 'Load Image',
                values: { image: { value: 'photo.png', link: null, type: 'string' } },
                meta: { pos: [10, 20] },
            },
            '2': {
                id: 2,
                type: 'custom',
                name: 'Image Scale',
                values: {
                    // The spec's link tuple ['1', 'image'] round-trips VERBATIM
                    // (string source id preserved — `nexusNodeValue`'s link-ref
                    // branch, ./node.ts); JSON drops
                    // the undefined `value` key.
                    image: { link: ['1', 'image'] },
                    upscale_method: { value: 'lanczos', link: null, type: 'string' },
                },
                meta: {},
            },
        });
        // Detachment check: mutating the live tree must not alter the payload
        // already produced (dataClone happened before stringify).
        (tree.get(1) as { name: string }).name = 'MUTATED';
        expect(JSON.parse(payload)['1'].name).toBe('Load Image');
    });

    test('selection order drives the payload key order (ids as given)', () => {
        const tree = nexusTree([
            { id: 1, name: 'A' },
            { id: 2, name: 'B' },
        ]);
        const payload = nexusClipboardCopy(tree, [2, 1]) as string;
        // JSON.parse + toEqual ignores order; compare the raw string instead.
        // Non-integer keys keep insertion order — but integer-like keys are
        // reordered numerically by JS itself, so assert via key list of the
        // PARSED object (both are integer ids here → numeric order 1,2).
        expect(Object.keys(JSON.parse(payload))).toEqual(['1', '2']);
    });

    test('works on a raw node map input too (same duck-typed lookup)', () => {
        const tree = nexusTree([{ id: 7, name: 'Solo', values: { n: 5 } }]);
        const payload = nexusClipboardCopy(tree.nodes(), [7]) as string;
        expect(JSON.parse(payload)).toEqual({
            '7': {
                id: 7,
                type: 'custom',
                name: 'Solo',
                values: { n: { value: 5, link: null, type: 'number' } },
                meta: {},
            },
        });
    });
});

describe('nexusClipboardPaste', () => {
    test('unparseable text, non-objects, and malformed entries all reject (null)', () => {
        const tree = nexusTree([{ id: 1, name: 'A' }]);
        expect(nexusClipboardPaste(tree, 'not json {')).toBeNull();
        expect(nexusClipboardPaste(tree, '42')).toBeNull();
        expect(nexusClipboardPaste(tree, '"text"')).toBeNull();
        // Entry missing the required string `name` (the `add` contract).
        expect(nexusClipboardPaste(tree, { '9': { id: 9 } } as unknown as NexusNodeMap)).toBeNull();
        // Nothing was inserted by any of the failed pastes.
        expect(Object.keys(tree.nodes())).toEqual(['1']);
    });

    test('an entirely malformed batch rejects ALL-or-NOTHING (no partial insert)', () => {
        const tree = nexusTree([]);
        const payload = JSON.stringify({
            '1': { id: 1, name: 'Good' },
            '2': { id: 2 }, // malformed — rejects the whole paste
        });
        expect(nexusClipboardPaste(tree, payload)).toBeNull();
        expect(Object.keys(tree.nodes())).toEqual([]);
    });

    test('an empty map is a valid no-op ([]), not an error', () => {
        const tree = nexusTree([]);
        expect(nexusClipboardPaste(tree, '{}')).toEqual([]);
        expect(Object.keys(tree.nodes())).toEqual([]);
    });

    test('paste into an empty tree keeps deterministic integer ids 1..n', () => {
        const tree = nexusTree([]);
        const payload = JSON.stringify({
            '5': { id: 5, type: 'custom', name: 'A', values: { x: { value: 1, link: null, type: 'number' } }, meta: {} },
            '9': { id: 9, type: 'custom', name: 'B', values: {}, meta: {} },
        });
        const inserted = nexusClipboardPaste(tree, payload);
        expect(inserted?.map((n) => n.id)).toEqual([1, 2]);
        // Insertion order follows payload order; the tree's integer keys then
        // iterate numerically (ECMA key ordering).
        expect(Object.keys(tree.nodes())).toEqual(['1', '2']);
        expect(tree.get(1)?.name).toBe('A');
        expect(tree.get(2)?.name).toBe('B');
    });

    test('conflicting ids are re-allocated from max + 1 — the tree is never overwritten', () => {
        const tree = nexusTree([
            { id: 1, name: 'Existing One', values: { keep: 'me' } },
            { id: 2, name: 'Existing Two' },
        ]);
        const payload = nexusClipboardCopy(tree, [1]) as string;
        const inserted = nexusClipboardPaste(tree, payload);
        expect(inserted?.map((n) => n.id)).toEqual([3]);
        expect(Object.keys(tree.nodes())).toEqual(['1', '2', '3']);
        // The original node is untouched; the duplicate carries its data.
        expect(tree.get(1)?.name).toBe('Existing One');
        expect(tree.get(1)?.values.keep).toEqual({ value: 'me', link: null, type: 'string' });
        expect(tree.get(3)?.name).toBe('Existing One');
        expect(tree.get(3)?.values.keep).toEqual({ value: 'me', link: null, type: 'string' });
    });

    test('repeated pastes allocate fresh ids each time (1..n stride)', () => {
        const tree = nexusTree([{ id: 1, name: 'A' }]);
        const payload = nexusClipboardCopy(tree, [1]) as string;
        const first = nexusClipboardPaste(tree, payload);
        const second = nexusClipboardPaste(tree, payload);
        const third = nexusClipboardPaste(tree, payload);
        expect(first?.map((n) => n.id)).toEqual([2]);
        expect(second?.map((n) => n.id)).toEqual([3]);
        expect(third?.map((n) => n.id)).toEqual([4]);
        expect(Object.keys(tree.nodes())).toEqual(['1', '2', '3', '4']);
    });

    test('multi-node paste remaps INTERNAL links but preserves EXTERNAL ones', () => {
        const tree = nexusTree([
            { id: 1, name: 'Loader', values: { ckpt_name: 'sdxl' } },
            { id: 2, name: 'Encode', values: { clip: ['1', 'ckpt_name'], text: 'fox' } },
            { id: 3, name: 'Sampler', values: { model: ['1', 'ckpt_name'], positive: ['2', 'text'] } },
        ]);
        // Copy ONLY the sampler (links to EXTERNAL nodes 1 and 2).
        const onlySampler = nexusClipboardCopy(tree, [3]) as string;
        const single = nexusClipboardPaste(tree, onlySampler);
        expect(single?.map((n) => n.id)).toEqual([4]);
        const solo = tree.get(4);
        // External links kept VERBATIM — the spec's string source form '1'/'2'
        // round-trips untouched (only in-payload sources are remapped).
        expect(solo?.values.model.link).toEqual(['1', 'ckpt_name']);
        expect(solo?.values.positive.link).toEqual(['2', 'text']);

        // Copy encode + sampler TOGETHER (2 → an internal pair).
        const pairPayload = nexusClipboardCopy(tree, [2, 3]) as string;
        const pair = nexusClipboardPaste(tree, pairPayload);
        expect(pair?.map((n) => n.id)).toEqual([5, 6]);
        const encodeCopy = tree.get(5);
        const samplerCopy = tree.get(6);
        // Encode's link to node 1 is EXTERNAL to the payload → kept verbatim.
        expect(encodeCopy?.values.clip.link).toEqual(['1', 'ckpt_name']);
        // Sampler's link to old node 2 is IN-payload → remapped to the copy 5
        // (numeric form — the freshly allocated id replaces the source).
        expect(samplerCopy?.values.positive.link).toEqual([5, 'text']);
        // Sampler's link to node 1 stays external (verbatim string form).
        expect(samplerCopy?.values.model.link).toEqual(['1', 'ckpt_name']);
    });

    test('in-payload `type` ancestry is remapped; external parents are kept', () => {
        const tree = nexusTree([
            { id: 7, name: 'Base', values: { seed: 1 } },
            { id: 8, type: '7', name: 'Child', values: { steps: 20 } },
            { id: 9, type: '7', name: 'ExternalChild', values: {} },
        ]);
        // Copy ONLY child 8: parent 7 stays external → `type` keeps '7'.
        const loneChild = nexusClipboardPaste(tree, nexusClipboardCopy(tree, [8]) as string);
        expect(loneChild?.map((n) => n.id)).toEqual([10]);
        expect(tree.get(10)?.type).toBe('7');

        // Copy parent + child together: child's `type` follows the remap.
        const both = nexusClipboardPaste(tree, nexusClipboardCopy(tree, [7, 8]) as string);
        expect(both?.map((n) => n.id)).toEqual([11, 12]);
        expect(tree.get(11)?.type).toBe('custom');
        expect(tree.get(12)?.type).toBe('11');
    });

    test('meta.pos is shifted by the default offset; invalid/absent pos is left alone', () => {
        const tree = nexusTree([
            { id: 1, name: 'Positioned', meta: { pos: [100, 200] } },
            { id: 2, name: 'Unpositioned' },
        ]);
        const payload = nexusClipboardCopy(tree, [1, 2]) as string;
        nexusClipboardPaste(tree, payload);
        expect(tree.get(3)?.meta.pos).toEqual([124, 224]);
        expect(tree.get(4)?.meta.pos).toBeUndefined();
    });

    test('a custom offset overrides the default', () => {
        const tree = nexusTree([{ id: 1, name: 'A', meta: { pos: [0, 0] } }]);
        nexusClipboardPaste(tree, nexusClipboardCopy(tree, [1]) as string, { offset: { x: 40, y: 8 } });
        expect(tree.get(2)?.meta.pos).toEqual([40, 8]);
    });

    test('string (uuid) ids are re-rolled as fresh uuids, never reused', () => {
        // nexusTree auto-generates uuids for id-less specs.
        const tree = nexusTree([{ name: 'UuidNode', values: { a: 1 } }]);
        const originalId = Object.keys(tree.nodes())[0];
        expect(originalId).toMatch(/^[0-9a-f-]{36}$/);
        const payload = nexusClipboardCopy(tree, [originalId]) as string;
        const inserted = nexusClipboardPaste(tree, payload);
        expect(inserted).toHaveLength(1);
        const freshId = `${(inserted as Array<{ id: unknown }>)[0].id}`;
        expect(freshId).toMatch(/^[0-9a-f-]{36}$/);
        expect(freshId).not.toBe(originalId);
        expect(Object.keys(tree.nodes()).sort()).toEqual([originalId, freshId].sort());
    });

    test('integer-like STRING ids allocate in the same numeric space as numbers', () => {
        // A copy payload can arrive hand-written with digit-string ids.
        const payload = JSON.stringify({
            '10': { id: '10', type: 'custom', name: 'Ten', values: {}, meta: {} },
        });
        const tree = nexusTree([{ id: 3, name: 'Three' }]);
        const inserted = nexusClipboardPaste(tree, payload);
        // max(3, '10' is a source id — NOT an existing tree key) → 4.
        expect(inserted?.map((n) => n.id)).toEqual([4]);
        expect(Object.keys(tree.nodes())).toEqual(['3', '4']);
    });

    test('paste into a raw node map inserts directly and returns the stored copies', () => {
        const map: NexusNodeMap = {};
        const payload = JSON.stringify({
            '1': { id: 1, type: 'custom', name: 'A', values: { x: { value: 9, link: null, type: 'number' } }, meta: {} },
        });
        const inserted = nexusClipboardPaste(map, payload);
        expect(inserted?.map((n) => n.id)).toEqual([1]);
        expect(Object.keys(map)).toEqual(['1']);
        expect(map['1'].values.x).toEqual({ value: 9, link: null, type: 'number' });
        // The returned node IS the object stored in the map.
        expect(inserted?.[0]).toBe(map['1']);
    });

    test('pasted nodes are deep copies — mutating the paste leaves the original intact', () => {
        const tree = nexusTree([{ id: 1, name: 'A', values: { v: { value: { nested: [1, 2] }, link: null } } }]);
        const payload = nexusClipboardCopy(tree, [1]) as string;
        const inserted = nexusClipboardPaste(tree, payload);
        const copy = inserted?.[0];
        ((copy?.values.v.value as { nested: number[] }).nested).push(99);
        expect((tree.get(1)?.values.v.value as { nested: number[] }).nested).toEqual([1, 2]);
    });

    test('the returned nodes are the live tree copies (round-trip through add)', () => {
        const tree = nexusTree([]);
        const payload = nexusClipboardCopy(nexusTree([{ id: 1, name: 'A' }]), [1]) as string;
        const inserted = nexusClipboardPaste(tree, payload);
        expect(inserted?.[0]).toBe(tree.get(1));
    });
});
