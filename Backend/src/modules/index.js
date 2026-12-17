/**
 * Central module registry.
 * To add a new module: import it here and add to MODULES array.
 */
const auth        = require('./auth');
const messages    = require('./messages');
const projectManagement = require('./project-management');
const aiLearning  = require('./ai-learning');
const timesheet   = require('./timesheet');

const MODULES = [auth, messages, projectManagement, aiLearning, timesheet];

function registerAllModules(app) {
  // Public (no-login) routes go first: several modules mount routers at
  // '/api' that run authenticate() on EVERY request passing through them, so
  // a public path registered after those would be rejected with 401 before
  // it is ever reached.
  for (const mod of MODULES) {
    if (typeof mod.registerPublic === 'function') {
      mod.registerPublic(app);
    }
  }
  for (const mod of MODULES) {
    if (typeof mod.register === 'function') {
      mod.register(app);
    }
  }
}

function initAllRealtime(server) {
  const closers = [];
  for (const mod of MODULES) {
    if (typeof mod.initRealtime === 'function') {
      const result = mod.initRealtime(server);
      // FIX: initRealtime() implementations return an object like
      // { name, closeSocket }, not a bare function. The old code checked
      // `typeof result === 'function'` against that object — always false —
      // so closers stayed permanently empty and closeSocket() below was a
      // total no-op. That meant socket.io connections were NEVER actually
      // closed on shutdown, which is why server.close() in server.js would
      // hang forever whenever a client was still connected.
      const close = typeof result === 'function' ? result : result?.closeSocket;
      if (typeof close === 'function') closers.push(close);
    }
  }
  return {
    // Accepts a callback and only invokes it once every module's closer has
    // actually finished (each closer is itself given its own "done" callback).
    closeSocket: (callback) => {
      if (closers.length === 0) { callback?.(); return; }
      let remaining = closers.length;
      const done = () => { if (--remaining === 0) callback?.(); };
      closers.forEach((fn) => fn(done));
    },
  };
}

function initAllCronJobs() {
  for (const mod of MODULES) {
    if (typeof mod.initCron === 'function') {
      mod.initCron();
    }
  }
}

module.exports = { registerAllModules, initAllRealtime, initAllCronJobs };