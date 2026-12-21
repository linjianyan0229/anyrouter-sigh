"""Foreground update worker for the sulmate-any project. Invoked by release.sh."""
import hashlib
import http.client
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import NamedTuple

REPO = 'linjianyan0229/anyrouter-sigh'
REGISTRY = 'ghcr.io'
LOCK = '/usr/local/sbin/sulmate-lock'
SITE = '/usr/local/sbin/sulmate-site'
COMPOSE = ('docker', 'compose', '-p', 'sulmate-any')
BASE = Path('/opt/sulmate/apps/any')
DATA = Path('data')
JOB = DATA / 'update-job.json'
AGENT = DATA / 'update-agent.json'
JOURNAL = Path('.any-switch.json')
HOLD = Path('.any-auto-hold')
BUSY = ('queued', 'downloading', 'installing', 'restarting', 'verifying', 'rolling-back')
VERSION = r'(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}'
DIGEST = r'[0-9a-f]{64}'
REVISION = r'[0-9a-f]{40}'


class Error(Exception):
    """Only constant, credential-free messages may be reported to the panel."""


class Busy(Error):
    pass


def require(ok, message='更新数据校验失败'):
    if not ok:
        raise Error(message)


def now():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def numbers(version):
    require(isinstance(version, str) and re.fullmatch(VERSION, version), '版本格式无效')
    return tuple(map(int, version.split('.')))


class Release(NamedTuple):
    digest: str
    version: str
    revision: str

    @property
    def directory(self):
        return Path('releases') / self.digest

    @property
    def image(self):
        return f'{REGISTRY}/{REPO}@sha256:{self.digest}'

    @property
    def line(self):
        return (' '.join(self) + '\n').encode()


def release(digest, version, revision):
    numbers(version)
    require(re.fullmatch(DIGEST, digest) and re.fullmatch(REVISION, revision), '版本标识无效')
    return Release(digest, version, revision)


def get_json(host, path, headers, manifest=False):
    # Fixed HTTPS endpoints, no redirects, no inherited proxy or netrc credentials.
    conn = http.client.HTTPSConnection(host, timeout=18)
    try:
        conn.request('GET', path, headers={'User-Agent': 'Sulmate-Any-Updater', **headers})
        response = conn.getresponse()
        require(response.status == 200, '无法读取 GitHub 或 GHCR 元数据，请稍后重试')
        body = response.read(2_000_001)
        require(len(body) <= 2_000_000)
        if manifest:
            actual = 'sha256:' + hashlib.sha256(body).hexdigest()
            require(actual == response.getheader('Docker-Content-Digest'), '镜像清单摘要不符')
            if path.split('/')[-1].startswith('sha256:'):
                require(path.endswith('/' + actual), '平台镜像摘要不符')
        return json.loads(body)
    finally:
        conn.close()


def github(path):
    return get_json('api.github.com', '/repos/' + REPO + path,
                    {'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'})


def resolve(version, revision):
    """Resolve the official stable release independently of the writable job file."""
    numbers(version)
    tag = 'v' + version
    meta = github('/releases/latest')
    require(meta['draft'] is False and meta['prerelease'] is False and meta['tag_name'] == tag
            and meta['target_commitish'] == revision and re.fullmatch(REVISION, revision),
            'GitHub 正式版已变化，请重新检测')
    ref = github('/git/ref/tags/' + tag)['object']
    require(ref['type'] == 'commit' and ref['sha'] == revision, '版本标签与发布提交不符')
    token = get_json(REGISTRY, '/token?service=ghcr.io&scope=repository:' + REPO + ':pull', {})['token']
    headers = {'Authorization': 'Bearer ' + token, 'Accept': ', '.join((
        'application/vnd.oci.image.index.v1+json', 'application/vnd.oci.image.manifest.v1+json',
        'application/vnd.docker.distribution.manifest.list.v2+json',
        'application/vnd.docker.distribution.manifest.v2+json'))}
    path = '/v2/' + REPO + '/manifests/'
    index = get_json(REGISTRY, path + tag, headers, manifest=True)
    matches = [m['digest'] for m in index['manifests'] if m.get('platform', {}).get('os') == 'linux'
               and m['platform'].get('architecture') == 'amd64']
    require(len(matches) == 1 and re.fullmatch('sha256:' + DIGEST, matches[0]), '缺少唯一的 linux/amd64 镜像')
    image = get_json(REGISTRY, path + matches[0], headers, manifest=True)
    require(image['schemaVersion'] == 2 and image['layers'] and re.fullmatch('sha256:' + DIGEST, image['config']['digest']))
    return release(matches[0][7:], version, revision)


