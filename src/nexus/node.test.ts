import {
    isNexusNodeBypassed,
    isNexusNodeLink,
    isNexusSubnode,
    nexusNode,
    nexusNodeBypassInput,
    nexusNodeInherit,
    nexusNodeLineage,
    nexusNodeParent,
    nexusNodeResolver,
    nexusNodeValue,
    nexusNodeValueEval,
    nexusTree,
    nexusValueEval,
    nexusValueType,
    nexusValueTypeOf,
    setNexusNodeBypassed,
} from '@presource/workspace';

// Testing nexusNode — ComfyUI-mimicking node with a distinct id + name,
// keyed values that double as inputs, and a free-form meta record.
describe('Nexus Node', () => {
    test('creates a node with the given id and name, defaulting values and meta', () => {
        // id mirrors WorkflowNode.id; name mirrors _meta.title; values/meta default to {}.
        expect(nexusNode({ id: 3, name: 'Load Image' })).toEqual({
            id: 3,
            type: 'custom',
            name: 'Load Image',
            values: {},
            meta: {},
        });
    });

    test('string ids are preserved verbatim', () => {
        // Group/subgraph nodes use string ids in ComfyUI (node-structure.ts:30).
        const node = nexusNode({ id: 'e7f3f0c9-aaaa-4bbb-8ccc-1234567890ab', name: 'Group Node' });
        expect(node.id).toBe('e7f3f0c9-aaaa-4bbb-8ccc-1234567890ab');
        expect(node.name).toBe('Group Node');
    });

    test('auto-generates a uuid id when omitted', () => {
        // Mirror the crypto.randomUUID auto-id branch of jsonTable.add (core json/table.ts).
        // Stubbed for determinism — the node must adopt the generated value verbatim.
        const spy = vi.spyOn(crypto, 'randomUUID').mockReturnValue('auto-uuid-0001');
        try {
            const node = nexusNode({ name: 'KSampler' });
            expect(node).toEqual({ id: 'auto-uuid-0001', type: 'custom', name: 'KSampler', values: {}, meta: {} });
            expect(spy).toHaveBeenCalledTimes(1);
        } finally {
            spy.mockRestore();
        }
    });

    test('does not auto-generate when an id is given', () => {
        const spy = vi.spyOn(crypto, 'randomUUID');
        try {
            nexusNode({ id: 9, name: 'KSampler' });
            expect(spy).not.toHaveBeenCalled();
        } finally {
            spy.mockRestore();
        }
    });

    test('scalar values normalize to unconnected entries with inferred primitive types', () => {
        // Mirrors KSampler widget defaults (node-registry/KSampler.ts).
        const node = nexusNode({
            id: 1,
            name: 'KSampler',
            values: { seed: 0, steps: 20, cfg: 8.0, sampler_name: 'euler' },
        });
        expect(node).toEqual({
            id: 1,
            type: 'custom',
            name: 'KSampler',
            values: {
                seed: { value: 0, link: null, type: 'number' },
                steps: { value: 20, link: null, type: 'number' },
                cfg: { value: 8.0, link: null, type: 'number' },
                sampler_name: { value: 'euler', link: null, type: 'string' },
            },
            meta: {},
        });
    });

    test('boolean scalar infers the boolean type', () => {
        const node = nexusNode({ id: 1, name: 'Node', values: { enabled: true } });
        expect(node.values.enabled).toEqual({ value: true, link: null, type: 'boolean' });
    });

    test('link refs normalize to connected inputs without a local value or type', () => {
        // Value-to-value link: ['sourceId', 'sourceValueKey'] — the second
        // element names WHICH value of node 1 feeds this entry.
        const node = nexusNode({
            id: 2,
            name: 'Image Scale',
            values: { image: ['1', 'image'], upscale_method: 'lanczos' },
        });
        expect(node).toEqual({
            id: 2,
            type: 'custom',
            name: 'Image Scale',
            values: {
                image: { value: undefined, link: ['1', 'image'] },
                upscale_method: { value: 'lanczos', link: null, type: 'string' },
            },
            meta: {},
        });
    });

    test('select entries carry options and infer the select type', () => {
        // Mirrors the sampler_name COMBO widget (node-registry/KSampler.ts:56-63)
        // and WidgetDef.options (node-registry/types.ts:47).
        const node = nexusNode({
            id: 1,
            name: 'KSampler',
            values: {
                sampler_name: { value: 'euler', options: ['euler', 'euler_ancestral', 'lms'] },
            },
        });
        expect(node.values.sampler_name).toEqual({
            value: 'euler',
            link: null,
            type: 'select',
            options: ['euler', 'euler_ancestral', 'lms'],
        });
    });

    test('explicit type wins over inference; link-only entries stay untyped', () => {
        const node = nexusNode({
            id: 1,
            name: 'KSampler',
            values: {
                model: { link: ['4', 'ckpt_name'] },
                steps: { value: 20, type: 'number', min: 1, max: 10000 },
            },
        });
        // Link-only entry: no value, no inferable type → no `type` key.
        expect(node.values.model).toEqual({ value: undefined, link: ['4', 'ckpt_name'] });
        // Custom constraint fields (min/max) survive normalization untouched.
        expect(node.values.steps).toEqual({
            value: 20,
            link: null,
            type: 'number',
            min: 1,
            max: 10000,
        });
    });

    test('key order of the values record matches the spec order', () => {
        const node = nexusNode({ id: 1, name: 'Node', values: { b: 1, a: 2, c: 3 } });
        expect(Object.keys(node.values)).toEqual(['b', 'a', 'c']);
    });

    test('the input spec object is not mutated', () => {
        const values = { seed: { value: 5 }, steps: 20 };
        nexusNode({ id: 1, name: 'KSampler', values });
        expect(values).toEqual({ seed: { value: 5 }, steps: 20 });
    });

    test('numeric node ids in link refs are preserved', () => {
        // Numeric SOURCE ids stay numeric; the key stays a string.
        const node = nexusNode({ id: 3, name: 'Node', values: { image: [7, 'image'] } });
        expect(node.values.image).toEqual({ value: undefined, link: [7, 'image'] });
    });
});

