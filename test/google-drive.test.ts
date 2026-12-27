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
  expect(await drive.findFolder(['GET209'])).toBeUndefined();
  const folder = await drive.makeFolder(['GET209']);
  expect(await drive.makeFolder(['GET209'])).toBe(folder);
  expect(await drive.findFolder(['GET209'])).toBe(folder);
  expect(await drive.save(folder, file)).toBe('file-1');

  expect(google.folders.map((f) => [f.name, f.parent])).toEqual([
    ['Sorta', 'root'],
    ['GET209', 'folder-1'],
  ]);
  expect(google.requests.filter((r) => r === 'POST /token')).toHaveLength(1);
});

test('makes a folder inside a folder', async () => {
  const google = fakeGoogle();
  const drive = googleDrive(login);
  const repairs = await drive.makeFolder(['Home', 'Repairs']);
  await drive.makeFolder(['Home']);
  expect(google.folders.map((f) => [f.name, f.parent])).toEqual([
    ['Sorta', 'root'],
    ['Home', 'folder-1'],
    ['Repairs', 'folder-2'],
  ]);
  expect(await drive.findFolder(['Home', 'Repairs'])).toBe(repairs);
  await drive.rename(repairs, 'Painting');
  expect(google.requests.at(-1)).toBe(`PATCH /drive/v3/files/${repairs}`);
});

test('moves a file, unless it is already there', async () => {
  const google = fakeGoogle();
  const drive = googleDrive(login);
  await drive.move('file-1', 'folder-3');
  expect(google.requests.at(-1)).toBe('PATCH /drive/v3/files/file-1');
  await drive.move('file-1', 'folder-2');
  expect(google.requests.at(-1)).toBe('GET /drive/v3/files/file-1');
});

test('slows down when Google says it is going too fast', async () => {
  let calls = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/token')) return Response.json({ access_token: 't', expires_in: 3600 });
    calls += 1;
    return calls === 1
      ? new Response('{"reason": "userRateLimitExceeded"}', { status: 403 })
      : Response.json({});
  });
  await googleDrive(login).remove('file-1');
  expect(calls).toBe(2);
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
  await expect(googleDrive(login).move('file-1', 'folder-1')).resolves.toBeUndefined();
  expect(await googleDrive(login).exists('file-1')).toBe(false);
  failWith(500);
  await expect(googleDrive(login).remove('file-1')).rejects.toThrow('Drive said 500');
  await expect(googleDrive(login).exists('file-1')).rejects.toThrow('Drive said 500');
});
