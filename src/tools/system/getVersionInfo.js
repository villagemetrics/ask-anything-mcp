import { normalizeAllowedTools, assertToolAllowed } from '../../lib/toolAccess.js';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

export class GetVersionInfoTool {
  constructor(apiOptions = {}) {
    this.allowedTools = normalizeAllowedTools(apiOptions.allowedTools);
    // Read package.json once at initialization
    const __dirname = dirname(fileURLToPath(import.meta.url));
    this.packageJson = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'package.json'), 'utf-8'));
  }

  static get definition() {
    return {
      name: 'get_version_info',
      description: 'Get the version of the VillageMetrics tools. Useful when reporting a problem to VillageMetrics support.',
      inputSchema: {
        type: 'object',
        properties: {},
        required: []
      }
    };
  }

  // The version and nothing else: no host, process, session or API details, and no update check.
  async execute() {
    assertToolAllowed(this.allowedTools, this.constructor.definition.name);
    return {
      name: 'VillageMetrics tools',
      version: this.packageJson.version
    };
  }
}
