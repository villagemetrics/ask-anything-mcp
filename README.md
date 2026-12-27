# Ask Anything MCP
*VillageMetrics tools for AI assistants*

The tools an AI assistant uses to read a family's VillageMetrics data, and to add emails to a child's journal when a parent allows it. They call the VillageMetrics API with the credential they are given and turn its responses into compact, model-friendly answers.

## Connect Claude

A parent or guardian connects Claude by adding `https://connect.villagemetrics.com/mcp` in Claude, signing in to VillageMetrics, and approving. There is nothing to install, and no token or configuration file. See [QUICK_START.md](QUICK_START.md).

The package's command (`ask-anything-mcp`) starts no server. It prints these directions and exits with an error, for anyone whose old setup still runs it.

## Usage Modes

### 1. The hosted tools (`hosted/`)
The function behind `connect.villagemetrics.com/mcp`. It is built and deployed from this repository and is not part of the published package.

### 2. Library Mode (Internal Use)
**Library mode is for VillageMetrics' own services.** The package is public on npm, but library mode exists so that our closed-source applications (such as ask-anything-engine) can reuse the tool definitions, execution logic and data transformations.

It takes a person's app sign-in token (`tokenType: 'auth'`) or VillageMetrics' own system credential (`tokenType: 'mcp'`). The API accepts no other `vm_mcp_` token.

```javascript
import { MCPCore } from '@villagemetrics-public/ask-anything-mcp';

// Library mode with user auth token (internal use)
const mcpCore = new MCPCore({
  libraryMode: true,
  tokenType: 'auth',
  authToken: userAuthToken,    // User's regular auth token
  userId: 'user-123',
  childId: 'child-456',
  childPreferredName: 'Sydney'
});

// Execute tools directly
const result = await mcpCore.executeTool('get_medication_analysis', {
  timeRange: 'last_30_days'
});
```

## Architecture

- **Pure API Client**: No dependencies on private packages
- **Data Transformation**: Reduces API response size by 90%+
- **Stateful Sessions**: Select child once, use for all tools
- **Authentication**: a short-lived credential for one request (hosted), a person's app sign-in, or the system credential
- **Multiple Modes**: hosted function, library, or schema-only

## Available Tools

- **Child Selection**: List and select children
- **Behavior Data**: Get behavior scores and date range metadata  
- **Journal Search**: Semantic search of journal entries with 97% data reduction
- **Journal Details**: Get full journal entries with core or detailed analysis
- **Analysis Tools**: Pre-computed behavioral insights and data analysis
- **Email Import** (hosted function only): add emails from a school or therapist to a child's journal
- **Reports** (hosted function only): a guide to making a report for a doctor's visit, and the records it is made from

### Email Import

Four tools let a parent's AI assistant add emails about their child to the journal: `begin_email_import`, `check_email_imports`, `prepare_email_review` and `add_email_journal_entries`. The assistant reads the mailbox with its own mail connection; this package never does. It checks each email against the journal by identity keys computed here (`src/emailImport/identity.js`), fixes the list the parent decides on, and submits approved emails one at a time. The API authorizes every check and every addition.

- They are offered only by the hosted function (`hosted/`), to a parent or guardian who has approved Claude, and only work once that parent has turned on **Let Claude make changes** for it. Library mode, schema-only mode and the system credential never list them. An import in progress is kept in the `assistant_tool_state` table (`src/emailImport/importRequests.js`), as fingerprints, digests and outcome codes only.
- The rules the assistant follows are one versioned text file, `src/emailImport/workflowRules.txt`. Each tool's description is a section of it, and `begin_email_import` returns the rest. Raise its `Version:` line whenever a rule changes.
- The search period and each forwarded report's time are read in the time zone the parent's device reported when the permission was turned on, kept with the approval. With no valid zone there, `begin_email_import` refuses and tells the parent to turn the permission off and on again in the app, which records the zone. It asks for nothing to be changed on the device.
- Tool arguments for these four tools carry email content and are not logged at any level.

For detailed technical information, see [docs/design.md](docs/design.md).

### Reports

Five tools let a parent's AI assistant make a report about their child: `get_report_guide`, `read_journal_entries`, `get_day_scores`, `get_medicine_history` and `check_comparisons`. The assistant writes the page. Every average, percentage and word such as "better" is worked out here (`src/reports/comparisons.js`), so that no assistant does arithmetic.

- They are offered only by the hosted function, and only where `REPORT_TOOLS_ENABLED` is `true` (`report_tools_enabled` in Terraform). Without it the function lists the tools it always did and sends no server instructions.
- Every word of a guide and of the tools' descriptions is in `src/reports/text/`. After changing one, run the report proof below. The questions are in `src/reports/report-questions.json`.

## Development & Testing

### Environment Setup

Create `.env.secrets.local` (gitignored) for `test-library-mode.js` and the scripts. `npm test` needs no credential.

