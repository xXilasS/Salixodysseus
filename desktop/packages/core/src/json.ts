const FENCE_PATTERN = new RegExp("\\x60\\x60\\x60(?:json)?", "gi");

export function extractJson(text: string): unknown {
  const cleaned = text.replace(FENCE_PATTERN, "").trim();
  const start = cleaned.indexOf("{");

  if (start === -1) {
    throw new Error("No JSON object found in provider output.");
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < cleaned.length; index += 1) {
    const character = cleaned[index];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === "\"") {
        inString = false;
      }
      continue;
    }

    if (character === "\"") {
      inString = true;
      continue;
    }

    if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        return JSON.parse(cleaned.slice(start, index + 1));
      }
    }
  }

  throw new Error("Unbalanced JSON object in provider output.");
}
