// Model list for the pickers: shows the last known list at once, then refreshes it.
// load(onList) calls onList(models, state) with state 'cached' or 'fresh'; rejects only if there is nothing to show.
(() => {
'use strict';
const KEY = 'velour.models.v5';
const get = async () => {
  const r = await fetch('/api/models?lite=1');
  if (!r.ok) throw new Error('models ' + r.status);
  const d = await r.json();
  if (!d || !Array.isArray(d.models) || !d.models.length) throw new Error('empty');
  return d.models;
};
window.VelourModels = {
  async load(onList) {
    let had = false;
    try {
      const saved = JSON.parse(localStorage.getItem(KEY));
      if (saved && Array.isArray(saved.models) && saved.models.length) { had = true; onList(saved.models, 'cached'); }
    } catch {}
    let models;
    for (let attempt = 0; attempt < 3 && !models; attempt++) {
      if (attempt) await new Promise(r => setTimeout(r, 1200 * attempt));
      try { models = await get(); } catch {}
    }
    if (models) {
      try { localStorage.setItem(KEY, JSON.stringify({ models, at: Date.now() })); } catch {}
      onList(models, 'fresh');
    } else if (!had) {
      throw new Error('The model list would not load.');
    }
  },
};
})();
