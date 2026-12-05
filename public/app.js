// The whole UI: apps on the left, feedback in the middle, the selected message and its issue form on the right.
const FILTERS = { new: "New", open: "Issue open", closed: "Closed", dismissed: "Dismissed", all: "All" };
const state = { channels: [], items: [], app: "all", filter: "new", selected: null };

const $ = (id) => document.getElementById(id);

/** Builds an element; strings become text nodes, so visitor text is never parsed as HTML. */
function h(tag, props = {}, ...children) {
    const el = Object.assign(document.createElement(tag), props);
    el.append(...children.flat().filter((child) => child != null && child !== false));
    return el;
}

const status = (item) => (item.issue ? item.issue.state : item.dismissed ? "dismissed" : "new");
const inApp = (item) => state.app === "all" || item.channelId === state.app;
const shown = () => state.items.filter((item) => inApp(item) && (state.filter === "all" || status(item) === state.filter));

function ago(date) {
    const days = Math.floor((Date.now() - new Date(date)) / 86_400_000);
    if (days < 1) return "today";
    if (days < 30) return `${days}d`;
    return new Date(date).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function renderApps() {
    const newCount = (channelId) => state.items.filter((i) => status(i) === "new" && (channelId === "all" || i.channelId === channelId)).length;
    const entry = (id, name) =>
        h("button", { type: "button", ariaCurrent: String(state.app === id), onclick: () => { state.app = id; render(); } },
            h("span", {}, name), h("span", { className: "count" }, String(newCount(id) || "")));
    $("apps").replaceChildren(entry("all", "All apps"), ...state.channels.map((c) => entry(c.id, `#${c.name}`)));
}

function renderList() {
    $("filters").replaceChildren(...Object.entries(FILTERS).map(([key, label]) =>
        h("button", { type: "button", role: "tab", ariaSelected: String(state.filter === key), onclick: () => { state.filter = key; render(); } }, label)));

    const items = shown();
    $("list").replaceChildren(...(items.length
        ? items.map((item) => h("li", {},
            h("button", { type: "button", ariaCurrent: String(state.selected === item.id), onclick: () => { state.selected = item.id; render(); } },
                h("span", { className: `mark ${status(item)}`, title: FILTERS[status(item)] }),
                h("span", { className: "text" }, item.text),
                h("span", { className: "date" }, ago(item.date)),
                h("span", { className: "meta" },
                    h("span", { className: `type ${item.type}` }, item.type), ` · ${item.app}`, item.issue && ` · #${item.issue.number}`))))
        : [h("li", { className: "empty" }, "Nothing here.")]));
}

function renderDetail() {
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

    if (item.issue) {
        return $("detail").replaceChildren(meta, message, h("div", { className: "linked" },
            h("span", { className: `mark ${item.issue.state}` }),
            h("a", { href: item.issue.url, target: "_blank", rel: "noopener" }, `${item.repo}#${item.issue.number}`),
            h("span", { className: "note" }, item.issue.state)));
    }
    if (!item.repo) {
        return $("detail").replaceChildren(meta, message, h("div", { className: "linked" },
            h("p", { className: "note" }, "No repo for this app, so no issue."), dismiss), error);
    }

    const { title, body } = item.draft;
    const titleInput = h("input", { name: "title", value: title, required: true });
    const bodyInput = h("textarea", { name: "body", value: body });
    const labelsInput = h("input", { name: "labels", value: item.labels.join(", ") });
    const submit = h("button", { type: "submit", className: "primary" }, `Create issue in ${item.repo}`);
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
                item.issue = result.issue;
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
        h("div", { className: "actions" }, submit, dismiss),
        error);
    $("detail").replaceChildren(meta, message, form);
}

async function setDismissed(item, dismissed, button, error) {
    button.disabled = true;
    try {
        await api("/api/dismiss", { channelId: item.channelId, messageId: item.id, dismissed });
        item.dismissed = dismissed;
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

async function load() {
    $("refresh").disabled = true;
    try {
        Object.assign(state, await api("/api/feedback"));
        render();
    } catch (e) {
        $("detail").replaceChildren(h("p", { className: "error", role: "alert" }, `Couldn't load: ${e.message}`));
    }
    $("refresh").disabled = false;
}

$("refresh").onclick = load;
load();
