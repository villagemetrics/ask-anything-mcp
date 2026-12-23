import { createLogger } from '../utils/logger.js';
import { takePage } from '../utils/answerPage.js';
import { daysThrough, describeDoses, dosageByTime, formatDay, today } from '../utils/medicationHistory.js';

const logger = createLogger('AnalysisDataTransformer');

// Configuration for analysis data condensation
const CONDENSATION_CONFIG = {
  // Arrays to truncate and how many items to keep
  arrayTruncation: {
    dailyBehaviorScores: 3,
    contributingUsers: 2,
    village: 2,
    topCaregivers: 2,
    bottomCaregivers: 2,
    enhancers: 2,
    triggers: 2,
    medicationChanges: 2,
    journalEntries: 3,
    hashtags: 3,
    keyMoments: 2,
    hashtagsByType: 3,
    behaviorGoals: 3,
    medications: 3
  },
  // Maximum items to keep for any unspecified array
  defaultArrayLimit: 3,
  // Minimum array size to truncate (don't truncate small arrays)
  minSizeToTruncate: 4
};

/**
 * Condense an array by truncating if it's large enough
 * @param {Array} arr - Array to condense
 * @param {string} key - Key name of this array
 * @returns {Array} Condensed array with truncation metadata
 */
function condenseArray(arr, key) {
  if (!Array.isArray(arr) || arr.length < CONDENSATION_CONFIG.minSizeToTruncate) {
    // Don't truncate small arrays, but still process their contents
    return arr.map(item => condenseObject(item));
  }
  
  // Determine how many items to keep
  const limit = CONDENSATION_CONFIG.arrayTruncation[key] || CONDENSATION_CONFIG.defaultArrayLimit;
  
  if (arr.length <= limit) {
    // Array is not large enough to truncate
    return arr.map(item => condenseObject(item));
  }
  
  // Truncate the array and add metadata
  const truncated = arr.slice(0, limit).map(item => condenseObject(item));
  const remainingCount = arr.length - limit;
  
  truncated.push({
    _truncated: `${remainingCount} more items (${arr.length} total)`,
    _note: `Original array had ${arr.length} items, showing first ${limit}`
  });
  
  return truncated;
}

/**
 * Recursively condense an object by truncating large arrays
 * @param {any} obj - Object to condense
 * @param {string} parentKey - Key name of this object in parent
 * @returns {any} Condensed object
 */
function condenseObject(obj, parentKey = '') {
  if (Array.isArray(obj)) {
    return condenseArray(obj, parentKey);
  }
  
  if (obj && typeof obj === 'object') {
    const result = {};
    
    for (const [key, value] of Object.entries(obj)) {
      result[key] = condenseObject(value, key);
    }
    
    return result;
  }
  
  return obj;
}

/**
 * Transform overview analysis data for LLM consumption
 */
