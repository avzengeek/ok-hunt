// The database stores weather in metric (what weather services send, and
// what the predictor will do math in). The screen shows US units. These are
// the only places conversions happen.
export const cToF = (c: number) => (c * 9) / 5 + 32;
export const fToC = (f: number) => ((f - 32) * 5) / 9;
export const msToMph = (ms: number) => ms * 2.236936;
export const mphToMs = (mph: number) => mph / 2.236936;
export const hpaToInHg = (hpa: number) => hpa * 0.02953;
export const inHgToHpa = (inHg: number) => inHg / 0.02953;
export const mmToIn = (mm: number) => mm / 25.4;
export const inToMm = (inches: number) => inches * 25.4;

/** Round to a number of decimals, for display and form fields. */
export const round = (n: number, decimals = 0) => {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
};
