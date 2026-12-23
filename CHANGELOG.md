# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.2.0] - 2026-12-23

### Added
- `list_journal_entries`, `list_notable_journal_entries` and `get_hashtag_analysis` take `limit` and `offset`. Each says how many there are and how many it shows, and gives `nextOffset` while there are more.
- `get_hashtag_analysis` takes `minOccurrences`, to leave out rare hashtags, and `includeExamples`.

### Changed
- `list_journal_entries` holds the entries dated within the range, counted in calendar days ending today, and gives its first and last day in `dateRange`. Each entry has the date it is filed under. Requires an API whose feed gives `entryDate`.
- `get_hashtag_analysis` gives the 20 most frequent hashtags unless asked for more, and example entries only when asked.
- `get_behavior_analysis` gives a hashtag's link to a goal as `correlationWithGoalScore`, from -1 to 1, in place of a percentage.
- `get_medication_analysis` says that it covers the whole history, whatever the range.
- `get_medication_detailed_analysis` gives how often a hashtag was seen as a percentage of the days with journal entries, no change as `+0%`, and the reason when a change can't be worked out.
- `search_journal_entries` says that its total counts only the closest matches.

### Fixed
- `list_notable_journal_entries` gives every notable entry once, under the ID that opens it. Entries of the same day no longer repeat the first one.

## [3.1.0] - 2026-12-23

### Changed
- `get_medication_analysis` and `get_medication_detailed_analysis` call a dose current only when the analysis says the child takes it now. Its days are counted through today.
- A period with no behavior ratings has no score and no comparisons, and a dose whose times of day are in different units is given by time of day in place of a total.
- Before a child's first analysis, `get_medication_analysis` gives each dose by time of day, labelled as taken now, planned or ended.

## [3.0.0] - 2026-12-22

### Removed
- `search_journal_entries` no longer takes `mode`, `startDate`, `endDate` or `continuationToken`, and `limit` is at most 50. Search by query, with `limit` and `offset`, is unchanged.
- What only our earlier automated insights used: the `allowedTools` and `boundedSearchExecution` options, the per-call context argument of `executeTool()` and `executeTools()`, and the exports `withRemoteCall` and the bounded search envelope helpers.

## [2.0.0] - 2026-12-22

### Changed
- Claude now connects to VillageMetrics by its address: add `https://connect.villagemetrics.com/mcp` in Claude, sign in, and approve. See `QUICK_START.md`.
- The package's command starts no server. It prints how to connect Claude and exits with an error.
- Email import is offered only through that connection. The permission that allows it is **Let Claude make changes**, under AI Tool Access in the app.
- `ToolRegistry` takes `(sessionManager, apiOptions, mcpOptions)`. `MCPCore` library mode and schema-only mode are unchanged.

### Removed
- Personal MCP tokens. VillageMetrics refuses every one, and nothing carries over from a setup that used one.
- The auto-updater, `TokenValidator`, `MCPCore.initializeWithToken()`, the `./server` export, and the dependencies only they used.

## [1.7.0] - 2026-12-20

### Added
- Email import for the MCP server: `begin_email_import`, `check_email_imports`, `prepare_email_review` and `add_email_journal_entries` let a parent's AI assistant add emails from a school or therapist to their child's journal, after the parent approves the list. Offered only by the MCP server run with a person's own token, and usable only for a child that person is a parent or guardian of; the embedded library and schema-only modes are unchanged. Requires an API with email import and the parent's **Let AI tools make changes** switch.

## [0.1.0] - 2025-01-10

### Added
- Initial release of Ask Anything MCP server
- Complete MCP server implementation for Village Metrics API integration
- Token-based authentication with VM_MCP_TOKEN support
- Comprehensive tool set for behavioral data, journal search, and analysis
- Data transformation layer optimized for LLM consumption (90%+ reduction)
- Stateful session management with child selection
- Full test suite with real API integration
- Documentation and quick start guide
- GitHub Actions workflow for automated NPM publishing

### Features
- **Child Selection**: List and select children for session context
- **Behavior Data**: Get behavior scores and date range metadata
- **Journal Search**: Semantic search of journal entries with data reduction
- **Journal Details**: Get full journal entries with analysis
- **Analysis Tools**: Overview, behavior, medication, hashtag, and journal analysis

### Technical
- Pure API client with no private package dependencies
- HTTPS enforcement for all API connections
- Comprehensive error handling with user-friendly messages
- Bunyan logging with configurable levels
- Node.js 18+ compatibility
