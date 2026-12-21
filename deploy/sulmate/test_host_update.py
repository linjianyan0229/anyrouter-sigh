"""Isolated Linux tests. Never use Docker, systemd or the network."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, Mock
from uuid import uuid4

spec = importlib.util.spec_from_file_location('host_update', Path(__file__).with_name('host_update.py'))
u = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)


class WorkerTests(unittest.TestCase):
    def setUp(self):
        cwd = Path.cwd()
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.addCleanup(os.chdir, cwd)
        os.chdir(directory.name)
        u.DATA.mkdir()
        self.old = u.release('a'*64, '1.0.9', 'b'*40)
        self.new = u.release('c'*64, '1.0.10', 'd'*40)
        self.old.directory.mkdir(parents=True)
        (self.old.directory / 'identity').write_bytes(self.old.line)
        self.compose = ('image: ' + self.old.image + '\n').encode()
        (self.old.directory / 'compose.yaml').write_bytes(self.compose)
        Path('current').write_bytes(self.old.line)
        Path('compose.yaml').write_bytes(self.compose)
        (u.DATA / 'credentials.enc').write_bytes(b'encrypted fixture')
        self.task = dict(id=str(uuid4()), kind='manual', state='queued', previousVersion=self.old.version,
                         previousRevision=self.old.revision, release=dict(version=self.new.version,
                         revision=self.new.revision, tag='v1.0.10', image=f'ghcr.io/{u.REPO}:v1.0.10'))
        self.run = self.mock(u, 'run')
        self.mock(u, 'resources')
        self.mock(u.subprocess, 'run', return_value=Mock(returncode=1))
        self.mock(u.time, 'sleep')
        self.lookup = self.mock(u, 'resolve', return_value=self.new)
        self.original_resolve = original_resolve

    def mock(self, module, name, **kwargs):
        p = patch.object(module, name, **kwargs)
        self.addCleanup(p.stop)
        return p.start()

    def queue(self):
        u.write_json(u.JOB, self.task)

    def status(self):
        return json.loads(u.JOB.read_bytes())['state']

    def test_idle_heartbeat_no_docker_or_network(self):
        u.poll()
        self.assertTrue(json.loads(u.AGENT.read_bytes())['ready'])
        self.run.assert_not_called()
        self.lookup.assert_not_called()
        self.assertFalse(u.JOB.exists())

    def test_manual_success_and_no_repeat(self):
        self.queue()
        u.poll()
        self.assertEqual(self.status(), 'succeeded')
        self.assertEqual(u.installed(), self.new)
        self.assertEqual(u.installed('previous'), self.old)
        self.assertEqual(Path('compose.yaml').read_bytes(), self.compose.replace(b'a'*64, b'c'*64))
        self.assertEqual(next(Path('backups').glob('*.enc')).read_bytes(), b'encrypted fixture')
        calls = [c.args for c in self.run.call_args_list]
        self.assertIn((u.LOCK, 'build', 'docker', 'pull', '--quiet', self.new.image), calls)
        self.assertIn((*u.COMPOSE, 'up', '-d', '--no-build', '--pull', 'never', 'any-web'), calls)
        self.assertIn((u.SITE, 'publish', 'any', '3000', '/api/health'), calls)
        self.assertFalse(u.JOURNAL.exists())
        self.run.reset_mock()
        u.poll()
        self.run.assert_not_called()

    def test_automatic_checks_switch_and_hold(self):
        self.task['kind'] = 'automatic'
        settings = u.DATA / 'update-state.json'
        for enabled in (False, True):
            u.write_json(settings, {'settings': {'automatic': enabled}})
            if enabled:
                u.HOLD.write_text(self.new.revision)
            self.queue()
            with self.assertRaises(u.Error):
                u.poll()
            self.assertEqual(self.status(), 'failed')
            self.run.assert_not_called()
        u.HOLD.unlink()
        self.queue()
        u.poll()
        self.assertEqual(self.status(), 'succeeded')
        u.switch(self.new, self.old)
        self.assertEqual(u.HOLD.read_text(), self.new.revision)

    def test_untrusted_metadata_and_downgrade(self):
        for field, value in [('image', 'other.invalid/app'), ('version', '1.0.8'), ('version', '2.0.0-beta'),
                             ('revision', 'main'), ('tag', 'latest')]:
            with patch.dict(self.task['release'], {field: value}):
                self.queue()
                with self.assertRaises(u.Error):
                    u.poll()
                self.assertEqual(self.status(), 'failed')
        self.run.assert_not_called()
        self.lookup.assert_not_called()

    def test_release_and_tag_must_match(self):
        meta = dict(tag_name='v1.0.10', target_commitish=self.new.revision, draft=False, prerelease=False)
        api = self.mock(u, 'github', side_effect=[{**meta, 'draft': True}, meta,
                                                 {'object': {'type': 'commit', 'sha': 'a'*40}}])
        for _ in range(2):
            with self.assertRaises(u.Error):
                self.original_resolve(self.new.version, self.new.revision)
        self.assertEqual(api.call_count, 3)

    def test_busy_build_or_publish_requeues(self):
        for tool in (u.LOCK, u.SITE):
            def busy(*args, **kwargs):
                if args[0] == tool:
                    raise u.Busy('busy')
            self.run.side_effect = busy
            self.queue()
            with self.assertRaises(u.Busy):
                u.poll()
            self.assertEqual(self.status(), 'queued')
            self.assertEqual(u.installed(), self.old)
            self.assertFalse(u.HOLD.exists())

    def test_rollback_on_health_origin_or_public_failure(self):
        for mode in ('ready', 'origin', 'public'):
            def fail(*args, **kwargs):
                if mode in args and self.new.revision in args:
                    raise u.Error('fixture failure')
            self.run.side_effect = fail
            self.queue()
            with self.assertRaises(u.Error):
                u.poll()
            self.assertEqual(self.status(), 'rolled-back')
            self.assertEqual(u.installed(), self.old)
            self.assertFalse(Path('previous').exists())
            self.assertEqual(Path('compose.yaml').read_bytes(), self.compose)
            self.assertEqual((u.DATA / 'credentials.enc').read_bytes(), b'encrypted fixture')
            self.assertFalse(u.JOURNAL.exists())

    def test_interruption_restores_only_from_root_journal(self):
        self.queue()
        u.prepare(self.old, self.new, None)
        u.write_json(u.JOURNAL, dict(old=self.old, target=self.new, previous=None, id=self.task['id']))
        u.progress(self.task, 'verifying', 'test')
        Path('compose.yaml').write_bytes(u.config(self.new))
        Path('current').write_bytes(self.new.line)
        u.poll()
        self.assertEqual(self.status(), 'rolled-back')
        self.assertEqual(u.installed(), self.old)
        self.assertEqual(Path('compose.yaml').read_bytes(), self.compose)
        self.lookup.assert_not_called()

    def test_refuse_symlinks_and_large_jobs(self):
        u.JOB.symlink_to('../current')
        with self.assertRaises(OSError):
            u.poll()
        u.JOB.unlink()
        u.JOB.write_bytes(b'x' * (512 * 1024 + 1))
        with self.assertRaises(u.Error):
            u.poll()
        self.run.assert_not_called()
        self.assertEqual(u.installed(), self.old)


original_resolve = u.resolve
if __name__ == '__main__':
    unittest.main(verbosity=2)