def read_data(path, limit=512 * 1024):
    # The node user controls data/. Reject links, special files and unbounded input.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        s = os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_uid in (0, 1000) and s.st_size <= limit,
                '数据文件类型、归属或大小异常')
        value = stream.read(limit + 1)
        require(len(value) <= limit)
        return value


def atomic(path, value, shared=False):
    # Create the temporary inode outside the container's writable directory.
    fd, tmp = tempfile.mkstemp(dir='.', prefix='.any-tmp-')
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(value)
            if shared:
                os.fchmod(stream.fileno(), 0o644)
            stream.flush()
            if path != AGENT:
                os.fsync(stream.fileno())
        os.replace(tmp, path)
        if path != AGENT:
            directory = os.open(path.parent, os.O_DIRECTORY | os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
    finally:
        Path(tmp).unlink(missing_ok=True)


def write_json(path, obj):
    atomic(path, (json.dumps(obj, ensure_ascii=False) + '\n').encode(), shared=path.parent == DATA)


def heartbeat():
    write_json(AGENT, {'ready': True, 'updatedAt': now(), 'provider': 'sulmate-host'})


def read_job():
    try:
        job = json.loads(read_data(JOB))
    except FileNotFoundError:
        return None
    require(isinstance(job, dict))
    if job.get('state') not in BUSY:
        return None
    require(re.fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', job['id'])
            and job['kind'] in ('automatic', 'manual') and isinstance(job['release'], dict))
    return job


def progress(job, state, message):
    if job is None:
        return
    current = read_job()
    require(current and current['id'] == job['id'], '任务已变化')
    job.update(state=state, message=message, updatedAt=now())
    if state not in BUSY:
        job['finishedAt'] = job['updatedAt']
    write_json(JOB, job)
    heartbeat()


def request(job, old):
    r = job['release']
    version, revision = r['version'], r['revision']
    require(numbers(version) > numbers(old.version) and revision != old.revision
            and re.fullmatch(REVISION, revision), '仅允许更新到更高版本的新提交')
    require(job['previousVersion'] == old.version and job['previousRevision'] == old.revision,
            '运行版本已变化，请重新检测')
    require(r['tag'] == 'v' + version and r['image'] == f'{REGISTRY}/{REPO}:v{version}', '镜像来源不匹配')
    if job['kind'] == 'automatic':
        settings = json.loads(read_data(DATA / 'update-state.json'))['settings']
        require(settings['automatic'] is True, '自动更新已关闭')
        require(not HOLD.exists() or HOLD.read_text().strip() != revision,
                '此版本上次升级失败或已被回退，请手动重试')
    return version, revision


def run(*args, show=False):
    # Preserve the coordinator's lock descriptor through the site tool and pull.
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, pass_fds=(9,),
                          stdout=None if show else subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL) as child:
        while True:
            try:
                rc = child.wait(timeout=8)
                break
            except subprocess.TimeoutExpired:
                if sys.argv[1:] == ['poll']:
                    heartbeat()
    if rc == 75:
        raise Busy('共享资源繁忙，稍后重试')
    require(rc == 0, '命令执行失败')


def verify(mode, target=None, show=False):
    args = ()
    if target:
        if mode in ('image', 'ready'):
            args = tuple(target)
        elif mode == 'compose':
            args = (target.digest,)
        else:
            args = (target.version, target.revision)
    run('/usr/bin/python3', '-I', '-B', 'verify.py', mode, *args, show=show)


def config(target):
    path = target.directory
    require(not path.is_symlink() and (path / 'identity').read_bytes() == target.line, '本地版本记录不符')
    return (path / 'compose.yaml').read_bytes()


def installed(name='current'):
    target = release(*Path(name).read_text().split())
    config(target)
    return target


def validate_current(old, show=False):
    require(Path('compose.yaml').read_bytes() == config(old), 'Compose 配置已变化')
    verify('update', show=show)
    run(*COMPOSE, 'config', '--quiet')
    for mode in ('compose', 'image', 'ready'):
        verify(mode, old, show)


