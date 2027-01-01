// Tests for canonical/.github/scripts/check-changeset.mjs (node --test). The pure rules are tested
// directly; the script runs end to end against temp git repos (real git, no network).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CHANGESET_FILE,
  changedConsumerFields,
  chooseBase,
  evaluate,
  isPublishedPath,
  parsePathsArg,
} from '../canonical/.github/scripts/check-changeset.mjs'

const SCRIPT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../canonical/.github/scripts/check-changeset.mjs',
)

const PKG = {
  name: '@strutvane/redis',
  version: '0.2.0-next.0',
  files: ['dist', 'README.md', 'LICENSE', 'migrations'],
  dependencies: { '@redis/client': '6.3.1' },
  devDependencies: { vitest: '5.1.0' },
}
const CS = '---\n"@strutvane/redis": patch\n---\n\nFix the lock timeout.\n'

const run = (changes, { basePkg = PKG, headPkg = PKG, changesets = {} } = {}) =>
  evaluate({
    changes: changes.map((path) => ({ status: 'M', path })),
    basePkg,
    headPkg,
    changesets: new Map(Object.entries(changesets)),
  })

describe('isPublishedPath', () => {
  const files = PKG.files
  test('src, tsdown config and shipped folders are published code', () => {
    for (const p of ['src/index.ts', 'tsdown.config.ts', 'migrations/0001.sql', 'dist/x.mjs']) {
      assert.equal(isPublishedPath(p, files), true, p)
    }
  })
  test('README, CHANGELOG, LICENSE, docs/*.md, tests and CI are not', () => {
    for (const p of [
      'README.md',
      'CHANGELOG.md',
      'LICENSE',
      'docs/guide.md',
      'test/a.test.ts',
      '.github/workflows/ci.yml',
      'package-lock.json',
      'vitest.config.ts',
      'NEXT.md',
    ]) {
      assert.equal(isPublishedPath(p, files), false, p)
    }
  })
  test('a files entry matches whole path segments only, and globs are ignored', () => {
    assert.equal(isPublishedPath('migrations-old/x.sql', ['migrations']), false)
    assert.equal(isPublishedPath('skeleton/template/a.ts', ['./skeleton/template/']), true)
    assert.equal(isPublishedPath('anything.js', ['*.js', 42]), false)
  })
})

describe('changedConsumerFields', () => {
  test('consumer fields count; dev-only fields and key order do not', () => {
    assert.deepEqual(
      changedConsumerFields(PKG, { ...PKG, devDependencies: { vitest: '5.2.0' }, scripts: {} }),
      [],
    )
    assert.deepEqual(
      changedConsumerFields(
        { a: 1, exports: { '.': { types: 'x', default: 'y' } } },
        { exports: { '.': { default: 'y', types: 'x' } }, a: 1 },
      ),
      [],
    )
    assert.deepEqual(
      changedConsumerFields(PKG, {
        ...PKG,
        dependencies: { '@redis/client': '6.4.0' },
        strutvane: { compat: '^0.2.0-next.0' },
      }),
      ['dependencies', 'strutvane'],
    )
  })
})

