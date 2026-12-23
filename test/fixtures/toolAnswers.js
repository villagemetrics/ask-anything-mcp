// What each tool that reads a child's record answers, whole, for one answer of the API: the raw
// data as the API and the analysis jobs shape it, and every field the tool passes on.
//
// The people in the raw data carry details no tool may repeat (LEAKED, below), so an answer that
// started passing one on would no longer equal its `answer` here (AC-BOUNDARY-06). The dates are
// the ones stored: a clock west of UTC would show them a day early, so the tests set TZ=UTC, the
// hosted function's own zone (AC-TOOLS-01).
//
//   for (const { tool, args, api, answer } of TOOL_ANSWERS) ...
//   //   api: { 'GET /v1/feed/:childId': <raw answer>, ... }     answer: what the tool gives for CHILD_NAME
//   //   query, body: where present, exactly what the tool asks the API with
export const CHILD_NAME = 'Maya Thompson';

/** Contact details and identifiers of other people, spread over the raw data below. */
export const LEAKED = ['person-4417', 'ruth@family.example', '+1 555 010 4417', 'INVITE-4417', '44 Orchard Lane', 'https://photos.example/4417.jpg',
  'rivera@lincoln.example', 'Grandpa Joe Thompson'];
const [userId, email, phoneNumber, inviteCode, address, photoUrl, senderAddress, addedByName] = LEAKED;
const person = { userId, email, phoneNumber, inviteCode, address, photoUrl };
// What the API adds to a journal entry made from an email: who sent it and which parent added it.
const onEntry = { ...person, emailSource: { senderAddress, senderName: 'Ms. Rivera', subject: 'Tuesday', addedByName } };

const BEHAVIOR_SCALE = 'Behavior scores range from 1 (very challenging day) to 4 (excellent day). Higher scores indicate better behavior.';
const PREVIOUS_SCORE = 'previousScore is the average for the prior period shown in previousPeriodDateRange';
const month = { timeRange: 'last_30_days' };
const analysisPath = kind => `GET /v1/children/:childId/analysis/last_30_days/users/village/${kind}`;
const analysisMeta = {
  jobId: 'job-1',
  dateRange: { startDate: '2026-11-05', endDate: '2026-12-04' },
  previousPeriodDateRange: { startDate: '2026-10-06', endDate: '2026-11-04' }
};
const PERIOD = { startDate: '11/5/2026', endDate: '12/4/2026' };
const PREVIOUS_PERIOD = { startDate: '10/6/2026', endDate: '11/4/2026' };
const overallBehavior = { averageScore: 3.13, previousPeriodScore: 2.78, scoreChange: 0.35, daysWithData: 18, trend: 'up' };
const OVERALL = {
  averageScore: 3.13, previousScore: 2.78, scoreChange: 0.35, daysWithData: 18, _scoreRange: BEHAVIOR_SCALE,
  _previousScoreNote: `${PREVIOUS_SCORE} (same duration, ending the day before the current period starts)`
};
const impact = (hashtag, averageScore, occurrences, percentageImpact) => ({ hashtag, averageScore, occurrences, percentageImpact, pValue: 0.03 });
// For a goal the analysis's percentageImpact is its correlation times 100
const goalLink = (hashtag, averageScore, occurrences, correlation) => ({ ...impact(hashtag, averageScore, occurrences, correlation * 100), correlation });