// Testing the node's free-form metadata record.
describe('Nexus Node Meta', () => {
    test('meta defaults to an empty record', () => {
        // Guaranteed present — consumers never need a presence check.
        expect(nexusNode({ id: 1, name: 'A' }).meta).toEqual({});
    });

    test('meta carries user-provided data verbatim', () => {
        const node = nexusNode({
            id: 1,
            name: 'KSampler',
            meta: { color: '#2a363b', pinned: true, tags: ['fav', 'v2'] },
        });
        expect(node.meta).toEqual({ color: '#2a363b', pinned: true, tags: ['fav', 'v2'] });
    });

    test('meta is copied — mutating the spec record does not affect the node', () => {
        const meta: Record<string, unknown> = { color: 'red' };
        const node = nexusNode({ id: 1, name: 'A', meta });
        meta.color = 'blue';
        meta.extra = 1;
        expect(node.meta).toEqual({ color: 'red' });
    });

    test('re-normalizing a node preserves meta verbatim (idempotent)', () => {
        const node = nexusNode({ id: 1, name: 'A', meta: { note: 'keep' } });
        expect(nexusNode(node)).toEqual({ id: 1, type: 'custom', name: 'A', values: {}, meta: { note: 'keep' } });
    });
});

// Testing the per-entry normalizer in isolation.
describe('Nexus Node Value', () => {
    test('scalars become widget-style entries with inferred types', () => {
        expect(nexusNodeValue(123)).toEqual({ value: 123, link: null, type: 'number' });
        expect(nexusNodeValue('text')).toEqual({ value: 'text', link: null, type: 'string' });
        expect(nexusNodeValue(true)).toEqual({ value: true, link: null, type: 'boolean' });
    });

    test('undefined becomes an empty unconnected entry without a type', () => {
        expect(nexusNodeValue(undefined)).toEqual({ value: undefined, link: null });
    });

    test('link ref becomes a connected entry', () => {
        expect(nexusNodeValue(['1', 'image'])).toEqual({ value: undefined, link: ['1', 'image'] });
    });

    test('options imply the select type', () => {
        expect(nexusNodeValue({ value: 'a', options: ['a', 'b'] })).toEqual({
            value: 'a',
            link: null,
            type: 'select',
            options: ['a', 'b'],
        });
    });

    test('structured entry is normalized into a copy', () => {
        const input = { value: 'x', tooltip: 'hint' };
        const result = nexusNodeValue(input);
        expect(result).toEqual({ value: 'x', link: null, type: 'string', tooltip: 'hint' });
        // Copy semantics: the caller's object never gains injected defaults.
        expect(input).toEqual({ value: 'x', tooltip: 'hint' });
    });

    test("explicit 'eval' type survives normalization untouched", () => {
        // Eval-ness is DECLARED, never implied — the script string is stored
        // as-is (it is NOT executed at creation time).
        expect(nexusNodeValue({ value: '1 + 1', type: 'eval' })).toEqual({ value: '1 + 1', link: null, type: 'eval' });
        // Through the node factory the full entry round-trips identically.
        const node = nexusNode({ id: 9, name: 'Script', values: { formula: { value: 'steps * 2', type: 'eval' } } });
        expect(node.values.formula).toEqual({ value: 'steps * 2', link: null, type: 'eval' });
    });
});

