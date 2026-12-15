/* DrillSync — what HomeDrill reads from and writes to the shared Routine-data repository (see ghstore.js).
 * No DOM, no localStorage: the app passes in the store and the file shas it remembers.
 * Images (drill/images/...) are NOT downloaded during pull(); they are loaded on demand via loadImage().
 *
 * Works in the browser (global DrillSync, needs GHStore & DrillCore) and in Node (module.exports).
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory(require('./ghstore.js'), require('./core.js'));
  } else {
    root.DrillSync = factory(root.GHStore, root.DrillCore);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (GHStore, Core) {
  'use strict';
  const L = GHStore.Layout;

  function parseFile(kind, text) {
    if (kind.kind === 'drillSettings') return { settings: L.json(text) };
    if (kind.kind === 'drillAllowance') return { allowance: L.parseAllowance(text) };
    if (kind.kind === 'drillYear') return { records: L.parseDrillYear(text) };
    if (kind.kind === 'drillPrintsYear') return { prints: L.parseDrillPrintsYear(text) };
    if (kind.kind === 'drillProgress') return { progress: L.json(text) };
    if (kind.kind === 'drillCustomProblems') return { custom: L.json(text) };
    if (kind.kind === 'routineConfig') return { routineConfig: L.json(text) };
    if (kind.kind === 'pianoSettings') return { pianoSettings: L.json(text) };
    return {};
  }

  function create(store, shas) {
    const known = shas || {};
    const imageShas = {}; // path → sha (discovered via tree(), fetched on demand)

    return {
      shas: known,
      imageShas,

      /** Reads only changed JSON files under drill/ (plus routine/piano people metadata).
       *  Records paths & shas of drill/images/ without downloading image bytes. */
      async pull() {
        const tree = await store.tree();
        const next = {}, files = [];
        for (const k of Object.keys(imageShas)) delete imageShas[k];

        for (const f of tree) {
          const kind = L.drillKindOf(f.path);
          if (!kind) continue;
          if (kind.kind === 'drillImage') {
            imageShas[f.path] = f.sha;
            continue;
          }
          next[f.path] = f.sha;
          if (known[f.path] === f.sha) continue;
          files.push(Object.assign({ path: f.path }, kind, parseFile(kind, await store.blob(f.sha))));
        }

        const removed = Object.keys(known).filter((p) => !(p in next));
        for (const p of removed) delete known[p];
        Object.assign(known, next);
        return { files, removed, imagePaths: Object.keys(imageShas) };
      },

      async pushSettings(settings) {
        const r = await store.update(L.drillSettings, (text) => {
          const remote = text ? L.json(text) : null;
          if (remote && (remote.updatedAt || 0) > (settings.updatedAt || 0)) return { text, value: remote };
          const mine = {
            schema: L.SCHEMA,
            updatedAt: settings.updatedAt || Date.now(),
            since: settings.since || '',
            sick: settings.sick || {},
            children: settings.children || [],
          };
          return { text: L.formatJson(mine), value: mine };
        }, 'drill: settings');
        known[L.drillSettings] = r.sha;
        return r.value;
      },

      async pushRecords(year, incomingRecords) {
        const path = L.drillYear(year);
        const r = await store.update(path, (text) => {
          const merged = Core.mergeById(text ? L.parseDrillYear(text) : [], incomingRecords, 'savedAt');
          return { text: L.formatDrillYear(year, merged), value: merged };
        }, `drill: records ${year}`);
        known[path] = r.sha;
        return r.value;
      },

      async pushPrints(year, incomingPrints) {
        const path = L.drillPrintsYear(year);
        const r = await store.update(path, (text) => {
          const merged = Core.mergeById(text ? L.parseDrillPrintsYear(text) : [], incomingPrints, 'updatedAt');
          return { text: L.formatDrillPrintsYear(year, merged), value: merged };
        }, `drill: prints ${year}`);
        known[path] = r.sha;
        return r.value;
      },

      async pushProgress(childId, incomingItems, updatedAt) {
        const path = L.drillProgress(childId);
        const r = await store.update(path, (text) => {
          const remote = text ? L.json(text) : null;
          const mergedItems = Core.mergeProgressItems(remote && remote.items, incomingItems);
          const next = {
            schema: L.SCHEMA,
            childId,
            updatedAt: Math.max(Number(remote && remote.updatedAt) || 0, Number(updatedAt) || Date.now()),
            items: mergedItems,
          };
          return { text: L.formatJson(next), value: next };
        }, `drill: progress ${childId}`);
        known[path] = r.sha;
        return r.value;
      },

      async pushCustomProblems(problems, updatedAt) {
        const path = L.drillCustomProblems;
        const r = await store.update(path, (text) => {
          const remote = text ? L.json(text) : null;
          const merged = Core.mergeById(remote && remote.problems, problems, 'updatedAt');
          const next = {
            schema: L.SCHEMA,
            updatedAt: Math.max(Number(remote && remote.updatedAt) || 0, Number(updatedAt) || Date.now()),
            problems: merged,
          };
          return { text: L.formatJson(next), value: next };
        }, 'drill: custom problems');
        known[path] = r.sha;
        return r.value;
      },

      async pushAllowOps(ops) {
        const path = L.drillAllowance;
        const r = await store.update(path, (text) => {
          const next = Core.applyAllowOps(text ? L.parseAllowance(text) : {}, ops || []);
          return { text: L.formatAllowance(next), value: next };
        }, 'drill: allowance');
        known[path] = r.sha;
        return r.value;
      },

      /** Uploads a compressed JPEG (base64, without data: prefix) to drill/images/<year>/<recordId>.jpg */
      async uploadImage(year, recordId, base64Jpeg) {
        const path = L.drillImage(year, recordId);
        let curSha = imageShas[path] || null;
        if (!curSha) {
          const existing = await store.readBase64(path);
          if (existing) curSha = existing.sha;
        }
        const sha = await store.writeBase64(path, base64Jpeg, curSha, `drill: image ${recordId}`);
        imageShas[path] = sha;
        return { path, sha };
      },

      /** Loads a saved JPEG on demand as raw base64 (or null if missing). */
      async loadImage(path) {
        if (!path) return null;
        if (imageShas[path]) return store.blobBase64(imageShas[path]);
        const r = await store.readBase64(path);
        if (!r) return null;
        imageShas[path] = r.sha;
        return r.base64;
      },
    };
  }

  return { create };
});
