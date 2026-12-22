#!/usr/bin/env node
// The package's command. It no longer starts a server: Claude connects to VillageMetrics by its
// address. Someone whose Claude setup still runs this command finds these words in its log.
process.stderr.write(`VillageMetrics no longer runs on your computer, and the token this setup used no longer works.

To connect Claude to VillageMetrics now:
  1. In Claude, open Settings, then Connectors, and add a custom connector with this address:
     https://connect.villagemetrics.com/mcp
     The VillageMetrics app shows the same address under Settings, then AI Tool Access.
  2. Choose Connect, and sign in with the email address you use for VillageMetrics.
  3. Read what Claude will be able to see, tick the box to consent, and choose Allow.

There is nothing to install, and no token or configuration file. You can remove this server from Claude's settings.
`);
process.exitCode = 1;
