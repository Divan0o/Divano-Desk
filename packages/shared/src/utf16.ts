export function endsWithHighSurrogate(text: string, end: number): boolean {
  if (!(end >= 1)) return false;
  const code = text.charCodeAt(end - 1);
  return code >= 0xd800 && code <= 0xdbff;
}

export function splitsSurrogatePair(text: string, offset: number): boolean {
  if (!endsWithHighSurrogate(text, offset)) return false;
  const after = text.charCodeAt(offset);
  return after >= 0xdc00 && after <= 0xdfff;
}
