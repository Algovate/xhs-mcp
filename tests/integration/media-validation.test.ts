import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ImageDownloader } from '../../src/shared/image-downloader';
import { assertTitleWidthValid, validateTitleWidth } from '../../src/shared/title-validator';

test('production downloader fetches and caches an image from a local HTTP server', async () => {
  const image = await readFile('tests/fixtures/Bert.jpg');
  let downloads = 0;
  const server = createServer((request, response) => {
    if (request.url === '/note.jpg') {
      downloads++;
      response.setHeader('content-type', 'image/jpeg');
      response.end(image);
    } else {
      response.writeHead(404).end();
    }
  });
  const directory = await mkdtemp(join(tmpdir(), 'xhs-media-'));
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const downloader = new ImageDownloader(directory, 30000, 10 * 1024 * 1024, true);
    const first = await downloader.downloadImage(base + '/note.jpg');
    assert.equal(first.cached, false);
    assert.deepEqual(await readFile(first.localPath), image);
    const cached = await downloader.downloadImage(base + '/note.jpg');
    assert.equal(cached.cached, true);
    assert.equal(cached.localPath, first.localPath);
    assert.equal(downloads, 1);
    await assert.rejects(downloader.downloadImage(base + '/missing.jpg'), /404/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('production title validation applies the 40-unit display limit to CJK and ASCII', () => {
  assert.deepEqual(validateTitleWidth('Hello世界'), { valid: true, width: 9, maxWidth: 40 });
  assert.equal(validateTitleWidth('中'.repeat(20)).valid, true);
  assert.equal(validateTitleWidth('中'.repeat(21)).width, 42);
  assert.throws(() => assertTitleWidthValid('字'.repeat(21)), /42 units/);
  assert.equal(validateTitleWidth('').valid, false);
});
