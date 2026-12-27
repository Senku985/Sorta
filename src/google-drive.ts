import type { FileStore } from './messages.ts';

const FILES = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const ROOT_FOLDER = 'Sorta';

export type GoogleLogin = { clientId: string; clientSecret: string; refreshToken: string };

class DriveError extends Error {
  readonly status: number;
  constructor(status: number, details: string) {
    super(`Drive said ${status}: ${details}`);
    this.status = status;
  }
}

/**
 * Keeps files in the owner's Drive as Sorta/<category>/<file>.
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
    const response = await fetch(url, { ...options, headers });
    if (!response.ok) throw new DriveError(response.status, await response.text());
    return response;
  }

  const json = (method: string, body: object): RequestInit => ({
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  async function findOrCreateFolder(name: string, parentId: string): Promise<string> {
    const quoted = name.replace(/[\\']/g, '\\$&');
    const q = `name = '${quoted}' and '${parentId}' in parents and mimeType = '${FOLDER_TYPE}' and trashed = false`;
    const search = await call(`${FILES}?${new URLSearchParams({ q, fields: 'files(id)' })}`);
    const [found] = ((await search.json()) as { files: { id: string }[] }).files;
    if (found) return found.id;

    const created = await call(
      FILES,
      json('POST', { name, mimeType: FOLDER_TYPE, parents: [parentId] }),
    );
    return ((await created.json()) as { id: string }).id;
  }

  async function categoryFolder(name: string): Promise<string> {
    return findOrCreateFolder(name, await findOrCreateFolder(ROOT_FOLDER, 'root'));
  }

  return {
    async save(folder, file) {
      const parents = [await categoryFolder(folder)];
      // Two steps, as Drive requires for files over 5 MB: describe it, then send it.
      const session = await call(
        `${UPLOAD}?uploadType=resumable`,
        json('POST', { name: file.name, mimeType: file.mimeType, parents }),
      );
      const uploadUrl = session.headers.get('location');
      if (!uploadUrl) throw new Error('Drive did not say where to upload the file');
      const uploaded = await call(uploadUrl, { method: 'PUT', body: file.bytes });
      return ((await uploaded.json()) as { id: string }).id;
    },

    async move(fileId, folder) {
      const file = await call(`${FILES}/${fileId}?fields=parents`);
      const { parents = [] } = (await file.json()) as { parents?: string[] };
      const change = new URLSearchParams({
        addParents: await categoryFolder(folder),
        removeParents: parents.join(','),
      });
      await call(`${FILES}/${fileId}?${change}`, json('PATCH', {}));
    },

    // Goes to Drive's trash, where it can be restored for 30 days.
    async remove(fileId) {
      try {
        await call(`${FILES}/${fileId}`, json('PATCH', { trashed: true }));
      } catch (error) {
        const isGone = error instanceof DriveError && error.status === 404;
        if (!isGone) throw error;
      }
    },

    async read(fileId) {
      const response = await call(`${FILES}/${fileId}?alt=media`);
      return new Uint8Array(await response.arrayBuffer());
    },

    link: (fileId) => `https://drive.google.com/file/d/${fileId}/view`,
  };
}
