export interface NameWord {
  readonly text: string;
  /** Holds a hyphen, so the line may break only around it, never at the hyphen ("Read- / Based"). */
  readonly compound: boolean;
}

export function nameWords(name: string): readonly NameWord[] {
  return name.split(' ').map((text) => ({ text, compound: text.includes('-') }));
}
