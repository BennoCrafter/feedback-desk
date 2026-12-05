// feedback-desk: lists portfolio feedback from Discord, files GitHub issues for it and links them back.
// Discord and GitHub are the only stores: an issue links to its message with a hidden marker in its
// body, a ❌ reaction marks a message dismissed. Env: see .env.example.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { parseMessage, draftIssue, marker, markedMessage } = require("./lib");

const { DISCORD_BOT_TOKEN, DISCORD_GUILD_ID: GUILD, GITHUB_TOKEN, PASSWORD, PORT = 3000 } = process.env;
if (!DISCORD_BOT_TOKEN || !GUILD || !GITHUB_TOKEN) {
    console.error("Set DISCORD_BOT_TOKEN, DISCORD_GUILD_ID and GITHUB_TOKEN.");
    process.exit(1);
}

async function discord(route, { method = "GET", body } = {}) {
    for (;;) {
        const res = await fetch(`https://discord.com/api/v10${route}`, {
            method,
            headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}`, ...(body && { "Content-Type": "application/json" }) },
            body: body && JSON.stringify(body),
        });
        if (res.status === 429) {
            const wait = ((await res.json()).retry_after || 1) * 1000;
            await new Promise((done) => setTimeout(done, wait));
            continue;
        }
        if (!res.ok) throw new Error(`Discord ${method} ${route}: ${res.status} ${await res.text()}`);
        return res.status === 204 ? null : res.json();
    }
}

async function github(route, { method = "GET", body } = {}) {
    const res = await fetch(route.startsWith("https:") ? route : `https://api.github.com${route}`, {
        method,
        headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
        body: body && JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`GitHub ${method} ${route}: ${res.status} ${await res.text()}`);
    return { data: await res.json(), next: res.headers.get("link")?.match(/<([^>]+)>; rel="next"/)?.[1] };
}

// shortcut: newest 500 messages per channel, raise the page count if a channel ever has more.
async function channelMessages(channelId) {
    const all = [];
    let before = "";
    for (let page = 0; page < 5; page++) {
        const batch = await discord(`/channels/${channelId}/messages?limit=100${before}`);
        all.push(...batch);
        if (batch.length < 100) break;
        before = `&before=${batch.at(-1).id}`;
    }
    return all;
}

// shortcut: reads every issue of the repo to find markers, switch to the search API if a repo gets thousands.
async function linkedIssues(repo) {
    const linked = {};
    let url = `/repos/${repo}/issues?state=all&per_page=100`;
    while (url) {
        const { data, next } = await github(url);
        for (const issue of data) {
            const messageId = !issue.pull_request && markedMessage(issue.body);
            if (messageId) linked[messageId] = { number: issue.number, url: issue.html_url, state: issue.state };
        }
        url = next;
    }
    return linked;
}

/** Every channel with a webhook is an app channel; its webhook messages are the feedback. */
async function listFeedback() {
    const [webhooks, channels] = await Promise.all([discord(`/guilds/${GUILD}/webhooks`), discord(`/guilds/${GUILD}/channels`)]);
    const channelIds = [...new Set(webhooks.map((hook) => hook.channel_id))];
    const messages = (await Promise.all(channelIds.map(channelMessages))).flat();
    const items = messages.map((message) => parseMessage(message, GUILD)).filter(Boolean);

    const repos = [...new Set(items.map((item) => item.repo).filter(Boolean))];
    const issues = Object.assign({}, ...(await Promise.all(repos.map(linkedIssues))));
    for (const item of items) Object.assign(item, { issue: issues[item.id] || null, draft: draftIssue(item) });

    return {
        channels: channelIds.map((id) => ({ id, name: channels.find((c) => c.id === id)?.name || id })),
        items: items.sort((a, b) => b.date.localeCompare(a.date)),
    };
}

async function createIssue({ channelId, messageId, title, body, labels }) {
    if (!/^\d+$/.test(channelId) || !/^\d+$/.test(messageId)) throw new Error("invalid");
    if (typeof title !== "string" || !title.trim() || typeof body !== "string" || !Array.isArray(labels)) throw new Error("invalid");
    // The repo comes from the message itself, never from the browser.
    const item = parseMessage(await discord(`/channels/${channelId}/messages/${messageId}`), GUILD);
    if (!item?.repo) throw new Error("This message has no repo.");

    const { data: issue } = await github(`/repos/${item.repo}/issues`, {
        method: "POST",
        body: { title: title.trim(), body: `${body}\n\n${marker(channelId, messageId)}`, labels: labels.map(String) },
    });
    const ref = `${item.repo.split("/")[1]}#${issue.number}`;
    let warning = null;
    try {
        const thread = await discord(`/channels/${channelId}/messages/${messageId}/threads`, { method: "POST", body: { name: ref } });
        await discord(`/channels/${thread.id}/messages`, { method: "POST", body: { content: `Tracked in [${ref}](<${issue.html_url}>)` } });
    } catch (error) {
        // The issue exists and is linked by its marker; only the Discord note is missing.
        warning = `Issue created, but the thread reply failed: ${error.message}`;
    }
    return { issue: { number: issue.number, url: issue.html_url, state: issue.state }, warning };
}

async function setDismissed({ channelId, messageId, dismissed }) {
    if (!/^\d+$/.test(channelId) || !/^\d+$/.test(messageId)) throw new Error("invalid");
    // shortcut: undo only removes the bot's own ❌, one added by hand in Discord stays.
    await discord(`/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent("❌")}/@me`, { method: dismissed ? "PUT" : "DELETE" });
}

const STATIC = { "/": "index.html", "/app.js": "app.js", "/style.css": "style.css" };
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
const API = { "/api/issues": createIssue, "/api/dismiss": setDismissed };

function authorized(req) {
    if (!PASSWORD) return true;
    const given = Buffer.from(req.headers.authorization?.replace(/^Basic /, "") || "", "base64").toString().split(":").slice(1).join(":");
    const hash = (text) => crypto.createHash("sha256").update(text).digest();
    return crypto.timingSafeEqual(hash(given), hash(PASSWORD));
}

function readJson(req) {
    return new Promise((resolve, reject) => {
        let data = "";
        req.on("data", (chunk) => {
            data += chunk;
            if (data.length > 100_000) req.destroy(new Error("too large"));
        });
        req.on("end", () => { try { resolve(JSON.parse(data)); } catch { reject(new Error("invalid")); } });
        req.on("error", reject);
    });
}

function send(res, status, data) {
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
}

http.createServer(async (req, res) => {
    if (!authorized(req)) return res.writeHead(401, { "WWW-Authenticate": 'Basic realm="feedback-desk"' }).end();
    const { pathname } = new URL(req.url, "http://x");
    try {
        if (req.method === "GET" && STATIC[pathname]) {
            const file = path.join(__dirname, "public", STATIC[pathname]);
            return res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] }).end(fs.readFileSync(file));
        }
        if (req.method === "GET" && pathname === "/api/feedback") return send(res, 200, await listFeedback());
        if (req.method === "POST" && API[pathname]) return send(res, 200, (await API[pathname](await readJson(req))) || {});
        res.writeHead(404).end();
    } catch (error) {
        console.error(error);
        send(res, error.message === "invalid" ? 400 : 502, { error: error.message });
    }
}).listen(PORT, () => console.log(`feedback-desk on :${PORT}`));
