// The single executable's entry point (scripts/build-binary.mjs): `context-kit mcp …` is the
// MCP server, `context-kit merge-guard` the merge tripwire, anything else the CLI.
const [entry] = process.argv.slice(2);
if (entry === 'merge-guard') {
  // The tripwire needs none of the core's files, so it runs even where they can't be written.
  await (await import('./merge-guard.mjs')).runGuard();
} else {
  const { coreFilesError } = await import('../lib/runtime.mjs');
  if (coreFilesError) {
    process.stderr.write(JSON.stringify({ error: coreFilesError }) + '\n');
    process.exitCode = 1;
  } else if (entry === 'mcp') {
    process.argv.splice(2, 1);
    await import('./mcp.mjs');
  } else {
    await import('./hub.mjs');
  }
}
