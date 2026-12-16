// Step 2: export the two live Chat Themes from a snapshot into the repo folder
// tree. Reads the snapshot rather than the API so the committed export and the
// disaster-recovery snapshot are provably the same bytes.
//
//   node --env-file=.env ../starters-webflow/talkjs-themes/tools/export-themes.mjs
//   … --snapshot <path>      export from a specific snapshot instead of the newest
//   … <target-dir>           write somewhere other than the repo folder
//
// Under TALKJS_TARGET=test it exports the TEST app's snapshot, and refuses to
// write into this repo's folder: the committed folders are the LIVE themes'
// rollback, so a test export goes to a <target-dir> outside talkjs-themes/.
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mustLoadBackup, writeThemeToDisk, snapshotArg, mustTarget, REPO_THEMES_DIR } from './lib.mjs';

const target = mustTarget();
const args = process.argv.slice(2);
const positional = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--snapshot');
const TARGET = positional[0] || REPO_THEMES_DIR;
// This checkout's own theme folders, besides REPO_THEMES_DIR: TALKJS_THEMES_DIR
// moves REPO_THEMES_DIR, and must not open a way back into the real folders.
const CHECKOUT_THEMES_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const insideDir = (dir) => {
  const rel = relative(dir, resolve(TARGET));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};
if (target.test && (insideDir(REPO_THEMES_DIR) || insideDir(CHECKOUT_THEMES_DIR))) {
  console.error(
    `ABORT — under TALKJS_TARGET=test this would overwrite the committed theme folders, which are the live\n` +
      `  rollback. Pass a <target-dir> outside ${REPO_THEMES_DIR}.`
  );
  process.exit(1);
}
const THEMES = ['the-starters-3-0', 'the-starters-3-0-profile'];

const all = mustLoadBackup(snapshotArg(args));
for (const name of THEMES) {
  if (!all[name]) throw new Error(`Theme ${name} not present in the snapshot`);
  const files = writeThemeToDisk(TARGET, name, all[name]);
  console.log(`${name}: base=${all[name].base} files=${files.length}`);
  for (const f of files) console.log(`   ${f}`);
}
console.log(`\nwritten to ${TARGET}`);
