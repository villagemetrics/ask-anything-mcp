import { createLogger } from '../../utils/logger.js';
import { VMApiClient } from '../../clients/vmApiClient.js';
import { asChange, describePeriod } from '../../transformers/analysisData.js';
import { dosageByTime } from '../../utils/medicationHistory.js';

const logger = createLogger('GetMedicationDetailedAnalysisTool');

const NO_JOURNAL_DAYS = 'N/A: no days with journal entries on this combination';

/**
 * How often each hashtag was seen while on one combination, and how that compares. The analysis gives
 * no rate or change (null) when there is nothing to work one out from, and the answer says why.
 */
function describeHashtagTrends(trends, isFirstCombination) {
  const noPrior = isFirstCombination
    ? 'N/A: this is the first combination on record'
    : 'N/A: on the combination before, it was seen too rarely to compare or no days had journal entries';
  return Object.entries(trends || {}).map(([hashtag, data]) => {
    const hasRate = typeof data.ratePerJournalEntry === 'number';
    return {
      hashtag,
      occurrenceCount: data.occurrenceCount,
      percentOfJournalDays: hasRate ? `${Math.round(data.ratePerJournalEntry * 100)}%` : NO_JOURNAL_DAYS,
      changeFromPrior: hasRate ? asChange(data.changePercentFromPriorCocktail) ?? noPrior : NO_JOURNAL_DAYS,
      changeFromAll: hasRate ? asChange(data.changePercentFromAllCocktails) ?? 'N/A: no average across combinations to compare with' : NO_JOURNAL_DAYS
    };
  });
}

export class GetMedicationDetailedAnalysisTool {
  constructor(sessionManager, apiOptions = {}) {
    this.sessionManager = sessionManager;
    this.apiClient = new VMApiClient(apiOptions);
  }

  static get definition() {
    return {
      name: 'get_medication_detailed_analysis',
      description: `Get comprehensive, detailed analysis for a specific medication combination including full dosage breakdowns (AM/midday/PM), hashtag trends, behavior concepts, and in-depth analytics. This provides all the detailed information for one specific medication combination that you identified from the main medication analysis.
      
Best for answering:
- "Show me detailed dosage schedules and timing effects for this specific medication combination"
- "What are the specific AM/midday/PM impacts for this medication combination?"
- "Which hashtags correlate with this medication combination's effectiveness?"
- "How do behavior concepts change with this specific medication combination?"
- "What are the detailed analytics for this medication period?"
- "Show me comprehensive effectiveness metrics for this specific medication combination"

Use this tool AFTER using get_medication_analysis to drill down into a specific medication combination that looks interesting.`,
      inputSchema: {
        type: 'object',
        properties: {
          cocktailId: {
            type: 'string',
            description: 'The medication combination ID to analyze in detail (from medication analysis results)'
          },
          timeRange: {
            type: 'string',
            description: 'Analysis time period (optional, default last_365_days). The details always cover the whole time this medication combination was taken, whatever the time range.',
            enum: ['last_7_days', 'last_30_days', 'last_90_days', 'last_180_days', 'last_365_days']
          }
        },
        required: ['cocktailId']
      }
    };
  }

  async execute(args, session) {
    const { cocktailId, timeRange } = args;
    
    if (!cocktailId) {
      throw new Error('Cocktail ID is required - use get_medication_analysis first to find medication combination IDs');
    }

    // timeRange is optional for detailed analysis
    if (timeRange) {
      const validTimeRanges = ['last_7_days', 'last_30_days', 'last_90_days', 'last_180_days', 'last_365_days'];
      if (!validTimeRanges.includes(timeRange)) {
        throw new Error(`Invalid time range. Must be one of: ${validTimeRanges.join(', ')}`);
      }
    }

    // Ensure child is selected (stateful - childId comes from session)
    const { childId, childName } = this.sessionManager.getSelectedChild(session.sessionId);
    
    try {
      // Get analysis data from API - use timeRange if provided, otherwise get comprehensive data
      const analysisTimeRange = timeRange || 'last_365_days';
      const rawAnalysisData = await this.apiClient.getAnalysisData(childId, analysisTimeRange, 'medication');
      
      // Transform to detailed format for the specific cocktail ID
      const transformed = this.transformMedicationDetails(rawAnalysisData, childName, cocktailId, timeRange);
      
      logger.debug('Medication details retrieved', { 
        childId, 
        timeRange, 
        hasData: transformed.hasData,
        detailLevel: 'comprehensive'
      });
      
      return transformed;
    } catch (error) {
      if (error.response?.status === 403) {
        return {
          timeRange,
          childName,
          message: `Access denied: You don't have permission to view detailed medication analysis for ${childName}. Contact a parent or guardian to request access.`,
          hasData: false,
          permissionError: true
        };
      }
      
      if (error.response?.status === 404) {
        return {
          timeRange,
          childName,
          message: `No detailed medication data found for ${childName} in the ${timeRange} period. Analysis may not be available yet or there may be insufficient data.`,
          hasData: false
        };
      }
      
      logger.error('Failed to get medication details', { error: error.message, timeRange });
      throw new Error(`Failed to get medication details: ${error.message}`);
    }
  }

