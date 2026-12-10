// Stops a script on a Node older than 24, with the reason, before anything else fails with a message about something else.
// Written to run on any Node: no syntax newer than the oldest one it has to turn away.
// Run: node scripts/node-check.mjs
var NEEDS = 24;
var major = Number(String(process.version).replace(/^v/, '').split('.')[0]);
if (!(major >= NEEDS)) {
  console.error('fennec-simulations needs Node ' + NEEDS + ' or later (this is ' + process.version + ').');
  process.exit(1);
}
