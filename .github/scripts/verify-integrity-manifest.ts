/**
 * Validates attested `integrity-manifest.json` files pre-deploy and against live HTTPS endpoints.
 *
 * Supports `--pre-deploy <manifestPath> <expectedSha>` to verify manifest schema, `gitSha`,
 * and required entrypoints before extraction, and `--live <manifestPath> <expectedSha> <baseUrl>`
 * to fetch `index.html` and `service-worker.js` over TLS 1.3 and assert their SHA-256 digests.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';

interface IntegrityManifest {
	schemaVersion: 1;
	gitSha: string;
	builtAt: string;
	files: Record<string, string>;
}

const REQUIRED_LIVE_FILES = ['index.html', 'service-worker.js'] as const;

/** Type guard narrowing unknown JSON values to plain key-value records. */
function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads and validates the structure and SHA-256 hex digests of an integrity manifest file. */
function parseManifest(manifestPath: string): IntegrityManifest {
	const raw: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
	if (!isRecord(raw)) {
		throw new Error('Integrity manifest must be a JSON object');
	}
	if (raw.schemaVersion !== 1) {
		throw new Error(
			`Unsupported integrity manifest schemaVersion: ${String(raw.schemaVersion)}`
		);
	}
	if (typeof raw.gitSha !== 'string' || raw.gitSha === '') {
		throw new Error('Integrity manifest missing valid gitSha');
	}
	if (typeof raw.builtAt !== 'string' || raw.builtAt === '') {
		throw new Error('Integrity manifest missing valid builtAt');
	}
	if (!isRecord(raw.files)) {
		throw new Error('Integrity manifest missing files map');
	}

	const files: Record<string, string> = {};
	for (const [key, digest] of Object.entries(raw.files)) {
		if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
			throw new Error(`Invalid SHA-256 digest for ${key}`);
		}
		files[key] = digest;
	}

	return {
		schemaVersion: 1,
		gitSha: raw.gitSha,
		builtAt: raw.builtAt,
		files
	};
}

/** Asserts the manifest matches `expectedSha` and contains all required live entrypoints. */
function validateManifest(manifestPath: string, expectedSha: string): IntegrityManifest {
	const manifest = parseManifest(manifestPath);
	if (manifest.gitSha !== expectedSha) {
		throw new Error(`gitSha mismatch: expected ${expectedSha}, got ${manifest.gitSha}`);
	}
	for (const file of REQUIRED_LIVE_FILES) {
		if (!(file in manifest.files)) {
			throw new Error(`Missing required file in manifest: ${file}`);
		}
	}
	return manifest;
}

/** Fetches required entrypoints over TLS 1.3 and verifies their SHA-256 digests against the manifest. */
function verifyLive(manifestPath: string, expectedSha: string, baseUrl: string): void {
	const manifest = validateManifest(manifestPath, expectedSha);
	const normalizedBase = baseUrl.replace(/\/+$/, '');

	for (const file of REQUIRED_LIVE_FILES) {
		const expectedHash = manifest.files[file];
		const body = execFileSync('curl', [
			'-fsS',
			'--tlsv1.3',
			'--max-time',
			'15',
			'--retry',
			'3',
			'--retry-delay',
			'2',
			`${normalizedBase}/${file}`
		]);
		const actualHash = crypto.createHash('sha256').update(body).digest('hex');
		if (actualHash !== expectedHash) {
			throw new Error(
				`Integrity mismatch for ${file}: expected ${expectedHash}, got ${actualHash}`
			);
		}
	}
}

/** CLI entrypoint dispatching `--pre-deploy` and `--live` verification modes. */
function main(): void {
	const [, , mode, manifestPath, expectedSha, baseUrl] = process.argv;
	if (manifestPath === undefined || expectedSha === undefined) {
		throw new Error(
			'Usage: verify-integrity-manifest.ts <--pre-deploy|--live> <manifestPath> <expectedSha> [baseUrl]'
		);
	}

	if (mode === '--pre-deploy') {
		validateManifest(manifestPath, expectedSha);
		return;
	}

	if (mode === '--live') {
		if (baseUrl === undefined || baseUrl === '') {
			throw new Error('--live mode requires <baseUrl>');
		}
		verifyLive(manifestPath, expectedSha, baseUrl);
		return;
	}

	throw new Error(`Unknown mode: ${String(mode)}`);
}

main();
