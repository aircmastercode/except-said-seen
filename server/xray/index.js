// Repo X-ray: scan a codebase into an AppMap.

import fs from 'node:fs';
import path from 'node:path';
import { readDirectory, readGitHub, parseGitHub } from './files.js';
import { AppMap } from './appmap.js';

export { AppMap } from './appmap.js';

/** Scan a directory on this machine (or inside the container). */
export function scanLocal(dir, { name, ignore } = {}) {
  const root = path.resolve(dir);
  let stat;
  try { stat = fs.statSync(root); } catch { stat = null; }
  if (!stat || !stat.isDirectory()) {
    throw Object.assign(new Error(`${dir} is not a directory EXPECT can read. Inside Docker, mount your project and use the path inside the container.`), { status: 400 });
  }
  const files = readDirectory(root, { ignore });
  if (!files.length) throw Object.assign(new Error(`No source files found in ${dir}`), { status: 400 });
  return new AppMap(files, { name: name || path.basename(root), source: { type: 'local', path: dir } });
}

/** Scan a public GitHub repository. */
export async function scanGitHub(input, opts = {}) {
  const got = await readGitHub(input, opts);
  if (!got.files.length) throw Object.assign(new Error(`No source files found in ${got.name}`), { status: 400 });
  return new AppMap(got.files, { name: got.name, source: { type: 'github', url: got.url, repo: got.repo, ref: got.ref } });
}

/** A GitHub URL / owner/repo, or a local path. */
export async function scanSource(source, opts = {}) {
  const s = String(source || '').trim();
  if (!s) throw Object.assign(new Error('Give a GitHub repository URL or a folder path'), { status: 400 });
  if (/^https?:\/\//.test(s) || (parseGitHub(s) && !fs.existsSync(s))) return scanGitHub(s, opts);
  return scanLocal(s, opts);
}
