// An in-memory stand-in for the stored rows the import tools keep a request in
// (hosted/src/importRows.js keeps them in assistant_tool_state). It applies a write only when
// the selection and every row's own condition hold, all or nothing, as the real transaction
// does. It proves how the tools use their storage boundary, not that DynamoDB behaves this way:
// hosted/test/live/hostedEmailImportLiveApi.js proves that against the real table.
//
//   const rows = new MemoryImportRows();
//   rows.select('connection-1', childId);      // what the API's selection PUT does
//   rows.stored('connection-1', childId);      // every row kept for that child, by item suffix
export class MemoryImportRows {
  constructor() {
    this.selections = new Map();
    this.rows = new Map();
    this.revisions = 0;
    // Set to make the next writes fail as an outage would.
    this.failWrites = 0;
  }

  key(connectionId, childId, suffix) {
    return `${connectionId}|${childId}|${suffix}`;
  }

  /** The live selection of this child stays; another child, or none yet, starts a fresh one with no import. */
  select(connectionId, childId) {
    if (this.selections.get(connectionId)?.childId === childId) return;
    this.selections.set(connectionId, { childId, selectionRevision: `revision-${++this.revisions}`, activeRequestId: null });
  }

  stored(connectionId, childId) {
    const lead = this.key(connectionId, childId, '');
    return new Map([...this.rows].filter(([key]) => key.startsWith(lead)).map(([key, row]) => [key.slice(lead.length), row]));
  }

  async readSelection(connectionId, childId) {
    const selection = this.selections.get(connectionId);
    if (!selection || selection.childId !== childId) return null;
    return { selectionRevision: selection.selectionRevision, activeRequestId: selection.activeRequestId, isTestData: false };
  }

  async readRequest(connectionId, childId, prefix) {
    return new Map([...this.stored(connectionId, childId)].filter(([suffix]) => suffix.startsWith(prefix))
      .map(([suffix, row]) => [suffix, structuredClone(row)]));
  }

  async write(connectionId, childId, { selectionRevision, activeRequestId, setActiveRequestId }, ops) {
    if (this.failWrites > 0) {
      this.failWrites -= 1;
      throw new Error('The table did not answer');
    }
    // DynamoDB refuses a transaction that names one item twice, whatever its conditions.
    if (new Set(ops.map(op => op.suffix)).size !== ops.length) {
      throw Object.assign(new Error('Transaction request cannot include multiple operations on one item'), { name: 'ValidationException' });
    }
    const selection = this.selections.get(connectionId);
    if (!selection || selection.childId !== childId || selection.selectionRevision !== selectionRevision ||
      (activeRequestId !== undefined && selection.activeRequestId !== activeRequestId)) return { failed: 'selection' };
    for (const [index, op] of ops.entries()) {
      const row = this.rows.get(this.key(connectionId, childId, op.suffix));
      if (op.put) {
        if (op.ifAbsent && row) return { failed: index };
      } else if (!row || Object.entries(op.where).some(([field, value]) => (value === null ? row[field] !== undefined : row[field] !== value))) {
        return { failed: index };
      }
    }
    for (const op of ops) {
      const key = this.key(connectionId, childId, op.suffix);
      this.rows.set(key, op.put ? structuredClone(op.put) : { ...this.rows.get(key), ...structuredClone(op.set) });
    }
    if (setActiveRequestId !== undefined) selection.activeRequestId = setActiveRequestId;
    return { ok: true };
  }
}