const journalAnalysis = {
  analysisMeta,
  analysisData: {
    journalStats: { totalEntries: 21, averageEntriesPerDay: 0.7 },
    keyMoments: [
      // A key moment carries its entry's ID as `id` (analysis-job-processor, extractKeyMoments)
      { id: 'entry-2', date: '2026-11-20', title: 'First full sentence', summary: 'Maya asked for juice in a full sentence.', behaviorScore: 3.8, keyMomentScore: 0.92, fullName: 'Ruth Thompson', preferredName: 'Ruthie', ...person }
    ],
    journalEntries: [
      { journalEntryId: 'entry-1', date: '2026-11-08', fullName: 'Ruth Thompson', ...onEntry,
        results: { shortTitle: 'A calm supper', summary: 'Supper went well with the visual timer.', inferredBehaviorScores: { overall: 3.4 }, heartfeltScore: 0.81, effectiveStrategiesScore: 0.77, keyMomentScore: 0.2 } },
      { journalEntryId: 'entry-2', date: '2026-11-20', fullName: 'Ruth Thompson', ...onEntry,
        results: { shortTitle: 'First full sentence', inferredBehaviorScores: { overall: 3.8 }, keyMomentScore: 0.92, cutenessScore: 0.75, funnyStoryScore: 0.71, turnaroundScore: 0.72, crazyStoryScore: 0.73 } },
      { journalEntryId: 'entry-3', date: '2026-12-01', fullName: 'Dana Cole', ...onEntry, results: { shortTitle: 'An ordinary day', keyMomentScore: 0.7, heartfeltScore: 0.3 } }
    ],
    hashtagsByType: [
      { type: 'Emotion', hashtags: [{ tag: '#Happy', occurrences: 9, averageBehaviorScore: 3.7, percentageImpact: 18 }] },
      { type: 'Place', hashtags: [{ tag: '#Park', occurrences: 4, averageBehaviorScore: 3.6, percentageImpact: 15 }] }
    ],
    hashtags: [
      { tag: '#Park', overallAverageScore: 3.13, exampleEntries: [
        { id: 'entry-1', date: '2026-11-08', title: 'A calm supper', summary: 'Supper went well.', behaviorScore: 3.4, fullName: 'Ruth Thompson', ...person }
      ] }
    ]
  }
};

const cocktails = () => [
  // Over before the range asked for begins, and given all the same
  { cocktailId: 'cocktail-old', startDate: '2026-06-01', endDate: '2026-09-09', durationDays: 101, averageScore: 2.7, scoreChangePercentage: -0.04, comparedToAveragePercentage: -0.08,
    daysWithObservations: 60, dataCoveragePercentage: 0.594, totalBehaviorScoresAllCaregivers: 140, medications: [{ name: 'Melatonin', totalDosage: 3, unit: 'mg', dosages: { am: null, midday: null, pm: { amount: 3, unit: 'mg' } } }] },
  { cocktailId: 'cocktail-now', isCurrent: true, startDate: '2026-11-10', endDate: '2026-12-04', durationDays: 25, averageScore: 3.2, scoreChangePercentage: 0.185, comparedToAveragePercentage: 0.09,
    daysWithObservations: 18, dataCoveragePercentage: 0.72, totalBehaviorScoresAllCaregivers: 44,
    medications: [{ name: 'Guanfacine', totalDosage: 2, unit: 'mg', medicationPhase: 'Titration', change: 1, dosages: { am: { amount: 1, unit: 'mg' }, midday: null, pm: { amount: 1, unit: 'mg' } } }],
    hashtagTrends: {
      behaviorConcepts: { '#SelfRegulation': { occurrenceCount: 7, ratePerJournalEntry: 0.35, changePercentFromPriorCocktail: 0.5, changePercentFromAllCocktails: 0 } },
      incidents: { '#Meltdown': { occurrenceCount: 2, ratePerJournalEntry: 0.1, changePercentFromPriorCocktail: null, changePercentFromAllCocktails: -0.6 } }
    } }
];
const medicationApi = () => ({
  [analysisPath('medications')]: { analysisMeta, analysisData: { medicationEffectiveness: { cocktails: cocktails() } } }
});

/** The date this many days ago, as the analysis job stores the last fourteen. */
const dayBefore = days => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
// Written in the evening, west of UTC: in UTC it is already the next day, and the date is the caregiver's.
const feedEntry = {
  type: 'journalentry', journalEntryId: 'entry-3', entryDate: dayBefore(4), epoch: Date.parse(`${dayBefore(3)}T01:30:00Z`) / 1000, userName: 'Dana Cole', caregiverType: 'therapistAba', ...onEntry,
  shortTitle: 'An ordinary day', summary: 'School, then the park.', detailScore: 0.5, keyMomentScore: 0.66, crisisIntensityScore: 0.6, effectiveStrategiesScore: 0.8
};
const daysSince = epoch => Math.floor((Date.now() / 1000 - epoch) / 86400);
const daysTakenNow = () => daysSince(Date.UTC(2026, 10, 10) / 1000) + 1;