// Testing the primitive type inference helper.
describe('Nexus Value Type', () => {
    test('infers primitive kinds', () => {
        expect(nexusValueType(1)).toBe('number');
        expect(nexusValueType(0)).toBe('number');
        expect(nexusValueType(-3.14)).toBe('number');
        expect(nexusValueType('string')).toBe('string');
        expect(nexusValueType('')).toBe('string');
        expect(nexusValueType(true)).toBe('boolean');
        expect(nexusValueType(false)).toBe('boolean');
    });

    test('returns undefined for non-primitives', () => {
        expect(nexusValueType(undefined)).toBe(undefined);
        expect(nexusValueType(null)).toBe(undefined);
        expect(nexusValueType([])).toBe(undefined);
        expect(nexusValueType({})).toBe(undefined);
        expect(nexusValueType(['1', 0])).toBe(undefined);
    });

    test('a script-looking string still infers plain string — eval is never implied', () => {
        // Same rule as 'select' (implied by `options`, not by value shape):
        // eval-ness is an explicit declaration, so no accidental execution.
        expect(nexusValueType('1 + 2')).toBe('string');
        expect(nexusValueType('prompt.split(",")')).toBe('string');
    });
});

// Testing the EFFECTIVE-type helper: "every value has a type" — an entry
// without a declared `type` key IS the 'any' wildcard (takes anything,
// outputs anything), and an explicitly declared kind passes through.
describe('Nexus Value Type Of', () => {
    test('returns the declared type verbatim for every kind', () => {
        expect(nexusValueTypeOf({ value: 42, link: null, type: 'number' })).toBe('number');
        expect(nexusValueTypeOf({ value: 'x', link: null, type: 'string' })).toBe('string');
        expect(nexusValueTypeOf({ value: true, link: null, type: 'boolean' })).toBe('boolean');
        expect(nexusValueTypeOf({ value: 'euler', link: null, type: 'select', options: ['euler'] })).toBe('select');
        expect(nexusValueTypeOf({ value: '1 + 2', link: null, type: 'eval' })).toBe('eval');
        expect(nexusValueTypeOf({ value: 42, link: null, type: 'any' })).toBe('any');
    });

    test('an UNDECLARED type is the any wildcard (link-only and unresolvable entries alike)', () => {
        // Link-only entry: the type belongs to the wire's source — locally it
        // is 'any' (feeds/accepts anything) until a kind is declared.
        expect(nexusValueTypeOf({ value: undefined, link: ['1', 'image'] })).toBe('any');
        // Non-primitive payload with nothing else: still 'any', never undefined.
        expect(nexusValueTypeOf({ value: { a: 1 }, link: null })).toBe('any');
        expect(nexusValueTypeOf({ value: [1, 2], link: null })).toBe('any');
    });
});