describe('evaluate', () => {
  test('docs, tests and CI changes pass without a changeset', () => {
    const r = run(['README.md', 'test/a.test.ts', '.github/workflows/ci.yml', 'docs/x.md'])
    assert.deepEqual(r.problems, [])
  })
  test('a src change without a changeset fails with the fix', () => {
    const r = run(['src/index.ts'])
    assert.equal(r.problems.length, 1)
    assert.match(r.problems[0], /src\/index\.ts.*npx changeset.*--empty/s)
  })
  test('a src change with a changeset for this package passes', () => {
    assert.deepEqual(run(['src/index.ts'], { changesets: { '.changeset/a.md': CS } }).problems, [])
  })
  test('an empty changeset (npx changeset --empty) acknowledges a no-release change', () => {
    const r = run(['src/index.ts'], { changesets: { '.changeset/a.md': '---\n---\n' } })
    assert.deepEqual(r.problems, [])
  })
  test('a runtime dependency bump needs a changeset; a dev dependency bump does not', () => {
    const prod = { ...PKG, dependencies: { '@redis/client': '6.4.0' } }
    assert.match(
      run(['package.json'], { headPkg: prod }).problems[0],
      /package\.json "dependencies"/,
    )
    const dev = { ...PKG, devDependencies: { vitest: '5.2.0' } }
    assert.deepEqual(run(['package.json', 'package-lock.json'], { headPkg: dev }).problems, [])
  })
  test('a release commit (version changed) passes: it consumes the changesets', () => {
    const r = run(['package.json', 'CHANGELOG.md', 'src/x.ts'], {
      headPkg: { ...PKG, version: '0.2.0-next.1' },
    })
    assert.deepEqual(r.problems, [])
    assert.match(r.notes[0], /release commit/)
  })
  test('a changeset that names another package fails', () => {
    const r = run(['src/a.ts'], {
      changesets: { '.changeset/a.md': '---\n"@strutvane/auth": patch\n---\n\nx\n' },
    })
    assert.match(r.problems[0], /releases "@strutvane\/auth".*package is "@strutvane\/redis"/)
  })
  test('major is refused before 1.0 (decision #128) and allowed from 1.0', () => {
    const major = { '.changeset/a.md': '---\n"@strutvane/redis": major\n---\n\nBreaking.\n' }
    assert.match(run(['src/a.ts'], { changesets: major }).problems[0], /minor/)
    const v1 = { ...PKG, version: '1.2.0' }
    assert.deepEqual(
      run(['src/a.ts'], { basePkg: v1, headPkg: v1, changesets: major }).problems,
      [],
    )
  })
  test('a broken or summary-less changeset fails even when nothing published changed', () => {
    assert.match(
      run(['README.md'], { changesets: { '.changeset/a.md': 'no front matter' } }).problems[0],
      /front matter/,
    )
    assert.match(
      run(['README.md'], {
        changesets: { '.changeset/a.md': '---\n"@strutvane/redis": patch\n---\n' },
      }).problems[0],
      /no summary/,
    )
    assert.match(
      run(['src/a.ts'], {
        changesets: { '.changeset/a.md': '---\n@strutvane/redis: huge\n---\nx' },
      }).problems[0],
      /front matter line/,
    )
  })
  test('a first package.json (no base) with src counts as a change needing a changeset', () => {
    const r = run(['package.json', 'src/a.ts'], { basePkg: {} })
    assert.equal(r.problems.length, 1)
  })
})

describe('CHANGESET_FILE and chooseBase', () => {
  test('changeset files, not the Changesets README or config', () => {
    assert.ok(CHANGESET_FILE.test('.changeset/brave-cats-run.md'))
    for (const p of ['.changeset/README.md', '.changeset/config.json', '.changeset/x/y.md']) {
      assert.ok(!CHANGESET_FILE.test(p), p)
    }
  })
  test('the base comes from --base, the event, or falls back to the parent commit', () => {
    assert.deepEqual(chooseBase({ event: 'push', base: 'abc', argBase: undefined }), {
      base: 'abc',
    })
    assert.deepEqual(chooseBase({ event: 'push', base: '0'.repeat(40), argBase: undefined }), {
      base: undefined,
    })
    assert.deepEqual(chooseBase({ event: 'pull_request', base: '', argBase: undefined }), {
      base: undefined,
    })
    assert.ok('skip' in chooseBase({ event: 'workflow_dispatch', base: '', argBase: undefined }))
    assert.ok('skip' in chooseBase({ event: 'schedule', base: 'abc', argBase: undefined }))
    assert.deepEqual(chooseBase({ event: 'schedule', base: '', argBase: 'main' }), {
      base: 'main',
    })
  })
})

