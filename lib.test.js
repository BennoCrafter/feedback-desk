// Run: npm test
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseMessage, draftIssue, marker, markedMessage } = require("./lib");

const message = (embed, extra = {}) => ({
    id: "2", channel_id: "1", webhook_id: "9", timestamp: "2026-12-01T10:00:00Z", embeds: [embed], ...extra,
});

test("reads type, app, repo and labels from the embed", () => {
    const item = parseMessage(message({
        title: "Bug · Timetable Manager",
        description: "Widget crashes",
        footer: { text: "language: de · BennoCrafter/Timetable · bug, external-feedback-issue, lang-de" },
    }), "7");
    assert.equal(item.type, "bug");
    assert.equal(item.app, "Timetable Manager");
    assert.equal(item.lang, "de");
    assert.equal(item.repo, "BennoCrafter/Timetable");
    assert.deepEqual(item.labels, ["bug", "external-feedback-issue", "lang-de"]);
    assert.equal(item.url, "https://discord.com/channels/7/1/2");
    assert.equal(item.dismissed, false);
});

test("apps without a repo, old link messages and ❌ reactions", () => {
    const noRepo = parseMessage(message({ title: "Other · bennowo.de", description: "hi", footer: { text: "language: en" } }));
    assert.equal(noRepo.repo, null);
    assert.deepEqual(noRepo.labels, []);

    const old = parseMessage(message(
        { title: "Idea · Tuna", description: "hi", url: "https://github.com/BennoCrafter/Tuna/issues/new?title=x&labels=enhancement" },
        { reactions: [{ emoji: { name: "❌" }, count: 1 }] },
    ));
    assert.equal(old.repo, "BennoCrafter/Tuna");
    assert.deepEqual(old.labels, ["enhancement"]);
    assert.equal(old.dismissed, true);
});

test("ignores messages that aren't feedback embeds", () => {
    assert.equal(parseMessage({ id: "1", content: "hello" }), null);
    assert.equal(parseMessage(message({ title: "Bug · Tuna", description: "x" }, { webhook_id: undefined })), null);
    assert.equal(parseMessage(message({ title: "just a title", description: "x" })), null);
});

test("drafts a title and body, and the marker round-trips", () => {
    const draft = draftIssue({ type: "idea", app: "Tuna", lang: "en", text: "Please add a metronome that also works in the background with headphones" });
    assert.equal(draft.title, "[Idea] Please add a metronome that also works in the background…");
    assert.match(draft.body, /\n\n— Sent with the Tuna feedback form \(language: en\)$/);
    assert.equal(markedMessage(`text\n${marker("1", "2")}`), "2");
    assert.equal(markedMessage("no marker"), null);
});
