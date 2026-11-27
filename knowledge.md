# @presource/workspace Knowledge

Workspace discovery helpers for the presource ecosystem.

> **Last verified:** 2026-11-27
> **Package name:** `@presource/workspace`
> **Dependencies:** None (Node built-ins only)

---

## How to Update This File

1. Read `src/index.ts` to find current exports
2. Verify function signatures against source files
3. Update the "Last verified" date

---

## Index

### Workspace Root
- [findWorkspaceRoot](#findworkspaceroot) — Find the nearest package.json that declares workspaces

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
