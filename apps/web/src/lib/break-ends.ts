/** Ends of the pieces a token may wrap into: after a mark between two letters or digits, so `--` and `//` stay whole. */
export function breakEnds(text: string): number[] {
  return Array.from(
    text.matchAll(/(?<=[\p{L}\p{N}])[/._:?&=@-](?=[\p{L}\p{N}])/gu),
    (mark) => mark.index + 1,
  );
}
