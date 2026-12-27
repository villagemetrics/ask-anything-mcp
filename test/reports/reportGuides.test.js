// What the guides must tell an assistant for the cases a parent's records or answers can bring. A
// guide is text, so this proves only that each rule is there. It doesn't prove what an assistant writes.
import { expect } from 'chai';
import { loadReportTexts } from '../../src/reports/reportTexts.js';

const { guideFor } = loadReportTexts();
/** The part of a guide that is this report's own, on one line. */
const own = report => guideFor(report).split(/\n(?=THIS REPORT:|FOR A|ONE THING:)/)[1].split('\nTHE PAGE\n')[0].replace(/\s+/g, ' ');

function expectEach(rules) {
  for (const [report, ...said] of rules) {
    for (const rule of said) expect(own(report), `${report}: ${rule}`).to.match(rule);
  }
}

describe('Report guides', function () {
  it('AC-GUIDE-03: the answer about sleep decides the subject, the title, the nights, the comparisons and the closing', function () {
    expectEach([['sleep',
      /answer to question 1 decides .*the title, which nights are hard and easy, the calendar and its legend, the comparisons and the closing/,
      /Falling asleep: a hard night is/, /Staying asleep: a hard night is .*woke .*An easy one is .*slept through/, /known only by its bedtime stays gray/,
      /An easy one is a night an entry says the child fell asleep easily/, /End with what to write down or try next about the trouble the parent chose/]]);
  });

  it('AC-GUIDE-03: the answer comes first in the doctor, therapist and behavior reports', function () {
    expectEach([
      ['doctor', /Title: the parent's question/, /the first picture: all about what they asked/, /questions for the doctor that come from the parent's answer/],
      ['therapist', /Pick one behavior from the parent's answer/], ['behavior', /Honor the parent's choice of behavior and dates/]
    ]);
  });

  it('AC-GUIDE-04: every guide gives an unsure parent what stands out with counts, and the choice', function () {
    expectEach([
      ['doctor', /say what stands out, three or four things with their counts.*?The parent picks one, or has the report cover them all/i],
      ['specialist', /aren't sure, give the concerns that stand out with counts and let them pick one or cover all of them/],
      ['school', /aren't sure, say what stands out, three or four things with their counts, and have them pick one or have the report cover them all/],
      ['caregiver', /aren't sure, tell them in chat what stands out, with counts, and have them pick .*?cover it all/],
      ['sleep', /unsure, say how often .*?have them pick one or cover both/],
      ['medicine', /Say what stands out, three or four things with their counts.*?The parent picks one medicine, or has the report cover them all/],
      // Each of these is built around one behavior.
      ['therapist', /unsure/, /how often/, /offer a choice/], ['behavior', /isn't sure/, /stand out, with counts/, /have them pick/, /Never choose for a parent who is unsure/]
    ]);
  });

  it('AC-PAGE-03: every history says what the family saw when the first month is empty, and what to do before the comparisons catch up', function () {
    for (const report of ['doctor', 'specialist', 'medicine']) {
      expectEach([[report, /If that month has no entries, read the first ones after it/, /changedSinceAnalysis is true/, /aren't in the comparisons yet/, /takingNow/]]);
      expect(own(report)).to.not.match(/leave the note blank/);
    }
    for (const report of ['specialist', 'medicine']) {
      expectEach([[report, /put a row above .*?everything in takingNow with its dose.*?Write “not in the comparisons yet” in place of its average and percentages/,
        /on or before through, the family recorded the change late: say that the numbers in the row under it run through/]]);
    }
    expect(own('doctor')).to.match(/List what differs in takingNow .*?what is new, with its start date, a changed dose, with doseSince, and what has stopped/);
    expect(own('doctor')).to.match(/one line, with its dose and what changed: new, up from, down from, changed from or stopped/);
  });

  it('AC-PAGE-11: a report on one medicine gives the average day now whenever any medicine has changed since', function () {
    expectEach([['medicine', /any medicine has changed since the compared stretch, this one stopping included, give .*?the average day now: the newest stretch's average, words, scale, dates and entries, even when that is time without medicine/,
      /Never compare that average with anything/, /changedSinceAnalysis is true, .*Another medicine changed: if the compared stretch is the newest one, it ended the day before; otherwise keep its own end date/,
      /average day now is get_day_scores from the day of that change through today/,
      /the stretch to report runs from that day through today, and the prior one is the newest stretch on any medicine, ending the day before/,
      /This medicine stopped: use its last stretch as above, and give the average day now from the day after it stopped/,
      /If through is today or no day since has a score, say there is no score since yet/, /on or before through, the family recorded it late/]]);
  });

  it('AC-PAGE-11: a report on one thing shows what goes with it before what to do next', function () {
    expectEach([
      ['sleep', /compare what happened in the days before hard and easy nights/],
      ['behavior', /one picture showing the common situations that came right before the behavior/, /Then show what helps/, /End with one concrete next step/],
      ['medicine', /every other medicine that started, stopped or changed dose from the first day of the prior stretch through today/, /End with what to track or ask the prescriber next/]
    ]);
  });

  it('AC-REPORT-14: every guide says a pattern word needs clear to be true, and whole sides', function () {
    for (const report of ['doctor', 'specialist', 'school', 'therapist', 'caregiver', 'sleep', 'behavior', 'medicine']) {
      expect(guideFor(report)).to.match(/only when clear is true\. Otherwise write "no clear change" or "no clear difference", or at most "may"/);
      expect(guideFor(report)).to.match(/Never use only part of a side/);
    }
  });

  it('AC-PAGE-13: with a medicine left out, nothing before and after a change of medicine is compared, counts included', function () {
    for (const report of ['doctor', 'specialist', 'medicine']) {
      expectEach([[report, /any (other )?comparison of the time before and after a change of any medicine, counts included/, /by calendar month, from byMonth/, /needs to know every medicine/]]);
    }
    expectEach([
      ['doctor', /every comparison between medicines will go with it/, /List the other medicines taken now, and when each started/],
      ['specialist', /the history and all medicine comparisons go too/, /Keep the other current medicines and their start dates/],
      ['medicine', /removes the history and all between-medicine comparisons/, /Keep the other current medicines and when each started/]
    ]);
    expect(own('specialist')).to.match(/remove the history, the medicine timeline, “A year ago and now”/);
    expect(own('medicine')).to.match(/leave out the stretches, .*what the journal mentions more or less/);
  });
});
