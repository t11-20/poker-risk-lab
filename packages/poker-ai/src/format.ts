/** Groups thousands as the Coach and the table do, so one amount reads the same on every screen. */
export function grouped(text: string): string {
  return text.replace(/^(-?)(\d+)/u, (_, sign: string, whole: string) => {
    return `${sign}${whole.replace(/\B(?=(\d{3})+$)/gu, ',')}`;
  });
}
