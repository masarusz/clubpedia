import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const script = new URL('../scripts/monthly-refresh.sh', import.meta.url);
const binary = Buffer.from([0, 255, 128, 1]);
const newPath = 'public/new/[data]\nfile.bin';
const statusFile = 'clubpedia-refresh-status.md';

function fixture(root) {
  const repo = join(root, 'repo');
  const origin = join(root, 'origin.git');
  const notify = join(root, 'notify');
  const bin = join(root, 'bin');
  const realGit = execFileSync('/bin/bash', ['-c', 'command -v git'], { cwd: root, encoding: 'utf8' }).trim();
  const env = {
    ...process.env, PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`,
    REAL_GIT: realGit, NOTIFY_DIR: notify, GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file',
  };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[key];

  function put(path, data, mode) {
    const dest = join(repo, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, data, { mode });
  }
  mkdirSync(bin);
  writeFileSync(join(bin, 'osascript'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(bin, 'git'), `#!/bin/bash
case "$FAIL_AT:$1:$*" in
  fifo:status:*--porcelain=v1*--untracked-files=all*) "$REAL_GIT" "$@"; printf '?? public/fifo\\0'; exit ;;
  preflight-fetch:fetch:*) exit 5 ;;
  add:add:*) "$REAL_GIT" "$@" && exit 6 ;;
  commit:commit:*) exit 6 ;;
  push:push:push\\ origin\\ main) exit 6 ;;
  tag-push:push:push\\ origin\\ v*) exit 6 ;;
esac
exec "$REAL_GIT" "$@"
`, { mode: 0o755 });
  writeFileSync(join(bin, 'cp'), `#!/bin/bash
case "$FAIL_AT:$*" in
  copy:*failed-*) exit 9 ;;
  verify:*failed-*) /bin/cp "$@" || exit; printf wrong >> "\${!#}"; exit ;;
esac
exec /bin/cp "$@"
`, { mode: 0o755 });

  writeFileSync(join(bin, 'date'), `#!/bin/sh
if [ "$FAIL_AT" = retention ] && [ "$1" = +%s ]; then
  echo 946684800
  exit 0
fi
exec /bin/date "$@"
`, { mode: 0o755 });

  put('.gitignore', 'reports/\n.cache/\n');
  put('scripts/monthly-refresh.sh', '');
  copyFileSync(script, join(repo, 'scripts/monthly-refresh.sh'));
  put('public/js/version.js', "export const VERSION = '1.2.3';\n");
  put('public/index.html', '<script src="js/version.js?v=1.2.3"></script>\n');
  put('public/stale.bin', binary);
  put('README.md', '> Status: v1.2.3\n\n## Changelog\n');
  put('tests/ui.test.mjs', '// 1.2.3\n');
  put('curated/clubs.json', '{}\n');
  put('curated/manual.json', '{}\n');
  put('tools/sources.lock.json', JSON.stringify({ openfootball: { sha: 'a'.repeat(40) } }));
  put('tools/fetch-sources.mjs', `
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
mkdirSync('.cache', { recursive: true });
writeFileSync('.cache/keep', 'cache');
if (process.env.FAIL_AT !== 'dry') appendFileSync('tools/sources.lock.json', '\\n');
if (process.env.FAIL_AT === 'fetch') {
  writeFileSync('tools/sources.lock.json.tmp-123-abc', 'partial lock');
  process.exit(4);
}
`);
  put('tools/build-data.mjs', `
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
const failure = process.env.FAIL_AT;
if (failure !== 'dry') {
  mkdirSync('public/new', { recursive: true });
  writeFileSync(${JSON.stringify(newPath)}, Buffer.from(${JSON.stringify([...binary])}));
  rmSync('public/stale.bin');
  appendFileSync('curated/clubs.json', '\\n');
}
if (failure === 'fifo') execFileSync('mkfifo', ['public/fifo']);
if (failure === 'unexpected') writeFileSync('public/js/version.js', 'invalid version');
if (failure === 'outside') appendFileSync('curated/manual.json', 'hand edit');
if (failure === 'head') execFileSync('git', ['commit', '--allow-empty', '-m', 'external']);
if (failure === 'branch') execFileSync('git', ['switch', '-c', 'external']);
if (['build', 'outside', 'head', 'branch', 'copy', 'verify', 'retention', 'fifo'].includes(failure)) process.exit(5);
if (['INT', 'TERM', 'HUP'].includes(failure)) {
  process.kill(process.ppid, 'SIG' + failure);
  process.kill(process.pid, 'SIG' + failure);
}
if (failure === 'shell-only') {
  process.kill(process.ppid, 'SIGTERM');
}
`);
  put('tools/refresh-guard.mjs', `
import { writeFileSync } from 'node:fs';
const forced = process.argv.includes('--synthetic-hold');
writeFileSync(process.argv[process.argv.indexOf('--report') + 1], 'guard from this run\\n');
if (forced || process.env.FAIL_AT === 'hold') process.exit(2);
`);
  put('tests/run.mjs', `
