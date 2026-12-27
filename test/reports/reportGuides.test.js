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
      expectEach([[report, /first month, never past (?:its|the stretch's) last day/, /If that month has no entries, read the first ones after it (?:in|within) (?:the|that) stretch/, /changedSinceAnalysis is true/, /aren't in the comparisons yet/]]);
      expect(own(report)).to.not.match(/leave the note blank/);
    }
    for (const report of ['specialist', 'medicine']) {
      expectEach([[report, /every one since has a row of its own like any other, however many there are: its start date, how long it has lasted, what changed and the doses, and what the family saw in its own dates/,
        /Where entries is null, write “not in the comparisons yet” in place of its average, entries and percentages/, /numbersCover isn't null, put its dates beside the average/, /includes days after the change/]]);
    }
    expectEach([['doctor', /In every medicine table each one is a row of its own like any other, the newest first\. In a row or card whose entries is null, write "not in the comparisons yet" in place of its average, entries and percentages/,
      /When a medicine changed over the dates, "now" in the headline, .*? is the newest stretch on medicine whose entries isn't null, under its own medicines and dates/,
      /entries is null for "before", take both averages, .*? from check_comparisons over the two stretches' own dates/, /numbersCover isn't null, put its dates beside that average/,
      /it has every stretch from today down to the headline's two/, /The newest row then lists everything taken now/]]);
    expect(own('doctor')).to.match(/one line, with its dose and what changed: new, up from, down from, changed from or stopped/);
  });

  it('AC-PAGE-11: a report on one medicine gives the average day now whenever any medicine has changed since', function () {
    expectEach([['medicine', /any medicine has changed since the compared stretch, this one stopping included, give .*?the average day now: the newest stretch's average, words, scale, dates and entries, even when that is time without medicine/,
      /Never compare that average with anything/, /the newest stretch where this medicine's change isn't null/, /the oldest stretch that has the medicine, and its start date isn't on record/, /whose startDate is null, send its scoresSince/,
      /The stretches still follow the family's records through today, so choose the two from them as above, and give every change since with its own date/,
      /entries null or numbersCover not null, or comparedWithPrior is null, .*?Send each one's own startDate and endDate to check_comparisons/,
      /When its entries is null or numbersCover isn't null, use day scores over its own startDate through endDate/,
      /Use get_day_scores for up to 400 days\. For a longer stretch, send the same full range as both sides of check_comparisons and use only its first average, words, scale and scored days/,
      /If no day in it has a score, say there is no score since yet/]]);
  });

  it('AC-PAGE-11: a report on one thing shows what goes with it before what to do next', function () {
    expectEach([
      ['sleep', /compare what happened in the days before hard and easy nights/],
      ['behavior', /one picture showing the common situations that came right before the behavior/, /Then show what helps/, /End with one concrete next step/],
      ['medicine', /every other medicine that started, stopped or changed dose from the first day of the prior stretch through today/, /End with what to track or ask the prescriber next/]
    ]);
  });

  it('AC-PAGE-02: says when the current medicine is the first on record', function () {
    for (const report of ['doctor', 'specialist', 'medicine']) expectEach([[report, /first on record, so there is no earlier one to compare with/]]);
    expectEach([['doctor', /Show both medicine comparisons as the tool gives them, a dash as a dash/]]);
  });

  it('AC-PAGE-02: a doctor sees the medicine comparisons even without a recent change or with only one pending comparison', function () {
    expectEach([['doctor',
      /If no medicine changed over the dates, .*?Use check_comparisons for the headline and picture, with the two date ranges/,
      /For any medicine or dose question, replace the Before and Now cards on page one with "Medicines, now and before"/,
      /Keep each row's own dates, average and two percentages/,
      /4\. No change over the dates: use the part 6 medicine table below/,
      /the current stretch and the latest earlier one on medicine, skipping any gap to find it/,
      /If comparedWithPrior is null for "now", .*?for the headline and picture from check_comparisons/,
      /The cards keep the published averages with their dates and show each comparison the history gives, including a dash\. Mark just each null comparison "not in the comparisons yet"/]]);
  });

  it('AC-PAGE-03 and AC-REPORT-13: a long doctor history keeps all rows and repeats headings across sheets', function () {
    expectEach([['doctor', /the medicine table with every stretch, newest first, times without medicine included/,
      /Continue the full history on as many sheets as needed, repeating the table headings\. Put the weekly chart after the last history row/]]);
    const page = guideFor('doctor').split('\nTHE PAGE\n')[1];
    expect(page).to.include('Use the tallest cell for each row, including all comparison text');
    expect(page).to.include('break between rows and repeat the heading and column labels');
  });

  it('AC-REPORT-12: a therapist report checks the medicine records for other possible reasons', function () {
    expectEach([['therapist', /Read get_medicine_history through its last page/,
      /Check both groups' full date ranges for starts, stops and dose changes, including ones missing from the journal/,
      /Name relevant medicine and other changes with dates as other possible reasons/]]);
  });

  it('AC-REPORT-02: every average is asked for with its own words, and the page to copy shows each one that way', function () {
    expect(guideFor('school')).to.match(/Show every score with its own meaning in words right beside it/).and.match(/its words don't stand in for a score's own/);
    expect(own('specialist')).to.match(/Give each plotted score its own words, such as “2\.5, between hard and good”/);
    const page = guideFor('doctor').split('\nTHE PAGE\n')[1];
    expect(page).to.include('<b>2.9</b> good day<span class="mini">').and.include('2.2, hard day, 52 scored days').and.include('2.9, good day, 41 scored days');
    expect(page).to.include('When no card under the scale gives each average\'s words, put a line there that does');
    expect(page).to.include('>2.2 hard day</text>').and.include('>2.9 good day</text>');
  });

  it('AC-REPORT-03: the medicine chart says that its bars are not to scale', function () {
    expect(guideFor('doctor')).to.match(/Say above it: "A taller bar is a higher dose, but the heights aren't to scale\./);
    expect(own('specialist')).to.match(/bars' heights aren't to scale/);
  });

  it('AC-REPORT-12: a "What changed" row gives both counts beside their percentages', function () {
    expect(own('doctor')).to.match(/both counts with their percentages/);
    expect(guideFor('doctor')).to.include('<td>9 (22%)</td><td><b>3 (7%)</b></td>');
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
