// A stand-in for browser.storage.local.
export function fakeStorage(initial = {}) {
  const data = structuredClone(initial);
  const writes = [];
  return {
    data,
    writes,
    async get(key) { return key in data ? { [key]: structuredClone(data[key]) } : {}; },
    async set(values) { writes.push(structuredClone(values)); Object.assign(data, structuredClone(values)); },
  };
}