import { readFileSync } from 'node:fs';
const bumped = readFileSync('public/js/version.js', 'utf8').includes('1.2.4');
if (process.env.FAIL_AT === 'test' || (process.env.FAIL_AT === 'after-bump' && bumped)) process.exit(7);
`);
  put('audit-before-push', '#!/bin/sh\nexit 0\n', 0o755);
  put('scripts/deploy.sh', '#!/bin/sh\n[ "$FAIL_AT" != deploy ]\n', 0o755);

  const git = (...args) => execFileSync(realGit, args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '--bare', origin);
  git('init', '-b', 'main');
  git('config', 'user.name', 'Refresh Test');
  git('config', 'user.email', 'refresh@example.invalid');
  git('add', '.');
  git('commit', '-m', 'fixture');
  git('remote', 'add', 'origin', origin);
  git('push', '-u', 'origin', 'main');
  put('reports/refresh-guard.txt', 'previous report\n');

  function run(failure, args, code, outcome) {
    const result = spawnSync('/bin/bash', ['scripts/monthly-refresh.sh', ...args], {
      cwd: repo, env: { ...env, FAIL_AT: failure }, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    const status = readFileSync(join(notify, statusFile), 'utf8');
    assert.equal(result.status, code, `${result.stdout}\n${result.stderr}\n${status}`);
    assert.ok(status.startsWith(`# Clubpedia refresh ${outcome}\n`), status);
    return status;
  }

  const copies = () => readdirSync(notify).filter(name => name.startsWith('failed-')).sort();
  return { repo, notify, git, put, run, copies };
}

const cases = [
  ['fetch', 'fetch refreshed sources', 1, 'BROKE', 'restored'],
  ['build', 'build data', 1, 'BROKE', 'restored'],
  ['hold', 'refresh guard', 2, 'HOLD', 'restored'],
  ['forced-hold', 'refresh guard (forced HOLD)', 2, 'HOLD', 'restored'],
  ['test', 'test suite before version bump', 1, 'BROKE', 'restored'],
  ['unexpected', 'patch version bump and README changelog', 1, 'BROKE', 'restored'],
  ['after-bump', 'test suite after version bump', 1, 'BROKE', 'restored'],
  ['add', 'commit monthly refresh', 1, 'BROKE', 'restored'],
  ['commit', 'commit monthly refresh', 1, 'BROKE', 'restored'],
  ['push', 'push main', 1, 'BROKE', 'head'],
  ['deploy', 'deploy site', 1, 'BROKE', 'head'],
  ['tag-push', 'tag release', 1, 'BROKE', 'head'],
  ['shell-only', 'build data', 143, 'BROKE', 'restored'],
  ['INT', 'build data', 130, 'BROKE', 'restored'],
  ['TERM', 'build data', 143, 'BROKE', 'restored'],
  ['HUP', 'build data', 129, 'BROKE', 'restored'],
  ['dirty', 'preflight', 1, 'BROKE', 'preflight'],
  ['not-main', 'preflight', 1, 'BROKE', 'preflight'],
  ['preflight-fetch', 'preflight', 1, 'BROKE', 'preflight'],
  ['copy', 'build data', 1, 'BROKE', 'copy'],
  ['fifo', 'build data', 1, 'BROKE', 'copy'],
  ['verify', 'build data', 1, 'BROKE', 'copy'],
  ['outside', 'build data', 1, 'BROKE', 'outside'],
  ['head', 'build data', 1, 'BROKE', 'head'],
  ['branch', 'build data', 1, 'BROKE', 'branch'],
  ['dry-run', 'audit before push', 0, 'DRY RUN PASS', 'dry'],
  ['retention', 'build data', 1, 'BROKE', 'restored'],
];

