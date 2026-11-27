/**
 * @presource/workspace — main barrel export.
 *
 * Re-exports the workspace discovery helpers (`./workspace`) and the nexus
 * node-flow engine (`./nexus`), so consumers can import the whole public
 * surface from the package root. The engine is UI-free by design:
 * `@loadscript/workspace` renders it.
 */
export * from './workspace';
export * from './nexus';
