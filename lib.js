// Reads a portfolio feedback message (see ../portfolio/api/feedback.js) and builds the issue for it.

const TYPES = { Bug: "bug", Idea: "idea", Other: "other" };
const MARKER = /<!-- feedback:(\d+)\/(\d+) -->/;

/** A Discord message → feedback item, or null if it isn't a feedback embed. */
function parseMessage(message, guildId) {
    const embed = message.embeds?.[0];
    const match = embed?.title?.match(/^(\w+) · (.+)$/);
    if (!message.webhook_id || !match || !embed.description) return null;

    // Footer: "language: de · Owner/Repo · bug, lang-de" (repo and labels only for apps with a repo).
    const [langPart = "", ...rest] = (embed.footer?.text || "").split(" · ");
    let repo = rest.find((part) => /^[\w.-]+\/[\w.-]+$/.test(part)) || null;
    let labels = repo ? (rest[rest.indexOf(repo) + 1] || "").split(", ").filter(Boolean) : [];
    // Older messages carried a prefilled "new issue" link instead.
    const old = embed.url?.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/new\?(.*)$/);
    if (!repo && old) {
        repo = old[1];
        labels = (new URLSearchParams(old[2]).get("labels") || "").split(",").filter(Boolean);
    }

    return {
        id: message.id,
        channelId: message.channel_id,
        type: TYPES[match[1]] || "other",
        app: match[2],
        text: embed.description,
        lang: langPart.replace(/^language: /, ""),
        repo,
        labels,
        date: message.timestamp,
        dismissed: Boolean(message.reactions?.some((r) => r.emoji.name === "❌")),
        url: `https://discord.com/channels/${guildId}/${message.channel_id}/${message.id}`,
    };
}

/** The suggested title and body, as the old prefilled link had them. */
function draftIssue(item) {
    const oneLine = item.text.replace(/\s+/g, " ");
    const short = oneLine.length > 60 ? `${oneLine.slice(0, 60).replace(/\s\S*$/, "")}…` : oneLine;
    const type = Object.keys(TYPES).find((key) => TYPES[key] === item.type);
    return {
        title: `[${type}] ${short}`,
        body: `${item.text}\n\n— Sent with the ${item.app} feedback form (language: ${item.lang})`,
    };
}

const marker = (channelId, messageId) => `<!-- feedback:${channelId}/${messageId} -->`;

/** The message id an issue body links back to, or null. */
const markedMessage = (body) => body?.match(MARKER)?.[2] || null;

module.exports = { parseMessage, draftIssue, marker, markedMessage };