export function transformOverviewAnalysis(rawData, childName, timeRange) {
  if (!rawData) {
    return {
      timeRange,
      childName,
      message: `No overview analysis data available for ${childName} in the ${timeRange} period.`
    };
  }

  // Calculate compression stats for debug logging only
  const originalSize = JSON.stringify(rawData).length;
  
  // Extract and simplify only the essential data for LLMs
  const result = {
    timeRange,
    childName
  };

  // Add date range info in human readable format
  if (rawData.analysisMeta?.dateRange) {
    const startDate = new Date(rawData.analysisMeta.dateRange.startDate).toLocaleDateString();
    const endDate = new Date(rawData.analysisMeta.dateRange.endDate).toLocaleDateString();
    result.dateRange = { startDate, endDate };
  }

  // Add previous period date range if available (for trend comparison context)
  if (rawData.analysisMeta?.previousPeriodDateRange) {
    const prevStartDate = new Date(rawData.analysisMeta.previousPeriodDateRange.startDate).toLocaleDateString();
    const prevEndDate = new Date(rawData.analysisMeta.previousPeriodDateRange.endDate).toLocaleDateString();
    result.previousPeriodDateRange = { startDate: prevStartDate, endDate: prevEndDate };
  }

  // Add overall behavior score (from analysisData.overallBehavior)
  if (rawData.analysisData?.overallBehavior) {
    const behavior = rawData.analysisData.overallBehavior;
    result.overallBehavior = {
      averageScore: behavior.averageScore,
      previousScore: behavior.previousPeriodScore,
      scoreChange: behavior.scoreChange,
      daysWithData: behavior.daysWithData,
      _scoreRange: "Behavior scores range from 1 (very challenging day) to 4 (excellent day). Higher scores indicate better behavior.",
      _previousScoreNote: "previousScore is the average for the prior period shown in previousPeriodDateRange (same duration, ending the day before the current period starts)"
    };
  }

  // Add behavior by day of week (all 7 days, compact format)
  if (rawData.analysisData?.behaviorByDayOfWeek) {
    result.behaviorByDayOfWeek = rawData.analysisData.behaviorByDayOfWeek.map(day => ({
      day: day.day,
      score: day.score
    }));
  }

  // Simplify caregiver effectiveness (merge top/bottom into one sorted list)
  if (rawData.analysisData?.caregiverEffectiveness) {
    const effectiveness = rawData.analysisData.caregiverEffectiveness;
    const allCaregivers = [
      ...(effectiveness.topCaregivers || []),
      ...(effectiveness.bottomCaregivers || [])
    ];
    
    if (allCaregivers.length > 0) {
      result.caregiverEffectiveness = allCaregivers
        .map(caregiver => ({
          name: caregiver.name,
          role: caregiver.role,
          daysPresent: caregiver.daysPresent,
          behaviorScore: caregiver.behaviorScore
        }))
        .sort((a, b) => b.behaviorScore - a.behaviorScore); // Sort by score descending
    }
  }

  // Simplify behavior enhancers (only essential fields)
  if (rawData.analysisData?.behaviorEnhancers) {
    result.behaviorEnhancers = rawData.analysisData.behaviorEnhancers.map(enhancer => ({
      hashtag: enhancer.hashtag,
      averageScore: enhancer.averageScore,
      occurrences: enhancer.occurrences,
      impactVsAverage: `${enhancer.percentageImpact >= 0 ? '+' : ''}${enhancer.percentageImpact}%`
    }));
  }

  // Simplify behavior triggers (only essential fields)
  if (rawData.analysisData?.behaviorTriggers) {
    result.behaviorTriggers = rawData.analysisData.behaviorTriggers.map(trigger => ({
      hashtag: trigger.hashtag,
      averageScore: trigger.averageScore,
      occurrences: trigger.occurrences,
      impactVsAverage: `${trigger.percentageImpact >= 0 ? '+' : ''}${trigger.percentageImpact}%`
    }));
  }

  // Calculate final compression stats for debug logging
  const condensedSize = JSON.stringify(result).length;
  const compressionRatio = ((originalSize - condensedSize) / originalSize * 100).toFixed(1);

  logger.debug('Overview analysis transformed', {
    originalSize,
    condensedSize,
    compressionRatio: `${compressionRatio}%`,
    timeRange,
    removedSections: ['analysisMeta', 'dailyBehaviorScores', 'medicationChanges', 'medicationEffectiveness', 'analysisAssets']
  });

  return result;
}

/**
 * A hashtag linked to a goal's scores. The analysis's percentageImpact is this same correlation times
 * 100, not a percentage of anything, so only the correlation is given.
 */
const describeGoalLink = ({ hashtag, averageScore, occurrences, correlation }) =>
  ({ hashtag, averageScore, occurrences, correlationWithGoalScore: correlation });

/**
 * Transform behavior goals analysis data for LLM consumption
 */
