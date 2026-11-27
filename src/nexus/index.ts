/**
 * Nexus engine area.
 *
 * Barrel for the node-flow engine: the node factory + inheritance model
 * (`node`), the node collection (`tree`), the tree → canvas flow adapter and
 * its renderer-contract shapes (`flow`), the node clipboard (`clipboard`), the
 * pure value-editing helpers (`editing`) and the canvas ↔ card contract types
 * (`bridge`). Every symbol is re-exported by the package root barrel, so
 * `@loadscript/workspace` (the UI) imports the whole engine from
 * `@presource/workspace`.
 */
export * from './node';
export * from './tree';
export * from './flow';
export * from './clipboard';
export * from './editing';
export * from './bridge';
