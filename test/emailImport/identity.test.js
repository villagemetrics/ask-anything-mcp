// Email import identity, version 1: the keys this package sends to the API's email import
// routes. Pure logic, no network. The fixture is shared byte for byte with the api repository
// (test/fixtures/email-import-identity-v1.json there); its expected values were computed
// outside both implementations and must never be edited, because stored import records
// cannot be rehashed.
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as identity from '../../src/emailImport/identity.js';

const FIXTURE_URL = new URL('../fixtures/email-import-identity-v1.json', import.meta.url);
// SHA-256 of the fixture file. The same value is pinned in the api repository, so the two
// cannot drift apart without a test failing in the one that changed.
const FIXTURE_SHA256 = 'c7b21ce37d50782d4d6c231dd447f21dfab5eadd2f6a25e44bd9e484d0cd4e8b';

describe('Email import identity v1 vectors', function () {
  const raw = readFileSync(FIXTURE_URL);
  const vectors = JSON.parse(raw);

  it('uses the frozen shared fixture', function () {
    expect(createHash('sha256').update(raw).digest('hex')).to.equal(FIXTURE_SHA256);
    expect(vectors.version).to.equal(1);
  });

  it('normalizes subjects, removing only leading external-sender tags', function () {
    expect(vectors.subjects).to.not.be.empty;
    for (const vector of vectors.subjects) {
      expect(identity.normalizeSubject(vector.subject), vector.name).to.equal(vector.normalized);
    }
    expect(identity.normalizeSubject(undefined)).to.equal('');
  });

  it('computes near keys and their five-minute window', function () {
    expect(vectors.nearKeys).to.not.be.empty;
    for (const vector of vectors.nearKeys) {
      expect(identity.normalizeSenderAddress(vector.senderAddress), vector.name).to.equal(vector.normalizedSenderAddress);
      expect(identity.arrivalMinute(vector.arrivedAt), vector.name).to.equal(vector.arrivalMinute);
      expect(identity.nearKey(vector.childId, vector.senderAddress, vector.subject, vector.arrivedAt), vector.name).to.equal(vector.nearKey);
      const window = identity.windowNearKeys(vector.childId, vector.senderAddress, vector.subject, vector.arrivedAt);
      expect(window, vector.name).to.deep.equal(vector.windowNearKeys);
      expect(window[2], vector.name).to.equal(vector.nearKey);
      expect(vector.nearKey).to.match(identity.KEY_REGEX);
    }
  });

  it('computes exact keys from the Message-ID alone, case preserved', function () {
    expect(vectors.exactKeys).to.not.be.empty;
    for (const vector of vectors.exactKeys) {
      expect(identity.normalizeMessageId(vector.messageId), vector.name).to.equal(vector.normalizedMessageId);
      expect(identity.exactKey(vector.childId, vector.messageId), vector.name).to.equal(vector.exactKey);
    }
  });

  it('refuses to guess a key from missing parts', function () {
    const childId = vectors.nearKeys[0].childId;
    expect(() => identity.nearKey(childId, '  ', 'Subject', '2026-12-01T15:04:31Z')).to.throw(/sender address/);
    expect(() => identity.nearKey(childId, 'a@b.example', 'Subject', 'not a date')).to.throw(/arrival instant/);
    expect(() => identity.windowNearKeys(childId, 'a@b.example', 'Subject', 'not a date')).to.throw(/arrival instant/);
    expect(() => identity.exactKey(childId, ' <> ')).to.throw(/Message-ID/);
  });
});