export function transformBehaviorAnalysis(rawAnalysisData, rawGoalsData, childName, timeRange) {
  if (!rawAnalysisData && !rawGoalsData) {
    return {
      timeRange,
      childName,
      message: `No behavior goals or analysis data available for ${childName} in the ${timeRange} period.`
    };
  }

  // Calculate compression stats for debug logging only
  const originalSize = JSON.stringify({ analysis: rawAnalysisData, goals: rawGoalsData }).length;
  
  const result = {
    timeRange,
    childName
  };

  // Add date range info in human readable format
  if (rawAnalysisData?.analysisMeta?.dateRange) {
    const startDate = new Date(rawAnalysisData.analysisMeta.dateRange.startDate).toLocaleDateString();
    const endDate = new Date(rawAnalysisData.analysisMeta.dateRange.endDate).toLocaleDateString();
    result.dateRange = { startDate, endDate };
  }

  // Add previous period date range if available (for trend comparison context)
  if (rawAnalysisData?.analysisMeta?.previousPeriodDateRange) {
    const prevStartDate = new Date(rawAnalysisData.analysisMeta.previousPeriodDateRange.startDate).toLocaleDateString();
    const prevEndDate = new Date(rawAnalysisData.analysisMeta.previousPeriodDateRange.endDate).toLocaleDateString();
    result.previousPeriodDateRange = { startDate: prevStartDate, endDate: prevEndDate };
  }

  // Note: We don't include behaviorGoals separately as they're included in behaviorGoalAnalysis below to avoid duplication

  // Add overall behavior with score context
  if (rawAnalysisData?.analysisData?.overallBehavior) {
    const behavior = rawAnalysisData.analysisData.overallBehavior;
    result.overallBehavior = {
      averageScore: behavior.averageScore,
      previousScore: behavior.previousPeriodScore,
      scoreChange: behavior.scoreChange,
      daysWithData: behavior.daysWithData,
      _scoreRange: "Behavior scores range from 1 (very challenging day) to 4 (excellent day). Higher scores indicate better behavior.",
      _previousScoreNote: "previousScore is the average for the prior period shown in previousPeriodDateRange (same duration, ending the day before the current period starts)"
    };
  }

  // Simplify behavior goal analysis (remove unnecessary fields from whatWorks/whatNotWorks)
  if (rawAnalysisData?.analysisData?.behaviorGoals) {
    result._correlationNote = "correlationWithGoalScore runs from -1 to 1 and says how closely a hashtag goes with the goal's scores: above 0 with better scores, below 0 with worse ones, and near 0 hardly at all. It is not a percentage or an amount of change, and it does not show that one causes the other.";
    result.behaviorGoalAnalysis = rawAnalysisData.analysisData.behaviorGoals.map(goal => ({
      goalName: goal.name,
      // Archived goals appear in the analysis only for ranges that contain ratings for them
      ...(goal.archived && {
        archived: true,
        _archivedNote: "This goal has been archived: it is no longer tracked on new journal entries, and it appears only because this time range has ratings for it."
      }),
      averageScore: goal.averageScore,
      previousScore: goal.previousPeriodScore,
      scoreChange: goal.scoreChange,
      _previousScoreNote: "previousScore is the average for the prior period shown in previousPeriodDateRange",
      whatWorks: goal.whatWorks?.map(describeGoalLink) || [],
      whatNotWorks: goal.whatNotWorks?.map(describeGoalLink) || []
    }));
  }

  // Calculate final compression stats for debug logging
  const condensedSize = JSON.stringify(result).length;
  const compressionRatio = ((originalSize - condensedSize) / originalSize * 100).toFixed(1);

  logger.debug('Behavior analysis transformed', {
    originalSize,
    condensedSize,
    compressionRatio: `${compressionRatio}%`,
    timeRange,
    goalCount: rawGoalsData?.length || 0,
    removedSections: ['analysisMeta', 'goalId', 'dailyBehaviorScores', 'analysisAssets', 'correlation', 'pValue', 'confidenceLevel']
  });

  return result;
}

/** A share as a signed percentage, or undefined, which leaves it out, when there was nothing to compare. */
export const asChange = share => (typeof share === 'number' ? `${share >= 0 ? '+' : ''}${Math.round(share * 100)}%` : undefined);

// The medication analysis compares every combination on record, so a time range does not narrow it.
const WHOLE_HISTORY = 'medicationHistory covers the whole medication history on record, so that combinations can be compared. The time range asked for does not limit it: use startDate and endDate to see when each was taken.';

/**
 * The days and scores of one period on the same medications, as both medication tools give them. Only
 * the period the analysis marks current is called current, and its days are counted through today,
 * because the analysis can be some days old.
 */
