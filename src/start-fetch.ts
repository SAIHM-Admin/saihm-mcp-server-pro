/**
 * What `start` sets going for the AI apps (0.19.0): the package, under the name that an app's entry starts.
 * `node start-fetch.js <npx-cli.js> <npm-cli.js>` ends with 0 once npx can start it.
 *
 * It is a program of its own, out of reach of a Ctrl-C, of a window that is closed and of the end of `start`: an npx that is stopped
 * halfway can leave a folder from which no later npx starts the package. Where npm reports nothing wrong and the package does not
 * start, it is such a folder, whoever left it: npm's own command removes it, and npx gets the package again, once.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

const PACKAGE = '@saihm/mcp-server-pro';
/** The name of npm's folder for what was asked for under that name. */
const FOLDER = createHash('sha512').update(PACKAGE).digest('hex').slice(0, 16);
const [npx = '', npm = ''] = process.argv.slice(2);

/** Run one of npm's programs in a console that nobody sees: without one, Windows opens a window for each program that npm starts. */
const run = (...words: readonly string[]): Promise<{ readonly ok: boolean; readonly said: string }> =>
  new Promise((done) => {
    const program = spawn(process.execPath, words, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let said = '';
    program.stderr.on('data', (more) => (said = (said + String(more)).slice(-20_000)));
    program.once('error', () => done({ ok: false, said }));
    program.once('close', (code) => done({ ok: code === 0, said }));
  });

let got = await run(npx, '-y', PACKAGE, '--version');
if (!got.ok && !/^npm (?:error|ERR!)/m.test(got.said)) {
  await run(npm, 'cache', 'npx', 'rm', FOLDER);
  got = await run(npx, '-y', PACKAGE, '--version');
}
process.exitCode = got.ok ? 0 : 1;
