import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FileStore } from './messages.ts';

/** Stands in for Google Drive, so Sorta can be tried and tested without an account. */
export function localFiles(root: string): FileStore {
  // A file's id is its own folder's name, so the id stays the same when it moves.
  async function locate(fileId: string): Promise<string> {
    const paths = await readdir(root, { recursive: true });
    const path = paths.find((candidate) => dirname(candidate).endsWith(fileId));
    if (!path) throw new Error(`No local file ${fileId}`);
    return join(root, path);
  }

  return {
    // A folder's id is its path.
    findFolder: async (path) => (existsSync(join(root, ...path)) ? join(...path) : undefined),
    makeFolder: async (path) => join(...path),
    async rename(id, name) {
      const folder = join(root, id);
      const from = existsSync(folder) ? folder : await locate(id);
      await rename(from, join(dirname(from), name));
    },
    async save(folder, file) {
      const fileId = randomUUID();
      await mkdir(join(root, folder, fileId), { recursive: true });
      await writeFile(join(root, folder, fileId, file.name.replaceAll('/', '-')), file.bytes);
      return fileId;
    },
    async move(fileId, folder) {
      const from = dirname(await locate(fileId));
      await mkdir(join(root, folder), { recursive: true });
      await rename(from, join(root, folder, fileId));
    },
    async remove(id) {
      const paths = await readdir(root, { recursive: true });
      const folder = paths.find((path) => path === id || basename(path) === id);
      if (folder) await rm(join(root, folder), { recursive: true });
    },
    async read(fileId) {
      return new Uint8Array(await readFile(await locate(fileId)));
    },
    link: (fileId) => pathToFileURL(join(root, fileId)).href,
  };
}