```bash
# .env.secrets.local
VM_AUTH_TOKEN=your_user_auth_token_here    # A parent's app sign-in token, for development
```

### Running Tests

```bash
npm test              # The tools and the package, with no credential
npm ci --prefix hosted && AWS_PROFILE=vmdev npm run test:hosted   # The hosted function, over a stand-in API
```

`npm run test:hosted` keeps selections and imports in the development `assistant_tool_state` table and removes them when it ends.

Mocha does not start under Node 26; use Node 20 or 22, as CI does.

### Tests Against the Real API

`npm test` covers the import tools against a stand-in API (`test/emailImport/`). The import tools are offered only by the hosted function, so their checks against the real API are in the hosted live suite: the API is loaded from a checkout beside this one and served in the test process, with the function's handler in front of it, so they work on a branch before it is deployed. They write to development under test children and erase them afterwards.

```bash
export AWS_PROFILE=vmdev      # Node 22

# The hosted tools against the real API, the import included: adds, repeats, two parents at
# once, refusals, permission changes, cancellation and a child's deletion. Needs openssl.
# It also prints the page a report starts from, for which it needs Chromium and pdftotext.
# About twelve minutes.
VM_API_CHECKOUT=../api CHROMIUM_PATH=/usr/bin/chromium npm run test:hosted-live

# Only that print check: a few seconds, with no AWS and no API. Run it after changing page-frame.txt.
VM_API_CHECKOUT=../api CHROMIUM_PATH=/usr/bin/chromium node_modules/.bin/mocha hosted/test/live/reportPagePrintLiveApi.js --timeout 60000 --exit

# The same, plus one paid case (a few cents): added emails go through the journal worker,
# and the Feed and the day's scores are compared before and after repeated searches.
VM_API_CHECKOUT=../api CHROMIUM_PATH=/usr/bin/chromium VM_JOURNAL_WORKER_CHECKOUT=../journal-insights-service npm run test:hosted-live

# The assistant exercise: serves the hosted tools and a synthetic mailbox over local HTTP so a
# real model can be asked to import mail, records every tool call and every body sent to the
# API, and can answer an import request with a failure on demand. Run it after changing
# workflowRules.txt. See the header of the file.
VM_API_CHECKOUT=../api node hosted/test/live/assistantExerciseBridge.js

# The report check: serves the hosted tools and one made-up case over local HTTP so the coding
# agent itself can play Claude, make the report and have the page checked. It calls no model.
# See the header of the file.
VM_API_CHECKOUT=../api CHROMIUM_PATH=/usr/bin/chromium node hosted/report-proof/reportBridge.js 2026-12-26 doctor
```

**Never use Bedrock or another paid model API to write, role-play or review a report.** The coding agent does it on its own subscription, at most one report after a guide changes. In Claude Code, first check that `claude auth status` shows `claude.ai` and `firstParty`, and that `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK` and `CLAUDE_CODE_USE_VERTEX` are unset.

The report tools' live checks and some of the report cases read the made-up child that `dev-tools/made-up-report-child/manage.js write` puts in development from the API's checkout. The date is the day that last ran. The other cases use the development demo family and synthetic school files, and keep the demo parent's earlier connection. The bridge stops if keeping it is unavailable. Don't run the bridge at the same time as the live suite or the API's tests: they sign in as the same parent or delete the sign-in codes.

Each start on a demo case adds a connection. To reuse one, create `hosted/report-proof/runs`, make a private directory inside it with `mktemp -d hosted/report-proof/runs/demo.XXXXXX`, and set `REPORT_DEMO_STATE` to a file named `connection` inside that. The file holds a development refresh credential, so remove it afterwards. If a terminated process left a `connection.lock` file, confirm its recorded process has stopped before removing only the lock.

### Checking What Development Is Running

Each prints one line of JSON, or fails. `revision` is the commit the deployed function was built from. `report-tools` connects as the made-up child's parent and uses every report tool on the deployed function; `apiRevision` is the commit of the API it was talking to. Both need the API checked out beside this repository, with its packages installed.

```bash
node hosted/check-development-release.js revision --environment dev
node hosted/check-development-release.js report-tools --environment dev
```

### Generate Example Responses

Generate reference documentation with example responses from the tools, read as the parent whose `VM_AUTH_TOKEN` you set:

```bash
# Generate to local examples/ directory (gitignored for manual copy)
node scripts/generate-example-responses.js

# Generate directly to the product repo documentation
node scripts/generate-example-responses.js --output=../product/docs/mcp
```

This creates `ask-anything-mcp-tool-examples.md` with pretty-printed request/response examples for all tools, useful for debugging and documentation.

**Note:** The generated examples file contains real API responses with personal data, so it's excluded from this repo via `.gitignore`. The examples are published in the `@villagemetrics/product` repository at `docs/mcp/ask-anything-mcp-tool-examples.md`.

The hosted live suite proves every read tool against the real API. Tests fail clearly if dependencies are missing.