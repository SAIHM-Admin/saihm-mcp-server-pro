// One add-client run, whenever its parent says so (tests/add_client.test.ts): a process that is loaded already, so that several
// of them write one settings file at the same moment. It answers what the run did. Not a test file.
import { writeClientEntry, type AddClientName } from '../src/add-client.js';

process.on('message', ([client, env, file, named]: [AddClientName, Record<string, string>, string, Record<string, string>]) => {
  let did: string;
  try {
    const wrote = writeClientEntry(client, env, file, named);
    did = typeof wrote === 'object' && 'file' in wrote ? 'written' : JSON.stringify(wrote);
  } catch (e) {
    did = String(e);
  }
  process.send!(did);
});
process.send!('ready');