// End to end against real temp git repos.
describe('--paths (the app template: private, but copied into every new app)', () => {
  const SKEL = { name: 'strutvane-skeleton', version: '0.3.0', private: true }
  const SCS = '---\n"strutvane-skeleton": minor\n---\n\nTeams README steps.\n'
  const PATHS = ['template/', 'skeleton.json', 'src/']
  const evalPaths = (paths, changesets = {}) =>
    evaluate({
      changes: paths.map((path) => ({ status: 'M', path })),
      basePkg: SKEL,
      headPkg: SKEL,
      changesets: new Map(Object.entries(changesets)),
      paths: PATHS,
    })

  test('parsePathsArg reads a comma list, is absent without the flag, and refuses an empty one', () => {
    assert.deepEqual(parsePathsArg(['node', 's', '--paths', 'template/, skeleton.json,src/']), [
      'template/',
      'skeleton.json',
      'src/',
    ])
    assert.equal(parsePathsArg(['node', 's']), undefined)
    assert.throws(() => parsePathsArg(['node', 's', '--paths']), /comma-separated/)
    assert.throws(() => parsePathsArg(['node', 's', '--paths', '--base']), /comma-separated/)
    assert.throws(() => parsePathsArg(['node', 's', '--paths', ' , ']), /empty/)
  })
  test('a template, manifest or src change needs a changeset; tests, docs and CI do not', () => {
    assert.match(evalPaths(['template/config/app.ts']).problems[0], /adds no changeset/)
    assert.match(evalPaths(['skeleton.json']).problems[0], /skeleton\.json/)
    assert.match(evalPaths(['src/render.ts']).problems[0], /adds no changeset/)
    assert.deepEqual(
      evalPaths(['test/render.test.ts', 'README.md', '.github/workflows/ci.yml']).problems,
      [],
    )
    // A folder entry matches whole segments only.
    assert.deepEqual(evalPaths(['templates-old/x.ts']).problems, [])
  })
  test('with --paths, package.json fields do not count (the template ships its own package.json)', () => {
    const r = evaluate({
      changes: [{ status: 'M', path: 'package.json' }],
      basePkg: { ...SKEL, dependencies: { a: '1' } },
      headPkg: { ...SKEL, dependencies: { a: '2' } },
      changesets: new Map(),
      paths: PATHS,
    })
    assert.deepEqual(r.problems, [])
  })
  test('a changeset naming the private package passes', () => {
    assert.deepEqual(evalPaths(['template/README.md'], { '.changeset/a.md': SCS }).problems, [])
  })
})

