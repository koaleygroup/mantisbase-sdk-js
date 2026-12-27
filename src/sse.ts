export interface SseFrame {
  event: string;
  data: unknown;
}

export function parseSseChunk(chunk: string): SseFrame | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const line of chunk.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (!dataLines.length && event === "message") return null;
  const raw = dataLines.join("\n");
  let data: unknown = raw;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    /* keep string */
  }
  return { event, data };
}

export function takeSseFrames(buffer: string): { frames: SseFrame[]; rest: string } {
  const frames: SseFrame[] = [];
  let rest = buffer;
  let idx;
  while ((idx = rest.indexOf("\n\n")) >= 0) {
    const chunk = rest.slice(0, idx);
    rest = rest.slice(idx + 2);
    const frame = parseSseChunk(chunk);
    if (frame) frames.push(frame);
  }
  return { frames, rest };
}
