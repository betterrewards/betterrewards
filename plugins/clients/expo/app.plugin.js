"use strict";

// Expo Config Plugin entry point (resolved by `expo prebuild` via CommonJS require).
const plugin = require("./dist/plugin/index.js");
const withBetterRewards = plugin.default ?? plugin;

module.exports = withBetterRewards;
module.exports.default = withBetterRewards;
