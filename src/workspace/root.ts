// Workspace discovery: locate the nearest package.json that declares the
// `workspaces` field, starting from a directory and walking towards the
// filesystem root.
import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';

/**
 * The subset of a package.json manifest that identifies a workspace root.
 * npm and Yarn both accept either an array of globs or an object with a
 * `packages` array.
 */
export interface WorkspaceManifest {
    workspaces?: string[] | { packages?: string[] };
}

/**
 * Absolute path of the nearest directory at or above `start` whose
 * package.json declares a `workspaces` field.
 *
 * Returns `undefined` when the filesystem root is reached without finding
 * one. The search starts at `start` itself, so passing the workspace root
 * returns that same path.
 */
export const findWorkspaceRoot = (start: string = process.cwd()): string | undefined => {
    let current = start;

    while (true) {
        const manifestPath = join(current, 'package.json');

        if (existsSync(manifestPath)) {
            const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as WorkspaceManifest;

            if (manifest.workspaces !== undefined) {
                return current;
            }
        }

        const parent = dirname(current);

        // Reaching the filesystem root means no workspace manifest was found.
        if (parent === current) {
            return undefined;
        }

        current = parent;
    }
};
