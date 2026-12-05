# feedback-desk

Inbox for the feedback that the [portfolio](../portfolio) forms post to Discord. Pick a message, edit
the suggested title, body and labels, and file it as a GitHub issue. The bot then replies in a thread
on the message ("Tracked in Tuna#12"). Dismiss puts a ❌ reaction on the message; reacting with ❌ in
Discord does the same.

There is no database:
- **Apps** are the guild's channels that have a webhook.
- **Repo and labels** come from the embed footer (`language: de · BennoCrafter/Timetable · bug, lang-de`),
  which `portfolio/api/feedback.js` writes. Messages without a repo can only be dismissed.
- **Linked issues** are found by a hidden `<!-- feedback:<channel>/<message> -->` at the end of the
  issue body.

## Run

```sh
cp .env.example .env   # fill it in
npm start              # http://localhost:3000, or: docker compose up -d --build
npm test
```
