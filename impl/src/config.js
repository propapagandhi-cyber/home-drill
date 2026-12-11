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
      { id: 'p2', name: '長男', grade: 3, color: 1, routineId: 'p2' },
      { id: 'p3', name: '次男', grade: 1, color: 2, routineId: 'p3' },
    ],
    subjects: [
      { id: 'kanji', name: '漢字' },
      { id: 'math', name: '算数' },
    ],
    grades: [1, 3],
    modes: [
      { id: 'test', name: 'かきとりテスト' },
      { id: 'trace', name: 'なぞり書き（お手本つき）' },
    ],
    defaultQuestionCount: 10,
    minQuestionCount: 5,
    maxQuestionCount: 20,
    // Spaced-repetition review intervals (days)
    reviewIntervals: {
      streak1: 1,
      streak2: 3,
      mastered: 14,
      wrong: 1,
    },
    masteredStreak: 3,
    // Graded photo compression settings (target ~100-150 KB JPEG)
    imageMaxLongEdge: 1280,
    imageJpegQuality: 0.72,
    // Stamp radii on 1280px reference canvas
    stampSizes: { sm: 22, md: 36, lg: 52 },
    // Short print ID (unambiguous uppercase alphanumeric)
    printCodeAlphabet: '23456789ABCDEFGHJKLMNPQRSTUVWXYZ',
    printCodeLength: 4,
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
