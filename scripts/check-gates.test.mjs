// Tests for canonical/.github/scripts/check-gates.mjs, the `ci passed` aggregator (node --test).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  evaluateGates,
  formatReport,
  parseJobList,
} from '../canonical/.github/scripts/check-gates.mjs'

const SCRIPT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../canonical/.github/scripts/check-gates.mjs',
)

/** A `toJSON(needs)`-shaped object from `{ job: result }`. */
const needs = (results) =>
  Object.fromEntries(Object.entries(results).map(([job, result]) => [job, { result, outputs: {} }]))

const ALL_GREEN = {
  verify: 'success',
  'verify-macos': 'success',
  repeat: 'success',
  security: 'success',
  'package-check': 'success',
  integration: 'success',
}

/** Run the script with the given environment; returns { status, stdout, stderr }. */
function run(env) {
  const r = spawnSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
  })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

describe('parseJobList', () => {
  test('splits on commas, trims, drops empties', () => {
    assert.deepEqual(parseJobList(' verify-macos , ,repeat,'), ['verify-macos', 'repeat'])
    assert.deepEqual(parseJobList(''), [])
    assert.deepEqual(parseJobList(undefined), [])
  })
})

describe('evaluateGates', () => {
  test('every gate green: passes', () => {
    const report = evaluateGates(needs(ALL_GREEN), [])
    assert.equal(report.ok, true)
    assert.equal(report.lines.length, 6)
    assert.deepEqual(report.problems, [])
  })

  test('pull request: macOS skipped and allowed to skip: passes, and says why', () => {
    const report = evaluateGates(needs({ ...ALL_GREEN, 'verify-macos': 'skipped' }), [
      'verify-macos',
    ])
    assert.equal(report.ok, true)
    const mac = report.lines.find((l) => l.job === 'verify-macos')
    assert.equal(mac?.note, 'allowed to skip in this run')
  })

  test('release or nightly: macOS skipped but required: fails (fails closed)', () => {
    const report = evaluateGates(needs({ ...ALL_GREEN, 'verify-macos': 'skipped' }), [])
    assert.equal(report.ok, false)
    assert.match(
      formatReport(report),
      /FAIL verify-macos: skipped \(skipped, but this run requires it\)/,
    )
  })

  test('SKIPPABLE never excuses a failure or a cancellation', () => {
    for (const result of ['failure', 'cancelled']) {
      const report = evaluateGates(needs({ ...ALL_GREEN, 'verify-macos': result }), [
        'verify-macos',
      ])
      assert.equal(report.ok, false, result)
    }
  })

  test('only the named job may skip: any other skipped gate fails', () => {
    const report = evaluateGates(needs({ ...ALL_GREEN, repeat: 'skipped' }), ['verify-macos'])
    assert.equal(report.ok, false)
    assert.equal(report.lines.find((l) => l.job === 'repeat')?.ok, false)
  })

  test('a failed gate fails and points at the job log', () => {
    const report = evaluateGates(needs({ ...ALL_GREEN, verify: 'failure' }), [])
    assert.equal(report.ok, false)
    assert.match(formatReport(report), /FAIL verify: failure \(open the job log/)
  })

  test('a cancelled gate fails with the re-run hint (a macOS job that never got a runner)', () => {
    const report = evaluateGates(needs({ ...ALL_GREEN, 'verify-macos': 'cancelled' }), [])
    assert.equal(report.ok, false)
    assert.match(formatReport(report), /gh run rerun <run id> --failed/)
  })

  test('an unknown result fails closed', () => {
    const report = evaluateGates(needs({ ...ALL_GREEN, verify: 'timed_out' }), [])
    assert.equal(report.ok, false)
    assert.match(formatReport(report), /unknown result: failing closed/)
  })

  test('a needed job without a result object fails closed', () => {
    const report = evaluateGates({ verify: null, repeat: 'success' }, [])
    assert.equal(report.ok, false)
    assert.ok(report.lines.every((l) => !l.ok))
  })

  test('SKIPPABLE naming a job that is not needed fails (a typo must not pass silently)', () => {
    const report = evaluateGates(needs(ALL_GREEN), ['verify-mac'])
    assert.equal(report.ok, false)
    assert.match(report.problems[0] ?? '', /"verify-mac", which is not a needed job/)
  })

  test('empty or malformed NEEDS fails closed', () => {
    for (const bad of [{}, [], null, undefined, 'success', 42]) {
      assert.equal(evaluateGates(bad, []).ok, false, JSON.stringify(bad))
    }
  })

  test('lines are sorted by job id, so the report reads the same every run', () => {
    const report = evaluateGates(needs({ zeta: 'success', alpha: 'success' }), [])
    assert.deepEqual(
      report.lines.map((l) => l.job),
      ['alpha', 'zeta'],
    )
  })
})

describe('check-gates.mjs (end to end)', () => {
  test('all green: exit 0 and the report on stdout', () => {
    const r = run({ NEEDS: JSON.stringify(needs(ALL_GREEN)), SKIPPABLE: '' })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /Every gate passed\./)
  })

  test('macOS skipped on a PR: exit 0', () => {
    const r = run({
      NEEDS: JSON.stringify(needs({ ...ALL_GREEN, 'verify-macos': 'skipped' })),
      SKIPPABLE: 'verify-macos',
    })
    assert.equal(r.status, 0, r.stderr)
  })

  test('a red gate: exit 1 and the report on stderr', () => {
    const r = run({ NEEDS: JSON.stringify(needs({ ...ALL_GREEN, security: 'failure' })) })
    assert.equal(r.status, 1)
    assert.match(r.stderr, /FAIL security: failure/)
    assert.match(r.stderr, /Not every gate passed\./)
  })

  test('NEEDS missing or not JSON: exit 1', () => {
    assert.equal(run({}).status, 1)
    assert.equal(run({ NEEDS: '{not json' }).status, 1)
  })
})
