'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const CGROUP2 = 0x63677270;
const integer = value => {
  assert.match(value.trim(), /^\d+$/);
  const result = Number(value.trim());
  assert.ok(Number.isSafeInteger(result));
  return result;
};
function counters(value) {
  const entries = value.trim().split('\n').filter(Boolean).map(line => {
    const fields = line.trim().split(/\s+/); assert.equal(fields.length, 2);
    return [fields[0], integer(fields[1])];
  });
  assert.equal(new Set(entries.map(([key]) => key)).size, entries.length);
  return Object.fromEntries(entries);
}
function prepare(parent, limit, io = fs) {
  assert.equal(process.platform, 'linux', 'Linux cgroup v2 required');
  assert.ok(path.isAbsolute(parent), 'Pass an absolute delegated cgroup parent');
  assert.ok(Number.isSafeInteger(limit) && limit >= 64 * 1048576);
  parent = io.realpathSync(parent);
  assert.equal(Number(io.statfsSync(parent).type), CGROUP2, 'Not a cgroup v2 filesystem');
  const read = (dir, file) => io.readFileSync(path.join(dir, file), 'utf8').trim();
  assert.ok(read(parent, 'cgroup.subtree_control').split(/\s+/).includes('memory'), 'Parent must already delegate the memory controller');
  assert.equal(read(parent, 'cgroup.procs'), '', 'Parent must be dedicated and empty');
  assert.ok(!io.readdirSync(parent, { withFileTypes: true }).some(entry => entry.isDirectory()), 'Parent must have no existing child cgroups');
  const ancestors = [];
  for (let dir = parent; Number(io.statfsSync(dir).type) === CGROUP2; dir = path.dirname(dir)) {
    const row = { path: dir };
    for (const file of ['memory.max', 'memory.high', 'memory.swap.max', 'memory.current']) {
      try { row[file] = read(dir, file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    if (row['memory.max'] && row['memory.max'] !== 'max') {
      assert.ok(integer(row['memory.max']) >= limit * 2, 'Ancestor memory.max cannot accommodate both server limits');
    }
    ancestors.push(row);
    if (path.dirname(dir) === dir) break;
  }
  const leases = [];
  function create(name) {
    assert.match(name, /^(sustained|alternating)$/);
    const dir = path.join(parent, `pulse-${name}-${randomUUID()}`);
    io.mkdirSync(dir);
    const identity = io.statSync(dir);
    let removed = false;
    const sameDirectory = () => {
      const current = io.statSync(dir);
      assert.equal(current.dev, identity.dev); assert.equal(current.ino, identity.ino, 'Cgroup identity changed');
    };
    const write = (file, value) => { sameDirectory(); io.writeFileSync(path.join(dir, file), String(value)); };
    const snapshot = () => {
      sameDirectory();
      assert.equal(integer(read(dir, 'memory.max')), limit, 'memory.max changed');
      assert.equal(read(dir, 'memory.high'), 'max', 'Unexpected memory.high throttling');
      assert.equal(integer(read(dir, 'memory.swap.max')), 0, 'Swap must remain disabled');
      assert.equal(integer(read(dir, 'memory.oom.group')), 1, 'OOM grouping changed');
      const events = counters(read(dir, 'memory.events.local'));
      for (const key of ['max', 'oom', 'oom_kill']) assert.ok(Number.isSafeInteger(events[key]));
      return { path: dir, limitBytes: limit, swapMaxBytes: 0, oomGroup: 1,
        currentBytes: integer(read(dir, 'memory.current')), peakBytes: integer(read(dir, 'memory.peak')),
        events, stat: counters(read(dir, 'memory.stat')),
        members: read(dir, 'cgroup.procs').split(/\s+/).filter(Boolean).map(integer) };
    };
    const lease = {
      path: dir, snapshot,
      forkOptions: { execPath: '/bin/sh', execArgv: [path.join(__dirname, 'cgroup-launch.sh'), dir, process.execPath] },
      async cleanup(wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
        if (removed) return { path: dir, removed: true };
        sameDirectory();
        let members = read(dir, 'cgroup.procs').split(/\s+/).filter(Boolean).map(integer);
        assert.ok(!members.includes(process.pid), 'Refusing to kill the controller process');
        const killed = members.length > 0;
        if (killed) write('cgroup.kill', '1');
        for (let attempt = 0; members.length && attempt < 100; attempt++) {
          await wait(20); sameDirectory();
          members = read(dir, 'cgroup.procs').split(/\s+/).filter(Boolean).map(integer);
        }
        assert.equal(members.length, 0, 'Cgroup remained populated after bounded cleanup');
        io.rmdirSync(dir); removed = true;
        return { path: dir, removed: true, killed };
      }
    };
    // Register before writes so partial configuration failures are still cleaned up.
    leases.push(lease);
    write('memory.max', limit); write('memory.swap.max', 0); write('memory.oom.group', 1);
    assert.ok(io.existsSync(path.join(dir, 'cgroup.kill')), 'cgroup.kill is required for bounded cleanup');
    const initial = snapshot();
    assert.equal(initial.members.length, 0);
    assert.equal(initial.events.oom, 0); assert.equal(initial.events.oom_kill, 0);
    return lease;
  }
  return { parent, limitBytes: limit, ancestors, leases, create };
}
function verifyMember(sample, pid) {
  assert.deepEqual(sample.members, [pid], 'Server is not the sole process in its fresh cgroup');
  assert.equal(sample.events.oom, 0, 'Kernel OOM observed');
  assert.equal(sample.events.oom_kill, 0, 'Kernel OOM kill observed');
}
module.exports = { prepare, verifyMember, counters, CGROUP2 };
