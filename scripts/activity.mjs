#!/usr/bin/env node
// Collects your contribution activity from GitHub and any number of GitLab
// instances, merges it into one count per day and writes src/data/activity.json.
//
// Only dates and counts are written. Repository names, project names, hosts and
// commit messages never leave your machine, so private customer instances are
// safe to include.
//
// Usage:  pnpm activity            (reads scripts/activity.config.json)
//         pnpm activity --dry-run  (prints totals, writes nothing)
//
// Needs Node 18+ (built-in fetch). No dependencies.

import { execSync, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const configPath = process.env.ACTIVITY_CONFIG ?? join(here, 'activity.config.json');
const outPath = join(here, '..', 'src', 'data', 'activity.json');
const dryRun = process.argv.includes('--dry-run');

if (!existsSync(configPath)) {
	console.error(`No config at ${configPath}. Copy scripts/activity.config.example.json to scripts/activity.config.json and fill it in.`);
	process.exit(1);
}

const config = JSON.parse(readFileSync(configPath, 'utf8'));
const timeZone = config.timeZone ?? 'Europe/Zurich';
const days = config.days ?? 365;

const to = new Date();
const from = new Date(to.getTime() - days * 86400000);

// "YYYY-MM-DD" of an instant in the configured time zone
const dayOf = (instant) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instant));
const isoDay = (d) => d.toISOString().slice(0, 10);

function resolveToken(source) {
	if (source.tokenEnv) {
		const t = process.env[source.tokenEnv];
		if (!t) throw new Error(`environment variable ${source.tokenEnv} is not set`);
		return t.trim();
	}
	if (source.tokenCommand) {
		return execSync(source.tokenCommand, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
	}
	throw new Error('set tokenEnv or tokenCommand');
}

// Node's fetch can't use SOCKS proxies, so these requests go through curl
function getJsonViaSocks(url, headers, proxy) {
	const headerLines = Object.entries({ Accept: 'application/json', ...headers }).map(([k, v]) => `${k}: ${v}`).join('\n');
	const out = execFileSync('/usr/bin/curl', ['-sS', '--fail', '-D', '-', '--proxy', `socks5h://${proxy}`, '-H', '@-', url], {
		input: headerLines,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
		env: { ...process.env, CURL_SSL_BACKEND: 'secure-transport' },
	});
	const split = out.indexOf('\r\n\r\n');
	const responseHeaders = new Headers();
	for (const line of out.slice(0, split).split('\r\n').slice(1)) {
		const i = line.indexOf(':');
		if (i > 0) responseHeaders.append(line.slice(0, i).trim(), line.slice(i + 1).trim());
	}
	return { body: JSON.parse(out.slice(split + 4)), headers: responseHeaders };
}

async function getJson(url, headers, init = {}) {
	const res = await fetch(url, { ...init, headers: { Accept: 'application/json', ...headers, ...(init.headers ?? {}) } });
	if (!res.ok) throw new Error(`${res.status} ${res.statusText} from ${new URL(url).host}`);
	return { body: await res.json(), headers: res.headers };
}

// GitHub: the contribution calendar, same numbers as your profile graph.
// Includes private contributions when the token can see them.
async function collectGitHub(source, token) {
	const api = (source.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
	const query = `query($from: DateTime!, $to: DateTime!) {
		viewer { contributionsCollection(from: $from, to: $to) {
			contributionCalendar { weeks { contributionDays { date contributionCount } } }
		} }
	}`;
	const counts = new Map();
	// The API allows at most one year per request
	for (let start = new Date(from); start < to; ) {
		const end = new Date(Math.min(to.getTime(), start.getTime() + 365 * 86400000));
		const { body } = await getJson(`${api}/graphql`, { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, {
			method: 'POST',
			body: JSON.stringify({ query, variables: { from: start.toISOString(), to: end.toISOString() } }),
		});
		if (body.errors) throw new Error(body.errors.map((e) => e.message).join('; '));
		for (const week of body.data.viewer.contributionsCollection.contributionCalendar.weeks) {
			for (const d of week.contributionDays) {
				if (d.contributionCount > 0) counts.set(d.date, (counts.get(d.date) ?? 0) + d.contributionCount);
			}
		}
		start = end;
	}
	return counts;
}

// GitLab (gitlab.com or self-hosted): your own events. A push counts its commits,
// every other event (merge request, issue, comment, ...) counts as one.
async function collectGitLab(source, token) {
	const base = source.url.replace(/\/$/, '');
	const counts = new Map();
	const after = isoDay(new Date(from.getTime() - 86400000)); // after/before are exclusive
	const before = isoDay(new Date(to.getTime() + 86400000));
	let page = '1';
	while (page) {
		const url = `${base}/api/v4/events?after=${after}&before=${before}&per_page=100&page=${page}`;
		const { body, headers } = source.socksProxy
			? getJsonViaSocks(url, { Authorization: `Bearer ${token}` }, source.socksProxy)
			: await getJson(url, { Authorization: `Bearer ${token}` });
		for (const e of body) {
			const day = dayOf(e.created_at);
			const n = e.action_name?.startsWith('pushed') ? Math.max(1, e.push_data?.commit_count ?? 1) : 1;
			counts.set(day, (counts.get(day) ?? 0) + n);
		}
		page = headers.get('x-next-page') || '';
	}
	return counts;
}

const collectors = { github: collectGitHub, gitlab: collectGitLab };
const merged = new Map();
let failures = 0;

for (const [i, source] of config.sources.entries()) {
	const label = source.label ?? `${source.type} #${i + 1}`;
	try {
		const collect = collectors[source.type];
		if (!collect) throw new Error(`unknown type "${source.type}" (use github or gitlab)`);
		const counts = await collect(source, resolveToken(source));
		let total = 0;
		for (const [day, n] of counts) {
			merged.set(day, (merged.get(day) ?? 0) + n);
			total += n;
		}
		console.log(`✓ ${label}: ${total} contributions on ${counts.size} days`);
	} catch (err) {
		failures++;
		console.error(`✗ ${label}: ${err.message}`);
	}
}

if (failures === config.sources.length) {
	console.error('Every source failed, nothing written.');
	process.exit(1);
}

const fromDay = dayOf(from);
const toDay = dayOf(to);
const sortedDays = Object.fromEntries(
	[...merged].filter(([d]) => d >= fromDay && d <= toDay).sort(([a], [b]) => a.localeCompare(b)),
);
const total = Object.values(sortedDays).reduce((a, b) => a + b, 0);
const output = { generatedAt: new Date().toISOString(), from: fromDay, to: toDay, total, days: sortedDays };

if (dryRun) {
	console.log(`Dry run: ${total} contributions from ${fromDay} to ${toDay}. Nothing written.`);
} else {
	writeFileSync(outPath, JSON.stringify(output, null, '\t') + '\n');
	console.log(`Wrote ${total} contributions from ${fromDay} to ${toDay} to src/data/activity.json`);
	if (failures) console.log(`${failures} source(s) failed, see above. Their activity is missing from the file.`);
}
