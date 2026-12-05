import assert from 'node:assert/strict';
import { createDockerClient, installDockerUpdate } from './docker-updater.js';
import { updateRepository } from './update.js';

const engine = createDockerClient();
const version = await engine('GET', '/version');
const request = (method, route, body, timeout) => engine(method, `/v${version.ApiVersion}${route}`, body, timeout);
const directory = process.env.DATA_DIR || '/app/data';
const target = process.env.UPDATE_TARGET_CONTAINER;
const release = { version: process.env.TEST_VERSION, revision: process.env.TEST_REVISION,
  image: `ghcr.io/${updateRepository}:v${process.env.TEST_VERSION}` };
const job = { id: 'integration-success', release, state: 'queued', kind: 'manual', startedAt: new Date().toISOString() };
await installDockerUpdate(request, directory, job, target);
assert.equal(job.state, 'succeeded', job.message);
const installed = await request('GET', `/containers/${target}/json`);
assert.equal(installed.Config.Labels['org.opencontainers.image.version'], release.version);
const rollback = { id: 'integration-rollback', release: { ...release, version: '0.0.0', image: `ghcr.io/${updateRepository}:v0.0.0` },
  state: 'queued', kind: 'manual', startedAt: new Date().toISOString() };
// The unhealthy test image exists only on this runner.
const localImageRequest = (method, route, body, timeout) => route.startsWith('/images/create?') ? Promise.resolve([]) : request(method, route, body, timeout);
await installDockerUpdate(localImageRequest, directory, rollback, target);
assert.equal(rollback.state, 'rolled-back', rollback.message);
const restored = await request('GET', `/containers/${target}/json`);
assert.equal(restored.Id, installed.Id);
assert.equal(restored.State.Health.Status, 'healthy');
console.log('Docker replacement, image-default updates and health-failure rollback verified.');