def resources():
    run('free', '-h', show=True)
    run('df', '-h', '/opt', '/var/lib/docker', show=True)
    run('docker', 'stats', 'any-web', '--no-stream', '--format', '{{.Name}} {{.MemUsage}}', show=True)
    available = next(int(line.split()[1]) for line in Path('/proc/meminfo').read_text().splitlines()
                     if line.startswith('MemAvailable:'))
    require(available >= 512 * 1024 and shutil.disk_usage('/var/lib/docker').free >= 1024**3,
            '服务器可用内存或磁盘空间不足')


def prepare(old, target, job):
    resources()
    progress(job, 'downloading', '正在核对并拉取固定摘要的 GitHub 镜像')
    if subprocess.run(['docker', 'image', 'inspect', target.image], stdin=subprocess.DEVNULL,
                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30).returncode:
        run(LOCK, 'build', 'docker', 'pull', '--quiet', target.image)
    verify('image', target)
    source = config(old)
    require(source.count(old.image.encode()) == 1)
    desired = source.replace(old.image.encode(), target.image.encode())
    if not target.directory.exists():
        with tempfile.TemporaryDirectory(dir='releases') as tmp:
            atomic(Path(tmp) / 'compose.yaml', desired)
            atomic(Path(tmp) / 'identity', target.line)
            os.rename(tmp, target.directory)
    require(config(target) == desired, '已有版本配置不一致')


def backup(old):
    # Save only the existing encrypted vault. Never import an old snapshot automatically.
    try:
        encrypted = read_data(DATA / 'credentials.enc', 64 * 1024 * 1024)
    except FileNotFoundError:
        return
    require(encrypted and shutil.disk_usage('.').free > len(encrypted) + 100 * 1024**2,
            '无法安全备份现有账号数据')
    directory = Path('backups')
    directory.mkdir(mode=0o700, exist_ok=True)
    require(not directory.is_symlink() and directory.stat().st_uid == 0 and directory.stat().st_mode & 0o077 == 0)
    atomic(directory / f'{time.time_ns()}-{old.version}.enc', encrypted)


def public(target):
    for attempt in range(3):
        try:
            verify('public', target)
            return
        except Error:
            if attempt == 2:
                raise
            time.sleep(3)


def activate(target, job=None, restoring=False):
    atomic(Path('compose.yaml'), config(target))
    run(*COMPOSE, 'config', '--quiet')
    verify('compose', target)
    run(*COMPOSE, 'up', '-d', '--no-build', '--pull', 'never', 'any-web')
    if not restoring:
        progress(job, 'verifying', '正在验证容器、源站、公网与登录功能')
    verify('ready', target)
    if not restoring:
        run(SITE, 'publish', 'any', '3000', '/api/health')
    verify('origin', target)
    if not restoring:
        public(target)


def recover(job=None, retry=False):
    # Only a root-owned transaction record can initiate recovery, never a panel field.
    tx = json.loads(JOURNAL.read_bytes())
    old, target = release(*tx['old']), release(*tx['target'])
    previous = release(*tx['previous']) if tx['previous'] else None
    require(Path('compose.yaml').read_bytes() in (config(old), config(target)))
    require(installed() in (old, target), '当前记录已由其他部署修改')
    if job and tx['id'] != job['id']:
        job = None
    if job:
        try:
            progress(job, 'rolling-back', '正在恢复更新前的服务')
        except Exception:
            pass  # A damaged or replaced queue must never prevent rollback.
    verify('image', old)
    activate(old, restoring=True)
    atomic(Path('current'), old.line)
    if previous:
        atomic(Path('previous'), previous.line)
    else:
        Path('previous').unlink(missing_ok=True)
    if not retry:
        atomic(HOLD, target.revision.encode())
    JOURNAL.unlink()
    if retry:
        progress(job, 'queued', '发布锁繁忙，已恢复原版本，将自动重试')
    else:
        progress(job, 'rolled-back', '升级中断或验收失败，已恢复原版本并验证源站')


