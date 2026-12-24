'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ar = require('../src/auto-reconcile');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const base = { status: 'waiting', kind: 'r11', segmentTaskIds: { seg1: 'task-123' } };
const opt = { isExternal: true, outputExists: false, running: false };
// has task id -> auto reconcile
ok(ar.isAutoReconcileCandidate(base, opt) === true, 'waiting+remote id auto reconciles');
ok(ar.isAutoReconcileCandidate({ ...base, status: 'failed' }, opt) === true, 'failed+remote id (download fail) auto reconciles, no resubmit');
// no task id -> never triggers
ok(ar.isAutoReconcileCandidate({ status: 'waiting', kind: 'r11', segmentTaskIds: {} }, opt) === false, 'no remote id no trigger');
ok(ar.isAutoReconcileCandidate({ status: 'waiting', kind: 'r11' }, opt) === false, 'no ids at all no trigger');
// terminal failure cleared / blocked -> no auto resubmit
ok(ar.hasRemoteTaskId({ attemptLedger: { s: { remoteTaskId: 'x', state: 'terminal_failed' } } }) === false, 'terminal_failed not auto');
ok(ar.hasRemoteTaskId({ attemptLedger: { s: { remoteTaskId: 'x', state: 'blocked' } } }) === false, 'blocked not auto');
ok(ar.hasRemoteTaskId({ attemptLedger: { s: { remoteTaskId: 'x', state: 'polling' } } }) === true, 'polling ledger auto');
// done/running/output/local kinds excluded
ok(ar.isAutoReconcileCandidate({ ...base, status: 'done' }, opt) === false, 'done excluded');
ok(ar.isAutoReconcileCandidate({ ...base, status: 'running' }, opt) === false, 'running excluded');
ok(ar.isAutoReconcileCandidate(base, { ...opt, outputExists: true }) === false, 'output exists excluded');
ok(ar.isAutoReconcileCandidate(base, { ...opt, running: true }) === false, 'already reconciling excluded');
ok(ar.isAutoReconcileCandidate({ ...base, kind: 'gen' }, opt) === false, 'gen kind excluded from external reconcile');
ok(ar.isAutoReconcileCandidate(base, { ...opt, isExternal: false }) === false, 'non-external excluded');
// backoff
ok(ar.nextDelayMs('pending') === 60000, 'pending 60s');
ok(ar.nextDelayMs('incomplete') === 300000, 'incomplete 5min backoff');
// wiring: scheduler exists, reconcile only (no submit in scheduler), UI text
const main = fs.readFileSync(path.join(__dirname, '..', 'src/main.js'), 'utf8');
ok(main.includes('scheduleAutoReconcile'), 'scheduler wired');
ok(main.includes('reconcileExternalReplication'), 'uses reconcile-only path');
const sched = main.slice(main.indexOf('function scheduleAutoReconcile'), main.indexOf('重启恢复'));
ok(!/submitVideo|runTaskById|pipeline\.run\(/.test(sched), 'scheduler never submits');
const renderer = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/app.js'), 'utf8');
ok(renderer.includes('自动对账拉取中'), 'UI says auto reconcile');
console.log('v71520-auto-reconcile: ' + n + ' assertions passed');
