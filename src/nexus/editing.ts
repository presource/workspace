/**
 * Nexus value editing — the pure data-editing helpers of the node card.
 *
 * These six helpers used to live inside the card component module in the UI
 * package, but they are ENGINE semantics: they mutate/derive the node data
 * model (key order, key identity, value/type coercion) and never touch pixels.
 * They live here so the engine owns the whole data model and the UI
 * (`@loadscript/workspace`) only renders it. The presentation half stayed in
 * the UI on purpose — the pixel/monospace-advance geometry constants, the
 * content-height and required-width meters, and the preview/label formatting
 * helpers are all rendering decisions.
 *
 * Everything in this module is total and deterministic: no-ops return the
 * INPUT (identity-preserving) so callers can cheaply bail out via `===` and
 * skip a re-render.
 */

// `isInvalid` marks "no value at all" for the string coercion, `numberEnsures`
// is the single documented number coercion (unary `+`, NaN/falsy → 0).
import { isInvalid, numberEnsures } from '@presource/core';
import { type NexusNodeValue, type NexusNodeValues, type NexusValueType } from './node';

// ── Row reordering (pure key splicing) ──────────────────────────────────────

/**
 * Splices `key` to `before`/`after` `target` inside a key list. Pure and
 * total: same key / unknown key / unknown target return the list UNCHANGED
 * (identity preserved — callers can cheaply bail via `===`); otherwise a new
 * array with exactly one element moved, all relative order otherwise intact.
 */
export const nexusReorderKeys = (keys: Array<string>, key: string, target: string, before: boolean): Array<string> => {
    if (key === target || !keys.includes(key) || !keys.includes(target)) return keys;
    const next = keys.filter((k) => k !== key);
    // Index within `next` (without the dragged key): insert before the target
    // or directly after it.
    next.splice(next.indexOf(target) + (before ? 0 : 1), 0, key);
    return next;
};

/**
 * Rebuilds a values record with ONE key moved (`nexusReorderKeys` on the key
 * order). Returns the SAME record (no rebuild) when the splice is a no-op.
 * Values are carried by reference — only key INSERTION ORDER changes, which
 * is the render order (JS records iterate string keys in insertion order).
 */
export const nexusReorderValues = (
    values: NexusNodeValues,
    key: string,
    target: string,
    before: boolean,
): NexusNodeValues => {
    const current = Object.keys(values);
    const keys = nexusReorderKeys(current, key, target, before);
    // No-op bail: nexusReorderKeys returned the identity array — keep the
    // original record (reference-stable for consumers holding it).
    if (keys === current) return values;
    const next: NexusNodeValues = {};
    for (const k of keys) next[k] = values[k];
    return next;
};

// ── Value key rename / auto-naming (pure record surgery) ────────────────────

/**
 * Rebuilds a record with ONE key renamed, preserving insertion order and
 * carrying every value by REFERENCE (mirrors `nexusReorderValues`' rebuild
 * contract). Total no-ops return the record UNCHANGED (identity bail):
 * same key, missing old key, or an already-TAKEN new key (the conflict
 * rule — a name must never collide with another key on the same record).
 */
// NOTE: this module is plain `.ts` (no JSX), so the generic parameter list
// needs no trailing comma — unlike the JSX file this helper came from.
export const nexusRenameKey = <V>(record: Record<string, V>, oldKey: string, nextKey: string): Record<string, V> => {
    if (oldKey === nextKey || !(oldKey in record) || nextKey in record) return record;
    const next: Record<string, V> = {};
    for (const k of Object.keys(record)) next[k === oldKey ? nextKey : k] = record[k];
    return next;
};

/**
 * Picks the first NON-CONFLICTING auto value key: `base`, then `${base}_2`,
 * `${base}_3`, ... — ('value' → 'value', 'value_2', 'value_3'). Deterministic
 * given a deterministic key list; the card footer's "+" button name source.
 */
export const nexusNewValueKey = (taken: Array<string>, base = 'value'): string => {
    if (!taken.includes(base)) return base;
    let index = 2;
    while (taken.includes(`${base}_${index}`)) index += 1;
    return `${base}_${index}`;
};

// ── Value type changing (badge dropdown) ────────────────────────────────────

/**
 * The deterministic value coercion applied when a row's type badge dropdown
 * retargets an entry to a new value kind:
 * - → any:     IDENTITY — 'any' takes anything and outputs anything, so the
 *              value passes through VERBATIM (even undefined stays
 *              undefined): retargeting to the wildcard never reinterprets.
 * - → string:  `String(value)`; null/undefined → '' (the card's edit-text
 *              rule); booleans render 'true'/'false'.
 * - → number:  `numberEnsures` (unary `+`; falsy/NaN → 0). Explicitly chosen
 *              over the edit-commit REJECT rule: a type change is a type-
 *              system reinterpretation, not a typo — every value needs SOME
 *              number. '42'→42, true→1, 'abc'→0.
 * - → boolean: `Boolean(value)` truthiness. CAVEAT: the STRING 'false' is
 *              non-empty → true (a naive parse would be a second-guess
 *              machine; truthiness is the documented, deterministic rule).
 * - → eval:    identical to → string (`String(value)`, null/undefined → ''):
 *              a script is stored as source TEXT, so retargeting to 'eval'
 *              reinterprets the current value as program source — evaluation
 *              happens only at resolution (`nexusNodeValueEval`, ./node.ts),
 *              never here.
 * - → select:  only offered when the entry already carries `options`; a
 *              value not in the list falls back to the FIRST option (a
 *              select's invariant is value ∈ options — the card enforces it on
 *              commit).
 */
export const nexusCoerceValueForType = (value: unknown, next: NexusValueType, entry: NexusNodeValue): unknown => {
    // any: the wildcard — no reinterpreting, the value stands as-is.
    if (next === 'any') return value;
    if (next === 'string') return isInvalid(value) ? '' : String(value);
    if (next === 'number') return numberEnsures(value);
    if (next === 'boolean') return Boolean(value);
    // eval: source text coercion — the script's own rule is the string rule.
    if (next === 'eval') return isInvalid(value) ? '' : String(value);
    // select
    const options = entry.options ?? [];
    return options.includes(value as string) ? value : options[0];
};

/**
 * The type choices a badge dropdown offers for an entry: every value kind —
 * the scalar kinds plus the 'any' wildcard (always offered, check-marked on
 * the row's EFFECTIVE type: an undeclared type IS 'any', so it is selectable
 * and re-selectable) — plus 'select' only when options exist.
 */
export const nexusValueTypeChoices = (entry: NexusNodeValue): Array<NexusValueType> => [
    'string',
    'number',
    'boolean',
    'eval',
    'any',
    ...((entry.options?.length ?? 0) > 0 ? (['select'] as Array<NexusValueType>) : []),
];
