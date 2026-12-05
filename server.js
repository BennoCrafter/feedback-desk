// feedback-desk: lists portfolio feedback from Discord, files GitHub issues for it and links them back.
// Discord and GitHub are the only stores: an issue links to its message with a hidden marker in its
// body, a ❌ reaction marks a message dismissed. Settings: env (see .env.example), overridden by
// the ones saved in the web UI to data/settings.json.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const PORT = process.env.PORT || 3000;
const { parseMessage, draftIssue, marker, markedMessage } = require("./lib");

const SETTINGS_FILE = path.join(__dirname, "data", "settings.json");
const SETTING_KEYS = ["DISCORD_BOT_TOKEN", "DISCORD_GUILD_ID", "GITHUB_TOKEN", "PASSWORD"];
const SECRETS = ["DISCORD_BOT_TOKEN", "GITHUB_TOKEN", "PASSWORD"];
let saved = {};
try { saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")); } catch {}
const setting = (key) => saved[key] ?? process.env[key] ?? "";
const configured = () => ["DISCORD_BOT_TOKEN", "DISCORD_GUILD_ID", "GITHUB_TOKEN"].every(setting);

/** What the browser may see: the guild id, and only whether each secret is set. */
function getSettings() {
    return { DISCORD_GUILD_ID: setting("DISCORD_GUILD_ID"), ...Object.fromEntries(SECRETS.map((key) => [key, Boolean(setting(key))])) };
}

/** Empty fields keep the current value; `clear` lists keys to empty (e.g. to drop the password). */
function saveSettings({ values = {}, clear = [] }) {
    const next = { ...saved };
    for (const key of SETTING_KEYS) {
        if (typeof values[key] === "string" && values[key].trim()) next[key] = values[key].trim();
        if (Array.isArray(clear) && clear.includes(key)) next[key] = "";
    }
    if (next.DISCORD_GUILD_ID && !/^\d+$/.test(next.DISCORD_GUILD_ID)) throw new Error("invalid");
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
    saved = next;
    return getSettings();
}

async function discord(route, { method = "GET", body } = {}) {
    for (;;) {
        const res = await fetch(`https://discord.com/api/v10${route}`, {
            method,
            headers: { Authorization: `Bot ${setting("DISCORD_BOT_TOKEN")}`, ...(body && { "Content-Type": "application/json" }) },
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
        headers: { Authorization: `Bearer ${setting("GITHUB_TOKEN")}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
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

const issueInfo = (issue) => ({ number: issue.number, title: issue.title, url: issue.html_url, state: issue.state });

// shortcut: reads every issue of the repo to find markers, switch to the search API if a repo gets thousands.
async function linkedIssues(repo) {
    const linked = {};
    let url = `/repos/${repo}/issues?state=all&per_page=100`;
    while (url) {
        const { data, next } = await github(url);
        for (const issue of data) {
            const messageId = !issue.pull_request && markedMessage(issue.body);
            if (messageId) (linked[messageId] ||= []).push(issueInfo(issue));
        }
        url = next;
    }
    return linked;
}

/** Every channel with a webhook is an app channel; its webhook messages are the feedback. */
async function listFeedback() {
    if (!configured()) throw new Error("not configured");
    const [webhooks, channels] = await Promise.all([discord(`/guilds/${setting("DISCORD_GUILD_ID")}/webhooks`), discord(`/guilds/${setting("DISCORD_GUILD_ID")}/channels`)]);
    const channelIds = [...new Set(webhooks.map((hook) => hook.channel_id))];
    const messages = (await Promise.all(channelIds.map(channelMessages))).flat();
    const items = messages.map((message) => parseMessage(message, setting("DISCORD_GUILD_ID"))).filter(Boolean);

    const repos = [...new Set(items.map((item) => item.repo).filter(Boolean))];
    const issues = Object.assign({}, ...(await Promise.all(repos.map(linkedIssues))));
    for (const item of items) Object.assign(item, { issues: (issues[item.id] || []).sort((a, b) => a.number - b.number), draft: draftIssue(item) });

    return {
        channels: channelIds.map((id) => ({ id, name: channels.find((c) => c.id === id)?.name || id })),
        items: items.sort((a, b) => b.date.localeCompare(a.date)),
    };
}

const validIds = (channelId, messageId) => /^\d+$/.test(channelId) && /^\d+$/.test(messageId);

/** Posts in the thread on the message, starting it first if needed. A thread has the id of its starter message. */
async function postInThread(channelId, messageId, name, content) {
    try {
        await discord(`/channels/${channelId}/messages/${messageId}/threads`, { method: "POST", body: { name } });
    } catch {
        // Most likely the thread exists already; posting below fails loudly if not.
    }
    await discord(`/channels/${messageId}/messages`, { method: "POST", body: { content } });
}

/** A message can get several issues (one feedback, several problems); each carries the same marker. */
async function createIssue({ channelId, messageId, title, body, labels }) {
    if (!validIds(channelId, messageId)) throw new Error("invalid");
    if (typeof title !== "string" || !title.trim() || typeof body !== "string" || !Array.isArray(labels)) throw new Error("invalid");
    // The repo comes from the message itself, never from the browser.
    const item = parseMessage(await discord(`/channels/${channelId}/messages/${messageId}`), setting("DISCORD_GUILD_ID"));
    if (!item?.repo) throw new Error("This message has no repo.");

    const { data: issue } = await github(`/repos/${item.repo}/issues`, {
        method: "POST",
        body: { title: title.trim(), body: `${body}\n\n${marker(channelId, messageId)}`, labels: labels.map(String) },
    });
    const ref = `${item.repo.split("/")[1]}#${issue.number}`;
    let warning = null;
    try {
        await postInThread(channelId, messageId, ref, `Tracked in [${ref}](<${issue.html_url}>)`);
    } catch (error) {
        // The issue exists and is linked by its marker; only the Discord note is missing.
        warning = `Issue created, but the thread reply failed: ${error.message}`;
    }
    return { issue: issueInfo(issue), warning };
}

/** Deletes an issue for good. Only issues that carry this message's marker, so nothing else can be deleted from here. */
async function deleteIssue({ channelId, messageId, number }) {
    if (!validIds(channelId, messageId) || !Number.isInteger(number)) throw new Error("invalid");
    const item = parseMessage(await discord(`/channels/${channelId}/messages/${messageId}`), setting("DISCORD_GUILD_ID"));
    if (!item?.repo) throw new Error("This message has no repo.");
    const { data: issue } = await github(`/repos/${item.repo}/issues/${number}`);
    if (markedMessage(issue.body) !== messageId) throw new Error("That issue isn't linked to this message.");

    // REST can't delete issues; GraphQL can, with admin rights on the repo.
    const { data } = await github("/graphql", {
        method: "POST",
        body: { query: "mutation($id: ID!) { deleteIssue(input: { issueId: $id }) { clientMutationId } }", variables: { id: issue.node_id } },
    });
    if (data.errors) throw new Error(`GitHub: ${data.errors.map((e) => e.message).join("; ")}`);

    const ref = `${item.repo.split("/")[1]}#${number}`;
    let warning = null;
    try {
        await postInThread(channelId, messageId, ref, `Deleted ${ref}`);
    } catch (error) {
        warning = `Issue deleted, but the thread reply failed: ${error.message}`;
    }
    return { warning };
}

/** Deletes the feedback message itself, through the webhook that posted it (the bot's Manage Webhooks is enough). */
async function deleteFeedback({ channelId, messageId }) {
    if (!validIds(channelId, messageId)) throw new Error("invalid");
    const message = await discord(`/channels/${channelId}/messages/${messageId}`);
    if (!parseMessage(message, setting("DISCORD_GUILD_ID"))) throw new Error("That message isn't feedback.");
    const webhook = await discord(`/webhooks/${message.webhook_id}`);
    await discord(`/webhooks/${webhook.id}/${webhook.token}/messages/${messageId}`, { method: "DELETE" });
}

async function setDismissed({ channelId, messageId, dismissed }) {
    if (!validIds(channelId, messageId)) throw new Error("invalid");
    // shortcut: undo only removes the bot's own ❌, one added by hand in Discord stays.
    await discord(`/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent("❌")}/@me`, { method: dismissed ? "PUT" : "DELETE" });
}

const STATIC = { "/": "index.html", "/app.js": "app.js", "/style.css": "style.css" };
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
const API = { "/api/issues": createIssue, "/api/issues/delete": deleteIssue, "/api/dismiss": setDismissed, "/api/feedback/delete": deleteFeedback, "/api/settings": saveSettings };

function authorized(req) {
    const password = setting("PASSWORD");
    if (!password) return true;
    const given = Buffer.from(req.headers.authorization?.replace(/^Basic /, "") || "", "base64").toString().split(":").slice(1).join(":");
    const hash = (text) => crypto.createHash("sha256").update(text).digest();
    return crypto.timingSafeEqual(hash(given), hash(password));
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
        if (req.method === "GET" && pathname === "/api/settings") return send(res, 200, getSettings());
        if (req.method === "POST" && API[pathname]) return send(res, 200, (await API[pathname](await readJson(req))) || {});
        res.writeHead(404).end();
    } catch (error) {
        console.error(error);
        const code = { invalid: 400, "not configured": 503 }[error.message] || 502;
        send(res, code, { error: error.message });
    }
}).listen(PORT, () => console.log(`feedback-desk on :${PORT}`));
