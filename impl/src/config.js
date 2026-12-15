/* Defaults for HomeDrill (おうちドリル).
 * All tuneable parameters live here or in drill/settings.json — never hardcoded in core.js / app.js.
 * Works in the browser (global DrillConfig) and in Node (module.exports).
 */
(function (root) {
  'use strict';
  const DrillConfig = {
    appName: 'おうちドリル',
    routineAppUrl: 'https://propapagandhi-cyber.github.io/routine-log/',
    dataRepoName: 'Routine-data',
    // Default children used before connecting to Routine-data (no real family names in public repo)
    defaultChildren: [
      { id: 'p2', name: '長男', grade: 3, color: 1, routineId: 'p2', goalW: 1, goalH: 1 },
      { id: 'p3', name: '次男', grade: 1, color: 2, routineId: 'p3', goalW: 1, goalH: 1 },
    ],
    defaultChildGoals: { w: 1, h: 1 },
    subjects: [
      { id: 'kanji', name: '漢字', short: '漢' },
      { id: 'math', name: '算数', short: '算' },
      { id: 'japanese', name: '国語', short: '国' },
      { id: 'science', name: '理科', short: '理' },
      { id: 'social', name: '社会', short: '社' },
      { id: 'english', name: '英語', short: '英' },
    ],
    allowance: {
      defaultYen: [100, 200, 300, 400, 500],
      maxSteps: 12,
      parentPass: '123',
      usePianoSick: true,
    },
    grades: [1, 3],
    modes: [
      { id: 'test', name: 'かきとりテスト' },
      { id: 'trace', name: 'なぞり書き（お手本つき）' },
    ],
    defaultQuestionCount: 10,
    minQuestionCount: 5,
    maxQuestionCount: 20,
    // Adaptive spaced-repetition schedule (assumes wrong words are practiced 5x on the same sheet)
    reviewSchedule: {
      masteredDays: 30,
      maxReviewRatio: 0.6, // Up to 60% of a sheet (6/10) reserved for review while unseen items remain
      tiers: {
        0: { wrongDays: 3, correctSteps: [7], masteredStreak: 2 },          // Never missed: 7d -> mastered
        1: { wrongDays: 3, correctSteps: [7, 14], masteredStreak: 3 },      // 1 miss: 3d -> 7d -> 14d -> mastered
        2: { wrongDays: 2, correctSteps: [4, 10], masteredStreak: 3 },      // 2 misses: 2d -> 4d -> 10d -> mastered
        3: { wrongDays: 1, correctSteps: [2, 5, 14], masteredStreak: 4 },   // 3+ misses (weak): 1d -> 2d -> 5d -> 14d -> mastered
      },
    },
    // Bottom free-form 5x practice grid on test sheets (12 cols x 5 rows = 60 cells)
    practiceGridCols: 12,
    practiceGridRows: 5,
    // Graded photo compression settings (target ~100-150 KB JPEG)
    imageMaxLongEdge: 1280,
    imageJpegQuality: 0.72,
    // Print child name on A4 sheet by default to prevent mix-ups between siblings
    defaultShowNameOnPrint: true,
    // Lookback window (days) for ungraded prints whose problems are automatically avoided on next sheet
    pendingPrintDays: 7,
    // Short print ID (unambiguous uppercase alphanumeric)
    printCodeAlphabet: '23456789ABCDEFGHJKLMNPQRSTUVWXYZ',
    printCodeLength: 4,
    // Sequential print number prefix per (child, subject)
    printNumberPrefix: 'No.',
    // UI colors (--p0 ... --p4)
    colors: 5,
    maxChildren: 8,
    refreshMs: 20000,
    recentPrintsLimit: 20,
    chartPointsLimit: 20,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = DrillConfig;
  else root.DrillConfig = DrillConfig;
})(typeof globalThis !== 'undefined' ? globalThis : this);
