/**
 * One small cross-process lock, used by every file this package replaces in a tenant directory.
 *
 * It exists once because two copies of a lock drift: a fix to one leaves the other holding a file the first has
 * already taken over. Callers bring their own waiting time — a writer on a server's event loop gives up quickly and
 * writes again at its next change, while a writer that must not lose its turn waits longer.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname } from 'node:path';

/** A lock whose holder has not touched it for this long is taken over, whoever it names. */
export const LOCK_STALE_MS = 30_000;
/** A lock file that does not name a process is given this long before it is treated as abandoned. */
export const LOCK_MALFORMED_GRACE_MS = 1_000;
const WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));

/** Whether a process on this computer has the number `pid`, another account's included. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Whether a file operation failed because the file is not there; every other failure says that something is. */
const notThere = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT';

/** The locks this process was through with and could not remove (0.18.0), by token: they name a live process, this one. */
const leftBehind = new Set<string>();
/** How long, and how often, a holder tries to remove its own lock: a scanner or an indexer may hold the file for a moment. */
const REMOVE_WAIT_MS = 250;

/**
 * The rule every lock here is taken over by, in one place: a lock whose holder has not touched it for
 * {@link LOCK_STALE_MS}, or whose holder process is gone, is removed (only if it still names the same holder), and so is
 * one this process left behind. A token that names a host (the lease's does) is judged by its process only on that host:
 * a process id means nothing across hosts or containers sharing a directory, so such a lock waits out its staleness instead.
 * One that is there and cannot be read (another account's, say) has a holder no one here can name; when it was last touched
 * can be seen all the same, and past the same limit it is taken over like any other (0.18.0).
 * Returns null when the lock is gone, was removed or has another holder by now: look again. Otherwise its holder, as a
 * message names it, and whether it is abandoned and only cannot be removed, which waiting does not change.
 */
function clearIfAbandoned(lock: string, deadAfterMs = 0): { holder: string; stuck: boolean } | null {
  const remove = (same: () => boolean, holder: string): ReturnType<typeof clearIfAbandoned> => {
    try {
      if (same()) unlinkSync(lock); // else its owner or another waiter got there first
    } catch (e) {
      if (!notThere(e)) return { holder, stuck: true };
    }
    return null;
  };
  let holder: string;
  let age: number;
  try {
    holder = readFileSync(lock, 'utf8');
    age = Date.now() - statSync(lock).mtimeMs;
  } catch (e) {
    if (notThere(e)) return null; // gone between the create and the read: free
    try {
      const seen = statSync(lock, { bigint: true });
      if (Date.now() - Number(seen.mtimeMs) <= LOCK_STALE_MS) return { holder: 'unknown', stuck: false };
      return remove(() => {
        const now = statSync(lock, { bigint: true });
        return now.ino === seen.ino && now.mtimeNs === seen.mtimeNs;
      }, 'unknown');
    } catch (e2) {
      return notThere(e2) ? null : { holder: 'unknown', stuck: false };
    }
  }
  const parts = holder.split(' ');
  const pid = Number(parts[0]);
  const wellFormed = Number.isInteger(pid) && pid > 0;
  const here = parts.length < 4 || parts.slice(3).join(' ') === hostname();
  // A dead process counts only once the lock has also gone `deadAfterMs` without a touch: a process id is checked in
  // this process's namespace, and a container that shares this host's name but not its process ids would otherwise
  // see a live, refreshing holder as dead.
  const name = wellFormed ? String(pid) : 'unknown';
  if (
    age > LOCK_STALE_MS ||
    leftBehind.has(holder) ||
    (wellFormed ? here && (deadAfterMs === 0 || age >= deadAfterMs) && !processAlive(pid) : age > LOCK_MALFORMED_GRACE_MS)
  )
    return remove(() => readFileSync(lock, 'utf8') === holder, name);
  return { holder: name, stuck: false };
}

/**
 * Remove `file`, trying again for `waitMs` (0.18.0): a scanner or a sync program may hold it for a moment. False when it stays,
 * and is still `ours`: another's by that name is let be.
 */
export function removeFile(file: string, waitMs = 2_000, ours = (): boolean => true): boolean {
  for (const until = Date.now() + waitMs; ; ) {
    try {
      if (ours()) unlinkSync(file);
      return true;
    } catch (e) {
      if (notThere(e)) return existsSync(dirname(file)); // not there with its folder: on a stick that was pulled out it still is
      if (Date.now() >= until) return false;
    }
    Atomics.wait(WAIT_CELL, 0, 0, 5);
  }
}

/** What Windows answers a step on a file that another program has open. */
const HELD_OPEN: readonly unknown[] = ['EPERM', 'EACCES', 'EBUSY'];
/** How long {@link whenLetGo} goes on trying: short, since it may run on the server's event loop. */
const REPLACE_WAIT_MS = 500;

