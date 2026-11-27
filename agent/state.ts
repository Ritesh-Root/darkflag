// darkflag's own files (.darkflag/findings.json, .darkflag/audit.log). A scanned repo is
// untrusted, so never follow a symlink planted at these paths.
import { appendFileSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';

export const STATE_DIR = '.darkflag';

function lstat(path: string) {
  try {
    return lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

function target(name: string): string {
  const dir = lstat(STATE_DIR);
  if (!dir) mkdirSync(STATE_DIR);
  else if (dir.isSymbolicLink() || !dir.isDirectory()) throw new Error(`${STATE_DIR} must be a real directory, not a link`);
  const path = `${STATE_DIR}/${name}`;
  if (lstat(path)?.isSymbolicLink()) throw new Error(`${path} is a symlink; refusing to write through it`);
  return path;
}

export function writeState(name: string, data: string): void {
  writeFileSync(target(name), data);
}

export function appendState(name: string, data: string): void {
  appendFileSync(target(name), data);
}
