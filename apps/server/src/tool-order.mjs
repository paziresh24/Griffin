// Tool prefix stability (2026-12-06, phase 2 of the token-efficiency upgrade). Both Claude and the
// OpenAI-compatible engines cache the request prefix, and the tool definitions sit in it: the same
// tools in another order are a different prefix and the whole cache is paid again. The tool object
// is built by a pipeline of guards and late-connecting MCP servers, so its insertion order moves
// between turns; the order the model is shown must not. Plain code-point order (never locale
// order: that changes with the host's locale).

export const byToolName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The names of a tool object, in the one order every provider presents them. */
export const sortedToolNames = (tools) => Object.keys(tools || {}).sort(byToolName);

/** [name, definition] pairs in that same order. */
export const sortedToolEntries = (tools) => sortedToolNames(tools).map((name) => [name, tools[name]]);
