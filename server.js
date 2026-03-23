// Entry point kept as server.js for existing scripts.
// Actual implementation lives in ServerGateWay.js (per refactor request).

const { start } = require("./ServerGateWay");

start().catch((e) => {
  console.error(e);
  process.exit(1);
});