// Testing the script evaluator behind the 'eval' value type: indirect eval
// in global scope; the script's COMPLETION value is the payload.
describe('Nexus Value Eval', () => {
    test('an expression script evaluates to its completion value', () => {
        expect(nexusValueEval('1 + 2')).toBe(3);
        expect(nexusValueEval('Math.max(1, 7)')).toBe(7);
        expect(nexusValueEval('"seed".toUpperCase()')).toBe('SEED');
        // Parenthesized object literal yields the object, not a block parse.
        expect(nexusValueEval('({ a: 1 }).a')).toBe(1);
    });

    test('a multi-statement script evaluates to the LAST statement value', () => {
        expect(nexusValueEval('const x = 4; x * 2')).toBe(8);
        expect(nexusValueEval('let y = 3; y = y + 1; y')).toBe(4);
    });

    test('runs in global scope — the evaluator module locals are invisible', () => {
        // Direct eval would capture `nexusValueEval`'s own scope; the indirect
        // copy must NOT (a reference to a module-local being leaked would
        // silently swallow this throw instead).
        expect(() => nexusValueEval('typeof isNexusNodeLink')).not.toThrow();
        expect(nexusValueEval('typeof isNexusNodeLink')).toBe('undefined');
    });

    test('non-string input passes through verbatim (nothing to run)', () => {
        expect(nexusValueEval(42)).toBe(42);
        expect(nexusValueEval(null)).toBe(null);
        expect(nexusValueEval(undefined)).toBe(undefined);
        const payload = { a: [1] };
        expect(nexusValueEval(payload)).toBe(payload); // same reference — no clone
    });

    test('parse and runtime errors propagate (user-code failure is loud)', () => {
        expect(() => nexusValueEval('const')).toThrow(SyntaxError);
        expect(() => nexusValueEval('gotoNowhere()')).toThrow(ReferenceError);
    });

    // WIRED input binding: an 'eval' row that carries a link computes on its
    // wire — the wire's resolved value is exposed to the script as `input`.
    test('a supplied `input` is bound to the script (expression AND top-level-return forms)', () => {
        // Pass 1 (indirect eval): completion value reads the global `input` bind.
        expect(nexusValueEval('input * 3', 4)).toBe(12);
        expect(nexusValueEval('input + input', 10)).toBe(20);
        // Pass 2 (new Function): a TOP-LEVEL `return` is the user's script
        // (`return input / 2`); indirect eval rejects it, the function pass runs it.
        expect(nexusValueEval('return input / 2', 10)).toBe(5);
        expect(nexusValueEval('return input + 1', 100)).toBe(101);
        // `input` can be any payload type the wire carries.
        expect(nexusValueEval('String(input).length', 'ab')).toBe(2);
        expect(nexusValueEval(`input.join('-')`, [1, 2])).toBe('1-2');
    });

    test('a FALSY wire value (0) is still a bound `input`, not "no wire"', () => {
        // 0 is a legitimate resolved payload: the binding must not be skipped
        // just because the value is falsy (only `undefined` means "no wire").
        expect(nexusValueEval('input + input', 0)).toBe(0);
        expect(nexusValueEval('return input + 7', 0)).toBe(7);
    });

    test('the `input` binding is TEMPORARY — it never leaks to later scripts', () => {
        // A bound eval runs and restores; the next no-input script that
        // references `input` must STILL throw (no leaked global).
        expect(nexusValueEval('input', 5)).toBe(5);
        expect(() => nexusValueEval('input')).toThrow(ReferenceError);
        // A top-level-return script with NO wire is likewise a loud failure
        // (the function pass is built without the `input` parameter).
        expect(() => nexusValueEval('return input / 2')).toThrow(SyntaxError);
    });

    test('a malformed script failing BOTH passes rethrows the FIRST error', () => {
        // `const` is incomplete: indirect eval throws a SyntaxError AND the
        // function body also fails to parse — the user sees a SyntaxError.
        expect(() => nexusValueEval('const', 5)).toThrow(SyntaxError);
    });
});

