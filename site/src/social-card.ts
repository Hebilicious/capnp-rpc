import { readFileSync } from "node:fs";
import type { CardInput } from "vaporpress/vite";

const stack = readFileSync(new URL("../public/stack.svg", import.meta.url), "utf8");
const icon = readFileSync(new URL("../public/favicon.svg", import.meta.url), "utf8");

function wrapLines(text: string, width: number): string[] {
  const rows: string[] = [];
  for (const word of text.split(/\s+/u)) {
    const last = rows.at(-1);
    if (last !== undefined && last.length + word.length < width) rows[rows.length - 1] = last + " " + word;
    else rows.push(word);
  }
  return rows;
}

function renderLines(rows: readonly string[], y: number, step: number): string {
  return rows.map((line, i) => {
    const escaped = line.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    return `<text x="66" y="${y + i * step}">${escaped}</text>`;
  }).join("");
}

export function socialCard({ page }: CardInput): string {
  const home = page.path === "/";
  const titleRows = home ? [] : wrapLines(page.title, 17);
  const descRows = home
    ? wrapLines("Zero-dependency serialization, schema compiler and Level 1–4 RPC.", 34)
    : wrapLines(page.description ?? "", 34);
  const descY = home ? 441 : 218 + Math.max(1, titleRows.length) * 70 + 36;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
    <defs><pattern id="dots" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="#cadbf5"/></pattern></defs>
    <rect width="1200" height="630" fill="#f8fbff"/>
    <rect x="610" width="590" height="630" fill="url(#dots)"/>
    <path fill="#1554ef" d="M0 0h1200v10H0z"/>
    <g transform="translate(66 67)">${icon.replace("<svg ", '<svg width="40" height="40" ')}</g>
    <text x="122" y="97" font-family="JetBrains Mono" font-weight="600" font-size="25" fill="#1246ce">capnp-typescript${home ? "" : " · DOCS"}</text>
    <g transform="translate(614 104) scale(.98)">${stack}</g>
    <g font-family="Space Grotesk" font-weight="700" fill="#0b1c3b" letter-spacing="-3">
      ${home ? `<text x="64" y="259" font-size="90">Cap'n Proto</text><text x="64" y="350" font-size="83">for <tspan fill="#1554ef">TypeScript</tspan></text>`
      : `<g font-size="65">${renderLines(titleRows, 218, 70)}</g>`}
    </g>
    <g font-family="Space Grotesk" font-size="${home ? 32 : 25}" fill="#293e5e">
      ${renderLines(descRows, descY, home ? 43 : 34)}
    </g>
    <path stroke="#cbd8ed" d="M66 562h1068"/><path stroke="#ff702f" stroke-width="7" d="M66 562h64"/>
  </svg>`;
}
