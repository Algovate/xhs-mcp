# Tests

This directory contains test scripts and fixtures for xhs-mcp.

## Running tests

```bash
npm test
npx tsx --test tests/integration/media-validation.test.ts
```

The media tests import the production image downloader and title validator. The downloader serves a local JPEG fixture over loopback and verifies the saved image, cache hit and HTTP failure. Title tests verify the display-width limit for CJK and ASCII.

## Browser tests

- `search-readiness.test.ts` covers fresh search responses, filter combinations, sort-only refreshes, competing requests, updated note metadata, errors, and navigation interruptions.
- `feed-comments.test.ts` covers top-level limits, hidden end markers, closed comments, stalled loading, and detail calls without a limit.
- `publish-editor.test.ts` covers topic selection, a missing topic, audience selection, and declaration controls. It also checks that ambiguous controls or settings cleared during submission preparation prevent the click.

## 🔧 Test Fixtures

### fixtures/Bert.jpg

Sample image file used for testing mixed path processing (URL + local file).

- **Format**: JPEG
- **Usage**: Integration tests for image downloader
- **Purpose**: Verify local file handling alongside URL downloads

## 📝 Writing Tests

When adding new tests:

1. Place integration tests in `tests/integration/`
2. Add test data to `tests/fixtures/`
3. Use `*.test.ts` for integration tests
4. Include clear test descriptions and expected outputs
5. Update this README with test coverage information

### Test Template

Save this example as `tests/integration/title-example.test.ts`.

```typescript
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateTitleWidth } from '../../src/shared/title-validator';

test('accepts a short note title', () => {
  const result = validateTitleWidth('示例');
  assert.equal(result.valid, true);
  assert.equal(result.width, 4);
});
```

Run this file with `npx tsx --test tests/integration/title-example.test.ts`, or run `npm test` to include it in the full suite.

## ⚙️ Test Configuration

Tests rely on:

- **Chromium**: Install the Puppeteer browser with `npx puppeteer browsers install chrome` before running browser integration tests.
- **Dependencies**: All dependencies from `package.json`
- **Environment**: Node.js runtime

Install dependencies before running the tests:

```bash
npm ci
npm test
```

To check an existing build's CLI and MCP handshake, run `npm run verify:package`. Both `npm run build` and `npm pack --dry-run` rebuild the CLI and clear cached images under `temp_images/` in the working directory.

With a signed-in test account and a current build, run `node scripts/smoke-readonly.js --keyword "camping"` to check the online read workflows. The script reports tool status and omits account data and tokens. By default, `npm test` uses local fixtures.

## 🐛 Troubleshooting

### Title Validation Test Fails

Ensure `string-width` package is installed:

```bash
npm install
```

## 🔗 Related Documentation

- [Development](../docs/DEVELOPMENT.md) - Source checkout, build, and release workflows
- [README](../README.md) - Main project documentation