export function register(test) {
  for (const [name, step, code, outcome, state] of cases) {
    test(`monthly refresh cleanup: ${name}`, () => {
      const root = mkdtempSync(join(tmpdir(), 'refresh-cleanup-'));
      try {
        const { repo, notify, git, put, run, copies } = fixture(root);
        const start = git('rev-parse', 'HEAD');
        if (name === 'dirty') {
          put('README.md', 'user edit\n');
          git('add', 'README.md');
          put('public/local.txt', 'untracked user edit\n');
        }
        if (name === 'not-main') git('switch', '-c', 'other');
        let collision;
        if (name === 'retention') {
          const stamp = execFileSync('/bin/date', ['-r', '946684800', '+%Y-%m-%d-%H%M%S'], { encoding: 'utf8' }).trim();
          collision = join(notify, `failed-${stamp}`);
          mkdirSync(collision, { recursive: true });
          writeFileSync(join(collision, 'keep'), 'original archive');
          for (let day = 11; day <= 15; day += 1) mkdirSync(join(notify, `failed-1999-01-${day}-000000`));
        }
        const before = git('status', '--porcelain');
        const failure = { 'dry-run': 'none' }[name] ?? name;
        const args = { 'dry-run': ['--dry-run'], 'forced-hold': ['--force-hold'] }[name] ?? [];
        const status = run(failure, args, code, outcome);
        assert.ok(status.includes(`- Step: ${step}`), status);
        const dirty = git('status', '--porcelain');
        if (state === 'preflight' || state === 'dry') {
          assert.deepEqual(copies(), []);
          if (state === 'preflight') assert.equal(dirty, before);
          else assert.match(dirty, /public\/stale.bin/);
          assert.equal(git('rev-parse', 'HEAD'), start);
          if (state === 'preflight') {
            assert.match(status, /not restored \(preflight did not pass\)/);
            assert.equal(readFileSync(join(repo, 'reports/refresh-guard.txt'), 'utf8'), 'previous report\n');
          } else {
            assert.doesNotMatch(status, /Failure copy/);
          }
          return;
        }

        const archives = copies();
        assert.equal(archives.length, name === 'retention' ? 7 : 1);
        if (name === 'retention') {
          assert.match(status, /Older failure copies: .*failed-1999-01-11-000000/);
          assert.equal(readFileSync(join(collision, 'keep'), 'utf8'), 'original archive');
        }
        const saved = join(notify, archives.at(-1));
        assert.ok(status.includes(saved), status);
        if (state === 'copy') {
          assert.match(status, /not restored \(copy or verification failed\)/);
          assert.match(dirty, /public\/stale.bin/);
          assert.deepEqual(readFileSync(join(repo, newPath)), binary);
          return;
        }

        const guardWritten = ['hold', 'forced-hold', 'test', 'unexpected', 'after-bump', 'add', 'commit', 'push', 'deploy', 'tag-push'].includes(name);
        assert.equal(existsSync(join(saved, 'refresh-guard.txt')), guardWritten);
        if (guardWritten) assert.equal(readFileSync(join(saved, 'refresh-guard.txt'), 'utf8'), 'guard from this run\n');
        if (outcome === 'HOLD') assert.ok(status.includes(`- Guard report: \`${join(saved, 'refresh-guard.txt')}\``), status);
        assert.equal(readdirSync(saved).filter(file => file.endsWith('.log')).length, 1);
        const savedLog = readFileSync(join(saved, readdirSync(saved).find(file => file.endsWith('.log'))), 'utf8');
        assert.match(savedLog, /STATUS /);
        assert.ok(savedLog.includes(`OUTCOME ${outcome}`));
        const changed = readFileSync(join(saved, 'changed-paths.z'), 'utf8');
        const committed = readFileSync(join(saved, 'committed-paths.z'), 'utf8');
        const patch = readFileSync(join(saved, 'changes.patch'), 'utf8');
        if (name === 'fetch') assert.equal(readFileSync(join(saved, 'files/tools/sources.lock.json.tmp-123-abc'), 'utf8'), 'partial lock');
        if (name === 'unexpected') assert.match(status, /unexpected exit 1/);
        if (name !== 'forced-hold') {
          assert.ok(changed.includes('tools/sources.lock.json\0') || committed.includes('tools/sources.lock.json\0'));
          if (name !== 'fetch') {
            assert.ok(changed.includes(`${newPath}\0`) || committed.includes(`${newPath}\0`));
            assert.deepEqual(readFileSync(join(saved, 'files', newPath)), binary);
            assert.match(patch, /GIT binary patch/);
          }
          assert.equal(readFileSync(join(repo, '.cache/keep'), 'utf8'), 'cache');
        }

        if (state === 'restored') {
          assert.match(status, /; restored\n/);
          assert.equal(dirty, '');
          assert.equal(git('rev-parse', 'HEAD'), start);
          run('dry', ['--dry-run'], 0, 'DRY RUN PASS');
          assert.deepEqual(copies(), archives);
        } else if (state === 'outside') {
          assert.match(status, /Paths left in place: curated\/manual.json/);
          assert.equal(dirty, 'M curated/manual.json');
          assert.equal(readFileSync(join(saved, 'files/curated/manual.json'), 'utf8'), '{}\nhand edit');
        } else if (state === 'branch') {
          assert.match(status, /not restored \(branch or HEAD changed, branch external\)/);
          assert.match(dirty, /public\/stale.bin/);
        } else {
          const head = git('rev-parse', 'HEAD');
          assert.notEqual(head, start);
          assert.match(status, /not restored \(branch or HEAD changed/);
          assert.ok(status.includes(`HEAD: ${head}`));
          assert.ok(status.includes(`origin/main contains HEAD: ${['deploy', 'tag-push'].includes(name) ? 'yes' : 'no'}`));
          if (name === 'head') {
            assert.match(dirty, /public\/stale.bin/);
            assert.match(status, /Uncommitted paths: .*public\/stale.bin/);
          } else {
            assert.equal(dirty, '');
            assert.match(status, /Uncommitted paths: none/);
            assert.ok(status.includes(name === 'tag-push' ? `Tag v1.2.4: ${head}` : 'Tag v1.2.4: absent'));
          }
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
}