describe('check-changeset.mjs end to end (temp git repos)', () => {
  const dirs = []
  after(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true })
  })

  const git = (cwd, ...args) => {
    const r = spawnSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd, encoding: 'utf8' },
    )
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  const write = (cwd, files) => {
    for (const [rel, content] of Object.entries(files)) {
      const file = join(cwd, rel)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
    }
  }
  const commit = (cwd, files, message = 'change') => {
    write(cwd, files)
    git(cwd, 'add', '-A')
    git(cwd, 'commit', '-q', '-m', message)
    return git(cwd, 'rev-parse', 'HEAD')
  }
  const newRepo = () => {
    const cwd = mkdtempSync(join(tmpdir(), 'sv-changeset-'))
    dirs.push(cwd)
    git(cwd, 'init', '-q', '-b', 'main')
    return cwd
  }
  const check = (cwd, env = {}, args = []) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, CHANGE_EVENT: 'push', CHANGE_BASE: '', ...env },
    })
    return { status: r.status, out: `${r.stdout}${r.stderr}` }
  }

  test('a push of a src change without a changeset fails; adding one passes', () => {
    const cwd = newRepo()
    const base = commit(cwd, { 'package.json': PKG, 'src/a.ts': 'export {}\n' })
    commit(cwd, { 'src/a.ts': 'export const a = 1\n' })
    const bad = check(cwd, { CHANGE_BASE: base })
    assert.equal(bad.status, 1, bad.out)
    assert.match(bad.out, /adds no changeset/)
    commit(cwd, { '.changeset/a.md': CS })
    const good = check(cwd, { CHANGE_BASE: base })
    assert.equal(good.status, 0, good.out)
  })

  test('a pull request is judged from the merge-base, not the moving base branch', () => {
    const cwd = newRepo()
    const root = commit(cwd, { 'package.json': PKG, 'src/a.ts': 'export {}\n' })
    git(cwd, 'checkout', '-q', '-b', 'feature')
    commit(cwd, { 'test/a.test.ts': '// test\n' })
    git(cwd, 'checkout', '-q', 'main')
    const mainTip = commit(cwd, { 'src/a.ts': 'export const moved = 1\n' })
    git(cwd, 'checkout', '-q', 'feature')
    const r = check(cwd, { CHANGE_EVENT: 'pull_request', CHANGE_BASE: mainTip })
    assert.equal(r.status, 0, r.out)
    assert.ok(root)
  })

  test('first commit passes; a new branch (before = 000…) checks the last commit', () => {
    const cwd = newRepo()
    commit(cwd, { 'package.json': PKG, 'src/a.ts': 'export {}\n' })
    const first = check(cwd, { CHANGE_BASE: '0'.repeat(40) })
    assert.equal(first.status, 0, first.out)
    assert.match(first.out, /first commit/)
    commit(cwd, { 'src/a.ts': 'export const b = 2\n' })
    const second = check(cwd, { CHANGE_BASE: '0'.repeat(40) })
    assert.equal(second.status, 1, second.out)
  })

  test('a base commit that does not exist fails closed with the fetch-depth hint', () => {
    const cwd = newRepo()
    commit(cwd, { 'package.json': PKG })
    const r = check(cwd, { CHANGE_BASE: 'f'.repeat(40) })
    assert.equal(r.status, 1)
    assert.match(r.out, /not in this checkout.*fetch-depth: 0/s)
  })

  test('a release commit passes, a manual dispatch is skipped, a private package is skipped', () => {
    const cwd = newRepo()
    const base = commit(cwd, { 'package.json': PKG, '.changeset/a.md': CS, 'src/a.ts': 'x\n' })
    unlinkSync(join(cwd, '.changeset/a.md'))
    commit(cwd, {
      'package.json': { ...PKG, version: '0.2.0-next.1' },
      'CHANGELOG.md': '# x\n\n## 0.2.0-next.1\n\n- Fix.\n',
    })
    assert.equal(check(cwd, { CHANGE_BASE: base }).status, 0)
    const dispatch = check(cwd, { CHANGE_EVENT: 'workflow_dispatch' })
    assert.match(dispatch.out, /skipped/)
    write(cwd, { 'package.json': { ...PKG, private: true } })
    assert.match(check(cwd, { CHANGE_BASE: base }).out, /private/)
  })

  test('--paths checks a private package instead of skipping it', () => {
    const cwd = newRepo()
    const skel = { name: 'strutvane-skeleton', version: '0.3.0', private: true }
    const base = commit(cwd, { 'package.json': skel, 'template/config/app.ts': 'x\n' })
    commit(cwd, { 'template/config/app.ts': 'y\n' })
    const args = ['--paths', 'template/,skeleton.json,src/']
    const bad = check(cwd, { CHANGE_BASE: base }, args)
    assert.equal(bad.status, 1, bad.out)
    assert.match(bad.out, /template\/config\/app\.ts/)
    assert.match(check(cwd, { CHANGE_BASE: base }).out, /private/)
    commit(cwd, { '.changeset/a.md': '---\n"strutvane-skeleton": patch\n---\n\nFix.\n' })
    const good = check(cwd, { CHANGE_BASE: base }, args)
    assert.equal(good.status, 0, good.out)
  })

  test('--base works locally against a branch name', () => {
    const cwd = newRepo()
    commit(cwd, { 'package.json': PKG, 'src/a.ts': 'x\n' })
    git(cwd, 'checkout', '-q', '-b', 'work')
    commit(cwd, { 'src/a.ts': 'y\n' })
    const r = check(cwd, { CHANGE_EVENT: '' }, ['--base', 'main'])
    assert.equal(r.status, 1, r.out)
  })
})