// Testing nexusNodeValueEval — the entry-level runtime payload: eval entries
// run their script; every other kind yields its literal stored value.
describe('Nexus Node Value Eval', () => {
    test('eval entries evaluate the stored script', () => {
        expect(nexusNodeValueEval({ value: '1 + 2', link: null, type: 'eval' })).toBe(3);
        expect(nexusNodeValueEval({ value: 'const a = 5; a - 2', link: null, type: 'eval' })).toBe(3);
    });

    test('non-eval entries return their literal value untouched', () => {
        expect(nexusNodeValueEval({ value: '1 + 2', link: null, type: 'string' })).toBe('1 + 2');
        expect(nexusNodeValueEval({ value: 42, link: null, type: 'number' })).toBe(42);
        expect(nexusNodeValueEval({ value: true, link: null, type: 'boolean' })).toBe(true);
        expect(nexusNodeValueEval({ value: 'euler', link: null, type: 'select', options: ['euler'] })).toBe('euler');
        // Untyped link refs carry no value at all — verbatim undefined.
        expect(nexusNodeValueEval({ value: undefined, link: ['1', 'image'] })).toBe(undefined);
    });

    // WIRED eval: a linked 'eval' entry's script computes on the wire — the
    // `input` argument is the wire's resolved value, and the script sees it in
    // both the completion-value form (`input / 2`) and the explicit-return form
    // (`return input / 2`) the user writes. Non-eval entries ignore `input`.
    test('a LINKED eval entry computes on the wire via its script (`input` = the wire value)', () => {
        const wired: { value: string; link: ['1', 'out']; type: 'eval' } = { value: 'return input / 2', link: ['1', 'out'], type: 'eval' };
        // Pass 1 form (indirect eval, completion value reads the global bind).
        expect(nexusNodeValueEval({ value: 'input / 2', link: ['1', 'out'], type: 'eval' }, 10)).toBe(5);
        // Pass 2 form (top-level return re-run as a function body).
        expect(nexusNodeValueEval(wired, 10)).toBe(5);
        expect(nexusNodeValueEval({ value: 'return input + 1', link: ['1', 'out'], type: 'eval' }, 100)).toBe(101);
        // A wire can carry a non-number payload the script shapes. The script
        // source is a DOUBLE-QUOTED JS string: `${input}` inside it is literal
        // text (no test-time interpolation), so the evaluated script is the JS
        // template literal ` ${input} ` which stringifies the wire value.
        expect(nexusNodeValueEval({ value: "`${input}`", link: ['1', 'name'], type: 'eval' }, 'zen')).toBe('zen');
    });

    test('the `input` argument is ignored for every non-eval kind (only scripts compute on a wire)', () => {
        expect(nexusNodeValueEval({ value: 42, link: ['1', 'out'], type: 'number' }, 10)).toBe(42);
        expect(nexusNodeValueEval({ value: 'hello', link: ['1', 'out'], type: 'string' }, 10)).toBe('hello');
        expect(nexusNodeValueEval({ value: true, link: ['1', 'out'], type: 'boolean' }, 10)).toBe(true);
    });

    test('full path: node spec → entry → evaluated payload', () => {
        const node = nexusNode({ id: 1, name: 'Calc', values: { result: { value: '6 * 7', type: 'eval' } } });
        expect(nexusNodeValueEval(node.values.result)).toBe(42);
    });
});


