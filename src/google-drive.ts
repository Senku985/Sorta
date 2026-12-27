import { setTimeout as sleep } from 'node:timers/promises';
import type { FileStore } from './messages.ts';

const FILES = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const ROOT_FOLDER = 'Sorta';
const MAX_ATTEMPTS = 4;

export type GoogleLogin = { clientId: string; clientSecret: string; refreshToken: string };

class DriveError extends Error {
  readonly status: number;
  constructor(status: number, details: string) {
    super(`Drive said ${status}: ${details}`);
    this.status = status;
  }
}

/**
 * Keeps files in the owner's Drive as Sorta/<category>/<file>, or
 * Sorta/<category>/<inner category>/<file>.
 *
 * The app only asks for Google's "drive.file" permission, so it can see the
 * files it created and nothing else in the Drive.
 */
export function googleDrive(login: GoogleLogin): FileStore {
  let token = { value: '', expiresAt: 0 };

  async function accessToken(): Promise<string> {
    if (Date.now() < token.expiresAt) return token.value;
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: login.clientId,
        client_secret: login.clientSecret,
        refresh_token: login.refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    if (!response.ok) {
      throw new Error(`Google login failed (${response.status}). Run: npm run google:login`);
    }
    const body = (await response.json()) as { access_token: string; expires_in: number };
    // Renew a minute early, so a token never runs out halfway through a request.
    token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in - 60) * 1000 };
    return token.value;
  }

  async function call(url: string, options: RequestInit = {}): Promise<Response> {
    const headers = new Headers(options.headers);
    headers.set('authorization', `Bearer ${await accessToken()}`);
    // Google limits how fast an app may write, so slow down and retry when it says so.
    for (let attempt = 1; ; attempt += 1) {
      const response = await fetch(url, { ...options, headers });
      if (response.ok) return response;
      const details = await response.text();
      const isTooFast = response.status === 429 || /rateLimitExceeded/i.test(details);
      if (!isTooFast || attempt === MAX_ATTEMPTS) throw new DriveError(response.status, details);
      await sleep(500 * 2 ** attempt);
    }
  }

  /** Undefined if the file is gone. */
  async function callIfThere(url: string, options?: RequestInit): Promise<Response | undefined> {
    try {
      return await call(url, options);
    } catch (error) {
      if (error instanceof DriveError && error.status === 404) return undefined;
      throw error;
    }
  }

  const json = (method: string, body: object): RequestInit => ({
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  async function findFolder(name: string, parentId: string): Promise<string | undefined> {
    const quoted = name.replace(/[\\']/g, '\\$&');
    const q = `name = '${quoted}' and '${parentId}' in parents and mimeType = '${FOLDER_TYPE}' and trashed = false`;
    const search = await call(`${FILES}?${new URLSearchParams({ q, fields: 'files(id)' })}`);
    const [found] = ((await search.json()) as { files: { id: string }[] }).files;
    return found?.id;
  }

  async function findOrCreateFolder(name: string, parentId: string): Promise<string> {
    const found = await findFolder(name, parentId);
    if (found) return found;

    const created = await call(
      FILES,
      json('POST', { name, mimeType: FOLDER_TYPE, parents: [parentId] }),
    );
    return ((await created.json()) as { id: string }).id;
  }

  return {
    async findFolder(path) {
      let folderId: string | undefined = 'root';
      for (const name of [ROOT_FOLDER, ...path]) {
        folderId = await findFolder(name, folderId);
        if (!folderId) return undefined;
      }
      return folderId;
    },

    async makeFolder(path) {
      let folderId = 'root';
      for (const name of [ROOT_FOLDER, ...path]) {
        folderId = await findOrCreateFolder(name, folderId);
      }
      return folderId;
    },

    async rename(id, name) {
      await callIfThere(`${FILES}/${id}`, json('PATCH', { name }));
    },

    async save(folderId, file) {
      // Two steps, as Drive requires for files over 5 MB: describe it, then send it.
      const session = await call(
        `${UPLOAD}?uploadType=resumable`,
        json('POST', { name: file.name, mimeType: file.mimeType, parents: [folderId] }),
      );
      const uploadUrl = session.headers.get('location');
      if (!uploadUrl) throw new Error('Drive did not say where to upload the file');
      const uploaded = await call(uploadUrl, { method: 'PUT', body: file.bytes });
      return ((await uploaded.json()) as { id: string }).id;
    },

    async move(fileId, folderId) {
      const file = await callIfThere(`${FILES}/${fileId}?fields=parents`);
      if (!file) return;
      const { parents = [] } = (await file.json()) as { parents?: string[] };
      if (parents.includes(folderId)) return;
      const change = new URLSearchParams({
        addParents: folderId,
        removeParents: parents.join(','),
      });
      await call(`${FILES}/${fileId}?${change}`, json('PATCH', {}));
    },

    // Goes to Drive's trash, where it can be restored for 30 days.
    async remove(id) {
      await callIfThere(`${FILES}/${id}`, json('PATCH', { trashed: true }));
    },

    // "trashed" is also true for a file whose folder is in the trash.
    async exists(fileId) {
      const file = await callIfThere(`${FILES}/${fileId}?fields=trashed`);
      return file ? !((await file.json()) as { trashed: boolean }).trashed : false;
    },

    async read(fileId) {
      const response = await call(`${FILES}/${fileId}?alt=media`);
      return new Uint8Array(await response.arrayBuffer());
    },

    link: (fileId) => `https://drive.google.com/file/d/${fileId}/view`,
  };
}
