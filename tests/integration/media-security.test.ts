import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { ImageDownloader } from '../../src/shared/image-downloader';
import { ImagePublishService } from '../../src/core/publishing/publish-image.service';
import { VideoPublishService } from '../../src/core/publishing/publish-video.service';
import { getConfig } from '../../src/shared/config';

test('ImageDownloader blocks loopback and private-network SSRF targets by default (issue #6)', async () => {
  const image = await readFile('tests/fixtures/Bert.jpg');
  let hitCount = 0;
  const server = createServer((_request, response) => {
    hitCount++;
    response.setHeader('content-type', 'image/jpeg');
    response.end(image);
  });
  const directory = await mkdtemp(join(tmpdir(), 'xhs-ssrf-'));
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert(address && typeof address !== 'string');
    const loopbackUrl = `http://127.0.0.1:${address.port}/secret.jpg`;

    const downloader = new ImageDownloader(directory);
    await assert.rejects(
      downloader.downloadImage(loopbackUrl),
      /private|loopback|blocked|not allowed/i
    );
    assert.equal(hitCount, 0, 'SSRF request must be blocked before contacting loopback server');

    for (const blockedUrl of [
      'http://localhost/internal.jpg',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/internal.png',
      'http://192.168.1.1/router.jpg',
      'http://[::1]/loopback.jpg',
      'http://[::ffff:127.0.0.1]/mapped.jpg',
    ]) {
      await assert.rejects(
        downloader.downloadImage(blockedUrl),
        /private|loopback|blocked|not allowed/i,
        `Expected ${blockedUrl} to be blocked`
      );
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('VideoPublishService and ImagePublishService reject path traversal outside workspace (issue #6)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'xhs-traversal-'));
  const workspace = join(root, 'workspace');
  await mkdir(workspace, { recursive: true });

  const outsideVideo = join(root, 'outside.mp4');
  const outsideImage = join(root, 'outside.jpg');
  await writeFile(outsideVideo, Buffer.from('fake-mp4-data'));
  await writeFile(outsideImage, await readFile('tests/fixtures/Bert.jpg'));

  const prevCwd = process.cwd();
  process.chdir(workspace);
  try {
    const config = getConfig();
    const relEscapeVideo = relative(workspace, outsideVideo); // ../outside.mp4
    const relEscapeImage = relative(workspace, outsideImage); // ../outside.jpg

    const videoService = new VideoPublishService(config);
    assert.throws(
      () =>
        (videoService as unknown as { validateAndResolveVideoPath(p: string): string })
          .validateAndResolveVideoPath(relEscapeVideo),
      /traversal|outside|allowed|escape/i
    );

    const imageService = new ImagePublishService(config);
    await assert.rejects(
      (imageService as unknown as { validateAndResolveImagePaths(p: string[]): Promise<string[]> })
        .validateAndResolveImagePaths([relEscapeImage]),
      /traversal|outside|allowed|escape/i
    );
  } finally {
    process.chdir(prevCwd);
    await rm(root, { recursive: true, force: true });
  }
});