export function describePeriod(period) {
  return {
    startDate: formatDay(period.startDate),
    endDate: period.isCurrent ? 'Currently taking' : formatDay(period.endDate),
    durationDays: period.isCurrent ? daysThrough(period.startDate, today()) : period.durationDays,
    averageBehaviorScore: period.averageScore ?? undefined,
    comparedToPrevious: asChange(period.scoreChangePercentage),
    comparedToAll: asChange(period.comparedToAveragePercentage)
  };
}

/**
 * Transform medication analysis data for LLM consumption
 * @param {Object|null} rawAnalysisData - The analysis, or null when there is none yet
 * @param {Array<Object>} medications - The child's stored medication entries, used only without an analysis
 */
export function transformMedicationAnalysis(rawAnalysisData, medications, childName, timeRange) {
  if (!rawAnalysisData) {
    const medicationHistory = describeDoses(medications, today());
    if (medicationHistory.length === 0) {
      return {
        timeRange,
        childName,
        message: `No medication data or analysis available for ${childName} in the ${timeRange} period.`
      };
    }
    const takenNow = new Set(medicationHistory.filter(({ status }) => status === 'Currently taking').map(({ name }) => name));
    return {
      timeRange,
      childName,
      _medicationHistoryNote: WHOLE_HISTORY,
      medicationHistory,
      message: `Found ${takenNow.size} current medications but no analysis data available for ${childName} in the ${timeRange} period.`
    };
  }

  // If we have analysis data, use it with minimal transformation
  if (rawAnalysisData.analysisData) {
    const result = {
      timeRange,
      childName
    };

    // Add date range info in human readable format
    if (rawAnalysisData.analysisMeta?.dateRange) {
      const { startDate, endDate } = rawAnalysisData.analysisMeta.dateRange;
      result.dateRange = { startDate: formatDay(startDate), endDate: formatDay(endDate) };
    }

    // Add score range explanation
    result._scoreRange = "Behavior scores range from 1 (very challenging day) to 4 (excellent day). Higher scores indicate better behavior.";
    
    const cocktails = rawAnalysisData.analysisData.medicationEffectiveness?.cocktails;
    if (Array.isArray(cocktails)) {
      result._medicationHistoryNote = WHOLE_HISTORY;
      const mostRecentFirst = [...cocktails].sort((a, b) => new Date(b.startDate) - new Date(a.startDate));
      result.medicationHistory = mostRecentFirst.map(combo => ({
        cocktailId: combo.cocktailId, // Keep for detailed analysis tool
        ...describePeriod(combo),
        // Amounts in different units have no total, so those are given by time of day
        medications: combo.medications?.map(({ name, totalDosage, unit, dosages }) =>
          (totalDosage === null ? { name, dosages: dosageByTime(dosages) } : { name, totalDosage, unit })) || [],
        daysWithObservations: combo.daysWithObservations,
        dataCoveragePercentage: `${Math.round((combo.dataCoveragePercentage || 0) * 100)}%`
      }));
    }

    logger.debug('Medication analysis transformed', {
      timeRange,
      hasAnalysisData: true,
      medicationHistoryCount: result.medicationHistory?.length || 0
    });

    return result;
  }

  // Fallback - shouldn't reach here
  return {
    timeRange,
    childName,
    message: `Unable to process medication data for ${childName} in the ${timeRange} period.`
  };
}

/**
 * Transform journal analysis data (key moments and events) for LLM consumption
 *
 *   transformJournalAnalysis(raw, 'Maya', 'last_30_days', { limit: 20, offset: 20 });   // the second twenty notable entries
 */
