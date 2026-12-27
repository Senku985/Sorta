import { afterEach, expect, test, vi } from 'vitest';
import { googleDrive } from '../src/google-drive.ts';

afterEach(() => vi.unstubAllGlobals());

/** A tiny stand-in for Google that remembers what was asked of it. */
function fakeGoogle() {
  const folders: { id: string; name: string; parent: string }[] = [];
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (input: string, options: RequestInit = {}) => {
    const url = new URL(input);
    const method = options.method ?? 'GET';
    requests.push(`${method} ${url.pathname}`);

    if (url.pathname === '/token') return Response.json({ access_token: 't', expires_in: 3600 });
    if (url.pathname.startsWith('/upload')) {
      return new Response(null, { headers: { location: 'https://upload.test/session' } });
    }
    if (url.hostname === 'upload.test') return Response.json({ id: 'file-1' });
    if (method === 'POST') {
      const { name, parents } = JSON.parse(String(options.body));
      const folder = { id: `folder-${folders.length + 1}`, name, parent: parents[0] };
      folders.push(folder);
      return Response.json(folder);
    }
    const query = url.searchParams.get('q');
    if (query) {
      const found = folders.filter(
        (f) => query.includes(`name = '${f.name}'`) && query.includes(`'${f.parent}' in parents`),
      );
      return Response.json({ files: found });
    }
    return Response.json({ parents: ['folder-2'] });
  });
  return { folders, requests };
}

const login = { clientId: 'a', clientSecret: 'b', refreshToken: 'c' };
const file = { name: 'a.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([1]) };

test('makes each folder once and logs in once', async () => {
  const google = fakeGoogle();
  const drive = googleDrive(login);
  expect(await drive.save('GET209', file)).toBe('file-1');
  await drive.save('GET209', file);

  expect(google.folders.map((f) => [f.name, f.parent])).toEqual([
    ['Sorta', 'root'],
    ['GET209', 'folder-1'],
  ]);
  expect(google.requests.filter((r) => r === 'POST /token')).toHaveLength(1);
});

test('moving creates the new folder and leaves the old one', async () => {
  const google = fakeGoogle();
  const drive = googleDrive(login);
  await drive.save('GET209', file);
  await drive.move('file-1', 'GET207');
  expect(google.folders.at(-1)?.name).toBe('GET207');
  expect(google.requests.at(-1)).toBe('PATCH /drive/v3/files/file-1');
});

test('deleting is fine with a file that is already gone, but not with other errors', async () => {
  const failWith = (status: number) =>
    vi.stubGlobal('fetch', async (url: string) =>
      url.endsWith('/token')
        ? Response.json({ access_token: 't', expires_in: 3600 })
        : new Response('no', { status }),
    );
  failWith(404);
  await expect(googleDrive(login).remove('file-1')).resolves.toBeUndefined();
  failWith(500);
  await expect(googleDrive(login).remove('file-1')).rejects.toThrow('Drive said 500');
});
