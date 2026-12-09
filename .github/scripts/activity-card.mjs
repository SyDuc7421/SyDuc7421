// Renders a self-hosted GitHub activity card (light + dark SVG) from the GraphQL API.
// No third-party stats service, so the card never shows up as a broken image.
//
// Usage:  GITHUB_TOKEN=... GITHUB_USER=name node activity-card.mjs [outDir]
//         MOCK=1 node activity-card.mjs [outDir]      (renders with sample data)

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const OUT_DIR = process.argv[2] ?? "dist";
const USER = process.env.GITHUB_USER;
const TOKEN = process.env.GITHUB_TOKEN;

const QUERY = `
query ($login: String!) {
  user(login: $login) {
    createdAt
    followers { totalCount }
    contributionsCollection {
      totalCommitContributions
      totalPullRequestContributions
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
    repositories(ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC, first: 100) {
      totalCount
      nodes {
        stargazerCount
        languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name } }
        }
      }
    }
  }
}`;

async function fetchData() {
  if (process.env.MOCK) return mockData();
  if (!USER || !TOKEN) throw new Error("GITHUB_USER and GITHUB_TOKEN are required");
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: QUERY, variables: { login: USER } }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(JSON.stringify(json.errors ?? json));
  return json.data.user;
}

function mockData() {
  const days = [];
  const start = new Date(Date.UTC(2025, 11, 7));
  for (let i = 0; i < 364; i++) {
    const d = new Date(start.getTime() + i * 864e5);
    const n = Math.random() < 0.55 ? 0 : Math.floor(Math.random() ** 2 * 12);
    days.push({ date: d.toISOString().slice(0, 10), contributionCount: i > 356 ? 2 : n });
  }
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) weeks.push({ contributionDays: days.slice(i, i + 7) });
  const total = days.reduce((s, d) => s + d.contributionCount, 0);
  const lang = (name, size) => ({ size, node: { name } });
  return {
    followers: { totalCount: 12 },
    contributionsCollection: {
      totalCommitContributions: Math.round(total * 0.8),
      totalPullRequestContributions: 23,
      contributionCalendar: { totalContributions: total, weeks },
    },
    repositories: {
      totalCount: 18,
      nodes: [
        { stargazerCount: 4, languages: { edges: [lang("TypeScript", 520000), lang("CSS", 40000)] } },
        { stargazerCount: 2, languages: { edges: [lang("Go", 210000), lang("Dockerfile", 2000)] } },
        { stargazerCount: 1, languages: { edges: [lang("Python", 160000), lang("Jupyter Notebook", 90000)] } },
        { stargazerCount: 0, languages: { edges: [lang("JavaScript", 70000), lang("HTML", 30000)] } },
        { stargazerCount: 0, languages: { edges: [lang("Java", 45000)] } },
      ],
    },
  };
}

// ---------- data shaping ----------

const IGNORED_LANGS = new Set(["Jupyter Notebook", "HTML", "CSS", "SCSS", "Dockerfile", "Makefile", "Shell"]);

function summarize(user) {
  const cal = user.contributionsCollection.contributionCalendar;
  const days = cal.weeks.flatMap((w) => w.contributionDays);

  // Today's count may still be 0 early in the day; don't break the streak for that.
  let current = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i].contributionCount > 0) current++;
    else if (i === days.length - 1) continue;
    else break;
  }
  let longest = 0;
  let run = 0;
  for (const d of days) {
    run = d.contributionCount > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }

  const weekly = cal.weeks.map((w) => w.contributionDays.reduce((s, d) => s + d.contributionCount, 0));

  const bytes = new Map();
  for (const repo of user.repositories.nodes) {
    for (const { size, node } of repo.languages.edges) {
      if (IGNORED_LANGS.has(node.name)) continue;
      bytes.set(node.name, (bytes.get(node.name) ?? 0) + size);
    }
  }
  const totalBytes = [...bytes.values()].reduce((a, b) => a + b, 0) || 1;
  let langs = [...bytes.entries()].sort((a, b) => b[1] - a[1]).map(([name, size]) => ({ name, pct: size / totalBytes }));
  if (langs.length > 5) {
    const rest = langs.slice(4).reduce((s, l) => s + l.pct, 0);
    langs = [...langs.slice(0, 4), { name: "Other", pct: rest }];
  }

  return {
    total: cal.totalContributions,
    commits: user.contributionsCollection.totalCommitContributions,
    prs: user.contributionsCollection.totalPullRequestContributions,
    repos: user.repositories.totalCount,
    stars: user.repositories.nodes.reduce((s, r) => s + r.stargazerCount, 0),
    current,
    longest,
    weekly,
    firstDay: days[0]?.date,
    lastDay: days.at(-1)?.date,
    langs,
  };
}

// ---------- rendering ----------

const THEMES = {
  dark: {
    label: "#6e7681",
    text: "#c9d1d9",
    muted: "#8b949e",
    rule: "#21262d",
    bar: "#30363d",
    barHot: "#8b949e",
    ramp: ["#c9d1d9", "#8b949e", "#6e7681", "#484f58", "#30363d"],
  },
  light: {
    label: "#8c959f",
    text: "#24292f",
    muted: "#57606a",
    rule: "#eaeef2",
    bar: "#d0d7de",
    barHot: "#57606a",
    ramp: ["#24292f", "#57606a", "#8c959f", "#afb8c1", "#d0d7de"],
  },
};

