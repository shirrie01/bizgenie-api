'use strict';

function createLearningContextProvider({ enabled = false, learningService } = {}) {
  if (enabled !== true) return null;
  if (typeof learningService?.quoteContext !== 'function') {
    throw new TypeError('Learning context requires the durable learning service');
  }
  // The existing service resolves the scoped objective and current approved evidence
  // using the quote transaction. Quote confirmation rechecks the pinned profile.
  return (client, request) => learningService.quoteContext(client, request);
}

module.exports = { createLearningContextProvider };