export function transformJournalAnalysis(rawData, childName, timeRange, { limit, offset }) {
  if (!rawData) {
    return {
      timeRange,
      childName,
      message: `No journal analysis data available for ${childName} in the ${timeRange} period.`
    };
  }

  // Calculate compression stats for debug logging only
  const originalSize = JSON.stringify(rawData).length;
  
  const result = {
    timeRange,
    childName,
    _badgeScoreRange: "Badge scores range from 0 to 1, with 0.7+ required to earn a badge. Higher scores indicate stronger confidence in that category.",
    _behaviorScoreRange: "Behavior scores range from 1 (very challenging day) to 4 (excellent day). Higher scores indicate better behavior."
  };

  // Add date range info in human readable format
  if (rawData.analysisMeta?.dateRange) {
    const startDate = new Date(rawData.analysisMeta.dateRange.startDate).toLocaleDateString();
    const endDate = new Date(rawData.analysisMeta.dateRange.endDate).toLocaleDateString();
    result.dateRange = { startDate, endDate };
  }

  // Extract journal stats
  if (rawData.analysisData?.journalStats) {
    result.journalStats = rawData.analysisData.journalStats;
  }

  // Collect all notable journal entries with their badges/scores
  const notableEntries = new Map(); // Use Map to avoid duplicates
  
  // Add key moments
  if (rawData.analysisData?.keyMoments) {
    rawData.analysisData.keyMoments.forEach(moment => {
      const entryId = moment.id;
      if (!notableEntries.has(entryId)) {
        notableEntries.set(entryId, {
          journalEntryId: entryId,
          date: moment.date,
          title: moment.title,
          summary: moment.summary,
          behaviorScore: moment.behaviorScore,
          authorName: moment.fullName || moment.preferredName,
          badges: {}
        });
      }
      notableEntries.get(entryId).badges.keyMoment = moment.keyMomentScore;
    });
  }

  // Process all journal entries for special category scores
  if (rawData.analysisData?.journalEntries) {
    rawData.analysisData.journalEntries.forEach(entry => {
      const scores = entry.results || {};
      const entryId = entry.journalEntryId;
      
      // Check if this entry has any notable scores
      const hasNotableScore = 
        scores.keyMomentScore > 0.7 ||
        scores.heartfeltScore > 0.7 ||
        scores.funnyStoryScore > 0.7 ||
        scores.cutenessScore > 0.7 ||
        scores.turnaroundScore > 0.7 ||
        scores.effectiveStrategiesScore > 0.7 ||
        scores.crazyStoryScore > 0.7;
      
      if (hasNotableScore) {
        if (!notableEntries.has(entryId)) {
          notableEntries.set(entryId, {
            journalEntryId: entryId,
            date: entry.date,
            title: scores.shortTitle || 'No title',
            summary: scores.summary || scores.longSummary || 'No summary',
            behaviorScore: scores.inferredBehaviorScores?.overall,
            authorName: entry.fullName || entry.preferredName,
            badges: {}
          });
        }
        
        const entryData = notableEntries.get(entryId);
        
        // Add all qualifying badges with their scores
        if (scores.keyMomentScore > 0.7) entryData.badges.keyMoment = scores.keyMomentScore;
        if (scores.heartfeltScore > 0.7) entryData.badges.heartfelt = scores.heartfeltScore;
        if (scores.funnyStoryScore > 0.7) entryData.badges.funny = scores.funnyStoryScore;
        if (scores.cutenessScore > 0.7) entryData.badges.cute = scores.cutenessScore;
        if (scores.turnaroundScore > 0.7) entryData.badges.turnaround = scores.turnaroundScore;
        if (scores.effectiveStrategiesScore > 0.7) entryData.badges.effectiveStrategies = scores.effectiveStrategiesScore;
        if (scores.crazyStoryScore > 0.7) entryData.badges.crazy = scores.crazyStoryScore;
      }
    });
  }
  
  // Most recent first
  const mostRecentFirst = Array.from(notableEntries.values()).sort((a, b) => new Date(b.date) - new Date(a.date));
  const { items, paging } = takePage(mostRecentFirst, { limit, offset });
  Object.assign(result, { totalNotableEntries: mostRecentFirst.length, ...paging, notableEntries: items });

  // Calculate final compression stats for debug logging
  const condensedSize = JSON.stringify(result).length;
  const compressionRatio = ((originalSize - condensedSize) / originalSize * 100).toFixed(1);

  logger.debug('Journal analysis transformed', {
    originalSize,
    condensedSize,
    compressionRatio: `${compressionRatio}%`,
    timeRange,
    keyMomentCount: rawData.keyMoments?.length || 0,
    removedSections: ['analysisMeta', 'hashtags', 'analysisAssets']
  });

  return result;
}

