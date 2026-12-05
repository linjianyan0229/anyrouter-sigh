import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

export async function readJson(file, fallback = null) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

export async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o644 });
  await rename(temporary, file);
}

export const updateBusyStates = ['queued', 'downloading', 'installing', 'restarting', 'verifying', 'rolling-back'];

export async function updateJob(directory, job, changes) {
  Object.assign(job, changes, { updatedAt: new Date().toISOString() });
  await writeJson(path.join(directory, 'update-job.json'), job);
}
