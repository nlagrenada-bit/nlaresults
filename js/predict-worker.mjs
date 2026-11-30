// Runs the prediction engine off the main thread so the page stays smooth.
import { predictWeek, backtest, GAME_ORDER } from './engine.mjs';

self.onmessage = (e) => {
  const { type = 'week', rows, from, days, n, fixed } = e.data;
  try {
    if (type === 'backtest') {
      self.postMessage({ type, report: GAME_ORDER.map(g => backtest(rows, g, n || 120)) });
    } else {
      self.postMessage({ type, week: predictWeek(rows, from, days, fixed || {}) });
    }
  } catch (err) { self.postMessage({ type, error: String(err) }); }
};
