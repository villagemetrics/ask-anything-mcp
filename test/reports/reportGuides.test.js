// What the guides must tell an assistant for the cases a parent's records or answers can bring. A
// guide is text, so this proves only that each rule is there. It doesn't prove what an assistant writes.
import { expect } from 'chai';
import { loadReportTexts } from '../../src/reports/reportTexts.js';

const texts = loadReportTexts();
const { guideFor, descriptionFor, reports: REPORTS } = texts;
/** The part of a guide that is this report's own, on one line. */
const own = report => guideFor(report).split(/\n(?=THIS REPORT:|FOR A|ONE THING:)/)[1].split('\nTHE PAGE\n')[0].replace(/\s+/g, ' ');

function expectEach(rules) {
  for (const [report, ...said] of rules) {
    for (const rule of said) expect(own(report), `${report}: ${rule}`).to.match(rule);
  }
}

// What the guides only ever write with a capital. Sam is the made-up child; no other name belongs in a guide.
const NOT_A_NAME = new Set(['Sam', 'Dr', 'Mom', 'Dad', 'Continue', 'Mar', 'March', 'Apr', 'April', 'June', 'Nov', 'Carry', 'Getting', 'Honor', 'Omit', 'Otherwise', 'Peek', 'Skip', 'Skipped', 'Worth']);

/** Rules every report gets, looked for in each whole guide, since own() leaves the shared rules out. */
function expectInEveryGuide(...rules) {
  for (const report of REPORTS) {
    const guide = guideFor(report).replace(/\s+/g, ' ');
    for (const rule of rules) expect(guide, `${report}: ${rule}`).to.match(rule);
  }
}

/** One part of a report's own guide, from the words that open it to the words that end it. */
function partOf(report, start, end) {
  const [, part] = own(report).split(start);
  expect(part, `${report}: ${start}`).to.be.a('string');
  return end ? part.split(end)[0] : part;
}

/** A report's main parts, each looked for after the one before it. */
function expectInOrder(name, text, parts) {
  let rest = text;
  for (const part of parts) {
    const at = rest.search(part);
    expect(at, `${name}: ${part} is missing or out of order`).to.be.at.least(0);
    rest = rest.slice(at + rest.match(part)[0].length);
  }
}

