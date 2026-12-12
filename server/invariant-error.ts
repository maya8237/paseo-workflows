// Safety failures invalidate the checkout or delivery baseline. A graph recovery
// edge must never turn them into a new trusted baseline for later edits/pushes.
export class WorkflowInvariantError extends Error {
  constructor(message: string) { super(message); this.name = "WorkflowInvariantError"; }
}
