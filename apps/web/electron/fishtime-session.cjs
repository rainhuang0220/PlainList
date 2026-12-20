const fs = require('node:fs/promises');
const path = require('node:path');

// The main process binds identity only after a successful login or /auth/me.
// The server is always born paused. Changing identity revokes samples immediately,
// including during an outstanding listen() or asynchronous write.
function createFishSession({ root, start }) {
  let identity = null;
  let instance;
  let state = 'off';
  let writes = Promise.resolve();

  function enqueue(action) {
    const result = writes.then(action);
    writes = result.catch(() => {});
    return result;
  }

  async function stop() {
    const previous = instance;
    instance = undefined;
    state = 'off';
    await previous?.stop();
  }

  function authenticate(next) {
    if (identity?.userId === next?.userId && identity?.token === next?.token) return;
    identity = next;
    instance?.pause();
    enqueue(stop).catch(() => console.error('[fishtime] failed to flush local usage'));
  }

  async function control(userId, token, action) {
    const owner = identity;
    if (!owner || !Number.isSafeInteger(userId) || userId <= 0 || userId !== owner.userId ||
        !token || token !== owner.token) throw new Error('FishTime session expired');
    const userDataPath = path.join(root, String(userId));
    return enqueue(async () => {
      if (owner !== identity) throw new Error('FishTime session changed');
      if (action === 'start' && !instance) {
        const local = await start({ userDataPath });
        if (owner !== identity) {
          await local.stop();
          throw new Error('FishTime session changed');
        }
        instance = local;
        instance.resume();
        state = 'running';
      } else if (action === 'resume' && state === 'paused') {
        instance.resume();
        state = 'running';
      } else if (action === 'pause' && state === 'running') {
        instance.pause();
        state = 'paused';
      } else if (action === 'stop' || action === 'clear') {
        await stop();
        if (action === 'clear' && owner === identity) {
          await fs.rm(userDataPath, { recursive: true, force: true });
        }
      }
      return state;
    });
  }

  return { authenticate, control, idle: () => writes };
}
module.exports = { createFishSession };
