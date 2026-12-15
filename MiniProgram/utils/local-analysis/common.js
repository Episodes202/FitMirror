'use strict';
// Dependency-free numeric helpers shared by the on-device analysis modules.
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const round = (value, digits) => Number(Number(value).toFixed(digits == null ? 6 : digits));
const mean = (values) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const median = (values) => {
  if (!values.length) return null;
  const ordered = values.slice().sort((a, b) => a - b),
    middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
};
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const sortedUnique = (values) => Array.from(new Set(values)).sort();
const stableStringify = (value) => {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + stableStringify(value[key]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
};
// This is a reproducibility identifier, never a security/identity primitive.
const fingerprint = (value) => {
  const source = stableStringify(value);
  let first = 0x811c9dc5,
    second = 0x9e3779b9;
  for (let i = 0; i < source.length; i++) {
    first = Math.imul(first ^ source.charCodeAt(i), 0x01000193) >>> 0;
    second = Math.imul(second ^ source.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  return ('00000000' + first.toString(16)).slice(-8) + ('00000000' + second.toString(16)).slice(-8);
};
module.exports = { clamp, round, mean, median, distance, sortedUnique, fingerprint };