/**
 * `fn`, one step on a file of this package's own (0.18.0): reading it, replacing it, or making a lock. On Windows a file that
 * another program has open, if only for a moment (a second session, a virus scanner, a backup), cannot be replaced, at times
 * not even read, and by the name of one that was just removed nothing can be made. So there a refusal for that is tried again
 * for half a second, and then the last error is thrown. Everywhere else, and for any other reason, the first one is.
 *
 * Often, and in bursts: a file that others read again and again is free only for moments, and Windows may make 16 ms of a wait.
 *
 * One step at a time, never a whole save: a virus scanner opens each new file, so a try that wrote a new temporary one would be
 * refused like the first, and leave it there. Never for a file of another program.
 */
export function whenLetGo<T>(fn: () => T): T {
  const until = performance.now() + REPLACE_WAIT_MS;
  for (let tries = 1; ; tries++) {
    try {
      return fn();
    } catch (e) {
      if (process.platform !== 'win32' || performance.now() >= until || !HELD_OPEN.includes((e as NodeJS.ErrnoException).code)) throw e;
      if (tries % 4 === 0) Atomics.wait(WAIT_CELL, 0, 0, 1 + Math.random() * 4);
    }
  }
}

/** Put `tmp` in the place of `target`, whatever is in that by now ({@link whenLetGo}). `tmp` stays the caller's to remove. */
export function replaceFile(tmp: string, target: string): void {
  whenLetGo(() => renameSync(tmp, target));
}

/** Remove this holder's own lock (0.18.0); one that stays is remembered (see {@link leftBehind}). */
function release(lock: string, token: string): void {
  if (!removeFile(lock, REMOVE_WAIT_MS, () => readFileSync(lock, 'utf8') === token)) leftBehind.add(token);
}

/** Run `fn` holding `lock`: created with `wx`, taken over when its holder is gone or it is stale. `what`: what a message says is locked. */
export function withFileLock<T>(lock: string, waitMs: number, fn: () => T, what = lock): T {
  const token = `${process.pid} ${Date.now()} ${randomBytes(8).toString('hex')}`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      whenLetGo(() => writeFileSync(lock, token, { mode: 0o600, flag: 'wx' }));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const held = clearIfAbandoned(lock);
    if (held === null) continue;   // released between the create and the read, or abandoned and removed
    if (held.stuck || Date.now() >= deadline) throw new Error(`${what} is locked by process ${held.holder}`);
    Atomics.wait(WAIT_CELL, 0, 0, 5);
  }
  try {
    return fn();
  } finally {
    release(lock, token);
  }
}

/**
 * A lock HELD across operations: one holder for as long as it keeps the file fresh. The share feed's writer holds one
 * per tenant directory (`feed.lock`), so one process polls and writes that directory's event files.
 *
 * Same takeover rule as {@link withFileLock}. The holder refreshes by touching the file, never by writing it: after a
 * takeover the file is the NEW holder's, and a write would replace that holder's token with this one, leaving two
 * processes each believing it holds the lease. A touch at worst keeps the new holder's lease fresh, and the next check
 * finds the token is not ours.
 */
export class FileLease {
  private token: string | null = null;

  /** `deadAfterMs`: a holder whose process is gone is taken over only once the lease is this long untouched as well. */
  constructor(readonly path: string, private readonly deadAfterMs = 0) {}

  /** Whether this process holds the lease, as of the last check. */
  get held(): boolean {
    return this.token !== null;
  }

  /**
   * Take the lease, or confirm it is still ours. `busy` when another live holder has it; `unavailable` when the file
   * cannot be created at all (a missing or read-only directory), or is abandoned and cannot be removed (0.18.0), which
   * waiting will not change.
   */
  acquire(): 'held' | 'busy' | 'unavailable' {
    if (this.token !== null) {
      if (this.holds()) return 'held';
      this.token = null;
    }
    const token = `${process.pid} ${Date.now()} ${randomBytes(8).toString('hex')} ${hostname()}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        whenLetGo(() => writeFileSync(this.path, token, { mode: 0o600, flag: 'wx' }));
        this.token = token;
        return 'held';
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return 'unavailable';
      }
      const held = clearIfAbandoned(this.path, this.deadAfterMs);
      if (held !== null) return held.stuck ? 'unavailable' : 'busy';
    }
    return 'busy';
  }

  /** Whether the file still names this holder. */
  holds(): boolean {
    if (this.token === null) return false;
    try {
      return readFileSync(this.path, 'utf8') === this.token;
    } catch {
      return false;
    }
  }

  /** Keep the lease fresh; false (and no longer held) when it was lost. */
  refresh(): boolean {
    if (!this.holds()) {
      this.token = null;
      return false;
    }
    try {
      const t = new Date();
      utimesSync(this.path, t, t);
    } catch { /* checked below */ }
    if (this.holds()) return true;
    this.token = null;
    return false;
  }

  /** Give the lease up, removing the file only while it is still ours. */
  release(): void {
    if (this.token !== null) release(this.path, this.token);
    this.token = null;
  }
}
