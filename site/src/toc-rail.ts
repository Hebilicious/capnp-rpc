export function measureRail(list: HTMLElement) {
  const commands: string[] = [];
  const spans = new Map<string, { top: number; bottom: number }>();
  for (const link of list.querySelectorAll("a")) {
    const x = link.dataset.level === "3" ? 14 : 2;
    const top = link.offsetTop + 6;
    const bottom = link.offsetTop + link.offsetHeight - 6;
    commands.push(`${commands.length === 0 ? "M" : "L"}${x} ${top}V${bottom}`);
    spans.set(link.hash.slice(1), { top, bottom });
  }
  return { path: commands.join(" "), spans, height: list.offsetHeight };
}
