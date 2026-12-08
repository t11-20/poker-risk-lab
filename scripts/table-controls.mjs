export const DEAL_CONTROL = /^Deal (?:a|the next) hand$/u;
export const MANUAL_CONTROLS = [/^(?:Take seat \d+|Stand up)$/u, DEAL_CONTROL];

export function tableControlExpression(patterns, { enabled = false } = {}) {
  const wanted = patterns.join(', ');
  return `(() => {
    const wanted = [${wanted}];
    return [...document.querySelectorAll('button')].some((button) => {
      const raw = button.getAttribute('aria-label') ?? button.textContent ?? '';
      const name = raw.replace(/\\s+/gu, ' ').trim();
      return ${enabled ? '!button.disabled && ' : ''}wanted.some((pattern) => pattern.test(name));
    });
  })()`;
}
