// Entry point for `npm start` / `npm run scrape`. Kept free of static imports so the version check
// runs before anything loads node:sqlite (on older Node that import fails with a cryptic error).
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`\n❌ Jobby needs Node.js 22.13 or newer (built-in node:sqlite). You have ${process.version}.`);
  console.error('   Install the current LTS from https://nodejs.org (Windows: winget install OpenJS.NodeJS.LTS), then reopen the terminal.\n');
  process.exit(1);
}

const { main } = await import('./server.js');
await main(process.argv.slice(2));