const W = 840;
const H = 290;
const PAD = 24;
const FONT = `ui-monospace, SFMono-Regular, 'JetBrains Mono', Menlo, Consolas, monospace`;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const fmt = (n) => n.toLocaleString("en-US");
const month = (iso) => new Date(iso + "T00:00:00Z").toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

function render(s, t) {
  const parts = [];

  // --- headline numbers ---
  const stats = [
    [fmt(s.total), "contributions / yr"],
    [`${s.current}d`, "current streak"],
    [`${s.longest}d`, "longest streak"],
    [fmt(s.commits), "commits"],
    [fmt(s.prs), "pull requests"],
    [`${s.repos}`, `repos · ${s.stars}★`],
  ];
  const colW = (W - PAD * 2) / stats.length;
  stats.forEach(([value, label], i) => {
    const x = PAD + i * colW;
    parts.push(
      `<g class="fade" style="animation-delay:${i * 60}ms">` +
        `<text x="${x}" y="${PAD + 22}" class="num" fill="${t.text}">${esc(value)}</text>` +
        `<text x="${x}" y="${PAD + 40}" class="lbl" fill="${t.label}">${esc(label)}</text>` +
        `</g>`,
    );
  });

  parts.push(`<line x1="${PAD}" x2="${W - PAD}" y1="${PAD + 60}" y2="${PAD + 60}" stroke="${t.rule}" />`);

  // --- weekly contributions ---
  const chartTop = PAD + 82;
  const chartH = 64;
  const max = Math.max(1, ...s.weekly);
  const n = s.weekly.length;
  const gap = 3;
  const bw = (W - PAD * 2 - gap * (n - 1)) / n;
  parts.push(`<text x="${PAD}" y="${chartTop - 6}" class="lbl" fill="${t.label}">weekly activity</text>`);
  parts.push(
    `<text x="${W - PAD}" y="${chartTop - 6}" class="lbl" fill="${t.label}" text-anchor="end">peak ${max}/wk</text>`,
  );
  s.weekly.forEach((v, i) => {
    const h = v === 0 ? 2 : Math.max(3, (v / max) * chartH);
    const x = PAD + i * (bw + gap);
    const y = chartTop + 8 + chartH - h;
    const fill = v / max >= 0.5 ? t.barHot : t.bar;
    parts.push(
      `<rect class="bar" style="animation-delay:${200 + i * 12}ms" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${bw.toFixed(2)}" height="${h.toFixed(2)}" rx="1.5" fill="${fill}"><title>${v} contributions</title></rect>`,
    );
  });
  const axisY = chartTop + 8 + chartH + 16;
  if (s.firstDay) parts.push(`<text x="${PAD}" y="${axisY}" class="lbl" fill="${t.label}">${month(s.firstDay)}</text>`);
  if (s.lastDay)
    parts.push(`<text x="${W - PAD}" y="${axisY}" class="lbl" fill="${t.label}" text-anchor="end">${month(s.lastDay)}</text>`);

  // --- languages ---
  const langY = H - PAD;
  const barY = langY - 22;
  parts.push(`<text x="${PAD}" y="${barY - 10}" class="lbl" fill="${t.label}">languages</text>`);
  const barW = W - PAD * 2;
  let x = PAD;
  parts.push(`<clipPath id="lc"><rect x="${PAD}" y="${barY}" width="${barW}" height="6" rx="3" /></clipPath><g clip-path="url(#lc)">`);
  s.langs.forEach((l, i) => {
    const w = l.pct * barW;
    parts.push(`<rect x="${x.toFixed(2)}" y="${barY}" width="${Math.max(0, i === s.langs.length - 1 ? w : w - 2).toFixed(2)}" height="6" fill="${t.ramp[i]}" />`);
    x += w;
  });
  parts.push(`</g>`);
  let lx = PAD;
  s.langs.forEach((l, i) => {
    const label = `${l.name} ${(l.pct * 100).toFixed(1)}%`;
    parts.push(
      `<rect x="${lx}" y="${langY - 8}" width="8" height="8" rx="2" fill="${t.ramp[i]}" />` +
        `<text x="${lx + 14}" y="${langY}" class="lbl" fill="${t.muted}">${esc(label)}</text>`,
    );
    lx += 14 + label.length * 6.6 + 22;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="GitHub activity: ${fmt(s.total)} contributions in the last 12 months">
<style>
  text { font-family: ${FONT}; }
  .num { font-size: 20px; font-weight: 600; letter-spacing: -0.02em; }
  .lbl { font-size: 11px; }
  .bar { transform-box: fill-box; transform-origin: bottom; animation: grow 600ms cubic-bezier(.2,.7,.2,1) both; }
  .fade { animation: fade 500ms ease-out both; }
  @keyframes grow { from { transform: scaleY(0); } to { transform: scaleY(1); } }
  @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { .bar, .fade { animation: none; } }
</style>
${parts.join("\n")}
</svg>
`;
}

const summary = summarize(await fetchData());
await mkdir(OUT_DIR, { recursive: true });
for (const [name, theme] of Object.entries(THEMES)) {
  const file = join(OUT_DIR, name === "dark" ? "activity-dark.svg" : "activity.svg");
  await writeFile(file, render(summary, theme));
  console.log(`wrote ${file}`);
}
