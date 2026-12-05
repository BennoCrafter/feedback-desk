// The whole UI: apps on the left, feedback in the middle, the selected message and its issue form on the right.
const FILTERS = { new: "New", open: "Open", closed: "Closed", dismissed: "Dismissed", all: "All" };
const CACHE = "feedback-desk:v2";
// view: "loading" until the first data (cached or fresh), "settings" for the settings form, else "inbox".
const state = { channels: [], items: [], app: "all", filter: "new", selected: null, view: "loading" };

const $ = (id) => document.getElementById(id);

/** Builds an element; strings become text nodes, so visitor text is never parsed as HTML. */
function h(tag, props = {}, ...children) {
    const el = Object.assign(document.createElement(tag), props);
    el.append(...children.flat().filter((child) => child != null && child !== false));
    return el;
}

// Several issues (a split feedback) count as open while any of them is.
function status(item) {
    if (item.issues.length) return item.issues.some((issue) => issue.state === "open") ? "open" : "closed";
    return item.dismissed ? "dismissed" : "new";
}
const inApp = (item) => state.app === "all" || item.channelId === state.app;
const shown = () => state.items.filter((item) => inApp(item) && (state.filter === "all" || status(item) === state.filter));

function ago(date) {
    const days = Math.floor((Date.now() - new Date(date)) / 86_400_000);
    if (days < 1) return "today";
    if (days < 30) return `${days}d`;
    return new Date(date).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

const skeletonRows = (count, className) => Array.from({ length: count }, () => h("li", { className: `skeleton ${className}`, ariaHidden: "true" }, h("span"), h("span")));

function renderApps() {
    $("settings").ariaCurrent = String(state.view === "settings");
    if (state.view === "loading") return $("app-list").replaceChildren(...skeletonRows(4, "app"));
    const newCount = (channelId) => state.items.filter((i) => status(i) === "new" && (channelId === "all" || i.channelId === channelId)).length;
    const entry = (id, name) =>
        h("button", { type: "button", ariaCurrent: String(state.view !== "settings" && state.app === id), onclick: () => { state.app = id; if (state.view === "settings") state.view = "inbox"; render(); } },
            h("span", {}, name), h("span", { className: "count" }, String(newCount(id) || "")));
    $("app-list").replaceChildren(...[entry("all", "All apps"), ...state.channels.map((c) => entry(c.id, `#${c.name}`))].map((button) => h("li", {}, button)));
}

function renderList() {
    $("filters").replaceChildren(...Object.entries(FILTERS).map(([key, label]) =>
        h("button", { type: "button", role: "tab", ariaSelected: String(state.filter === key), onclick: () => { state.filter = key; render(); } }, label)));

    if (state.view === "loading") return $("list").replaceChildren(...skeletonRows(6, "row"));
    const items = shown();
    $("list").replaceChildren(...(items.length
        ? items.map((item) => h("li", {},
            h("button", { type: "button", ariaCurrent: String(state.selected === item.id), onclick: () => { state.selected = item.id; state.view = "inbox"; render(); } },
                h("span", { className: `mark ${status(item)}`, title: FILTERS[status(item)] }),
                h("span", { className: "text" }, item.text),
                h("span", { className: "date" }, ago(item.date)),
                h("span", { className: "meta" },
                    h("span", { className: `type ${item.type}` }, item.type), ` · ${item.app}`, item.issues.length > 0 && ` · ${item.issues.map((issue) => `#${issue.number}`).join(", ")}`))))
        : [h("li", { className: "empty" }, "Nothing here.")]));
}

function renderDetail() {
    // Don't rebuild an open settings form: a background refresh would wipe what was typed.
    if (state.view === "settings") return $("detail").querySelector(".settings") || renderSettings();
    if (state.view === "loading") return $("detail").replaceChildren();
    const item = state.items.find((i) => i.id === state.selected);
    if (!item) return $("detail").replaceChildren(h("p", { className: "empty" }, state.items.length ? "Pick a message." : ""));

    const meta = h("div", { className: "meta" },
        h("span", { className: `type ${item.type}` }, item.type), h("span", {}, item.app),
        h("span", {}, new Date(item.date).toLocaleString()), h("span", {}, `language: ${item.lang}`),
        h("a", { href: item.url, target: "_blank", rel: "noopener" }, "Open in Discord"));
    const message = h("p", { className: "message" }, item.text);
    const error = h("p", { className: "error", role: "alert" });
    const dismiss = h("button", { type: "button", onclick: () => setDismissed(item, !item.dismissed, dismiss, error) },
        item.dismissed ? "Undo dismiss" : "Dismiss");
    const remove = h("button", { type: "button", className: "danger", onclick: () => deleteFeedback(item, remove, error) }, "Delete");

    if (!item.repo) {
        return $("detail").replaceChildren(meta, message, h("div", { className: "linked" },
            h("p", { className: "note" }, "No repo for this app, so no issue."), dismiss, remove), error);
    }

    const { title, body } = item.draft;
    const titleInput = h("input", { name: "title", value: title, required: true });
    const bodyInput = h("textarea", { name: "body", value: body });
    const labelsInput = h("input", { name: "labels", value: item.labels.join(", ") });
    const submit = h("button", { type: "submit", className: "primary" }, `Create ${item.issues.length ? "another issue" : "issue"} in ${item.repo}`);
    const form = h("form", {
        onsubmit: async (event) => {
            event.preventDefault();
            submit.disabled = true;
            error.textContent = "";
            try {
                const result = await api("/api/issues", {
                    channelId: item.channelId, messageId: item.id, title: titleInput.value, body: bodyInput.value,
                    labels: labelsInput.value.split(",").map((l) => l.trim()).filter(Boolean),
                });
                item.issues.push(result.issue);
                saveCache();
                render();
                if (result.warning) $("detail").append(h("p", { className: "error", role: "alert" }, result.warning));
            } catch (e) {
                error.textContent = e.message;
                submit.disabled = false;
            }
        },
    },
        h("label", {}, "Title", titleInput),
        h("label", {}, "Body", bodyInput),
        h("label", {}, "Labels, comma-separated", labelsInput),
        h("div", { className: "actions" }, submit, !item.issues.length && dismiss, !item.issues.length && remove));
    if (!item.issues.length) return $("detail").replaceChildren(meta, message, form, error);

    const linked = h("ul", { className: "issues" }, item.issues.map((issue) => {
        const deleteButton = h("button", { type: "button", className: "danger", onclick: () => deleteIssue(item, issue, deleteButton, error) }, "Delete");
        return h("li", {},
            h("span", { className: `mark ${issue.state}`, title: issue.state }),
            h("a", { href: issue.url, target: "_blank", rel: "noopener" }, `#${issue.number}`),
            h("span", { className: "issue-title" }, issue.title),
            deleteButton);
    }));
    // A feedback that covers several things can be split into more issues; that form stays folded until asked for.
    form.hidden = true;
    const split = h("button", { type: "button", onclick: () => { form.hidden = false; split.parentElement.remove(); titleInput.focus(); } }, "Split off another issue");
    $("detail").replaceChildren(meta, message, linked, h("div", { className: "actions split" }, split, remove), form, error);
}

async function deleteFeedback(item, button, error) {
    const issues = item.issues.length ? ` Its issues (${item.issues.map((i) => `#${i.number}`).join(", ")}) stay on GitHub.` : "";
    if (!confirm(`Delete this feedback from Discord for good?${issues}`)) return;
    button.disabled = true;
    error.textContent = "";
    try {
        await api("/api/feedback/delete", { channelId: item.channelId, messageId: item.id });
        state.items = state.items.filter((other) => other !== item);
        state.selected = null;
        saveCache();
        render();
    } catch (e) {
        error.textContent = e.message;
        button.disabled = false;
    }
}

async function deleteIssue(item, issue, button, error) {
    if (!confirm(`Delete ${item.repo}#${issue.number} for good? GitHub can't bring it back.`)) return;
    button.disabled = true;
    error.textContent = "";
    try {
        const result = await api("/api/issues/delete", { channelId: item.channelId, messageId: item.id, number: issue.number });
        item.issues = item.issues.filter((other) => other !== issue);
        saveCache();
        render();
        if (result.warning) $("detail").append(h("p", { className: "error", role: "alert" }, result.warning));
    } catch (e) {
        error.textContent = e.message;
        button.disabled = false;
    }
}

async function setDismissed(item, dismissed, button, error) {
    button.disabled = true;
    try {
        await api("/api/dismiss", { channelId: item.channelId, messageId: item.id, dismissed });
        item.dismissed = dismissed;
        saveCache();
        render();
    } catch (e) {
        error.textContent = e.message;
        button.disabled = false;
    }
}

async function api(url, body) {
    const res = await fetch(url, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
}

function render() {
    renderApps();
    renderList();
    renderDetail();
}

async function renderSettings() {
    const error = h("p", { className: "error", role: "alert" });
    $("detail").replaceChildren(h("h2", {}, "Settings"), error);
    let current;
    try {
        current = await api("/api/settings");
    } catch (e) {
        return (error.textContent = e.message);
    }
    const secret = (key, label, hint) => h("label", {}, label,
        h("input", { name: key, type: "password", autocomplete: "off", placeholder: current[key] ? "Saved. Leave empty to keep it." : "Not set" }),
        h("span", { className: "hint" }, hint));
    const save = h("button", { type: "submit", className: "primary" }, "Save");
    const removePassword = current.PASSWORD && h("button", { type: "button", onclick: () => submit(["PASSWORD"]) }, "Remove password");
    const form = h("form", { className: "settings", onsubmit: (event) => { event.preventDefault(); submit([]); } },
        secret("DISCORD_BOT_TOKEN", "Discord bot token", "Needs Message Content intent, Manage Webhooks, Add Reactions, Create Public Threads, Send Messages in Threads."),
        h("label", {}, "Discord server ID", h("input", { name: "DISCORD_GUILD_ID", inputMode: "numeric", value: current.DISCORD_GUILD_ID })),
        secret("GITHUB_TOKEN", "GitHub token", "Fine-grained, with Issues: read and write on the app repos."),
        secret("PASSWORD", "Dashboard password", "Asked for by the browser, any username. Empty means no password."),
        h("div", { className: "actions" }, save, removePassword));
    $("detail").replaceChildren(h("h2", {}, "Settings"), form, error);

    async function submit(clear) {
        save.disabled = true;
        error.textContent = "";
        try {
            const values = Object.fromEntries(new FormData(form));
            await api("/api/settings", { values, clear });
            state.view = "inbox";
            await load();
            if (state.view === "settings") {
                save.disabled = false;
                error.textContent = "Saved, but a token or the server ID is still missing.";
            }
        } catch (e) {
            error.textContent = e.message;
            save.disabled = false;
        }
    }
}

function saveCache() {
    try { localStorage.setItem(CACHE, JSON.stringify({ channels: state.channels, items: state.items })); } catch {}
}

async function load() {
    const refresh = $("refresh");
    refresh.disabled = true;
    refresh.textContent = "Refreshing…";
    try {
        Object.assign(state, await api("/api/feedback"));
        if (state.view === "loading") state.view = "inbox";
        saveCache();
        render();
    } catch (e) {
        if (e.message === "not configured") {
            state.view = "settings";
            render();
        } else {
            if (state.view === "loading") state.view = "inbox";
            render();
            $("detail").prepend(h("p", { className: "error", role: "alert" }, `Couldn't load: ${e.message}`));
        }
    }
    refresh.disabled = false;
    refresh.textContent = "Refresh";
}

// Show the last result right away, then fetch fresh data.
try {
    const cached = JSON.parse(localStorage.getItem(CACHE));
    if (cached?.items) Object.assign(state, cached, { view: "inbox" });
} catch {}
render();
$("refresh").onclick = load;
$("settings").onclick = () => { state.view = "settings"; render(); };
load();
