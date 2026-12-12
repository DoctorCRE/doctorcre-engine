import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('results', ROOT / 'scripts/browser-results.py')
results = importlib.util.module_from_spec(spec)
spec.loader.exec_module(results)


class ResultsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / 'test').mkdir()
        self.files = sorted({s.split('::')[0] for s in results.CRITICAL})
        self.assertEqual(len(results.CRITICAL), 20)

    def produce(self, change=None):
        for file in self.files:
            names = [s.split('::', 1)[1] for s in results.CRITICAL if s.startswith(file + '::')]
            source = "import test, {describe} from 'node:test';\n" + f"describe({json.dumps(file)},()=>{{\n"
            for name in names:
                parent, _, child = name.partition('::')
                body = f"test({json.dumps(parent)}, async t => {{await t.test({json.dumps(child)},()=>{{}});}});" if child else f"test({json.dumps(name)},()=>{{}});"
                source += (change(body) if change else body) + '\n'
            (self.root / file).write_text(source + '\n});\n')

    def run_node(self, files, timeout=60, workers=3):
        output = self.root / 'junit.xml'
        env = dict(os.environ)
        env.pop('NODE_TEST_CONTEXT', None)
        run = subprocess.run(['node', '--test', f'--test-concurrency={workers}',
                              '--test-timeout=180000', '--test-reporter=junit',
                              f'--test-reporter-destination={output}', *files],
                             cwd=self.root, env=env, capture_output=True, timeout=timeout)
        return run, output

    def test_failure_annotations_use_real_test_file_and_line(self):
        self.root = self.root / 'workspace/doctorcre-app'
        (self.root / 'test').mkdir(parents=True)
        file = self.root / 'test/failing.test.mjs'
        file.write_text("import test from 'node:test';\nimport assert from 'node:assert/strict';\n"
                        "test('failure case', () => {\n  assert.equal(1, 2);\n});\n"
                        "test('later pass', () => {});\n")
        self.produce()
        self.files = ['test/failing.test.mjs']
        run, output = self.run_node(self.files[:1])
        self.assertNotEqual(run.returncode, 0)
        subprocess.run(['python3', str(ROOT / 'scripts/browser-results.py'), str(output),
                        '--files', json.dumps(self.files)], cwd=self.root, capture_output=True, timeout=30)
        case = next(results.ET.parse(output).iter('testcase'))
        self.assertEqual(case.get('file'), 'test/failing.test.mjs')
        self.assertEqual(case.get('line'), '4')
        self.assertIsNotNone(case.find('failure'))
        self.assertEqual(len(list(results.ET.parse(output).iter('testcase'))), 2)
    def test_native_pass_and_nested_identity_all_20_once(self):
        self.produce()
        for file in self.files:
            run, output = self.run_node([file])
            self.assertEqual(run.returncode, 0, run.stderr)
            results.verify(output, [file])

    def test_native_skipped_failed_omitted_duplicate_and_interrupted_critical(self):
        changes = {
            'skip': lambda s: s.replace(',()=>{}', ',{skip:true},()=>{}'),
            'failure': lambda s: s.replace('()=>{}', "()=>{throw Error('seeded')}"),
            'omission': lambda s: '',
            'duplicate': lambda s: s + s,
            'interrupted': lambda s: s.replace('()=>{}', ',{timeout:10},async()=>new Promise(()=>{})').replace(',,', ','),
        }
        for name, change in changes.items():
            with self.subTest(name=name):
                self.produce(change)
                _, output = self.run_node(self.files[:1])
                with self.assertRaises(ValueError):
                    results.verify(output, self.files[:1])

    def test_same_case_name_in_another_file_cannot_replace_critical_identity(self):
        self.produce()
        file = self.root / self.files[0]
        file.write_text(file.read_text().replace(self.files[0], 'test/other.test.mjs'))
        _, output = self.run_node(self.files[:1])
        with self.assertRaises(ValueError):
            results.verify(output, self.files[:1])

    def test_missing_truncated_empty_and_deleted_file_refused(self):
        output = self.root / '1.xml'
        with self.assertRaises(OSError):
            results.verify(output, self.files[:1])
        self.produce()
        _, output = self.run_node(self.files[:1])
        native = output.read_text()
        for data in [native[:-30], '<?xml version="1.0"?><testsuites/>']:
            output.write_text(data)
            with self.assertRaises((ValueError, results.ET.ParseError)):
                results.verify(output, self.files[:1])
        output.write_text(native)
        (self.root / self.files[-1]).unlink()
        result = subprocess.run(['python3', str(ROOT / 'scripts/browser-results.py'), str(output),
                                 '--files', json.dumps(self.files[:1])], cwd=self.root,
                                capture_output=True, text=True, timeout=30)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('critical test file missing from inventory', result.stderr)

    def test_empty_selection_does_not_require_a_junit_file(self):
        results.verify(self.root / 'absent.xml', [])

    def test_early_failure_later_pass_and_killed_runner_remain_red(self):
        self.produce(lambda s: s + "test('later pass',()=>{});" if 'authentication loss' in s else s)
        file = self.root / self.files[-1]
        file.write_text(file.read_text().replace('()=>{}', "()=>{throw Error('early')} ", 1))
        run, _ = self.run_node(self.files[-1:])
        self.assertNotEqual(run.returncode, 0)
        self.produce(lambda s: s.replace('()=>{}', '()=>{process.kill(process.pid,"SIGKILL")}'))
        run, output = self.run_node(self.files[:1])
        self.assertNotEqual(run.returncode, 0)
        with self.assertRaises(ValueError):
            results.verify(output, self.files[:1])

    def test_killed_shard_cannot_supply_complete_report(self):
        self.produce(lambda s: s.replace('()=>{}', '()=>{process.kill(process.ppid,"SIGKILL")}'))
        run, output = self.run_node(self.files[:1])
        self.assertNotEqual(run.returncode, 0)
        with self.assertRaises((OSError, ValueError, results.ET.ParseError)):
            results.verify(output, self.files[:1])

    def test_native_shards_partition_working_tree_inventory_once(self):
        self.files = sorted(str(p.relative_to(ROOT)) for pattern in ('*.test.mjs', '*.browser.ts')
                            for p in (ROOT / 'test').glob(pattern) if not p.name.endswith('-check.test.mjs'))
        for file in self.files:
            (self.root / file).write_text("import test from 'node:test'; test(" + json.dumps(file) + ",()=>{});")
        union = []
        env = {key: value for key, value in os.environ.items()
               if key not in ('GITHUB_OUTPUT', 'GITHUB_EVENT_NAME', 'BASE_SHA')}
        plan = subprocess.check_output(['node', 'scripts/ci-test-shards.mjs'], cwd=ROOT.parent, env=env, text=True)
        shards = json.loads(next(line.removeprefix('browser=') for line in plan.splitlines()
                                 if line.startswith('browser=')))['include']
        for shard in (entry for entry in shards if entry['lane'] == 'shard'):
            run, output = self.run_node(shard['files'], workers=shard['workers'])
            self.assertEqual(run.returncode, 0, run.stderr)
            names = [e.get('name') for e in results.ET.parse(output).iter('testcase')]
            self.assertCountEqual(names, shard['files'])
            union.extend(names)
        self.assertEqual(sorted(union), self.files)
        self.assertEqual(len(set(union)), len(union))
        print(f'native partition: {len(union)} files, no duplicates')

if __name__ == '__main__':
    unittest.main()