describe('isNexusNodeLink', () => {
    test('accepts [stringId, stringKey] and [numberId, stringKey]', () => {
        expect(isNexusNodeLink(['1', 'image'])).toBe(true);
        expect(isNexusNodeLink([7, 'image'])).toBe(true);
        // A numeric-looking string is a legitimate value KEY ('0' ≠ slot 0).
        expect(isNexusNodeLink(['1', '0'])).toBe(true);
    });

    test('rejects non-tuple arrays', () => {
        expect(isNexusNodeLink(['1'])).toBe(false);
        expect(isNexusNodeLink(['1', 'image', 'x'])).toBe(false);
        expect(isNexusNodeLink([])).toBe(false);
    });

    test('rejects tuples with a non-string key or non-id source', () => {
        // The old slot-based format [id, number] is NOT a link anymore —
        // links name the source value KEY, always a string.
        expect(isNexusNodeLink(['1', 0])).toBe(false);
        expect(isNexusNodeLink([7, 2])).toBe(false);
        expect(isNexusNodeLink([{}, 'image'])).toBe(false);
        expect(isNexusNodeLink([null, 'image'])).toBe(false);
    });

    test('rejects scalars and plain objects', () => {
        expect(isNexusNodeLink('[1,image]')).toBe(false);
        expect(isNexusNodeLink({ 0: '1', 1: 'image' })).toBe(false);
        expect(isNexusNodeLink(undefined)).toBe(false);
        expect(isNexusNodeLink(12)).toBe(false);
    });
});

// Testing the node `type` field — kind/ancestry, orthogonal to `id` (identity).
describe('Nexus Node Type', () => {
    test("type defaults to 'custom'", () => {
        expect(nexusNode({ id: 1, name: 'A' }).type).toBe('custom');
    });

    test('explicit type is kept; it is NOT derived from id', () => {
        const a = nexusNode({ id: 1, type: 'KSampler', name: 'A' });
        const b = nexusNode({ id: 2, type: 'KSampler', name: 'B' });
        // Many nodes share one type (kind), while ids stay unique (identity).
        expect(a.type).toBe('KSampler');
        expect(b.type).toBe('KSampler');
        expect(a.type).not.toBe(a.id);
    });

    test('explicit empty-string type survives (defaulting uses ??, not ||)', () => {
        expect(nexusNode({ id: 1, type: '', name: 'A' }).type).toBe('');
    });

    test('type survives a json round trip through the tree', () => {
        const tree = nexusTree([{ id: 1, type: 'KSampler', name: 'Sampler' }]);
        const restored = nexusTree();
        restored.json(tree.json());
        expect(restored.get(1)?.type).toBe('KSampler');
    });
});

// Testing the direct parent check: node.type === parent.id (string-coerced).
describe('isNexusSubnode', () => {
    const parent = nexusNode({ id: 1, name: 'Parent' });
    const child = nexusNode({ id: 2, type: '1', name: 'Child' });

    test('true when node.type equals the parent node id (parent passed as node)', () => {
        expect(isNexusSubnode(child, parent)).toBe(true);
    });

    test('true when node.type equals the parent id (numeric id, coercion)', () => {
        expect(isNexusSubnode(child, 1)).toBe(true);
    });

    test('false for the root sentinel and for unrelated types', () => {
        expect(isNexusSubnode(parent, 1)).toBe(false); // 'custom' !== '1'
        expect(isNexusSubnode(parent, parent.id)).toBe(false);
        expect(isNexusSubnode(child, 99)).toBe(false);
    });
});

