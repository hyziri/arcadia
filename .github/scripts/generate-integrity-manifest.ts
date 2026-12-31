/**
 * Generates a deterministic SHA-256 integrity manifest for the SvelteKit `build/` directory.
 *
 * Reads `GIT_SHA` from the environment, walks `build/` in codepoint order to hash every
 * emitted file, and writes `integrity-manifest.json` both inside `build/` (for deployment)
 * and at the workspace root (for standalone artifact upload and attestation).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

interface IntegrityManifest {
	schemaVersion: 1;
	gitSha: string;
	builtAt: string;
	files: Record<string, string>;
}

/** Recursively collects SHA-256 hex digests for all files under `dir`, keyed by POSIX path relative to `root`. */
function walkFiles(dir: string, root: string, files: Record<string, string>): void {
	const entries = fs
		.readdirSync(dir, { withFileTypes: true })
		.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

	for (const entry of entries) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			walkFiles(fullPath, root, files);
		} else if (entry.isFile()) {
			const relPath = path.relative(root, fullPath).split(path.sep).join('/');
			files[relPath] = crypto
				.createHash('sha256')
				.update(fs.readFileSync(fullPath))
				.digest('hex');
		}
	}
}

/** Validates `GIT_SHA`, generates the manifest for `build/`, and writes both output files. */
function main(): void {
	const gitSha = process.env.GIT_SHA;
	if (gitSha === undefined || gitSha === '') {
		throw new Error('GIT_SHA environment variable is required');
	}

	const buildRoot = path.resolve('build');
	const files: Record<string, string> = {};
	walkFiles(buildRoot, buildRoot, files);

	const manifest: IntegrityManifest = {
		schemaVersion: 1,
		gitSha,
		builtAt: new Date().toISOString(),
		files
	};

	const json = `${JSON.stringify(manifest, null, 2)}\n`;
	fs.writeFileSync(path.join(buildRoot, 'integrity-manifest.json'), json);
	fs.writeFileSync('integrity-manifest.json', json);
}

main();
