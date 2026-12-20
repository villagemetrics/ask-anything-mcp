/**
 * The email import workflow rules, read from workflowRules.txt beside this file. The file is
 * read the first time it is asked for, so a process that never registers the import tools
 * never loads it.
 *
 *   const rules = loadWorkflowRules();
 *   rules.version                                   // '1'
 *   rules.descriptionFor('check_email_imports')     // that tool's description
 *   rules.fullRules                                 // what begin_email_import returns to the assistant
 */

import { readFileSync } from 'node:fs';

const RULES_URL = new URL('./workflowRules.txt', import.meta.url);
// Claude Code cuts a tool description loaded up front at this length.
export const MAX_DESCRIPTION_CHARACTERS = 4096;
const FULL_RULES_SECTION = 'rules';

let loaded;

export function loadWorkflowRules() {
  if (loaded) return loaded;
  const text = readFileSync(RULES_URL, 'utf8');
  const version = text.match(/^Version:\s*(\S+)\s*$/m)?.[1];
  if (!version) throw new Error('workflowRules.txt has no Version line');

  const sections = new Map();
  const parts = text.split(/^=== ([a-z_]+) ===\s*$/m);
  for (let index = 1; index < parts.length; index += 2) sections.set(parts[index], parts[index + 1].trim());
  if (!sections.get(FULL_RULES_SECTION)) throw new Error('workflowRules.txt has no rules section');

  loaded = Object.freeze({
    version,
    fullRules: sections.get(FULL_RULES_SECTION),
    descriptionFor(toolName) {
      const description = sections.get(toolName);
      if (!description) throw new Error(`workflowRules.txt has no section for ${toolName}`);
      if (description.length >= MAX_DESCRIPTION_CHARACTERS) {
        throw new Error(`The ${toolName} description must stay under ${MAX_DESCRIPTION_CHARACTERS} characters`);
      }
      return description;
    }
  });
  return loaded;
}

/** Who will see an added email, in words the assistant passes on before the parent decides. */
export function sharingNotice(childLabel) {
  return `Everyone in ${childLabel}'s village who can read ${childLabel}'s journal will see each added email: ` +
    'the sender\'s name and email address, the subject, the text shared and the name of the parent who added it.';
}