// Testing Java-style inheritance: type = superclass (another node's id),
// 'custom' = the root sentinel (the "Object" of nexus), chains of any depth.
describe('Nexus Node Inheritance', () => {
    // A ← B ← C: midB extends rootA, leafC extends midB.
    const rootA = nexusNode({ id: 'a', name: 'RootA', values: { seed: 0, steps: 20 }, meta: { origin: 'base', color: 'red' } });
    const midB = nexusNode({ id: 'b', type: 'a', name: 'MidB', values: { steps: 50 }, meta: { color: 'blue' } });
    const leafC = nexusNode({ id: 'c', type: 'b', name: 'LeafC', values: { cfg: 8 } });
    // NOTE: nexusTree.add re-normalizes seeds into NEW node objects, so the
    // tree's stored nodes are NOT the spec-time references above — identity
    // assertions must compare against tree.get(...), not the locals.
    const tree = nexusTree([rootA, midB, leafC]);
    const resolve = nexusNodeResolver(tree);

    test('nexusNodeParent: the type, or null for the root sentinel', () => {
        expect(nexusNodeParent(rootA)).toBeNull();
        expect(nexusNodeParent(midB)).toBe('a');
        expect(nexusNodeParent(leafC)).toBe('b');
    });

    test('nexusNodeResolver: over a tree instance, over a raw map, missing ids to null', () => {
        // Identical reference across lookups — resolver hits the stored node.
        expect(resolve('a')).toBe(tree.get('a'));
        expect(resolve('a')).toBe(resolve('a'));
        expect(resolve('missing')).toBeNull();
        const mapTree = nexusTree([{ id: 'm', name: 'M' }]);
        const resolveMap = nexusNodeResolver(mapTree.nodes());
        expect(resolveMap('m')).toBe(mapTree.get('m'));
        expect(resolveMap('a')).toBeNull(); // map holds only 'm'
    });

    test('nexusNodeLineage walks root-first and includes the node itself', () => {
        expect(nexusNodeLineage(leafC, resolve).map((n) => n.id)).toEqual(['a', 'b', 'c']);
        expect(nexusNodeLineage(rootA, resolve).map((n) => n.id)).toEqual(['a']);
    });

    test('nexusNodeLineage treats a dangling parent as the effective root (no throw)', () => {
        const orphan = nexusNode({ id: 'o', type: 'gone', name: 'Orphan' });
        expect(nexusNodeLineage(orphan, resolve).map((n) => n.id)).toEqual(['o']);
    });

    test('nexusNodeLineage throws a TypeError on cycles (Java circular inheritance)', () => {
        const x = nexusNode({ id: 'x', type: 'y', name: 'X' });
        const y = nexusNode({ id: 'y', type: 'x', name: 'Y' });
        const cycleResolve = nexusNodeResolver(nexusTree([x, y]));
        expect(() => nexusNodeLineage(x, cycleResolve)).toThrow(TypeError);
        expect(() => nexusNodeLineage(x, cycleResolve)).toThrow("circular inheritance detected at node 'x'");
        // Self-loop: a node extending itself.
        const self = nexusNode({ id: 's', type: 's', name: 'S' });
        const selfResolve = nexusNodeResolver(nexusTree([self]));
        expect(() => nexusNodeLineage(self, selfResolve)).toThrow(TypeError);
    });

    test('nexusNodeInherit layers values/meta root-first; the most-derived key wins', () => {
        const effective = nexusNodeInherit(leafC, resolve);
        expect(effective).toEqual({
            id: 'c',
            type: 'b', // identity stays the CHILD's own — ancestry never overrides it
            name: 'LeafC',
            values: {
                seed: { value: 0, link: null, type: 'number' }, // from rootA
                steps: { value: 50, link: null, type: 'number' }, // midB overrides rootA
                cfg: { value: 8, link: null, type: 'number' }, // leafC's own
            },
            meta: { origin: 'base', color: 'blue' }, // midB overrides rootA's color
        });
    });

    test('inherited entries are SHARED references (read view), overrides swap the reference', () => {
        const effective = nexusNodeInherit(leafC, resolve);
        const storedA = tree.get('a');
        const storedB = tree.get('b');
        // Unoverridden key → the ancestor's stored entry object itself.
        expect(effective.values.seed).toBe(storedA?.values.seed);
        // Overridden key → the mid node's entry, NOT the root's.
        expect(effective.values.steps).toBe(storedB?.values.steps);
        expect(effective.values.steps).not.toBe(storedA?.values.steps);
        // Leaf-only key → the passed node's OWN entry (the lineage head is the
        // object handed in, not a tree lookup — ancestors come from `resolve`).
        expect(effective.values.cfg).toBe(leafC.values.cfg);
    });

    test('inheriting a root node returns its own shape (root = full ancestor)', () => {
        const effective = nexusNodeInherit(rootA, resolve);
        expect(effective).toEqual({
            id: 'a',
            type: 'custom',
            name: 'RootA',
            values: {
                seed: { value: 0, link: null, type: 'number' },
                steps: { value: 20, link: null, type: 'number' },
            },
            meta: { origin: 'base', color: 'red' },
        });
    });
});

