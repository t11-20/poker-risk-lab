// Preloaded into the API by scripts/dev.mjs. `node --watch` swallows a child's exit code and waits for an edit,
// so a configuration refusal (exit 78) is reported to dev.mjs out of band, and dev.mjs stops both servers.

const pid = Number(process.env.PRL_DEV_REFUSAL_PID);

if (Number.isInteger(pid) && pid > 0) {
  process.on('exit', (code) => {
    if (code !== 78) return;
    try {
      process.kill(pid, 'SIGUSR2');
    } catch {
      // dev.mjs is already gone, so there is nothing left to stop.
    }
  });
}
