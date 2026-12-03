// Preloaded into the API by scripts/dev.mjs. `node --watch` swallows a child's exit code and waits for
// an edit, so exit 78 (a configuration refusal) is reported on stderr as a token dev.mjs watches for.

import { writeSync } from 'node:fs';

const token = process.env.PRL_DEV_REFUSAL_TOKEN;

if (token) {
  process.on('exit', (code) => {
    if (code === 78) writeSync(2, `${token}\n`);
  });
}
