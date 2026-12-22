# Connect Claude to VillageMetrics

You connect Claude by adding one address in Claude, signing in, and approving. There is no program to install, no token to create and no configuration file to edit.

1. In Claude, open **Settings** → **Connectors** and add a custom connector with this address:

   ```
   https://connect.villagemetrics.com/mcp
   ```

   The VillageMetrics app shows the same address, with a button to copy it, under **Settings** → **AI Tool Access**.
2. Choose **Connect**. A VillageMetrics page opens in your browser. Enter the email address you use for VillageMetrics, then the code we send you.
3. Read what Claude will be able to see. Tick **Let Claude make changes** only if you want Claude to add emails to a journal as well as read. Then tick the box to consent, and choose **Allow**.

Then ask Claude something: "What's been happening with Maya this week?"

Only a parent or guardian can connect Claude. Your approval lasts until you end it: in the VillageMetrics app, under **Settings** → **AI Tool Access**, choose **Disconnect**.

Claude Code can add the same address. If you use both, add it on claude.ai only: a new approval replaces the earlier one. ChatGPT isn't available yet.

The full article is [External AI Integration](https://docs.villagemetrics.com/ai-tools-integration/).

## If you set this up before

Earlier versions ran a program on your computer with a token that starts with `vm_mcp_`. Those tokens no longer work, and nothing carries over: connect Claude as above. You can remove the old VillageMetrics entry from Claude's settings.