const SCORING = 'Scoring fields help you decide which entries to retrieve: detailLevel (always present: Brief/Moderate/High), momentSignificance (≥0.55: Minor/Notable/Major key moment), crisisLevel (≥0.55: Elevated/High intensity/Crisis situation), effectiveStrategies (≥0.55: Helpful/Good/Highly effective strategies).';

const fullEntry = {
  journalEntryId: 'entry-1', date: '2026-11-08', entryType: 'text', text: 'um supper was good', userName: 'Ruth Thompson', fullName: 'Ruth Thompson', ...onEntry,
  results: {
    shortTitle: 'A calm supper', summary: 'Supper went well.', longSummary: 'Supper went well with the visual timer.', cleanVersion: 'Supper was good.',
    identifiedChallenges: ['Waiting'], notableSuccesses: ['Used the timer'], bcbaAnalysis: 'Reinforcement by timer.', caregiverHypotheses: ['The timer helps'],
    inferredBehaviorScores: { overall: 3.4, perGoal: [{ name: 'Stayed Calm', score: 3.5, whyThisScore: 'No raised voice', goalId: 'goal-1' }] },
    childProfile: { likes: ['Trains'], dislikes: ['Loud rooms'], strengths: ['Memory'], struggles: ['Waiting'], memoryFacts: ['Has a red train'] },
    hashtags: [{ hashtag: '#VisualTimer', commentary: 'Named directly', type: 'BehaviorMethod', confidence: 0.9, impact: 0.6, occurrences: 2, intensity: 0.4, prominence: 0.7 }],
    sentiment: 0.6, detailScore: 0.55, keyMomentScore: 0.2, dayCompleteness: 0.3, singleDayFocusScore: 1, effectiveStrategiesScore: 0.77, turnaroundScore: 0.1,
    cutenessScore: 0.31, funnyStoryScore: 0.12, heartfeltScore: 0.81, crazyStoryScore: 0.05, empathyResponse: 'That sounds lovely.', productFeedback: 'More timers.'
  }
};
const entryPath = 'GET /v1/children/:childId/journal/entries/entry-1';