def switch(old, target, job=None):
    require(target.digest != old.digest and target.revision != old.revision)
    prepare(old, target, job)
    previous = installed('previous') if Path('previous').exists() else None
    progress(job, 'restarting', '正在保存加密备份，等待服务完成在途任务并重启')
    backup(old)
    write_json(JOURNAL, {'old': old, 'target': target, 'previous': previous, 'id': job['id'] if job else None})
    try:
        activate(target, job)
        atomic(Path('previous'), old.line)
        atomic(Path('current'), target.line)
        if numbers(target.version) < numbers(old.version):
            atomic(HOLD, old.revision.encode())
        else:
            HOLD.unlink(missing_ok=True)
        JOURNAL.unlink()
    except BaseException as exc:
        recover(job, retry=isinstance(exc, Busy))
        raise
    progress(job, 'succeeded', '新版已通过源站和公网验收，请重新登录')
    print('Verified release', target.version, flush=True)
    try:
        verify('peers', show=True)
    except Error:
        print('Peer availability needs review', flush=True)


def poll():
    if JOURNAL.exists():
        try:
            job = read_job()
        except Exception:
            job = None
        recover(job)
    heartbeat()
    job = read_job()
    if not job:
        return
    try:
        old = installed()
        if job['state'] != 'queued':
            # No journal means the switch either never started or already committed.
            if (job['release'].get('revision'), job['release'].get('version')) == (old.revision, old.version):
                validate_current(old)
                verify('origin', old)
                public(old)
                progress(job, 'succeeded', '已确认更新后的运行版本')
            else:
                progress(job, 'failed', '上次任务中断，请检测版本后重试')
            return
        version, revision = request(job, old)
        progress(job, 'downloading', '正在核对 GitHub 正式版、提交和平台镜像')
        validate_current(old)
        target = resolve(version, revision)
        switch(old, target, job)
    except Busy:
        if job['state'] == 'downloading':
            progress(job, 'queued', '构建锁繁忙，将自动重试')
        raise
    except Exception as exc:
        if job['state'] in BUSY and not JOURNAL.exists():
            message = str(exc) if isinstance(exc, Error) else '无法完成更新，请稍后重新检测'
            progress(job, 'failed', message)
        raise
    finally:
        heartbeat()


def main(args):
    require(Path.cwd() == BASE and os.geteuid() == 0 and os.environ.get('SULMATE_PROJECT') == 'any'
            and not os.environ.get('SULMATE_STAGE') and os.path.samestat(os.fstat(9),
                Path('/opt/sulmate/locks/project-any.lock').stat()), '缺少项目锁')
    require(not DATA.is_symlink() and DATA.is_dir() and DATA.stat().st_uid == 1000
            and DATA.stat().st_dev == BASE.stat().st_dev and not Path('releases').is_symlink())
    require(not any(os.path.lexists(p) for p in ('.env', 'compose.override.yml', 'compose.override.yaml'))
            and not os.environ.get('COMPOSE_FILE'), '发现额外 Compose 配置')
    if args == ['poll']:
        return poll()
    require(not JOURNAL.exists(), '上次发布待恢复，请先运行 poll')
    old = installed()
    validate_current(old, show=True)
    if args == ['check']:
        verify('origin', old, True)
        verify('public', old, True)
        verify('peers', show=True)
    elif args == ['probe']:
        # Read-only integration check. No pull, job writes or container replacement.
        target = resolve(old.version, old.revision)
        require(target == old, '当前版本与 GitHub 正式版镜像不一致')
        print('GitHub release, tag, revision and GHCR linux/amd64 digest verified', old.version)
    elif args == ['rollback']:
        require(Path('previous').exists(), '没有可回退的历史版本')
        switch(old, installed('previous'))
    elif len(args) == 4 and args[0] == 'update':
        target = release(*args[1:])
        if target == old:
            print('Already current')
            return
        require(numbers(target.version) > numbers(old.version) and resolve(target.version, target.revision) == target,
                '仅允许升级到匹配的 GitHub 正式版')
        switch(old, target)
    else:
        raise Error('Usage: release.sh check | probe | poll | rollback | update <amd64 digest> <version> <commit>')


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except Exception as exc:
        # Never print raw network, Docker, application or credential errors.
        print('AnyRouter update:', str(exc) if isinstance(exc, Error) else type(exc).__name__, file=sys.stderr)
        sys.exit(75 if isinstance(exc, Busy) else 1)