  /**
   * Transform medication analysis data for comprehensive detailed analysis of a specific cocktail
   */
  transformMedicationDetails(rawAnalysisData, childName, cocktailId, timeRange) {
    if (!rawAnalysisData) {
      return {
        cocktailId,
        childName,
        message: `No medication analysis data available for ${childName} to find cocktail ${cocktailId}.`
      };
    }

    // Find the specific medication combination by cocktailId
    let specificCombination = null;
    
    if (rawAnalysisData?.analysisData?.medicationEffectiveness) {
      const effectiveness = rawAnalysisData.analysisData.medicationEffectiveness;
      const allCombinations = [];
      
      if (effectiveness.currentCocktail) allCombinations.push(effectiveness.currentCocktail);
      if (effectiveness.previousCocktail) allCombinations.push(effectiveness.previousCocktail);
      if (Array.isArray(effectiveness.cocktails)) {
        allCombinations.push(...effectiveness.cocktails);
      }
      
      specificCombination = allCombinations.find(combo => combo.cocktailId === cocktailId);
    }
    
    if (!specificCombination) {
      return {
        cocktailId,
        childName,
        message: `Medication combination with ID ${cocktailId} not found. Use get_medication_analysis first to see available medication combinations.`
      };
    }

    const isFirstCombination = !rawAnalysisData.analysisData.medicationEffectiveness.cocktails
      ?.some(({ startDate }) => new Date(startDate) < new Date(specificCombination.startDate));

    const result = {
      cocktailId,
      childName,
      ...describePeriod(specificCombination),
      _scoreRange: "Behavior scores range from 1 (very challenging day) to 4 (excellent day). Higher scores indicate better behavior.",
      
      // FULL medication details with dosage breakdowns
      medications: specificCombination.medications?.map(med => ({
        name: med.name,
        totalDosage: med.totalDosage,
        unit: med.unit,
        medicationPhase: med.medicationPhase || 'Unknown',
        dosageChange: med.change ? `${med.change >= 0 ? '+' : ''}${med.change} ${med.unit}` : null,
        // totalDailyDosage is null when the times of day use different units, which can't be added
        dosageBreakdown: { ...dosageByTime(med.dosages), totalDailyDosage: med.totalDosage }
      })) || [],
      
      // Analytics for this combination
      daysWithObservations: specificCombination.daysWithObservations,
      dataCoveragePercentage: `${Math.round((specificCombination.dataCoveragePercentage || 0) * 100)}%`,
      totalBehaviorScores: specificCombination.totalBehaviorScoresAllCaregivers || 0,
      
      _hashtagTrendsNote: 'percentOfJournalDays is the share of days with journal entries, while on this combination, on which the hashtag was seen. changeFromPrior and changeFromAll are how much higher (+) or lower (-) that share is than on the combination before and than the average across the combinations it was seen on, as a percentage of the earlier or average share: from 10% of days to 15% is +50%.',
      behaviorConcepts: describeHashtagTrends(specificCombination.hashtagTrends?.behaviorConcepts, isFirstCombination),
      incidents: describeHashtagTrends(specificCombination.hashtagTrends?.incidents, isFirstCombination)
    };

    return result;
  }
}