export const TOOL_ANSWERS = [
  {
    tool: 'list_village_members', args: { includeInvitationDetails: true },
    api: { 'GET /v1/children/:childId/village': { village: [
      { name: 'Dana Cole', role: 'therapistAba', caregiverType: 'therapistAba', inviteStatus: 'pending', journalEntryCount: 0, createdAt: '2026-11-30', permissions: ['viewJournalNotes'], ...person,
        invitationDetails: { sentDate: '2026-11-30', expirationDate: '2026-12-07', isExpired: false, code: inviteCode, email } },
      { name: 'Ruth Thompson', role: 'family', inviteStatus: 'accepted', journalEntryCount: 12, joinedDate: '2026-02-03', ...person,
        invitationDetails: { sentDate: '2026-02-01', expirationDate: '2026-02-08', acceptedDate: '2026-02-03', isExpired: false, code: inviteCode },
        activitySummary: { lastActiveDate: '2026-12-02', daysSinceLastActivity: 2, totalDaysActive: 88, lastAddress: address } }
    ] } },
    answer: {
      childName: CHILD_NAME, totalMembers: 2, statusSummary: { accepted: 1, pending: 1 },
      members: [
        { name: 'Ruth Thompson', role: 'family', status: 'accepted', journalEntryCount: 12, joinedDate: '2026-02-03',
          invitationDetails: { sentDate: '2026-02-01', expirationDate: '2026-02-08', acceptedDate: '2026-02-03', isExpired: false },
          activitySummary: { lastActiveDate: '2026-12-02', daysSinceLastActivity: 2, totalDaysActive: 88 } },
        { name: 'Dana Cole', role: 'therapistAba', status: 'pending', journalEntryCount: 0, joinedDate: '2026-11-30',
          invitationDetails: { sentDate: '2026-11-30', expirationDate: '2026-12-07', isExpired: false } }
      ],
      message: `Found 2 village members for ${CHILD_NAME}. 1 accepted, 1 pending invitations, 0 expired invitations.`
    }
  },
  {
    tool: 'get_behavior_scores', args: { date: '2026-12-01' },
    api: { 'GET /v1/children/:childId/track-data/2026-12-01': { date: '2026-12-01', goals: [{ goalId: 'goal-1', name: 'Stayed Calm', value: 3.5 }, { goalId: 'goal-2', name: 'Maintained Safety', value: 2.25 }, { name: 'Not scored', value: null }], journalEntries: [fullEntry] } },
    answer: {
      date: '2026-12-01', childName: CHILD_NAME, journalEntriesThisDate: 1,
      individualBehaviorGoalScores: { 'Stayed Calm': 3.5, 'Maintained Safety': 2.25 }, averageBehaviorScoreAcrossAllGoals: 2.88,
      behaviorGoalScoringGuide: { 1: 'Not at all', 2: 'A little', 3: 'Mostly', 4: 'Completely' },
      note: 'Scores represent daily averages across all caregivers for each behavior goal'
    }
  },
  {
    tool: 'list_journal_entries', args: { timeRange: 'last_14_days' },
    api: { 'GET /v1/feed/:childId': { items: [feedEntry, { type: 'milestone', epoch: feedEntry.epoch, title: 'Not a journal entry' }], nextOffset: null } },
    query: { limit: '50', offset: '0' },
    // No time zone is stored with this approval, so no day count is given and today is the UTC date.
    get answer() {
      return {
        childName: CHILD_NAME, timeRange: 'last_14_days', dateRange: { startDate: dayBefore(13), endDate: dayBefore(0) }, totalResults: 1, showing: 1, hasMore: false,
        results: [{ journalEntryId: 'entry-3', date: dayBefore(4), daysAgo: null, authorName: 'Dana Cole', summary: 'An ordinary day', excerpt: 'School, then the park.',
          detailLevel: 'Moderate detail (0.50/1.0)', momentSignificance: 'Notable key moment (0.66/1.0)', crisisLevel: 'Elevated situation (0.60/1.0)', effectiveStrategies: 'Highly effective strategies (0.80/1.0)' }],
        message: '1 journal entries are dated in this range, and this answer gives 1 of them. Use journal entry IDs for full details.'
      };
    }
  },
  {
    tool: 'search_journal_entries', args: { query: 'supper', limit: 5 },
    api: { 'POST /v1/children/:childId/journal/search': {
      results: [{ document: { journalEntryId: 'entry-1', date: '2026-11-08', userName: 'Ruth Thompson', ...onEntry, results: { shortTitle: 'A calm supper', detailScore: 0.8, crisisIntensityScore: 0.6 } },
        searchMetadata: { snippet: 'Supper went <mark>well</mark>', searchScore: 0.834 } }],
      pagination: { total: 7, limit: 5, offset: 0 }
    } },
    body: { q: 'supper', limit: 5, offset: 0 },
    // No time zone is stored with this approval, so no day count is given.
    answer: {
      childName: CHILD_NAME, totalResults: 7,
      results: [{ journalEntryId: 'entry-1', date: '2026-11-08', daysAgo: null, authorName: 'Ruth Thompson', summary: 'A calm supper', matchingChunk: 'Supper went well', relevanceScore: 83,
        detailLevel: 'High detail (0.80/1.0)', crisisLevel: 'Elevated situation (0.60/1.0)' }],
      _totalResultsNote: 'totalResults counts only the entries among the closest matches this search looked at. It is not how many entries are about the subject.',
      pagination: { total: 7, limit: 5, offset: 0 }, message: `Found 1 relevant entries. Use journal entry IDs for full details. ${SCORING}`
    }
  },
  {
    tool: 'get_journal_entry', args: { journalEntryId: 'entry-1' }, api: { [entryPath]: fullEntry },
    answer: {
      childName: CHILD_NAME, journalEntryId: 'entry-1', date: '2026-11-08', entryType: 'text', shortTitle: 'A calm supper', fullText: 'Supper was good.',
      overallBehaviorScore: 3.4, hashtags: ['#VisualTimer'],
      note: 'Use get_journal_entry_analysis tool to get detailed professional analysis, insights, scoring breakdowns, and analytical summaries for this same journal entry'
    }
  },
  {
    tool: 'get_journal_entry_analysis', args: { journalEntryId: 'entry-1' }, api: { [entryPath]: fullEntry },
    answer: {
      childName: CHILD_NAME, journalEntryId: 'entry-1', date: '2026-11-08',
      analyticalSummaries: { shortTitle: 'A calm supper', summary: 'Supper went well.', longSummary: 'Supper went well with the visual timer.' },
      keyInsights: { identifiedChallenges: ['Waiting'], notableSuccesses: ['Used the timer'] },
      professionalAnalysis: { bcbaAnalysis: 'Reinforcement by timer.', caregiverHypotheses: ['The timer helps'] },
      behaviorScoresDetailed: { overall: 3.4, perGoal: [{ goalName: 'Stayed Calm', score: 3.5, reasoning: 'No raised voice' }] },
      childProfile: { likes: ['Trains'], dislikes: ['Loud rooms'], strengths: ['Memory'], struggles: ['Waiting'], memoryFacts: ['Has a red train'] },
      hashtagsDetailed: [{ tag: '#VisualTimer', reasoning: 'Named directly', type: 'BehaviorMethod', confidence: 0.9, impact: 0.6, occurrences: 2, intensity: 0.4, prominence: 0.7 }],
      detailedScores: { sentiment: 0.6, detailScore: 0.55, keyMomentScore: 0.2, dayCompleteness: 0.3, singleDayFocusScore: 1, effectiveStrategiesScore: 0.77, turnaroundScore: 0.1,
        cutenessScore: 0.31, funnyStoryScore: 0.12, heartfeltScore: 0.81, crazyStoryScore: 0.05 },
      empathyResponse: 'That sounds lovely.', productFeedback: 'More timers.'
    }
  },
  {
    tool: 'get_date_range_metadata', args: {},
    get api() { return { 'GET /v1/children/:childId/analysis/date-range-metadata': {
      earliestDataDate: '2026-02-03T00:00:00Z', latestDataDate: '2026-12-01T00:00:00Z', dataSpanDays: 302, totalUniqueDataDays: 140,
      dateRanges: { 0: { type: 'last_7_days', valid: true, dataQuality: { journalEntryCount: 3, daysWithEntries: 2, coveragePercent: 28.6 } }, 1: { type: 'last_365_days', valid: false } },
      // The analysis ran yesterday; entries were made that day and three days before it.
      recentDailyActivity: { totalDays: 14, startDate: `${dayBefore(14)}T00:00:00.000Z`, endDate: `${dayBefore(1)}T00:00:00.000Z`,
        dailyEntries: Array.from({ length: 14 }, (_, index) => ({ date: dayBefore(index + 1), journalEntryCount: { 0: 2, 3: 1 }[index] || 0 })) }
    } }; },
    get answer() { return {
      childName: CHILD_NAME, hasData: true, allTimeDataCoverage: { earliestEntry: '2026-02-03', latestEntry: '2026-12-01', timeSpanDays: 302, daysWithEntries: 140 },
      dataFreshness: '1 day behind', availablePeriods: { last_7_days: { journalEntryCount: 3, daysWithEntries: 2, coveragePercent: 29 } },
      recentActivity: { period: 'last 14 days', totalEntries: 3, daysWithEntries: 2,
        datesWithEntries: [{ date: dayBefore(1), journalEntryCount: 2 }, { date: dayBefore(4), journalEntryCount: 1 }] }
    }; }
  },
  {
    tool: 'get_overview_analysis', args: month,
    api: { [analysisPath('overview')]: { analysisMeta, analysisData: {
      overallBehavior,
      behaviorByDayOfWeek: [{ day: 'Monday', score: 3.4, sampleSize: 4 }, { day: 'Tuesday', score: 2.8, sampleSize: 5 }],
      caregiverEffectiveness: {
        topCaregivers: [{ name: 'Dana Cole', role: 'therapistAba', daysPresent: 6, behaviorScore: 3.3, ...person }],
        bottomCaregivers: [{ name: 'Ruth Thompson', role: 'family', daysPresent: 9, behaviorScore: 3.6, ...person }]
      },
      behaviorEnhancers: [impact('#VisualTimer', 3.7, 8, 18)], behaviorTriggers: [impact('#LoudRoom', 2.1, 5, -33)],
      dailyBehaviorScores: [{ date: '2026-12-01', score: 3 }]
    } } },
    answer: {
      ...month, childName: CHILD_NAME, dateRange: PERIOD, previousPeriodDateRange: PREVIOUS_PERIOD, overallBehavior: OVERALL,
      behaviorByDayOfWeek: [{ day: 'Monday', score: 3.4 }, { day: 'Tuesday', score: 2.8 }],
      caregiverEffectiveness: [{ name: 'Ruth Thompson', role: 'family', daysPresent: 9, behaviorScore: 3.6 }, { name: 'Dana Cole', role: 'therapistAba', daysPresent: 6, behaviorScore: 3.3 }],
      behaviorEnhancers: [{ hashtag: '#VisualTimer', averageScore: 3.7, occurrences: 8, impactVsAverage: '+18%' }],
      behaviorTriggers: [{ hashtag: '#LoudRoom', averageScore: 2.1, occurrences: 5, impactVsAverage: '-33%' }]
    }
  },
  {
    tool: 'get_behavior_analysis', args: month,
    api: {
      [analysisPath('behaviorGoals')]: { analysisMeta, analysisData: { overallBehavior, behaviorGoals: [
        { goalId: 'goal-1', name: 'Stayed Calm', averageScore: 3.4, previousPeriodScore: 3, scoreChange: 0.4, whatWorks: [goalLink('#VisualTimer', 3.8, 6, 0.12)], whatNotWorks: [goalLink('#LoudRoom', 2.2, 4, -0.35)] },
        { goalId: 'goal-2', name: 'Waited patiently', archived: true, averageScore: 2.5, previousPeriodScore: 2.6, scoreChange: -0.1 }
      ] } },
      'GET /v1/children/:childId/goals': [{ goalId: 'goal-1', name: 'Stayed Calm' }]
    },
    answer: {
      ...month, childName: CHILD_NAME, dateRange: PERIOD, previousPeriodDateRange: PREVIOUS_PERIOD, overallBehavior: OVERALL,
      _correlationNote: "correlationWithGoalScore runs from -1 to 1 and says how closely a hashtag goes with the goal's scores: above 0 with better scores, below 0 with worse ones, and near 0 hardly at all. It is not a percentage or an amount of change, and it does not show that one causes the other.",
      behaviorGoalAnalysis: [
        { goalName: 'Stayed Calm', averageScore: 3.4, previousScore: 3, scoreChange: 0.4, _previousScoreNote: PREVIOUS_SCORE,
          whatWorks: [{ hashtag: '#VisualTimer', averageScore: 3.8, occurrences: 6, correlationWithGoalScore: 0.12 }], whatNotWorks: [{ hashtag: '#LoudRoom', averageScore: 2.2, occurrences: 4, correlationWithGoalScore: -0.35 }] },
        { goalName: 'Waited patiently', archived: true,
          _archivedNote: 'This goal has been archived: it is no longer tracked on new journal entries, and it appears only because this time range has ratings for it.',
          averageScore: 2.5, previousScore: 2.6, scoreChange: -0.1, _previousScoreNote: PREVIOUS_SCORE, whatWorks: [], whatNotWorks: [] }
      ]
    }
  },
  {
    tool: 'get_medication_analysis', args: month, get api() { return medicationApi(); },
    get answer() { return {
      ...month, childName: CHILD_NAME, dateRange: PERIOD, _scoreRange: BEHAVIOR_SCALE,
      _medicationHistoryNote: 'medicationHistory covers the whole medication history on record, so that combinations can be compared. The time range asked for does not limit it: use startDate and endDate to see when each was taken.',
      medicationHistory: [
        // Still taken, so its days run through today, past the analysis
        { cocktailId: 'cocktail-now', durationDays: daysTakenNow(), startDate: '11/10/2026', endDate: 'Currently taking', averageBehaviorScore: 3.2, comparedToPrevious: '+19%', comparedToAll: '+9%',
          medications: [{ name: 'Guanfacine', totalDosage: 2, unit: 'mg' }], daysWithObservations: 18, dataCoveragePercentage: '72%' },
        { cocktailId: 'cocktail-old', durationDays: 101, startDate: '6/1/2026', endDate: '9/9/2026', averageBehaviorScore: 2.7, comparedToPrevious: '-4%', comparedToAll: '-8%',
          medications: [{ name: 'Melatonin', totalDosage: 3, unit: 'mg' }], daysWithObservations: 60, dataCoveragePercentage: '59%' }
      ]
    }; }
  },
  {
    tool: 'get_medication_detailed_analysis', args: { cocktailId: 'cocktail-now', ...month }, get api() { return medicationApi(); },
    answer: {
      cocktailId: 'cocktail-now', childName: CHILD_NAME, startDate: '11/10/2026', endDate: 'Currently taking', durationDays: daysTakenNow(), averageBehaviorScore: 3.2, comparedToPrevious: '+19%', comparedToAll: '+9%',
      _scoreRange: BEHAVIOR_SCALE,
      medications: [{ name: 'Guanfacine', totalDosage: 2, unit: 'mg', medicationPhase: 'Titration', dosageChange: '+1 mg',
        dosageBreakdown: { morning: { amount: 1, unit: 'mg' }, midday: null, evening: { amount: 1, unit: 'mg' }, totalDailyDosage: 2 } }],
      daysWithObservations: 18, dataCoveragePercentage: '72%', totalBehaviorScores: 44,
      _hashtagTrendsNote: 'percentOfJournalDays is the share of days with journal entries, while on this combination, on which the hashtag was seen. changeFromPrior and changeFromAll are how much higher (+) or lower (-) that share is than on the combination before and than the average across the combinations it was seen on, as a percentage of the earlier or average share: from 10% of days to 15% is +50%.',
      behaviorConcepts: [{ hashtag: '#SelfRegulation', occurrenceCount: 7, percentOfJournalDays: '35%', changeFromPrior: '+50%', changeFromAll: '+0%' }],
      incidents: [{ hashtag: '#Meltdown', occurrenceCount: 2, percentOfJournalDays: '10%', changeFromPrior: 'N/A: on the combination before, it was seen too rarely to compare or no days had journal entries', changeFromAll: '-60%' }]
    }
  },
  {
    tool: 'list_notable_journal_entries', args: month, api: { [analysisPath('journal')]: journalAnalysis },
    answer: {
      ...month, childName: CHILD_NAME, _badgeScoreRange: 'Badge scores range from 0 to 1, with 0.7+ required to earn a badge. Higher scores indicate stronger confidence in that category.',
      _behaviorScoreRange: BEHAVIOR_SCALE, dateRange: PERIOD, journalStats: { totalEntries: 21, averageEntriesPerDay: 0.7 },
      totalNotableEntries: 2, showing: 2, hasMore: false,
      notableEntries: [
        { journalEntryId: 'entry-2', date: '2026-11-20', title: 'First full sentence', summary: 'Maya asked for juice in a full sentence.', behaviorScore: 3.8, authorName: 'Ruth Thompson',
          badges: { keyMoment: 0.92, cute: 0.75, funny: 0.71, turnaround: 0.72, crazy: 0.73 } },
        { journalEntryId: 'entry-1', date: '2026-11-08', title: 'A calm supper', summary: 'Supper went well with the visual timer.', behaviorScore: 3.4, authorName: 'Ruth Thompson',
          badges: { heartfelt: 0.81, effectiveStrategies: 0.77 } }
      ]
    }
  },
  {
    tool: 'get_hashtag_analysis', args: { hashtagType: 'Place', ...month, includeExamples: true }, api: { [analysisPath('journal')]: journalAnalysis },
    answer: {
      ...month, childName: CHILD_NAME, hashtagType: 'Place', dateRange: PERIOD, totalHashtags: 1, showing: 1, hasMore: false,
      _percentageImpactNote: 'percentageImpact is how far the average behavior score of entries with the hashtag is above (+) or below (-) overallAverageScore, the average of all entries, in percent.',
      hashtagsByType: [{ type: 'Place', hashtags: [{ tag: '#Park', occurrences: 4, averageBehaviorScore: 3.6, overallAverageScore: 3.13, percentageImpact: 15,
        exampleJournalEntries: [{ journalEntryId: 'entry-1', date: '2026-11-08', title: 'A calm supper', summary: 'Supper went well.', behaviorScore: 3.4, authorName: 'Ruth Thompson' }] }] }]
    }
  }
];
