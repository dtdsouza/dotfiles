// One answer for readers that ask at nearly the same time, and the last good one when asking fails.
const createSharedRead = (read, { ttlMs, retryMs = 10000, now = Date.now }) => {
  let kept = null;
  let failing = false;
  return {
    get: () => {
      if (kept && now() < kept.until) return kept.value;
      try {
        const value = read();
        kept = { value, until: now() + ttlMs };
        failing = false;
      } catch (err) {
        failing = true;
        if (!kept) throw err;
        console.error('[dashboard] keeping the last good answer:', err.code || err.status || err.name);
        kept = { ...kept, until: now() + retryMs };
      }
      return kept.value;
    },
    failing: () => failing,
    hasAnswer: () => kept !== null,
    clear: () => {
      kept = kept && { ...kept, until: -Infinity };
    },
  };
};

module.exports = { createSharedRead };
