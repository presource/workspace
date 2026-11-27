// @vitest-environment node
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findWorkspaceRoot } from '@presource/workspace';

// Fixtures live under the repo-root Temp/ directory (root AGENTS.md scratch
// policy) rather than the OS temp directory. The package is five levels below
// the repo root: src/workspace -> src -> workspace -> presource -> packages.
const REPO_ROOT = join(import.meta.dirname, '../../../../..');
const SCRATCH_ROOT = join(REPO_ROOT, 'Temp', 'presource-workspace');
const FIXTURE_ROOT = join(SCRATCH_ROOT, `${process.pid}-${Date.now()}`);

beforeAll(() => {
    mkdirSync(join(FIXTURE_ROOT, 'packages', 'example'), { recursive: true });
    mkdirSync(join(FIXTURE_ROOT, 'plain'), { recursive: true });

    writeFileSync(
        join(FIXTURE_ROOT, 'package.json'),
        JSON.stringify({ name: 'fixture-root', workspaces: ['packages/*'] })
    );
    writeFileSync(
        join(FIXTURE_ROOT, 'packages', 'example', 'package.json'),
        JSON.stringify({ name: 'example', version: '1.0.0' })
    );
    // A package.json WITHOUT a workspaces field must not stop the upward walk.
    writeFileSync(
        join(FIXTURE_ROOT, 'plain', 'package.json'),
        JSON.stringify({ name: 'plain', version: '1.0.0' })
    );
});

afterAll(() => {
    rmSync(FIXTURE_ROOT, { recursive: true, force: true });
});

describe('findWorkspaceRoot', () => {
    it('returns the workspace root when started there', () => {
        expect(findWorkspaceRoot(FIXTURE_ROOT)).toBe(FIXTURE_ROOT);
    });

    it('walks up from a nested package', () => {
        expect(findWorkspaceRoot(join(FIXTURE_ROOT, 'packages', 'example'))).toBe(FIXTURE_ROOT);
    });

    it('skips package.json files without a workspaces field', () => {
        expect(findWorkspaceRoot(join(FIXTURE_ROOT, 'plain'))).toBe(FIXTURE_ROOT);
    });
});
