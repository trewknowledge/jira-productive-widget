# TK Time Tracking

A private Forge app that adds a "TK Time Tracking" section to Jira tickets. People pick a budget and service, then log time or run a timer. Entries go to Productive under their own account, and a matching worklog is added to the Jira ticket. Changing or deleting an entry in Productive later doesn't change its Jira worklog.

- **Project admins** connect a Jira project to a Productive project once, from the panel on any ticket. They can change or disconnect it later with "Change or disconnect project" at the bottom of the panel, or in Project settings → Apps → TK Time Tracking.
- **Everyone else** connects their own Productive account once, by pasting a personal access token. Tokens are kept in Forge's encrypted storage and are never sent back to the browser.

## Try it without Jira

```bash
npm install
```

```bash
npm run demo
```

Open http://localhost:5178 for the panel, `/?fresh` for the first-time screen (the token is `good-token`) or `/?view=settings` for the admin page. It uses made-up data.

Run the tests with `npm test`.

## Install

Run every command below from this folder, the one that contains `manifest.yml`. If `node_modules` isn't here yet, run `npm install` first. Keep using the same copy of it: `register` saves the app's ID in that file.

You need Node 24.22.1 or later in the 24 line (the Forge CLI refuses older versions), an Atlassian account that can install apps on your site, and your Productive organization ID, which is the number in the address bar after `app.productive.io/`.

Set up once. `register` creates the app under your Atlassian account and writes its ID into `manifest.yml`. Don't run it again later: that would cut the app off from its saved data.

```bash
npx forge login
```

```bash
npx forge register "TK Time Tracking"
```

### 1. Test against the Productive sandbox

```bash
npx forge variables set -e development PRODUCTIVE_ORG_ID YOUR_ORG_ID
```

```bash
npx forge variables set -e development PRODUCTIVE_ENV sandbox
```

```bash
npm run build && npx forge deploy -e development
```

```bash
npx forge install -e development -p jira -s YOUR_SITE.atlassian.net
```

The sandbox needs its own token, generated in the sandbox. Only Productive is a sandbox here: the worklogs go to your real Jira, so use a test ticket and delete them afterwards. Work through the checklist below.

### 2. Go live

Use the production environment for real use. From February 1, 2027, Atlassian deletes development environments 90 days after their last deployment, including everyone's saved connections.

```bash
npx forge variables set -e production PRODUCTIVE_ORG_ID YOUR_ORG_ID
```

```bash
npm run build && npx forge deploy -e production
```

```bash
npx forge install -e production -p jira -s YOUR_SITE.atlassian.net
```

Production starts empty: admins connect each Jira project again, and everyone connects with a token from their normal Productive account, not the sandbox. When it works, remove the test version so people don't see two panels:

```bash
npx forge uninstall -e development -p jira -s YOUR_SITE.atlassian.net
```

## Check on the first real ticket

The docs don't settle these, so check them before rolling out. If something fails, `npx forge logs -e development` (or `-e production`) shows the real error.

1. The panel appears on a Service Desk ticket, and the TK Time Tracking page appears in that project's settings. Jira may ask the admin to allow access the first time.
2. The section grows when the service list opens, with nothing cut off.
3. Connecting shows the right person's name at the bottom of the panel.
4. A logged entry appears in Productive with the right person, budget, service and minutes.
5. The entry links to the Jira ticket in Productive, like one from the old widget. The app writes the same fields in the same format.
6. The ticket's own Time tracking field goes up by the same amount, **once**. Check this again after going live, because the sandbox may not be connected to Jira. If it goes up twice, Productive is adding worklogs itself: remove the `addWorklog` step from `src/handlers.js`.
7. Starting the timer also starts one in Productive, it survives a page reload, and **Stop and log** saves the time without another click. Check the ticket's Time tracking goes up once. Then stop one from Productive instead: an open panel notices within 20 seconds and adds the Jira worklog. If no panel is open, that happens the next time that person opens a ticket.
8. Someone who isn't a project admin doesn't see "Connect this project" and can't change the connection. Project admins do see it, and everyone sees the panel only once.

## Where things are

| Path | What it does |
|---|---|
| `manifest.yml` | Where the app appears in Jira and what it may access |
| `src/handlers.js` | The app's rules: connecting, logging, timers, admin checks |
| `src/productive.js` | Productive API client |
| `ui/src/` | The panel and the admin page |
| `test/` | Tests, and the sample Productive used by the demo |

The Jira-to-Productive connection is stored as a list, so connecting one Jira project to several Productive projects won't need a data migration.
