import fs from 'fs';
import test from 'node:test';
import assert from 'node:assert/strict';

const workflow = fs
  .readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n');

test('manual releases check out the requested tag across all jobs', () => {
  assert.match(workflow, /tag:\n\s+description: Existing tag to publish, for manual release runs\.\n\s+required: true/);
  const checkoutRef = /ref: \$\{\{ github\.event_name == 'workflow_dispatch' && github\.event\.inputs\.tag \|\| github\.ref \}\}/g;
  assert.equal([...workflow.matchAll(checkoutRef)].length, 4);
});

test('pull requests exercise packaging and screenshots without publishing a release', () => {
  assert.match(workflow, /pull_request:/);
  assert.match(workflow, /publish:[\s\S]*?if: startsWith\(github\.ref, 'refs\/tags\/'\) \|\| github\.event_name == 'workflow_dispatch'/);
});

test('release screenshots run in a distinct matrix job and fail loudly when missing', () => {
  const packageSection = workflow.slice(workflow.indexOf('  package:'), workflow.indexOf('  screenshots:'));
  const screenshotsSection = workflow.slice(workflow.indexOf('  screenshots:'), workflow.indexOf('  companion:'));

  assert.ok(packageSection.length > 0 && screenshotsSection.length > 0);
  assert.doesNotMatch(packageSection, /capture:release-screenshot/);
  assert.doesNotMatch(packageSection, /Upload release screenshots/);

  assert.match(workflow, /os: windows-2022/);
  assert.doesNotMatch(workflow, /os: windows-latest/);
  assert.match(screenshotsSection, /name: Capture screenshot \$\{\{ matrix\.os \}\}/);
  assert.match(screenshotsSection, /screenshot: darwin/);
  assert.match(screenshotsSection, /screenshot: win32/);
  assert.match(screenshotsSection, /screenshot: linux/);
  assert.doesNotMatch(screenshotsSection, /continue-on-error:\s*true/);
  assert.match(screenshotsSection, /path: docs\/screenshots\/release\/forge3d-showcase-\$\{\{ matrix\.screenshot \}\}\.png/);
  assert.match(screenshotsSection, /name: Upload release screenshots[\s\S]*?if-no-files-found: error/);
  assert.doesNotMatch(screenshotsSection, /if-no-files-found: warn/);
  assert.doesNotMatch(workflow, /path: docs\/screenshots\/release\/\*\*/);
});

test('only the publish job can write repository contents', () => {
  assert.match(workflow, /permissions:\n\s+contents: read/);
  assert.match(workflow, /publish:[\s\S]*?permissions:\n\s+contents: write/);
});

test('release requires installers, companion, and all platform screenshots with checksums', () => {
  assert.match(workflow, /needs: \[package, companion, screenshots\]/);
  assert.match(workflow, /node scripts\/package-mcp-companion\.mjs/);
  assert.match(workflow, /path: release\/forge3d-mcp-\*\.zip/);
  assert.match(workflow, /for platform in darwin win32 linux;/);
  assert.match(workflow, /Missing required release screenshot/);
  assert.match(workflow, /node scripts\/release-notes\.mjs "\$RELEASE_TAG"/);
  assert.match(workflow, /sha256sum \* > SHA256SUMS\.txt/);
  assert.match(workflow, /gh release upload "\$RELEASE_TAG" release-assets\/SHA256SUMS\.txt/);
});
