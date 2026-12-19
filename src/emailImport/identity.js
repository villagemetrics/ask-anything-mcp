/**
 * Identity of an email for VillageMetrics email import, version 1. The assistant's mailbox
 * connector reads the mail; this package turns each email into the keys the API checks and
 * saves under, so no sender, subject or Message-ID is sent to ask "have you seen this?".
 *
 * The byte formats are frozen. The API carries the same rules (services/emailImportIdentity.js
 * in the api repository) and both are pinned to the shared vectors in
 * test/fixtures/email-import-identity-v1.json, which must stay byte for byte identical.
 *
 *   import { exactKey, nearKey, windowNearKeys } from './emailImport/identity.js';
 *   const candidate = {
 *     exactKey: exactKey(childId, '<CAF=abc123@mail.gmail.com>'),          // only when the email has a Message-ID
 *     nearKeys: windowNearKeys(childId, 'Teacher@School.org', '[EXTERNAL] Maya\'s day', '2026-12-01T15:04:31Z')
 *   };                                                                     // arrival minutes -2..+2; index 2 is the near key
 *
 * A key is SHA-256 over an ASCII prefix followed by the child ID and the key's fields, each
 * encoded as a four-byte big-endian byte count then UTF-8. Keys are lowercase 64-hex.
 */

import { createHash } from 'node:crypto';

const EXACT_PREFIX = 'vm-email-v1';
const NEAR_PREFIX = 'vm-email-near-v1';
const NEAR_WINDOW_MINUTES = [-2, -1, 0, 1, 2];

export const KEY_REGEX = /^[0-9a-f]{64}$/;

// A leading external-sender tag a workplace mail system prepends to one parent's copy only.
const BODY = String.raw` ?(?:(?:caution|warning) ?[:-]? ?)?(?:external|ext)(?: ?-? ?(?:e-?mail|mail|message|sender))?(?![\p{L}\p{N}\p{M}]) ?`;
const TAG = new RegExp(String.raw`^[^\p{L}\p{N}\[(*]*(?:\[${BODY}\]|\(${BODY}\)|\*+${BODY}\*+|${BODY})(?: ?(?::|-|–|—|\|\|?))? *`, 'iu');

function lengthPrefixed(value) {
  const bytes = Buffer.from(value, 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

function hashKey(prefix, fields) {
  const hash = createHash('sha256').update(Buffer.from(prefix, 'ascii'));
  for (const field of fields) hash.update(lengthPrefixed(field));
  return hash.digest('hex');
}

/** Trimmed and lowercased; the address sent with an addition keeps the sender's own form. */
export function normalizeSenderAddress(address) {
  return String(address).trim().toLowerCase();
}

/**
 * Subject as the near key sees it: NFC, whitespace runs collapsed to one space, trimmed, then
 * leading external-sender tags removed until none is left. Empty when the subject is absent.
 */
export function normalizeSubject(subject) {
  let normalized = String(subject ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim();
  for (let match = normalized.match(TAG); match && match[0].length > 0; match = normalized.match(TAG)) {
    normalized = normalized.slice(match[0].length);
  }
  return normalized;
}

/** The arrival minute in UTC, as `YYYY-MM-DDTHH:MMZ`. */
export function arrivalMinute(arrivedAt) {
  const instant = arrivedAt instanceof Date ? arrivedAt : new Date(arrivedAt);
  if (Number.isNaN(instant.getTime())) throw new Error('An arrival instant is required');
  return `${instant.toISOString().slice(0, 16)}Z`;
}

/** Message-ID with its header name, surrounding whitespace and angle brackets stripped, case preserved. */
export function normalizeMessageId(messageId) {
  return String(messageId).replace(/^\s*message-id\s*:/i, '').trim().replace(/^<+/, '').replace(/>+$/, '').trim();
}

export function exactKey(childId, messageId) {
  const normalized = normalizeMessageId(messageId);
  if (!normalized) throw new Error('A Message-ID is required for an exact key');
  return hashKey(EXACT_PREFIX, [childId, normalized]);
}

function nearKeyForMinute(childId, senderAddress, subject, minute) {
  const sender = normalizeSenderAddress(senderAddress);
  if (!sender) throw new Error('A sender address is required for a near key');
  return hashKey(NEAR_PREFIX, [childId, sender, normalizeSubject(subject), minute]);
}

export function nearKey(childId, senderAddress, subject, arrivedAt) {
  return nearKeyForMinute(childId, senderAddress, subject, arrivalMinute(arrivedAt));
}

/** The five near keys for arrival minutes -2 through +2, in that order; index 2 is the near key. */
export function windowNearKeys(childId, senderAddress, subject, arrivedAt) {
  const instant = arrivedAt instanceof Date ? arrivedAt : new Date(arrivedAt);
  if (Number.isNaN(instant.getTime())) throw new Error('An arrival instant is required');
  return NEAR_WINDOW_MINUTES.map(offset => nearKeyForMinute(childId, senderAddress, subject,
    arrivalMinute(new Date(instant.getTime() + offset * 60000))));
}
