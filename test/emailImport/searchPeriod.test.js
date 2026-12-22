// The period an email import searches and the times it reads from mail. Pure logic.
import { expect } from 'chai';
import {
  computeSearchPeriod, resolveArrivalInstant, resolveApprovalTimeZone, isNamedTimeZone, PeriodError
} from '../../src/emailImport/searchPeriod.js';

const NEW_YORK = 'America/New_York';
const at = iso => new Date(iso);

describe('Email import search period', function () {
  describe('default period', function () {
    it('starts at local midnight three calendar months back and ends at the request instant', function () {
      // 14:30:45.700 UTC on Dec 19 is 09:30 in New York (EST, UTC-5). Sep 19 is in EDT (UTC-4).
      const period = computeSearchPeriod({ requestInstant: at('2026-12-19T14:30:45.700Z'), timeZone: NEW_YORK });
      expect(period).to.deep.equal({
        receivedFrom: '2026-09-19T04:00:00Z',
        receivedThrough: '2026-12-19T14:30:45Z',
        gmailSearchTerm: 'after:2026/09/18',
        periodShortened: false
      });
    });

    it('clamps the day to the end of a shorter month', function () {
      // May 31 back three months is February, which has 28 days in 2026.
      const period = computeSearchPeriod({ requestInstant: at('2026-05-31T16:00:00Z'), timeZone: NEW_YORK });
      expect(period.receivedFrom).to.equal('2026-02-28T05:00:00Z');
      expect(period.gmailSearchTerm).to.equal('after:2026/02/27');
    });

    it('uses the local calendar day, not the UTC one', function () {
      // 03:00 UTC on Mar 1 is still Feb 28 in New York, so three months back is Nov 28.
      const period = computeSearchPeriod({ requestInstant: at('2026-03-01T03:00:00Z'), timeZone: NEW_YORK });
      expect(period.receivedFrom).to.equal('2025-11-28T05:00:00Z');
    });
  });

  describe('a period the parent named', function () {
    const requestInstant = at('2026-12-19T14:30:45Z');

    it('searches a named six-month period as asked, with no upper Gmail bound when it runs to today', function () {
      const period = computeSearchPeriod({ requestInstant, timeZone: NEW_YORK, periodStart: '2026-06-19' });
      expect(period).to.deep.equal({
        receivedFrom: '2026-06-19T04:00:00Z',
        receivedThrough: '2026-12-19T14:30:45Z',
        gmailSearchTerm: 'after:2026/06/18',
        periodShortened: false
      });
    });

    it('ends a period that ended last month at the last second of its final local day', function () {
      const period = computeSearchPeriod({ requestInstant, timeZone: NEW_YORK, periodStart: '2026-11-01', periodEnd: '2026-11-30' });
      expect(period).to.deep.equal({
        // Nov 1 2026 is the day the clocks go back in New York: midnight is still EDT.
        receivedFrom: '2026-11-01T04:00:00Z',
        receivedThrough: '2026-12-01T04:59:59Z',
        // One day earlier at the start and two days later at the end than the local dates.
        gmailSearchTerm: 'after:2026/10/31 before:2026/12/02',
        periodShortened: false
      });
    });

    it('starts three calendar months before a period end given alone', function () {
      const period = computeSearchPeriod({ requestInstant, timeZone: NEW_YORK, periodEnd: '2026-08-31' });
      expect(period.receivedFrom).to.equal('2026-05-31T04:00:00Z');
      expect(period.receivedThrough).to.equal('2026-09-01T03:59:59Z');
    });

    it('never searches past the request when the named end is today or later', function () {
      const period = computeSearchPeriod({ requestInstant, timeZone: NEW_YORK, periodStart: '2026-12-01', periodEnd: '2026-12-31' });
      expect(period.receivedThrough).to.equal('2026-12-19T14:30:45Z');
    });

    it('shortens a two-year request to the 365 days before the request and says so', function () {
      const period = computeSearchPeriod({ requestInstant, timeZone: NEW_YORK, periodStart: '2024-12-19' });
      expect(period.periodShortened).to.equal(true);
      expect(period.receivedFrom).to.equal('2025-12-19T14:30:45Z');
      expect(period.gmailSearchTerm).to.equal('after:2025/12/18');
    });

    it('refuses a period that ended more than a year ago', function () {
      const period = computeSearchPeriod({ requestInstant, timeZone: NEW_YORK, periodStart: '2024-09-01', periodEnd: '2024-12-31' });
      expect(period).to.deep.equal({ refused: 'older_than_a_year' });
    });

    it('AC-FIND-03: keeps a period ending exactly 365 days before the request, and refuses one ending a second earlier', function () {
      // Dec 19 2025 in New York ends at 04:59:59 UTC on Dec 20 (EST). 365 days after that second is the request.
      const atLimit = computeSearchPeriod({ requestInstant: at('2026-12-20T04:59:59Z'), timeZone: NEW_YORK, periodEnd: '2025-12-19' });
      expect(atLimit).to.include({ receivedFrom: '2025-12-20T04:59:59Z', receivedThrough: '2025-12-20T04:59:59Z', periodShortened: true });
      // One second later, the same period's last second is 365 days and one second old.
      const pastLimit = computeSearchPeriod({ requestInstant: at('2026-12-20T05:00:00Z'), timeZone: NEW_YORK, periodEnd: '2025-12-19' });
      expect(pastLimit).to.deep.equal({ refused: 'older_than_a_year' });
    });

    it('refuses a period that starts after the request or after its own end, and a date that does not exist', function () {
      expect(() => computeSearchPeriod({ requestInstant, timeZone: NEW_YORK, periodStart: '2026-12-20' })).to.throw(PeriodError, /after today/);
      expect(() => computeSearchPeriod({ requestInstant, timeZone: NEW_YORK, periodStart: '2026-11-10', periodEnd: '2026-11-01' }))
        .to.throw(PeriodError, /after periodEnd/);
      expect(() => computeSearchPeriod({ requestInstant, timeZone: NEW_YORK, periodStart: '2026-02-30' })).to.throw(PeriodError, /YYYY-MM-DD/);
      expect(() => computeSearchPeriod({ requestInstant, timeZone: NEW_YORK, periodEnd: 'last week' })).to.throw(PeriodError, /YYYY-MM-DD/);
    });
  });

  describe('time zone', function () {
    it('accepts a named zone or UTC, never a bare offset or a name the runtime does not know', function () {
      for (const zone of [NEW_YORK, 'Europe/Berlin', 'America/Indiana/Indianapolis', 'Asia/Kolkata', 'UTC', 'Etc/UTC']) {
        expect(isNamedTimeZone(zone), zone).to.equal(true);
      }
      for (const zone of ['+05:00', '-0500', '+00:00', 'Mars/Olympus', 'Not/AZone', '', null, undefined, 42, `Europe/${'x'.repeat(60)}`]) {
        expect(isNamedTimeZone(zone), String(zone)).to.equal(false);
      }
    });

    it('takes the zone the approval carries and refuses one without a zone name, telling the parent how to fix it', function () {
      expect(resolveApprovalTimeZone('America/Chicago')).to.equal('America/Chicago');
      expect(resolveApprovalTimeZone('UTC')).to.equal('UTC');
      for (const zone of ['+05:00', '', null, undefined, 'Mars/Olympus']) {
        expect(() => resolveApprovalTimeZone(zone), String(zone)).to.throw(PeriodError,
          /^VillageMetrics does not know which time zone you are in, so it cannot place emails on the right day\. Turn "Let Claude make changes" off and on again in AI Tool Access in the VillageMetrics app, then ask again\.$/);
      }
      // AC-TOOLS-02: the message sends the parent to the app, never to their device or its settings.
      let refusal;
      try { resolveApprovalTimeZone(null); } catch (error) { refusal = error.message; }
      expect(refusal).to.not.match(/device|phone|computer|settings|install|update/i);
    });

    it('never reads the zone from the process', function () {
      const original = process.env.TZ;
      try {
        process.env.TZ = 'America/Chicago';
        expect(() => resolveApprovalTimeZone(undefined)).to.throw(PeriodError);
        expect(resolveApprovalTimeZone(NEW_YORK)).to.equal(NEW_YORK);
      } finally {
        if (original === undefined) delete process.env.TZ; else process.env.TZ = original;
      }
    });

    it('starts a day whose midnight the clocks skipped at the first time that day has', function () {
      // Beirut moved its clocks forward at midnight on 2026-03-29: 00:00 became 01:00.
      const period = computeSearchPeriod({
        requestInstant: at('2026-04-10T10:00:00Z'), timeZone: 'Asia/Beirut', periodStart: '2026-03-29'
      });
      expect(period.receivedFrom).to.equal('2026-03-28T22:00:00Z');
    });
  });

  describe('arrival instants', function () {
    it('reads a mailbox arrival time with Z or an offset, in whole seconds', function () {
      expect(resolveArrivalInstant('2026-12-01T15:04:31Z').toISOString()).to.equal('2026-12-01T15:04:31.000Z');
      expect(resolveArrivalInstant('2026-12-01T15:04:31.987Z').toISOString()).to.equal('2026-12-01T15:04:31.000Z');
      expect(resolveArrivalInstant('2026-12-01T10:04:31-05:00').toISOString()).to.equal('2026-12-01T15:04:31.000Z');
    });

    it('never guesses a zone for a mailbox arrival time', function () {
      expect(() => resolveArrivalInstant('2026-12-01T10:04:31')).to.throw(PeriodError, /end in Z or a UTC offset/);
      expect(() => resolveArrivalInstant('')).to.throw(PeriodError, /missing/);
      expect(() => resolveArrivalInstant(undefined)).to.throw(PeriodError, /missing/);
      expect(() => resolveArrivalInstant('Tuesday at 3')).to.throw(PeriodError, /ISO 8601/);
    });

    it('reads a forwarded time with no zone in the importer\'s zone', function () {
      const options = { timeZone: NEW_YORK, allowLocal: true };
      expect(resolveArrivalInstant('2026-12-01T10:04', options).toISOString()).to.equal('2026-12-01T15:04:00.000Z');
      expect(resolveArrivalInstant('2026-07-01T10:04:09', options).toISOString()).to.equal('2026-07-01T14:04:09.000Z');
      // A forwarded time that does show its zone is taken as written.
      expect(resolveArrivalInstant('2026-12-01T10:04:00-06:00', options).toISOString()).to.equal('2026-12-01T16:04:00.000Z');
    });

    it('refuses a forwarded local time the clocks showed twice or never', function () {
      const options = { timeZone: NEW_YORK, allowLocal: true };
      // Nov 1 2026, 01:30 happens twice in New York; Mar 8 2026, 02:30 never happens.
      expect(() => resolveArrivalInstant('2026-11-01T01:30', options)).to.throw(PeriodError, /happened twice/);
      expect(() => resolveArrivalInstant('2026-03-08T02:30', options)).to.throw(PeriodError, /does not exist/);
      expect(() => resolveArrivalInstant('2026-02-30T10:00', options)).to.throw(PeriodError, /not a valid date/);
    });
  });
});
