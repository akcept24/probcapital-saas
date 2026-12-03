'use strict';
// Per-process intake quota: count only submissions that reach validation.
// Reject over-limit requests before mutating either bucket. A global cap
// also bounds the number of retained source identifiers.
const LEAD_WINDOW_MS = 3600e3;
const LEAD_CAP_PER_IP = 10;
const GLOBAL_LEAD_CAP_PER_HOUR = 60;
function createLeadLimiter() {
  const hits = new Map();
  let globalHits = [];
  return function leadRateLimited(ip, now = Date.now()) {
    const cutoff = now - LEAD_WINDOW_MS;
    globalHits = globalHits.filter(t => t > cutoff);
    if (globalHits.length >= GLOBAL_LEAD_CAP_PER_HOUR) return true;
    for (const [key, times] of hits) {
      if (times.at(-1) <= cutoff) hits.delete(key);
    }
    const times = (hits.get(ip) || []).filter(t => t > cutoff);
    if (times.length >= LEAD_CAP_PER_IP) return true;
    times.push(now);
    hits.set(ip, times);
    globalHits.push(now);
    return false;
  };
}

module.exports = { createLeadLimiter };
