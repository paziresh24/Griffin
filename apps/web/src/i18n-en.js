// Every English string in one module, so English is one lazy chunk instead of ~96 (audit 12-17:
// i18n.js loaded each src/i18n/en/*.json as its own request before the first render). Only an
// English visitor imports this (i18n.js).
const files = import.meta.glob("./i18n/en/*.json", { import: "default", eager: true });
export default Object.assign({}, ...Object.values(files));
