// Where the source to X-ray comes from: a directory on disk, or a public GitHub repository
// fetched as a tarball and read in memory (no git binary, nothing written to disk).

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '.svelte-kit', 'coverage', 'vendor',
  'target', '__pycache__', '.venv', 'venv', 'env', '.cache', '.turbo', '.idea', '.vscode', 'bower_components', 'tmp', '.devtools',
  '.gradle', 'Pods', '.terraform', 'storybook-static', '.parcel-cache', '.output', 'public/build', 'data']);

export const SOURCE_EXT = new Set(['.html', '.htm', '.vue', '.svelte', '.jsx', '.tsx', '.astro', '.ejs', '.hbs', '.handlebars',
  '.mustache', '.erb', '.php', '.twig', '.jinja', '.jinja2', '.j2', '.njk', '.liquid', '.cshtml', '.razor',
  '.js', '.mjs', '.cjs', '.ts', '.py', '.rb', '.go', '.java', '.kt', '.cs', '.rs', '.ex', '.exs', '.scala']);
const MANIFESTS = new Set(['package.json', 'requirements.txt', 'pyproject.toml', 'Gemfile', 'composer.json', 'go.mod', 'pom.xml', 'build.gradle']);

const MAX_FILE = 400 * 1024;
const MAX_FILES = 4000;
const MAX_TOTAL = 24 * 1024 * 1024;

function wanted(rel) {
  const base = path.posix.basename(rel);
  if (MANIFESTS.has(base)) return true;
  if (/\.min\.(?:js|css)$|\.d\.ts$|\.map$|-lock\.|\.lock$/.test(base)) return false;
  return SOURCE_EXT.has(path.posix.extname(base).toLowerCase());
}

function ignored(rel, ignore) {
  const parts = rel.split('/');
  for (const p of parts) if (SKIP_DIRS.has(p)) return true;
  return ignore.some((pat) => rel === pat || rel.startsWith(pat.replace(/\/+$/, '') + '/'));
}

/** Read the source files under a directory. Returns [{ path, content }], paths relative and '/'-separated. */
export function readDirectory(root, { ignore = [] } = {}) {
  const out = [];
  let total = 0;
  const walk = (dir, rel) => {
    if (out.length >= MAX_FILES || total >= MAX_TOTAL) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.name.startsWith('.') && e.name !== '.') { if (e.isDirectory()) continue; }
      if (ignored(childRel, ignore)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, childRel);
      else if (e.isFile() && wanted(childRel)) {
        let stat;
        try { stat = fs.statSync(full); } catch { continue; }
        if (stat.size > MAX_FILE) continue;
        if (out.length >= MAX_FILES || total + stat.size > MAX_TOTAL) return;
        try {
          const content = fs.readFileSync(full, 'utf8');
          if (content.includes('\u0000')) continue;
          out.push({ path: childRel, content });
          total += stat.size;
        } catch { /* unreadable file */ }
      }
    }
  };
  walk(root, '');
  return out;
}

/** "owner/repo", a github.com URL, or a URL with /tree/<ref>/<subdir>. */
export function parseGitHub(input) {
  const s = String(input || '').trim().replace(/\.git$/, '');
  let m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)(?:\/(?:tree|blob)\/([^/]+)(?:\/(.*))?)?\/?$/.exec(s);
  if (!m) m = /^([\w.-]+)\/([\w.-]+)$/.exec(s);
  if (!m) return null;
  return { owner: m[1], repo: m[2], ref: m[3] || '', subdir: (m[4] || '').replace(/\/+$/, '') };
}

/** Minimal tar reader (ustar + pax + GNU long names): yields { name, data } for regular files. */
export function* untar(buffer) {
  let offset = 0;
  let longName = null;
  let paxPath = null;
  const str = (start, len) => {
    const end = buffer.indexOf(0, start);
    return buffer.toString('utf8', start, Math.min(end === -1 ? start + len : end, start + len));
  };
  while (offset + 512 <= buffer.length) {
    const name = str(offset, 100);
    if (!name && buffer[offset] === 0) break;
    const size = parseInt(str(offset + 124, 12).trim() || '0', 8) || 0;
    const type = String.fromCharCode(buffer[offset + 156] || 48);
    const prefix = str(offset + 345, 155);
    const dataStart = offset + 512;
    const data = buffer.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = data.toString('utf8').replace(/\0+$/, ''); continue; }
    if (type === 'x') {
      const m = /\d+ path=([^\n]+)\n/.exec(data.toString('utf8'));
      if (m) paxPath = m[1];
      continue;
    }
    if (type === 'g') continue;
    const full = paxPath || longName || (prefix ? `${prefix}/${name}` : name);
    paxPath = null;
    longName = null;
    if (type === '0' || type === '\0') yield { name: full, data };
  }
}

/** Download a public GitHub repository and return its source files. */
export async function readGitHub(input, { fetchImpl = fetch } = {}) {
  const gh = parseGitHub(input);
  if (!gh) throw Object.assign(new Error('That does not look like a GitHub repository (use https://github.com/owner/repo)'), { status: 400 });
  const refs = gh.ref ? [gh.ref] : ['HEAD', 'main', 'master'];
  let buffer = null;
  let lastStatus = 0;
  for (const ref of refs) {
    const res = await fetchImpl(`https://codeload.github.com/${gh.owner}/${gh.repo}/tar.gz/${encodeURIComponent(ref)}`, {
      headers: { 'user-agent': 'expect-xray' }, signal: AbortSignal.timeout(45000)
    });
    lastStatus = res.status;
    if (!res.ok) continue;
    const ab = await res.arrayBuffer();
    if (ab.byteLength > 80 * 1024 * 1024) throw Object.assign(new Error('That repository is too large to scan here (over 80 MB compressed)'), { status: 413 });
    buffer = Buffer.from(ab);
    gh.ref = ref;
    break;
  }
  if (!buffer) {
    throw Object.assign(new Error(lastStatus === 404
      ? `GitHub has no public repository ${gh.owner}/${gh.repo}${gh.ref ? ` at ${gh.ref}` : ''}`
      : `GitHub returned ${lastStatus || 'no response'} for ${gh.owner}/${gh.repo}`), { status: 502 });
  }
  const tar = zlib.gunzipSync(buffer);
  const files = [];
  let total = 0;
  for (const entry of untar(tar)) {
    // Entries are "<repo>-<sha>/path"; drop that first segment.
    const rel = entry.name.split('/').slice(1).join('/');
    if (!rel) continue;
    if (gh.subdir && !(rel === gh.subdir || rel.startsWith(gh.subdir + '/'))) continue;
    const local = gh.subdir ? rel.slice(gh.subdir.length + 1) : rel;
    if (!local || ignored(local, []) || !wanted(local)) continue;
    if (entry.data.length > MAX_FILE || files.length >= MAX_FILES || total + entry.data.length > MAX_TOTAL) continue;
    const content = entry.data.toString('utf8');
    if (content.includes('\u0000')) continue;
    files.push({ path: local, content });
    total += entry.data.length;
  }
  return { files, name: `${gh.owner}/${gh.repo}${gh.subdir ? `/${gh.subdir}` : ''}`, ref: gh.ref, url: `https://github.com/${gh.owner}/${gh.repo}`, repo: `${gh.owner}/${gh.repo}` };
}