/**
 * Transform hashtag analysis data for LLM consumption
 *
 *   transformHashtagAnalysis(raw, 'Maya', 'last_365_days', 'Activity', { limit: 25, offset: 0, minOccurrences: 3, includeExamples: false });
 */
export function transformHashtagAnalysis(rawData, childName, timeRange, hashtagType, { limit, offset, minOccurrences, includeExamples }) {
  if (!rawData) {
    return {
      timeRange,
      childName,
      hashtagType,
      message: `No hashtag analysis data available for ${childName} in the ${timeRange} period.`
    };
  }

  if (!hashtagType) {
    return {
      timeRange,
      childName,
      message: `Hashtag type is required. Please specify one of: BehaviorConcept, Incident, Activity, Emotion, Person, Place, RootCause, Outcome, BehaviorMethod, Food, Time, Object, Event, Action, HealthSymptom, EnvironmentalFactor, CommunicationMode`
    };
  }

  // Calculate compression stats for debug logging only
  const originalSize = JSON.stringify(rawData).length;
  
  const result = {
    timeRange,
    childName,
    hashtagType
  };

  // Add date range info in human readable format
  if (rawData.analysisMeta?.dateRange) {
    const startDate = new Date(rawData.analysisMeta.dateRange.startDate).toLocaleDateString();
    const endDate = new Date(rawData.analysisMeta.dateRange.endDate).toLocaleDateString();
    result.dateRange = { startDate, endDate };
  }

  // Filter to only the requested hashtag type
  if (rawData.analysisData?.hashtagsByType) {
    const requestedTypeGroup = rawData.analysisData.hashtagsByType.find(typeGroup => typeGroup.type === hashtagType);
    
    if (!requestedTypeGroup) {
      return {
        timeRange,
        childName,
        hashtagType,
        message: `No hashtags of type "${hashtagType}" found for ${childName} in the ${timeRange} period.`
      };
    }

    // The analysis gives each type's hashtags most frequent first
    const frequentEnough = requestedTypeGroup.hashtags.filter(({ occurrences }) => occurrences >= minOccurrences);
    const { items, paging } = takePage(frequentEnough, { limit, offset });
    Object.assign(result, {
      totalHashtags: requestedTypeGroup.hashtags.length,
      ...(minOccurrences > 1 && { minOccurrences, hashtagsWithMinOccurrences: frequentEnough.length }),
      ...paging,
      _percentageImpactNote: 'percentageImpact is how far the average behavior score of entries with the hashtag is above (+) or below (-) overallAverageScore, the average of all entries, in percent.'
    });

    result.hashtagsByType = [{
      type: requestedTypeGroup.type,
      hashtags: items.map(hashtag => {
        // Find full hashtag data with example entries from the main hashtags array
        const fullHashtagData = rawData.analysisData?.hashtags?.find(h => h.tag === hashtag.tag);
        
        return {
          tag: hashtag.tag,
          occurrences: hashtag.occurrences,
          averageBehaviorScore: hashtag.averageBehaviorScore,
          overallAverageScore: fullHashtagData?.overallAverageScore,
          percentageImpact: hashtag.percentageImpact,
          // Standardized example journal entries (consistent with search results)
          ...(includeExamples && {
            exampleJournalEntries: fullHashtagData?.exampleEntries?.map(entry => ({
              journalEntryId: entry.id,
              date: entry.date,
              title: entry.title,
              summary: entry.summary,
              behaviorScore: entry.behaviorScore,
              authorName: entry.fullName
            })) || []
          })
        };
      })
    }];
  }

  // Calculate final compression stats for debug logging
  const condensedSize = JSON.stringify(result).length;
  const compressionRatio = ((originalSize - condensedSize) / originalSize * 100).toFixed(1);

  logger.debug('Hashtag analysis transformed', {
    originalSize,
    condensedSize,
    compressionRatio: `${compressionRatio}%`,
    timeRange,
    hashtagType,
    filteredHashtagCount: result.hashtagsByType?.[0]?.hashtags?.length || 0,
    removedSections: ['analysisMeta', 'keyMoments', 'journalEntries', 'analysisAssets', 'other hashtag types']
  });

  return result;
}