// Testing the BYPASS helpers — meta.bypassed (the node card's header eye
// toggles it; nexusFlowResolveLink passes the node's input link through to
// its outputs while the flag is on).
describe('Nexus Node Bypass', () => {
    test('isNexusNodeBypassed: strict meta.bypassed === true (default off)', () => {
        expect(isNexusNodeBypassed(nexusNode({ id: 1, name: 'A' }))).toBe(false); // absent
        expect(isNexusNodeBypassed(nexusNode({ id: 1, name: 'A', meta: {} }))).toBe(false);
        expect(isNexusNodeBypassed(nexusNode({ id: 1, name: 'A', meta: { bypassed: false } }))).toBe(false);
        expect(isNexusNodeBypassed(nexusNode({ id: 1, name: 'A', meta: { bypassed: true } }))).toBe(true);
        // STRICT boolean test: JSON round-trips real booleans, so truthy
        // user data (1, 'true') must NOT count as the flag.
        expect(isNexusNodeBypassed(nexusNode({ id: 1, name: 'A', meta: { bypassed: 1 } }))).toBe(false);
        expect(isNexusNodeBypassed(nexusNode({ id: 1, name: 'A', meta: { bypassed: 'true' } }))).toBe(false);
    });

    test('setNexusNodeBypassed writes the flag on the LIVE node (returned for chaining; json round-trips)', () => {
        const tree = nexusTree([{ id: 1, name: 'A' }]);
        const node = tree.get(1);
        if (!node) throw new Error('node missing');
        expect(setNexusNodeBypassed(node, true)).toBe(node); // chainable
        expect(node.meta).toEqual({ bypassed: true });

        // First-class tree data: rides the json() save/load channel.
        const restored = nexusTree();
        restored.json(JSON.stringify(tree.json()));
        expect(restored.get(1)?.meta.bypassed).toBe(true);

        setNexusNodeBypassed(node, false);
        expect(node.meta.bypassed).toBe(false);
    });

    test('nexusNodeBypassInput: first OWN insertion-order entry carrying a scalar link; null when unwired', () => {
        // Order is the point: BOTH wired entries qualify, the FIRST wins.
        const wired = nexusNode({
            id: 2,
            name: 'B',
            values: { local: 42, in_a: ['1', 'out'], in_b: ['9', 'z'] },
        });
        expect(nexusNodeBypassInput(wired)).toBe('in_a');

        // Unwired nodes have nothing to pass along.
        expect(nexusNodeBypassInput(nexusNode({ id: 3, name: 'C', values: { local: 42 } }))).toBeNull();
        expect(nexusNodeBypassInput(nexusNode({ id: 4, name: 'D' }))).toBeNull();

        // A multi-input collector's `links` list does NOT qualify —
        // passthrough is a single-wire semantic (scalar links only).
        const collector = nexusNode({ id: 5, name: 'E', values: { imgs: { value: [], links: [['1', 'out']] } } });
        expect(nexusNodeBypassInput(collector)).toBeNull();
    });
});
