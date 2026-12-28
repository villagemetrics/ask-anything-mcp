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

If you use the same Claude subscription in Claude Code and on claude.ai, add the address on claude.ai only. Claude Code picks up that connection. With another account or without a Claude subscription login, add the address in Claude Code.

You can keep up to five Claude accounts connected. Tick the box to keep earlier connections when you approve another account. Otherwise, or at five, the new approval replaces them all. The latest choice about changes applies to all accounts. **Disconnect** ends access for all of them.

ChatGPT isn't available yet.

The full article is [External AI Integration](https://docs.villagemetrics.com/ai-tools-integration/).

## If you set this up before

Earlier versions ran a program on your computer with a token that starts with `vm_mcp_`. Those tokens no longer work, and nothing carries over: connect Claude as above. You can remove the old VillageMetrics entry from Claude's settings.
