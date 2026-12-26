'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Removal is limited to directories that this operation just created, and only
// while they remain empty. Never recurse through the user's output tree.
function createDirectories(dir, created) {
  const first = fs.mkdirSync(dir, { recursive: true });
  if (!first) return;
  const added = [];
  for (let p = dir; ; p = path.dirname(p)) {
    added.push(p);
    if (p === first || p === path.dirname(p)) break;
  }
  created.push(...added.reverse());
}

function prune(created) {
  for (const dir of created.reverse()) {
    try { fs.rmdirSync(dir); } catch { /* Preserve non-empty directories. */ }
  }
}

function unchangedFile(previous, current, movedLinks) {
  if (!previous || !current) return !previous && !current;
  const ctime = movedLinks.get(previous.dev + ':' + previous.ino) ?? previous.ctimeMs;
  return current.isFile() && previous.dev === current.dev && previous.ino === current.ino &&
    previous.size === current.size && previous.mtimeMs === current.mtimeMs && ctime === current.ctimeMs;
}

// Build next to the destination so publishing does not cross volumes.
// An existing output can contain unrelated files. Replace only staged names,
// and keep a journal until the last rename (the manifest, when enabled).
function publishBuild(build, render) {
  const { dest, exists, previous } = build;
  const parent = path.dirname(dest);
  const created = [];
  const journal = [];
  const movedLinks = new Map();
  let workspace;
  let preserve = false;
  let complete = false;
  let result;
  try {
    createDirectories(parent, created);
    workspace = fs.mkdtempSync(path.join(parent, '.webvm-'));
    const stage = path.join(workspace, 'next');
    const backup = path.join(workspace, 'previous');
    fs.mkdirSync(stage);
    const { summary, staged } = render(stage);
    result = summary;
    if (!exists) {
      if (fs.existsSync(dest)) throw new Error('Output appeared during build: ' + dest);
      fs.renameSync(stage, dest);
    } else {
      for (const name of staged) {
        const target = path.join(dest, name);
        const source = path.join(stage, name);
        const saved = path.join(backup, name);
        createDirectories(path.dirname(target), created);
        const stat = fs.lstatSync(target, { throwIfNoEntry: false });
        if (!unchangedFile(previous.files.get(name), stat, movedLinks)) {
          throw new Error('Output changed during build: ' + name);
        }
        const entry = { target, saved, moved: false, installed: false };
        journal.push(entry);
        if (stat) {
          if (process.platform !== 'win32' && build.plan.inPlace) fs.chmodSync(source, stat.mode & 0o777);
          fs.mkdirSync(path.dirname(saved), { recursive: true });
          fs.renameSync(target, saved);
          entry.moved = true;
          // Renaming one hard link can update ctime on the remaining aliases.
          if (stat.nlink > 1) movedLinks.set(stat.dev + ':' + stat.ino, fs.lstatSync(saved).ctimeMs);
        }
        fs.renameSync(source, target);
        entry.installed = true;
      }
    }
    complete = true;
    return result;
  } catch (error) {
    const failures = [];
    for (const entry of journal.reverse()) {
      try {
        if (entry.installed) fs.unlinkSync(entry.target);
        if (entry.moved) fs.renameSync(entry.saved, entry.target);
      } catch (rollbackError) { failures.push(rollbackError); }
    }
    if (failures.length) {
      preserve = true;
      throw new AggregateError([error, ...failures],
        'Build failed and rollback was incomplete. Recovery files: ' + workspace + '. ' + error.message);
    }
    throw error;
  } finally {
    if (workspace && !preserve) {
      try { fs.rmSync(workspace, { recursive: true, force: true }); }
      catch (error) {
        if (complete) result.warnings.push('Temporary directory retained: ' + workspace + ' (' + error.code + ')');
      }
    }
    if (!complete) prune(created);
  }
}

module.exports = { publishBuild };
