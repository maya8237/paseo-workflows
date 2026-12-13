import { fetchedReference, type FetchedReference } from "../shared/workflow";

const errorMessage = "The fetcher must return JSON with source, id, and description. No matching item stops the workflow.";

function objectEnd(text: string, start: number): number | undefined {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return index + 1;
  }
}

/** Extract one unambiguous fetched reference from an agent reply with prose or tool noise around it. */
export function parseFetchedReference(text: string): FetchedReference {
  const references = new Map<string, FetchedReference>();
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== "{") continue;
    const end = objectEnd(text, start);
    if (end === undefined) continue;
    try {
      const parsed = fetchedReference.safeParse(JSON.parse(text.slice(start, end)));
      if (parsed.success) references.set(JSON.stringify(parsed.data), parsed.data);
    } catch { /* This opening brace may be prose or part of an incomplete wrapper. */ }
  }
  if (references.size !== 1) throw new Error(errorMessage);
  return references.values().next().value!;
}
