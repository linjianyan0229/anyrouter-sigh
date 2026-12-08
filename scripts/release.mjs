import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(process.env.RELEASE_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const releaseDirectory = path.join(root, '.release');
const metadataPath = path.join(releaseDirectory, 'metadata.json');
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

async function prepare() {
  const manifestPath = path.join(root, 'package.json');
  const lockPath = path.join(root, 'package-lock.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const lock = JSON.parse(await readFile(lockPath, 'utf8'));
  if (!versionPattern.test(manifest.version)) throw new Error('package.json 版本必须为 x.y.z');
  const sha = git('rev-parse', 'HEAD');
  const tags = git('tag', '--list', 'v*').split('\n').filter(tag => versionPattern.test(tag.slice(1)))
    .sort((left, right) => compareVersions(left.slice(1), right.slice(1)));
  const existing = tags.findLast(tag => git('rev-list', '-n', '1', tag) === sha);
  const previousTag = existing ? tags[tags.indexOf(existing) - 1] : tags.at(-1);
  let version = manifest.version;
  if (existing) {
    version = existing.slice(1);
  } else if (previousTag && compareVersions(version, previousTag.slice(1)) <= 0) {
    const parts = previousTag.slice(1).split('.').map(Number);
    const bump = process.env.RELEASE_BUMP || 'patch';
    if (!['patch', 'minor', 'major'].includes(bump)) throw new Error('RELEASE_BUMP 必须为 patch、minor 或 major');
    version = bump === 'major' ? `${parts[0] + 1}.0.0` : bump === 'minor' ? `${parts[0]}.${parts[1] + 1}.0` : `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  }
  const repository = process.env.GITHUB_REPOSITORY || '';
  const image = repository ? `ghcr.io/${repository.toLowerCase()}` : '';
  const tag = `v${version}`;
  const commits = git('log', '--format=%h%x09%s', previousTag ? `${previousTag}..${sha}` : sha)
    .split('\n').filter(Boolean).map(line => {
      const [commit, ...subject] = line.split('\t');
      return `- ${subject.join('\t')} (${commit})`;
    });
  const notes = [
    `# ${tag}`, '', ...commits, '',
    ...(image ? ['## Docker', '', '```bash', `docker pull ${image}:${tag}`, '```', ''] : []),
    '## 项目包', '',
    `- anyrouter-insights-${tag}.tar.gz`,
    `- anyrouter-insights-${tag}.zip`,
    '- SHA256SUMS 提供完整性校验。',
    '- 解压后执行 npm ci --omit=dev，再设置 NODE_ENV=production 并运行 npm start。', ''
  ].join('\n');
  manifest.version = version;
  lock.version = version;
  lock.packages[''].version = version;
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(lockPath, JSON.stringify(lock, null, 2) + '\n');
  await mkdir(releaseDirectory, { recursive: true });
  const metadata = { version, tag, sha, previousTag: previousTag || null, repository, image, notes };
  await writeFile(metadataPath, JSON.stringify(metadata, null, 2) + '\n');
  await writeFile(path.join(releaseDirectory, 'CHANGELOG.md'), notes);
  if (process.env.GITHUB_OUTPUT) {
    const { appendFile } = await import('node:fs/promises');
    await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\ntag=${tag}\nimage=${image}\nsha=${sha}\n`);
  }
  console.log(`已准备 ${tag}，源提交 ${sha.slice(0, 7)}`);
}

async function pack() {
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
  const outputDirectory = path.join(releaseDirectory, 'artifacts');
  const packageName = `anyrouter-insights-${metadata.tag}`;
  const stagingDirectory = path.join(releaseDirectory, 'staging');
  const packageDirectory = path.join(stagingDirectory, packageName);
  await mkdir(packageDirectory, { recursive: true });
  await mkdir(outputDirectory, { recursive: true });
  const include = ['dist', 'public', 'server', 'src', 'scripts', 'deploy', '.github', 'package.json', 'package-lock.json',
    'index.html', 'vite.config.js', 'Dockerfile', 'docker-compose.yml', '.dockerignore', '.gitignore', '.gitattributes', '.env.example', 'README.md'];
  for (const name of include) {
    const source = path.join(root, name);
    await stat(source);
    await cp(source, path.join(packageDirectory, name), { recursive: true });
  }
  await cp(path.join(releaseDirectory, 'CHANGELOG.md'), path.join(packageDirectory, 'CHANGELOG.md'));
  const releaseManifest = {
    version: metadata.version, tag: metadata.tag, revision: metadata.sha,
    image: metadata.image ? `${metadata.image}:${metadata.tag}` : null,
    platforms: ['linux/amd64', 'linux/arm64']
  };
  await writeFile(path.join(packageDirectory, 'release-manifest.json'), JSON.stringify(releaseManifest, null, 2) + '\n');
  const tarball = path.join(outputDirectory, `${packageName}.tar.gz`);
  const zipball = path.join(outputDirectory, `${packageName}.zip`);
  execFileSync('tar', ['-czf', tarball, '-C', stagingDirectory, packageName], { stdio: 'inherit' });
  if (process.platform === 'win32') {
    execFileSync('tar', ['-a', '-cf', zipball, '-C', stagingDirectory, packageName], { stdio: 'inherit' });
  } else {
    execFileSync('zip', ['-q', '-r', zipball, packageName], { cwd: stagingDirectory, stdio: 'inherit' });
  }
  await cp(path.join(releaseDirectory, 'CHANGELOG.md'), path.join(outputDirectory, 'CHANGELOG.md'));
  await cp(path.join(packageDirectory, 'release-manifest.json'), path.join(outputDirectory, 'release-manifest.json'));
  const files = (await readdir(outputDirectory)).filter(name => name !== 'SHA256SUMS').sort();
  const checksums = await Promise.all(files.map(async name => {
    const digest = createHash('sha256').update(await readFile(path.join(outputDirectory, name))).digest('hex');
    return `${digest}  ${name}`;
  }));
  await writeFile(path.join(outputDirectory, 'SHA256SUMS'), checksums.join('\n') + '\n');
  console.log(`已生成 ${packageName} 项目包与校验文件`);
}

async function publish() {
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
  const token = process.env.GITHUB_TOKEN;
  if (!token || !metadata.repository) throw new Error('发布需要 GITHUB_TOKEN 和 GITHUB_REPOSITORY');
  const repositoryApi = `${process.env.GITHUB_API_URL || 'https://api.github.com'}/repos/${metadata.repository}`;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'AnyRouter-release' };
  async function request(url, options = {}, allowMissing = false) {
    const response = await fetch(url, { ...options, headers: { ...headers, ...options.headers }, signal: AbortSignal.timeout(120000) });
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub 发布请求失败，HTTP ${response.status}`);
    return response.status === 204 ? null : response.json();
  }
  const refUrl = `${repositoryApi}/git/ref/tags/${metadata.tag}`;
  let reference = await request(refUrl, {}, true);
  if (!reference) {
    await request(`${repositoryApi}/git/refs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: `refs/tags/${metadata.tag}`, sha: metadata.sha }) });
  } else {
    let target = reference.object;
    while (target.type === 'tag') target = (await request(target.url)).object;
    if (target.sha !== metadata.sha) throw new Error('版本标签已指向其他提交，停止发布');
  }
  let release = await request(`${repositoryApi}/releases/tags/${metadata.tag}`, {}, true);
  async function reportLatest() {
    const latest = await request(`${repositoryApi}/releases/latest`);
    if (process.env.GITHUB_OUTPUT) {
      const { appendFile } = await import('node:fs/promises');
      await appendFile(process.env.GITHUB_OUTPUT, `promote_latest=${latest.tag_name === metadata.tag}\n`);
    }
  }
  if (release && !release.draft) {
    await reportLatest();
    console.log(`${metadata.tag} 已发布，本次保留现有发布附件`);
    return;
  }
  if (!release) {
    release = await request(`${repositoryApi}/releases`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag_name: metadata.tag, target_commitish: metadata.sha, name: metadata.tag, body: metadata.notes, draft: true, prerelease: false })
    });
  }
  const outputDirectory = path.join(releaseDirectory, 'artifacts');
  for (const name of (await readdir(outputDirectory)).sort()) {
    const existingAsset = release.assets.find(asset => asset.name === name);
    if (existingAsset) await request(`${repositoryApi}/releases/assets/${existingAsset.id}`, { method: 'DELETE' });
    const bytes = await readFile(path.join(outputDirectory, name));
    const uploadUrl = release.upload_url.split('{')[0] + '?name=' + encodeURIComponent(name);
    await request(uploadUrl, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length) }, body: bytes });
  }
  await request(`${repositoryApi}/releases/${release.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ draft: false, body: metadata.notes, make_latest: 'true' })
  });
  await reportLatest();
  console.log(`已发布 ${metadata.tag} 的版本标签、更新日志和附件`);
}

try {
  const action = process.argv[2];
  if (action === 'prepare') await prepare();
  else if (action === 'pack') await pack();
  else if (action === 'publish') await publish();
  else throw new Error('使用 prepare、pack 或 publish');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