/** What page one of a doctor report holds: for a medicine or dose, for another question, and for everything. */
const pageOnes = () => [
  partOf('doctor', /Page one, when the question is a change of medicine or dose /, /Page one, when the question is anything else /),
  partOf('doctor', /Page one, when the question is anything else /, /One page, when the parent wants it to cover everything/),
  partOf('doctor', /One page, when the parent wants it to cover everything or gives no direction /, /More pages /)
];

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
      /Continue the full history on as many sheets as needed, repeating the table headings\. Put the weekly chart after the last history row/],
      // Its pages don't count toward the limits of one sheet and two
      ['medicine', /Extra history pages are allowed/], ['specialist', /Keep what else the family tried on page two, even if the history needs continuation sheets after it/]]);
    const page = guideFor('doctor').split('\nTHE PAGE\n')[1];
    expect(page).to.include('Use the tallest cell for each row, including all comparison text');
    expect(page).to.include('break between rows and repeat the heading and column labels').and.to.include('Never drop history rows to fit');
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
    for (const report of REPORTS) {
      expect(guideFor(report)).to.match(/only when clear is true\. Otherwise write "no clear change" or "no clear difference", or at most "may"/);
      expect(guideFor(report)).to.match(/Never use only part of a side/);
    }
  });

  it('AC-PAGE-12: a report with medicines says where each came from, that there may be others, and to ask the family', function () {
    expectEach([
      ['doctor', /Every doctor report says it, right under the medicines: "These medicines come from VillageMetrics\. There may be others, so please ask us\."/,
        /If the family added any, list them and say "\[name\], added by the family"/,
        // Nothing on record, and one left out at the parent's request.
        /"VillageMetrics has no record of \[the child's name\] taking a medicine\. There may be some, so please ask us\." List any the parent named as added by the family/,
        /A medicine the parent wants left out .*?- Keep the line about medicines below\. The line about medicines/,
        /What this report never says .*?- That the medicine list is complete/],
      ['specialist', /Say which medicines VillageMetrics holds, which the family added, and to ask the family because there may be others/],
      // "Either" is one medicine or all of them.
      ['medicine', /For either report, make the medicine-source note explicit: 'VillageMetrics lists \[medicines\]\. The family adds \[medicines\]'/, /Finish the note with 'There may be others; please ask the family\.'/]
    ]);
  });

  it('AC-PAGE-06: the school report sets home beside the IEP goals in three pages', function () {
    const [goals, years, learning] = [
      partOf('school', /With files, give exactly three letter-size pages in this order/, / 2\. /),
      partOf('school', / 2\. (?=What changed across the IEPs)/, / 3\. /),
      partOf('school', / 3\. (?=Title this page “What helps \[name\] learn”)/, /Without IEPs/)
    ];
    for (const [page, ...rules] of [
      [goals, /School beside home for this year's goals/, /one row per goal: annual goal, dated school result from the current IEP or newer progress report, and home evidence from the journal/,
        /Clearly mark agreement and “no journal evidence”/, /Wherever home appears ahead, ask school to assess the skill again, without claiming the skill is mastered/,
        /An IEP goal runs for a year; the dates label observations and documents, never a shortened goal period/],
      [years, /connect the same goal across years and label what actually moved/, /Explicitly say which goal and target recurred/, /Use only the IEPs provided/],
      [learning, /Open with what happens with and without each support/, /what is hard on school days/, /“What we'd like in the plan” list of the family's requests/]
    ]) for (const rule of rules) expect(page).to.match(rule);
    expectEach([['school', /use a newer progress report the parent chooses to add/]]);
  });

  it('AC-PAGE-07: the school report shows no scores, asks about each medicine by name, and is page three alone without IEPs', function () {
    expectEach([['school', /Do not show behavior scores anywhere, with or without IEPs/, /Name each medicine you would mention when asking what to leave out/,
      /Without IEPs, make page three alone under the same title/, /without references to a missing document or empty school columns/]]);
  });

  it('AC-GUIDE-09: once a report is made, the parent is asked what to change, and what they add is marked as the family\'s', function () {
    expectInEveryGuide(/Give the report, then ask what to change or add/, /Then change the report as they ask, and mark what they add as coming from the family/,
      /Mark what the parent told you as coming from the family: "The family adds: \.\.\."/);
  });

  it('AC-GUIDE-10: with little or nothing in the journal, the parent is told first and offered what their own answers can make', function () {
    expectInEveryGuide(/If the journal has little or nothing on what the parent chose, say so before making anything/, /Offer what you can still make from their own answers/, /Never fill the gap with a guess/);
    expectEach([['medicine', /If no medicines are on record, say so first and offer what can be made from the parent's own information/]]);
  });

  it('AC-REPORT-10: the foot names the assistant and the child\'s journal, and says a parent checked it only once one has', function () {
    expectInEveryGuide(/The foot names you, the assistant: "Made by \[your own name\] from \[the child's name\]'s VillageMetrics journal"/,
      /Add ", checked by a parent" only after the parent tells you they have checked it/, /<div class="foot"><span>Made by ASSISTANT from CHILD's VillageMetrics journal<\/span>/);
    for (const report of REPORTS) expect(guideFor(report).split('\nTHE PAGE\n')[1]).to.not.match(/checked by/i);
  });

  it('AC-REPORT-07: a diagnosis comes only from the parent', function () {
    expectInEveryGuide(/A diagnosis comes only from the parent\. Never suggest one, and never work one out/);
    expectEach([['specialist', /Include diagnosis, allergies and history outside the journal only from the family, labeled so/]]);
  });

  it('AC-PAGE-09: the caregiver gets one sheet of advice, without the counts, reasons, scores, diagnosis or medicines behind it', function () {
    expectEach([['caregiver', /Make one sheet/, /what the child does, what the child may be telling you, and what to do/, /what to do when upset, and how to stay safe/,
      /Read and count as in the shared rules/, /call check_comparisons with the full counts for that pattern\. Use the pattern only when clear is true\. Omit every candidate marked clear: false/,
      /the caregiver's page gives only the advice/, /without scores, diagnosis, medicine history, or reasons for the patterns/]]);
    expect(guideFor('caregiver')).to.match(/For the caregiver page, perform the same checks privately and give the caregiver only advice/);
  });

  it('AC-PAGE-10: the caregiver\'s page names a risk only after a yes, and sends them to the family about allergies, medicine and who to call', function () {
    expectEach([['caregiver', /Ask for permission before including hitting, running off or any comparable risk\. If the parent doesn't say yes, leave that behavior out/,
      /Always tell the caregiver to check with the family about allergies, medicine and whom to contact/, /Offer a write-in line for those details in chat and put it on the page only if the parent wants it/]]);
  });

  it('AC-REPORT-09: whatever the parent asks is left out, only the parent hears of the gap, and no claim it makes untrue stays', function () {
    expectInEveryGuide(/The parent decides\. Leave out whatever they ask, even a part this guide calls for/,
      /Before you finish, compare what was left out with every sentence on the page\. If the gap could give the reader the wrong idea, tell the parent/,
      /If a sentence is no longer true without it, reword it or drop it/, /Tell only the parent\. The page never hints that something is missing/);
    expectEach([['school', /Honor the answer/, /If a medicine change could affect a comparison, warn the parent in chat before showing the page when they ask to leave it out\. Remove any claim the gap makes misleading/],
      // A gap nobody asked for
      ['specialist', /Check whether leaving examples out would give the specialist a wrong idea and tell the parent if it would/]]);
  });

  it('AC-GUIDE-07: a guide\'s examples are made up, and it names no family, contact or record', function () {
    expectInEveryGuide(/Every example in it is made up: never copy an example's names, numbers or words into a report/);
    const lowercase = new Set(REPORTS.flatMap(report => guideFor(report).match(/\b[a-z]+\b/g)));
    for (const report of REPORTS) {
      // The page to copy too, all but its colors and its drawings
      const words = guideFor(report).replace(/<(style|svg)\b[^]*?<\/\1>/g, ' ');
      expect(words, report).to.not.match(/[\w.+-]+@[\w-]+\.\w+/).and.to.not.match(/\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/).and.to.not.match(/[0-9a-f]{8}-[0-9a-f]{4}-|\b\d{9,}\b/i);
      // A word the guides only ever write with a capital is a name, or one of these.
      const names = [...words.replace(/<[^>]+>/g, ' ').matchAll(/\b[A-Z][a-z]+\b/g)].map(([name]) => name);
      expect([...new Set(names)].filter(name => !NOT_A_NAME.has(name) && !lowercase.has(name.toLowerCase())), report).to.deep.equal([]);
    }
  });

  it('AC-GUIDE-05: every guide has something to make when the parent gives no direction', function () {
    expectEach([
      ['doctor', /or gives no direction 1\. Title: what it is, such as "Sam since the May 3 visit", or "Sam, the last three months"/],
      ['specialist', /Without a choice, make a whole history and cover the last four months for what else has been tried/],
      ['school', /Read the last four months of the journal by default/, /If they give no direction, cover what helps learning, what is hard now and the goals the records can fill/],
      ['therapist', /If they give no direction, use the behavior the entries describe most clearly in the last four months and tell them what you chose/],
      ['caregiver', /Without direction, make a general handoff using the last four months/],
      ['sleep', /With no answer, cover both\. Use the last two months if they give no dates/],
      ['behavior', /If they give no direction at all, use the behavior the most entries mention, and tell them so with its count\. With no dates use the last two months/],
      ['medicine', /If they give no direction at all, show the full history/]
    ]);
  });

  it('AC-GUIDE-05: a doctor report covers the time since the last visit, and compares what that time calls for', function () {
    const dates = partOf('doctor', /Which dates /, /What to call /);
    for (const rule of [
      /The report covers the time since the last visit\. With no visit date, it covers the last three months, and the page never says "since the last visit"/,
      /A medicine or dose changed in it: the time since the newest change, against the full two months before that change/,
      /Nothing changed in it: all of that time, against the same length of time just before it/,
      /Only the parent's question can change these dates/, /Write real dates on the page/
    ]) expect(dates).to.match(rule);
    expectEach([['doctor',
      // The average day now and before, and any word about it, come from the two stretches.
      /the current stretch is "now", and the newest earlier stretch on any medicine is "before"\. Use their average, entries and dates in the headline, the picture and the title.*?Never use the two months for this/,
      /"Before" is then the two months before it, compared through check_comparisons/,
      /Every other average, .*?is given with its dates and words, and is never called better or worse/]]);
  });

  it('AC-GUIDE-03: the parent\'s answer decides what each other report is about and what it asks at the end', function () {
    const [aboutMedicine, aboutElse] = [
      partOf('doctor', /Page one, when the question is a change of medicine or dose /, /Page one, when the question is anything else /),
      partOf('doctor', /Page one, when the question is anything else /, /One page, when the parent wants it to cover everything/)
    ];
    expect(aboutMedicine).to.match(/1\. Title: the parent's question/).and.match(/average day": the wide score scale, with a pointer for before and one for now/)
      .and.match(/one row for each thing you counted, four to six rows, what the parent asked about first/);
    // What they want settled comes before the medicines, on the page as in the closing.
    expect(aboutElse).to.match(/^1\. Title, two or three sentences, and the first picture: all about what they asked/).and.match(/4\. "Medicines, now and before"/)
      .and.match(/Make the first question in “What to ask” about the parent's main concern, even when the medicine table is required/);
    expectEach([
      ['specialist', /Give why the family is coming/, /Close page one with a question that addresses why the family is coming/, /what they hope the specialist can help with/],
      ['school', /choices about what the family most wants in the plan/, /“What we'd like in the plan” list of the family's requests/],
      ['therapist', /Pick one behavior from the parent's answer/, /Open with the behavior question or supported finding\. The first picture is .*?grouped by what came right before each episode/, /then what the family wants to ask/],
      ['caregiver', /pick what matters most/, /Use the parent’s schedule/, /what a good visit looks like at the time they will be together/],
      ['behavior', /have them pick the one the report is about/, /Open with a main question or finding and one picture showing the common situations that came right before the behavior/,
        /Check the parent's guess/, /End with one concrete next step about what to try or record/],
      ['medicine', /The parent picks one medicine, or has the report cover them all/, /The question or title and picture compare the two stretches/,
        /End with what to track or ask the prescriber next/, /For all medicines, give the full history instead\..*?End with something the family can ask or track next/]
    ]);
  });

  it('AC-REPORT-08: a pattern is checked in the entries\' own words, over dates the parent is told of', function () {
    expectInEveryGuide(/Add the totals up\. 2\. If they come to more than 300 entries, count mentions over only the last two months of each side, or of the one period when nothing is compared/,
      /Averages still cover all the dates/, /Stop and tell the parent before you make the page.*?unless you'd like me to count all of them/, /wait for the answer/,
      /Read every page of those dates/, /Read the words, not the hashtags/, /Neither does one where only a hashtag names it/,
      /Show the counts, what they are out of, and the dates they cover/, /Look for a cause in the entry's own words/, /Compare like with like, such as school nights with school nights/);
    // Two months is the least a side is cut to, and the parent's own answer can lift it.
    expectEach([['behavior', /When their totals together are over 300, tell the parent the choice and wait/, /If they ask for all of them, read all pages of the original periods/, /Keep full score periods regardless/],
      ['sleep', /Keep school nights and weekends or holidays in separate groups before you count/]]);
  });

  it('AC-PAGE-11: a report on one thing is one page of what the parent asked, then what to do next', function () {
    expectEach([
      ['sleep', /Use one letter sheet/, /one calendar with a legend/, /hard in soft red, easy in green/, /compare what happened in the days before hard and easy nights/, /End with what to write down or try next/],
      ['behavior', /Use exactly one letter sheet/, /situations that came right before the behavior/, /Then show what helps, including what the family actually did and how the child responded/, /End with one concrete next step/]
    ]);
    const one = partOf('medicine', /For one medicine, /, /For all medicines, /);
    for (const rule of [
      /use the stretch that began when it last started or changed dose, and the last stretch on any medicine before it, skipping stretches on none/,
      /show a row for each stretch: .*?score with scale and word, entry count, percent and word against prior and against all medicines/,
      /If no medicine came before, use the two months before it started and check_comparisons\. Say "no medicine on record before it"/,
      /Copy each comparison as given, including the dash for an unavailable comparison and the reason for gray/,
      /When changedSinceAnalysis is true, tell the parent, and say on the page, that the newest changes aren't in the published comparisons yet/,
      /Wherever a comparison is null, write “not in the comparisons yet”/,
      /Fit the report on one letter sheet/, /Then show what the journal mentions more or less/,
      /the actual count, which are the shorter dates if the parent chose the two-month rule/,
      /every other medicine that started, stopped or changed dose from the first day of the prior stretch through today, with dates/,
      /read the journal over the full dates from the prior stretch through today for dated changes/, /End with what to track or ask the prescriber next/
    ]) expect(one).to.match(rule);
    expect(partOf('medicine', /For all medicines, /, /For either report/)).to.match(/give the full history instead/).and.match(/End with something the family can ask or track next/);
  });

  it('AC-PAGE-03: every history gives each stretch\'s start, length, changes, average, entries and both comparisons', function () {
    const rows = {
      doctor: partOf('doctor', /Each row of the medicine table /, /What this report never says /),
      specialist: partOf('specialist', /Page two — /, /Say which medicines VillageMetrics holds/),
      medicine: partOf('medicine', /For all medicines, /, /For either report/)
    };
    const said = {
      doctor: [/The date the stretch started, written like "Nov 1, 2025", and how long it lasted/, /When scoresSince isn't null, add "scores since" and that date/,
        /Each medicine with its dose, and new, stopped, up from, down from or changed from\. A time with none says "No medicine"/, /A few words on what the family saw, in every history and on one page too/, /Say "At first, \.\.\." or "In the first month, \.\.\."/,
        /The average with its words and a small scale, and the number of entries/, /The two comparisons\. A dash is a dash\. A gray one also gives why/],
      specialist: [/Use one row per stretch, including times on no medicines/, /Give what changed .*? and the doses, what the family wrote, the start date \(such as Nov 1, 2026\), length, the date scores began if later/,
        /the tool's average and entry count and the exact two comparisons, words and gray reasons/],
      medicine: [/one per stretch including time without medicine/, /Give start date \(such as Nov 1, 2026\), length, when scores began if later, what changed and the doses, what the family saw/,
        /the tool's average with its entries and both comparisons with percentages, exact words and gray reasons/, /label the note “in the first month”/]
    };
    for (const [report, rules] of Object.entries(said)) for (const rule of rules) expect(rows[report], `${report}: ${rule}`).to.match(rule);
    expectEach([
      ['specialist', /say “in the first month”/],
      ['doctor', /Every report of one page that has the medicine table says it, right under the table: "Tried before: Medicine C 10 mg \(Nov 2, 2025 to Apr 30, 2026\)\."/, /Name every medicine in get_medicine_history that no row of the table shows being taken, one that a row only shows as stopped included, each with its last dose and the dates it was taken, and no score/,
        /comparisons is "not_ready": list the medicines and dates, and say the comparisons aren't ready yet\. "no_scores": say there are no scores to compare/,
        /Give what the family saw in each/]
    ]);
    // Every report reads its medicines here, so this is where each is told why there are no numbers yet.
    expect(descriptionFor('get_medicine_history')).to.match(/"no_scores", no day has a score yet; "not_ready", the comparisons haven't been worked out yet\. When it isn't "ready", the numbers are null\. Say so and never fill them in\./)
      .and.match(/When nextOffset is not null, ask again with offset set to it/);
    expectInEveryGuide(/<td><b>Nov 3, 2025<\/b><br>179 days<\/td>/);
  });

  it('AC-REPORT-11: each guide has its model\'s main parts, in order, and leaves out what can\'t be filled', function () {
    // The parts are those of the PRD's page criteria and mockups/model-reports.html. A behavior and a medicine have no model there.
    const settled = partOf('doctor', /Page one, when the question is a change of medicine or dose /, /Page one, when the question is anything else /);
    const other = partOf('doctor', /Page one, when the question is anything else /, /One page, when the parent wants it to cover everything/);
    const everything = partOf('doctor', /One page, when the parent wants it to cover everything or gives no direction /, /More pages /);
    const history = partOf('doctor', /Page two, for a change of medicine or dose:/, /Each row of the medicine table /);
    for (const [name, text, parts] of [
      ['doctor, a medicine', settled, [/Title/, /average day"/, /Before and Now cards/, /The line about medicines/, /"What changed"/, /"What we'd like to ask"/]],
      ['doctor, something else', other, [/Title/, /first picture/, /The weekly chart, then one line on what else changed, with dates/, /"Going well"/, /"Medicines, now and before"/, /"What we'd like to ask"/]],
      ['doctor, everything', everything, [/Title/, /"What stands out": three tiles with the clearest changes/, /The weekly chart, then one line on what else changed, with dates/, /"Going well": two short lines with counts and their dates/, /"Medicines, now and before"/, /"Worth asking about"/]],
      ['doctor, page two', history, [/medicines so far, and what the days were like"/, /When medicinesTaken is four or more, open with the medicine chart/, /weekly chart/, /give "Who sees what", "Possible side effects", "What else changed" and "How to read this", in that order/,
        /"Who sees what": when at least two people in byPerson have scores on both sides, a column for each with their average before and since, its words and small scale, their scored days, and one short dated quote/,
        /"Possible side effects": what the entries mention since the change, how often, and when/, /"What else changed": when, what, and why it could matter here/,
        /"How to read this": how many entries and days the mentions, the people and the chart come from, with their dates/]],
      ['specialist', own('specialist'), [/Page one — “The child's story so far”/, /why the family is coming/, /About the child block/, /a single timeline with a labeled bar for each medicine from start to end, dose changes and average-day scores over the same horizontal dates/, /a year ago and now side by side/,
        /Close page one with a question/, /Page two — show the full medicine history/, /what else the family has tried/, /“How to read this”/]],
      ['school', own('school'), [/School beside home for this year's goals/, /short dated evidence cards for the home observations that matter/, /What changed across the IEPs/, /possible next steps for goals/, /questions the family can bring/, /“What helps \[name\] learn”/, /what is hard on school days/,
        /“What we'd like in the plan”/, /“For the parent input section”/, /“How to read this”/]],
      ['therapist', own('therapist'), [/The first picture is a timeline/, /days the child asked for a break/, /comparable days without the behavior/, /“What \[name\] works for”/, /what the family wants to ask/,
        /what the family tried and what happened, with one column or row per occurrence/, /early sign, response and documented ending/, /What carried over from sessions to home/, /what to try or track together/, /“What was different on those days”/]],
      ['caregiver', own('caregiver'), [/“Getting to know \[name\]”/, /what the child does, what the child may be telling you, and what to do/, /what a good visit looks like/, /favorite activities, what the child does alone, what they may need help with/, /what to do when upset/, /how to stay safe/,
        /Close with what to tell the family afterward/]],
      ['sleep', own('sleep'), [/a short question or finding as the title/, /one calendar with a legend/, /a compact table of comparisons/, /one short line for limits/, /one for what to track or ask/]],
      ['behavior', own('behavior'), [/Open with a main question or finding/, /situations that came right before the behavior/, /what helps/, /no clear difference/, /End with one concrete next step/]],
      ['medicine', own('medicine'), [/show a row for each stretch/, /what the journal mentions more or less/, /every other medicine that started, stopped or changed dose/, /End with what to track or ask/]]
    ]) expectInOrder(name, text, parts);
    expectInEveryGuide(/If you can't point to where it came from, leave it out/);
    expectEach([['therapist', /block when the entries show rewards or motivators/], ['behavior', /Include a short “What was seen first” line with counts when the records give early signs/],
      // Which of the doctor's models it starts from
      ['doctor', /A question about a change of medicine or dose gets the history and detail sheets below\. Everything else gets one page, even if medicines changed\. Add a second only if the parent asks/],
      ['doctor', /Leave out parts the records cannot fill/], ['specialist', /If the journal can't fill a part, .*?leave that part off/], ['caregiver', /when the journal or parent can fill them/],
      // A child on many medicines
      ['specialist', /For four or more medicines, open the history with one line for each, a taller bar for higher doses of that same medicine/],
      ['medicine', /For four or more medicines, open the history with a timeline, one line per medicine and taller bars for higher doses of the same medicine/],
      // The rest of the sleep model: what to ask the doctor
      ['sleep', /When the records give a reason to raise it with a clinician, include a question the family can ask about that same trouble/]]);
  });

  it('AC-PAGE-13: with a medicine left out, nothing before and after a change of medicine is compared, counts included', function () {
    for (const report of ['doctor', 'specialist', 'medicine']) {
      expectEach([[report, /any (other )?comparison of the time before and after a change of any medicine, counts included/, /by calendar month, from byMonth/, /needs to know every medicine/]]);
    }
    expectEach([
      ['doctor', /Before you leave one out, tell the parent plainly: anyone who prescribes needs to know every medicine/, /the medicine history and every comparison between medicines will go with it\. Then ask if they still want it left out\. If they do:/,
        /List the other medicines taken now, and when each started/, /The title, the questions and the text must not point to a gap/, /Leave out the medicine history, the before and now cards, the two medicine percentages, the change line in the chart, and any comparison/, /with no better or worse/],
      ['specialist', /Before omitting a medicine, tell the parent a prescriber needs to know every medicine and that the history and all medicine comparisons go too\. If they still want that, remove/, /nothing called better or worse/, /The page must not point to a gap/, /Keep the other current medicines and their start dates/],
      ['medicine', /Before omitting any medicine, tell the parent the prescriber needs to know every medicine, and leaving it out also removes the history and all between-medicine comparisons\. If the parent proceeds, leave out/, /nothing called better or worse/, /The page must not point to a gap/, /Keep the other current medicines and when each started/]
    ]);
    expect(own('specialist')).to.match(/remove the history, the medicine timeline, “A year ago and now”/);
    expect(own('medicine')).to.match(/leave out the stretches, the history and its timeline, the average day now, what the journal mentions more or less, and any other comparison/);
  });

  it('AC-GUIDE-02: the questions come before the page, one at a time, with answers from the journal to pick from', function () {
    expectInEveryGuide(/Work in this order: pick the child, look at the records, ask the questions, read, check every comparison, .*?make the page/,
      /Ask the questions below one at a time, in order, close to word for word/, /One message holds one question/, /Skip any the parent has already answered/,
      /Every question in the list is asked, or already answered, before you make the page/,
      /with each one you can offer two or three short answers the journal suggests\. The parent picks one or uses their own words/);
    // Each report's own questions stand under its own words for asking them.
    for (const report of REPORTS) expect(own(report), report).to.match(/(Questions to ask|Ask these questions one at a time:) 1\. .+? 2\. /);
    expectInEveryGuide(/"I don't know" or "go ahead without that" answers only the question you just asked, so ask the next one\. Skip the rest only when the parent says to stop asking/);
    // Where each report's suggested answers come from
    expectEach([
      ['doctor', /Before the first question, call get_medicine_history and read the newest page of entries\. For question 1, offer the newest change of medicine or dose, .*?and one or two things the newest entries mention most/, /search the journal for a visit and offer its date/,
        /For question 3, offer something the records show the doctor may not know/],
      ['specialist', /Before asking, look at the most recent journal page and the current medicines\. Offer a concern the family has written about/], ['school', /Use the entries to offer choices about what the family most wants in the plan/],
      ['therapist', /Peek at the journal first to offer specific choices/], ['caregiver', /Use the parent’s schedule to suggest practical choices/], ['sleep', /Peek at the journal before asking so you can suggest what the family might want to know/],
      ['behavior', /Look at recent entries so you can suggest a behavior and situations the family described/],
      ['medicine', /Look at the medicine history before asking, and offer names from it or all medicines/, /Do not ask which medicine again/]
    ]);
  });

  it('AC-GUIDE-06: the school report goes on without IEPs, and no other guide asks for a file', function () {
    expectEach([['school', /Move on when the parent has no files or wants to continue without them/]]);
    for (const report of REPORTS.filter(name => name !== 'school')) {
      // The whole guide, shared rules and page too, less its three mentions that ask the parent for nothing
      const asks = guideFor(report).replace(/ask for no files|or from a file they added|If you can also make a PDF, offer one/gi, '');
      expect(asks, report).to.not.match(/\b(files?|documents?|attach\w*|upload\w*|IEPs?|PDFs?|photos?)\b/i);
    }
    expectInEveryGuide(/Never ask for anything else before making the report, except where a step here says to/);
    for (const report of ['specialist', 'therapist', 'caregiver', 'sleep', 'behavior', 'medicine']) expectEach([[report, /ask for no files/i]]);
  });

  it('AC-MENU-05: a report uses the parent\'s own pronouns for the child, or else the child\'s name', function () {
    expectInEveryGuide(/Use the pronouns the parent uses for the child\. If they haven't used any, use the child's name and no "he", "she", "his" or "her"/,
      /The journal's pronouns don't count as the parent's/);
    // The guides' own words about a child, the page to copy included, guess nothing either.
    for (const report of REPORTS) expect(guideFor(report).replace('no "he", "she", "his" or "her"', ''), report).to.not.match(/\b(he|she|his|hers?|him)\b/i);
  });

  it('AC-REPORT-01: every sheet has the real logo and the thin line in its colors at the top', function () {
    expectInEveryGuide(/Every sheet has the logo exactly as given and the thin colored line under it\. Never draw a logo/, /Put the logo in full on every sheet, or define it once and show it again with <use>/,
      // The logo's own orange, pink and blue
      /\.line\{height:3px;[^}]*background:linear-gradient\(90deg,#F79A3E,#EE2A7B 45%,#2F86C8\)\}/,
      // First on the sheet, the line right under it, then the title
      /<section class="page"> <div class="top"><div class="logo"><svg.*?<\/svg><\/div><div><b>CHILD<\/b> · For READER<\/div><\/div> <div class="line"><\/div> <h1>TITLE<\/h1>/);
    expectEach([['school', /Keep each page's logo at the frame's original size/]]);
  });

  it('AC-REPORT-02: every score has its place on one scale from 1 to 4, red to green, with the four words', function () {
    expectInEveryGuide(/A day's score runs from 1 to 4: 1 very difficult day, 2 hard day, 3 good day, 4 excellent day/,
      /Show every score with its own meaning in words right beside it, .*?, and its place on the red-to-green scale\. Scores in one picture can share a scale/,
      /This holds wherever a score is printed/, /With no room for the words and the scale, leave the score out/,
      /A pointer's left is that average's onScale, exactly as the tool gives it/, /The small scale beside an average and its words, with the same left/,
      // The scale to copy, large and small
      /<div class="s1"><b>1<\/b>Very difficult day<\/div><div class="s2"><b>2<\/b>Hard day<\/div><div class="s3"><b>3<\/b>Good day<\/div><div class="s4"><b>4<\/b>Excellent day<\/div>/,
      /<b>2\.9<\/b> good day<span class="mini"><span class="s1"><\/span><span class="s2"><\/span><span class="s3"><\/span><span class="s4"><\/span><i style="left:60%"><\/i><\/span>/,
      // The weekly chart's scale, 4 at the top
      /<text y="24">4 Excellent<\/text><text y="64">3 Good<\/text><text y="104">2 Hard<\/text><text y="144">1 Very difficult<\/text>/,
      /<text x="144" y="82">4 Excellent<\/text><text x="144" y="100">3 Good<\/text><text x="144" y="118">2 Hard<\/text><text x="144" y="136">1 Very difficult<\/text>/);
    expectEach([['doctor', /Every headline or weekly score shows its meaning in words and position on the scale/]]);
  });

  it('AC-REPORT-03: the title gives the finding or the question, and one picture under it makes the point', function () {
    expectInEveryGuide(/The title gives the main finding or the question the report answers/, /A report that covers everything is titled by what it is, such as "[^"]+", never by a finding/,
      /One picture under it makes the point without the text/, /A picture that isn't to scale says so/);
    expectEach([
      ['doctor', /1\. Title: the parent's question, such as "[^"]+", or the finding/, /1\. Title, two or three sentences, and the first picture: all about what they asked/, /1\. Title: what it is, such as/],
      // A whole history, titled by what it is
      ['specialist', /Page one — “The child's story so far”/],
      ['school', /Title this page about the goals, such as “Where school and home agree on this year's goals”/, /Open with a side-by-side picture/, /Title this page “What helps \[name\] learn”\. Open with what happens with and without each support/],
      ['therapist', /Open with the behavior question or supported finding\. The first picture is a timeline/],
      ['caregiver', /titled “Getting to know \[name\]”/, /The first picture is a small grid/],
      ['sleep', /a short question or finding as the title, one calendar with a legend/, /A title about a pattern needs a picture that marks the same categories/],
      ['behavior', /Open with a main question or finding and one picture/, /If the title makes a comparison of any kind, show those two rates together in the first picture/],
      ['medicine', /The question or title and picture compare the two stretches/]
    ]);
  });

  it('AC-REPORT-04: good is green and hard a soft red wherever they show, gray and blue are for neither, and a word agrees', function () {
    expectInEveryGuide(/Good is always green and hard is always a soft red, and a word beside it says the same thing/,
      /In a comparison the color and the word both say whether the change is good/, /"More often" alone doesn't say which, so never leave it alone in a color/,
      /a bar or tile that counts something hard is soft red \(#B4371F\) and one that counts something good is green/,
      /Blue and gray are only for what is neither, and for telling now from before/, /A result that is "similar" or "little to go on" is gray, never green or red/,
      /Weeks before are gray and weeks since are blue/, /Medicines taken now are blue \(#1F6FC4\) and past ones gray \(#6B7285\)/,
      // The scale, red to green, as in mockups/model-reports.html
      /\.s1\{background:#C4362C;fill:#C4362C;[^}]*\}\.s2\{background:#F2B36F;fill:#F2B36F;[^}]*\}\.s3\{background:#A9D6A6;fill:#A9D6A6;[^}]*\}\.s4\{background:#237A45;fill:#237A45;/,
      /<rect x="96" y="20"[^>]*fill="#237A45"\/><rect x="96" y="40"[^>]*fill="#A9D6A6"\/><rect x="96" y="80"[^>]*fill="#F2B36F"\/><rect x="96" y="120"[^>]*fill="#C4362C"\/>/,
      /<rect class="s4" x="150" y="69"[^>]*\/><rect class="s3" x="150" y="87"[^>]*\/><rect class="s2" x="150" y="105"[^>]*\/><rect class="s1" x="150" y="123"/,
      // The colored words to copy: green, soft red and gray
      /\.good\{color:#1E7A46;[^}]*\}\.bad\{color:#B4371F;[^}]*\}\.same\{color:#4A5268;[^}]*\}\.little\{color:#6B7285\}/, /\.tile\.good-top\{border-color:#1E7A46\}\.tile\.bad-top\{border-color:#B4371F\}/,
      /<b class="good">\+18%<\/b> better &nbsp; <b class="bad">-14%<\/b> worse &nbsp; <b class="same">-3%<\/b> similar &nbsp; <span class="little">\+7% little to go on: [^<]+<\/span>/,
      /Its top is good-top or bad-top, the same as its word, and plain when there is no clear change/, /<div class="tile good-top"><b class="good">Better<\/b><div>Less hitting<\/div>/,
      /<td class="good">Better<\/td>/);
    expectEach([['school', /Use soft red for counts of hard moments, even when the difference between groups is unclear/], ['therapist', /Place days the child asked for a break on the same timeline .*?, in green/],
      ['sleep', /hard in soft red, easy in green when the entry actually reports an easy night as defined above, and unclear or unrecorded in gray/], ['doctor', /a count is never colored without its word/]]);
  });

  it('AC-REPORT-05: every fact comes from the records, the parent or a file, with the entries or days and the dates behind it', function () {
    expectInEveryGuide(/Every number, date and quote comes from a VillageMetrics tool, from the parent in this chat, or from a file they added\. If you can't point to where it came from, leave it out/,
      /Quote only an entry's own words, exactly, with its date and who wrote it/, /Averages, percentages and their words come only from get_day_scores, get_medicine_history and check_comparisons\. Never add, average or round them yourself/,
      /Give the dates each average covers, and how many entries or days are behind it/, /Show the counts, what they are out of, and the dates they cover/,
      /check each number against the answer it came from/,
      // As the pictures to copy show it
      /Mar 1 to Apr 30: 2\.2, hard day, 52 scored days/, /<th>Mar, Apr<br>of 41 entries<\/th><th>since May 1<br>of 44 entries<\/th>/);
    expectEach([
      ['doctor', /Say what each side is out of, with dates/, /check that every “before” or “since” average and every group of mention counts has its actual dates directly beside it/],
      ['specialist', /giving the dates and total entries read/, /its dates and the count behind it/], ['school', /“How to read this” note: dates, number of entries and who wrote them/, /Keep what the family said separate from what comes from the journal/],
      ['caregiver', /Never invent a quotation or put a possible inner thought in quotes/],
      ['therapist', /Give denominators and the dates of both sides beside each count/], ['sleep', /In the table give both denominators, the dates/, /Label the calendar nights separately from the filed date range and number of entries behind the comparison/],
      ['behavior', /Give counts, denominators and dates/], ['medicine', /Give the dates and denominators for the actual count/]
    ]);
  });

  it('AC-REPORT-06: a report is built on causes, responses and counts, and says how long only when an entry does', function () {
    expectInEveryGuide(/Look for a cause in the entry's own words/, /How long something lasted appears only when an entry says so/,
      /Allergies, phone numbers and "none known" appear only when the parent gives them/, /Never fill the gap with a guess/,
      /The child's age, the reader's name and the visit date appear only when the parent has given them\. Never work out an age/);
    expectEach([
      ['therapist', /List each occurrence with its day, what happened just before, what the family did, and what the entry actually says happened next/,
        /If nobody wrote down how long an upset took, offer to start recording it; never estimate it/, /Mark missing outcomes as unrecorded/],
      ['behavior', /List occurrences and what came right before each one, along with the family's response and the documented ending/, /check whether the entry actually reports that it worked and whether it was done before or after the behavior/],
      ['medicine', /Say when an entry reports something; say it began then only if the entry actually does/],
      ['school', /say what happened right before and what the parent or therapist reported/], ['specialist', /Include diagnosis, allergies and history outside the journal only from the family, labeled so/],
      ['caregiver', /Look for what the written entries say the child was signaling and for what helped in like situations/, /Put no phone number on the page unless the parent gave it, even an emergency number\. Do not guess contact information, allergies, or medication instructions/,
        /Use a specific timer, warning or interval only if the family gave that instruction or the journal supports it for the same activity/]
    ]);
  });

  it('AC-REPORT-12: every report gives its counts, what made no clear difference, and the limits of a pattern', function () {
    expectInEveryGuide(/Show the counts, what they are out of, and the dates they cover/, /Include what made no clear difference/, /A pattern isn't proof, and the page says so in plain words/,
      /Never say that a medicine or anything else caused a change/, /Name anything else that changed over the same dates as another possible reason/);
    const [settled, other, everything] = pageOnes();
    expect(settled).to.match(/other things changed too, so nobody can say how much is the medicine/).and.match(/Include at least one with no clear change, when there is one/).and.match(/both counts with their percentages/);
    expect(other).to.match(/The last sentence says that other things changed too, so a pattern here isn't proof of what caused it/).and.match(/one line on what else changed, with dates/);
    expect(everything).to.match(/and that other things changed too/).and.match(/the counts such as "9 to 3", and what they are out of/).and.match(/what had no clear change, each with its counts/).and.match(/one line on what else changed, with dates/);
    expectEach([
      ['doctor', /What this report never says - That a dose should go up or down, or that a medicine works/, /Still say that a pattern isn't proof of a cause, and name what else changed, such as a new school or aide, with dates/],
      ['specialist', /with what the records support and its limits/, /what “similar” or “little to go on” means/],
      ['school', /give what showed no clear difference/, /other recorded changes that could explain the patterns, and that a pattern is not proof/, /without claiming it proves the cause/, /A single dated example is an observation, so do not present it as proof that a support helps/, /Name other documented changes within the comparison dates that could account for a shown pattern/],
      ['therapist', /Include the checked conditions with no clear difference there/, /Say a pattern isn't proof/, /Name relevant medicine and other changes with dates as other possible reasons/],
      ['sleep', /including a row for no clear difference when there is one/, /Name what else changed/, /one table row with the counts/],
      ['behavior', /include no clear differences/, /Put the comparisons that show no clear difference under that heading rather than leaving them out/, /Check the journal and medicine history for other changes across both periods, .*?name relevant ones as possible reasons/],
      ['medicine', /Keep a row that showed no clear difference when the journal provides one/, /Include what didn't clearly change and every other medicine that started, stopped or changed dose/, /Name them as other possible reasons/, /Still name what else changed, .*?say that a pattern isn't proof/]
    ]);
    // A new caregiver gets the advice alone.
    expectEach([['caregiver', /Keep comparisons, counts and reasons in the preparation; the caregiver's page gives only the advice/]]);
  });

  it('AC-REPORT-13: the page is letter paper, and is checked for anything cut off, overlapping or past the foot', function () {
    expectInEveryGuide(/@page\{size:letter;margin:0\}/, /\.page\{width:816px;height:1056px;/, /Each <section class="page"> is one sheet of letter paper, 816 by 1056 pixels, and what is on it must fit above the foot/,
      /@media print\{body\{background:#fff\}\.page\{margin:0;break-after:page\}\.page:last-child\{break-after:auto\}\}/, /-webkit-print-color-adjust:exact;print-color-adjust:exact/,
      /Before you give it to the parent, check .*?that nothing is cut off, overlapping or past the bottom of its sheet/, /Check in print preview that each row ends above the foot/,
      /Keep each label in a picture whole, on one side of what it names and inside the picture's edges, with clear space around it/);
  });

  it('AC-REPORT-14: the words a clear count allows are named, and a word about an average comes only from a tool', function () {
    expectInEveryGuide(/Use a word such as better, harder, more often, less often, or "goes with" only when clear is true/, /A part can show beside it without a word/,
      /with all the entries you read on each side as outOf/, /Averages, percentages and their words come only from get_day_scores, get_medicine_history and check_comparisons/,
      /each word against check_comparisons or get_medicine_history/, /The weekly chart\. .*?Nothing in it is called better or worse/);
    expectEach([['doctor', /Every other average, .*?is never called better or worse/, /Never say one person's average is better or worse/], ['specialist', /use check_comparisons for any word or percent comparing them/, /Leave extra before-and-after averages out unless the parent asks/],
      ['therapist', /For average scores of days with and without it, pass those entries' filed dates to check_comparisons/, /Only the complete groups that went to check_comparisons get a direction word/],
      ['sleep', /Any scores, if relevant, come from the tools/, /Never pool those groups for a pattern word/], ['behavior', /Use check_comparisons for each pair of counts/, /Leave splits by time out of a trigger picture unless you checked each split/],
      ['school', /check each pair of counts before drawing a conclusion/],
      ['medicine', /Never compare that average with anything/, /or make extra comparisons between arbitrary slices of these stretches/, /Send all pairs to check_comparisons/]]);
    expect(texts.instructions).to.match(/averages, percentages, and words such as "better" or "less often" come only from get_day_scores, get_medicine_history and check_comparisons\. Never work them out yourself/);
    expect(descriptionFor('check_comparisons')).to.match(/clear true: the report may say it happens more or less often, or is better or harder/)
      .and.match(/clear false: only "no clear change", "no clear difference", "may" or "maybe"/).and.match(/the word to show: "better", "worse", "similar", or "little to go on" in gray with why as the reason/);
  });

  it('AC-PAGE-01: each page one of the doctor report has the question, the average day, what changed and what to ask', function () {
    expectEach([['doctor', /Page one alone must be enough/,
      /A question about a change of medicine or dose gets the history and detail sheets below\. Everything else gets one page, even if medicines changed\. Add a second only if the parent asks/,
      /put the weekly detail on a later sheet only when the parent's question needs it/]]);
    const [settled, other, everything] = pageOnes();
    const chart = /The weekly chart, then one line on what else changed, with dates/;
    expectInOrder('a medicine', settled, [/Title: the parent's question/, /what changed and when, what is better, what is harder/, /average day": the wide score scale, with a pointer for before and one for now/, /"What changed": one row for each thing you counted/,
      /"What we'd like to ask": two or three questions for the doctor/]);
    expectInOrder('something else', other, [/Title, two or three sentences, and the first picture: all about what they asked/, /The picture is the "What changed" rows/, chart, /"What we'd like to ask": two or three questions/]);
    expectInOrder('everything', everything, [/Title: what it is/, /any change of medicine and its date, what is compared/, /"What stands out": three tiles with the clearest changes/, chart, /"Worth asking about": two or three questions/]);
    // The chart is where the last two give the average day now and before.
    expectInEveryGuide(/Name each side in a line above the plot with its dates, its average with that average's own words, and its scored days/);
  });

  it('AC-PAGE-02: page one has both comparisons, says why one is gray, and says when there are none', function () {
    const [settled, other, everything] = pageOnes();
    expect(settled).to.match(/No change over the dates: use the part 6 medicine table below\. Otherwise use Before and Now cards: .*?Give the average with its words, entries and both comparisons/);
    expect(other).to.match(/"Medicines, now and before", as in part 6 of the one page below/);
    expect(everything).to.match(/"Medicines, now and before": the table with the current stretch and the latest earlier one on medicine, skipping any gap to find it/);
    expect(partOf('doctor', /Each row of the medicine table /, /What this report never says /)).to.match(/The two comparisons\. A dash is a dash\. A gray one also gives why/);
    expectEach([['doctor', /The two medicine percentages are comparedWithPrior and comparedWithAll of each stretch, shown exactly as given, with why beside a gray one/,
      /Keep the current and prior medicines and both published comparisons on page one/,
      /comparisons is "not_ready": list the medicines and dates, and say the comparisons aren't ready yet\. "no_scores": say there are no scores to compare/,
      /"Prior medicines are the last ones taken before that row, skipping any time without medicine\. All medicines is the average over every time on medicine\."/, /If no stretch on medicine has entries, do as for "not_ready"/],
      ['medicine', /When no scores came before, say so and show "little to go on"/, /If that is null too, say there are no scores to compare/]]);
    expectInEveryGuide(/A result that is "similar" or "little to go on" is gray, never green or red/, /A comparison: a word always follows the percent/);
    expect(guideFor('doctor')).to.match(/<th>vs\. prior<br>meds<\/th><th>vs\. all<br>meds<\/th>/);
    expect(descriptionFor('get_medicine_history')).to.match(/\{"shows":"dash"\} is a dash\. Otherwise show percent with its word\. "little to go on" is gray, with why as the reason\. Never use another word/);
  });

  it('AC-PAGE-04: four or more medicines open the history with a chart, and the rows then say only what changed', function () {
    expect(partOf('doctor', /Page two, for a change of medicine or dose:/, /Each row of the medicine table /))
      .to.match(/When medicinesTaken is four or more, open with the medicine chart\. The newest row then lists everything taken now, the others only what changed, and one line above the rows can give the fewest entries behind any average instead of a count in each/);
    expect(partOf('specialist', /Page two — /, /Say which medicines VillageMetrics holds/))
      .to.match(/For four or more medicines, open the history with one line for each, a taller bar for higher doses of that same medicine\. List everything currently taken on the newest row and only differences on earlier rows/);
    expect(partOf('medicine', /For all medicines, /, /For either report/))
      .to.match(/For four or more medicines, open the history with a timeline, one line per medicine and taller bars for higher doses of the same medicine\. List all medicines in the newest row/)
      .and.match(/In every older row with four or more medicines across the history, list only medicines the tool marks as new, up, down, moved or stopped/).and.match(/A medicine with no change belongs in the chart, not the older row/);
    // The chart to copy
    expectInEveryGuide(/The medicine chart, for four or more medicines\. One line for each medicine, with time running left to right on one shared scale/, /a taller bar is a higher dose of that medicine/,
      /height="16" fill="#1F6FC4"\/><text [^>]*>5 mg<\/text><rect [^>]*height="26" fill="#1F6FC4"\/><text [^>]*>10 mg<\/text>/);
  });

  it('AC-PAGE-05: the specialist gets why the family comes, one line of time and a year ago on page one, the history and what was tried on page two', function () {
    const first = partOf('specialist', /Page one — /, /Page two — /);
    const second = partOf('specialist', /Page two — /, /Say which medicines VillageMetrics holds/);
    for (const rule of [/Give why the family is coming/, /a single timeline with a labeled bar for each medicine from start to end, dose changes and average-day scores over the same horizontal dates/,
      /Show a year ago and now side by side/]) expect(first).to.match(rule);
    for (const rule of [/^show the full medicine history, followed by what else the family has tried/, /Keep what else the family tried on page two, even if the history needs continuation sheets after it/,
      /Put long mention tables in the conversation when they do not fit with the required parts/]) expect(second).to.match(rule);
    expect(second).to.match(/Use exactly two letter sheets, including after a revision, plus only the sheets the medicine history needs to continue on\. Shorten the other parts to fit, but keep every required one/);
    expectEach([['specialist', /The "A year ago and now" periods are last calendar month through today and the matching dates one year earlier/]]);
  });

  it('AC-PAGE-08: the therapist gets one behavior in two pages: before it, those days, what was done, how it ended, and sessions at home', function () {
    expectEach([['therapist', /Pick one behavior from the parent's answer/, /Use exactly two letter sheets including after a revision/]]);
    const first = partOf('therapist', / 1\. (?=Open with the behavior)/, / 2\. (?=Show what the family tried)/);
    const second = partOf('therapist', / 2\. (?=Show what the family tried)/, /Before writing, make one list/);
    for (const rule of [/grouped by what came right before each episode/, /show what came up on those days and on comparable days without the behavior, using actual counts/]) expect(first).to.match(rule);
    for (const rule of [/^Show what the family tried and what happened, with one column or row per occurrence\. Give its early sign, response and documented ending/, /What carried over from sessions to home comes next/]) expect(second).to.match(rule);
    expectEach([['therapist', /List each occurrence with its day, what happened just before/, /make one list of behavior days and one of comparable other days\. Compare the same conditions in both lists, then give each checked pair in “What was different on those days”/,
      /Keep session gains at home distinct from anything seen only in a session/]]);
  });
});
