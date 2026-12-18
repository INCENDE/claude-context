# claude-context

Claude Code plugins that keep the context window lean and show what fills it, published as the `claude-context` plugin marketplace.

| Plugin | What it does |
| --- | --- |
| [`defer-artifact`](plugins/defer-artifact) | Moves the Artifact tool behind ToolSearch, so the prompt lists it by name and its long description loads only when a session asks for it |
| [`defer-rare-tools`](plugins/defer-rare-tools) | Moves ReportFindings, ShareOnboardingGuide, SendFeedback, Workflow and ScheduleWakeup behind ToolSearch, so the prompt lists them by name until a session needs one |
| [`compact-guard`](plugins/compact-guard) | Holds off an auto-compaction while the current turn is in the middle of a big read, so a session can compact early without cutting a big read short |
| [`context-bar`](plugins/context-bar) | Draws the `/context` breakdown as one stacked bar on the status line, beside the model and effort |
| [`usage-bar`](plugins/usage-bar) | Draws the `/usage` limits (the five-hour session and the week) as a bar above the model |

The two bars need the status line script in [`statusline/`](statusline); see [Status line](#status-line).
[Settings that save context](#settings-that-save-context) covers what no plugin can set for you.

## Install

Add the marketplace once, then install the plugins you want. In your shell:

```sh
claude plugin marketplace add INCENDE/claude-context
claude plugin install defer-artifact@claude-context
claude plugin install defer-rare-tools@claude-context
claude plugin install compact-guard@claude-context
claude plugin install context-bar@claude-context
claude plugin install usage-bar@claude-context
```

Or at the Claude Code prompt, `/plugin marketplace add INCENDE/claude-context`, then `/plugin install <name>@claude-context`.
A session that is already open picks a plugin up after `/reload-plugins`.

`compact-guard` and the status line run `node` from your `PATH`.

### Stay up to date

Plugins here carry no `version`, so each commit is a new version.
Third-party marketplaces do not auto-update by default. Turn it on in `/plugin` under **Marketplaces**, select `claude-context`, then **Enable auto-update**.
Without it, run `claude plugin marketplace update claude-context`.

To manage all of this from your own settings file instead, add:

```json
{
  "extraKnownMarketplaces": {
    "claude-context": {
      "source": { "source": "github", "repo": "INCENDE/claude-context" },
      "autoUpdate": true
    }
  },
  "enabledPlugins": {
    "defer-artifact@claude-context": true,
    "defer-rare-tools@claude-context": true,
    "compact-guard@claude-context": true,
    "context-bar@claude-context": true,
    "usage-bar@claude-context": true
  }
}
```

## defer-artifact

The Artifact tool's description is the longest in the prompt, and most sessions never publish a page.
This mod marks it deferred, so the prompt lists it by name alone and ToolSearch loads the full schema when a session needs to publish a page.
A session without ToolSearch, such as one behind a gateway with tool search off, cannot load a deferred tool, so there the mod leaves Artifact listed.

The skills that come with Artifact (`artifact-design`, `artifact-diagramming`, `artifact-capabilities`, `dataviz`) still list their full descriptions.
A plugin cannot set `skillOverrides`, the setting that trims them, so add it yourself to `~/.claude/settings.json`:

```json
{
  "skillOverrides": {
    "artifact-design": "name-only",
    "artifact-diagramming": "name-only",
    "artifact-capabilities": "name-only",
    "dataviz": "name-only"
  }
}
```

`name-only` keeps each skill loadable, which matters because the Artifact tool's own description asks the model to load them before it writes a page.

## defer-rare-tools

Each of these tools serves one narrow flow, yet every session pays for its full description:

- `ReportFindings`, used only by `/code-review`, whose instructions name the tool so the model knows to load it
- `ShareOnboardingGuide`, used only to share an ONBOARDING.md
- `SendFeedback`, which the model calls on its own to draft Claude Code feedback
- `Workflow`, used only when you opt into a multi-agent run, by saying "use a workflow" or "ultracode" or through a skill or saved workflow
- `ScheduleWakeup`, used only by `/loop` with no interval, whose instructions name the tool

This mod marks all five deferred, so ToolSearch loads each one when a session needs it, and like `defer-artifact` it leaves them listed in a session without ToolSearch.
Behind ToolSearch the model is less likely to draft feedback on its own.

## compact-guard

A smaller auto-compact window keeps long sessions sharper and each turn cheaper to re-read, but it compacts in the middle of a turn that is reading a lot, and the summary loses what that turn just read.
`compact-guard` is a `PreCompact` hook that skips an auto-compaction while the current turn, counted from your prompt or the last compaction inside it, has added more than 100k tokens and the context is under 367k.
Claude Code asks again before each later request, so the session compacts on the first request of the next turn, or once the context reaches the cap.

The defaults are tuned for `"autoCompactWindow": 200000` (Claude Code compacts at about 168k) on a model with a 1M window, where 367k is where a 400k window would compact.
In the transcripts they were measured on, the median turn grew 6k, the 90th percentile 70k, and 1.4% of turns more than 200k, so nearly every turn still compacts at 168k.
Set `COMPACT_GUARD_TURN_TOKENS` and `COMPACT_GUARD_CAP_TOKENS` in the `env` of your settings to change them.

A manual `/compact`, a subagent's compaction, and anything the hook cannot read are always allowed: a guard that fails must not block.
The header of [`compact-guard.mjs`](plugins/compact-guard/compact-guard.mjs) has the full rule and the cases it cannot tell apart.

## Status line

`context-bar` and `usage-bar` are mods: they hook into the session, but no mod element reaches the status line row, the one row between the prompt and the mode badge that a custom command can fill edge to edge.
So each mod writes a small file per session under `$TMPDIR`, and [`statusline/statusline.mjs`](statusline/statusline.mjs) draws it:

```
Session ━━─────────────── 10% · resets 6:10pm · Week ━━━━━━━━───────── 45% · resets Oct 9 at 1am
Opus 5.5 · high · ━━━━━━━━━━━━━━━━━━━━━━━━━━━────────────────────────────────────── 80.1k / 200k
```

The context bar is colored by `/context` category: system prompt, tools, memory files, messages and so on, then the free space and the compaction buffer.
Point your status line at the script in the marketplace's clone, which Claude Code keeps at a fixed path and updates with the marketplace:

```json
{
  "statusLine": {
    "type": "command",
    "command": "node ~/.claude/plugins/marketplaces/claude-context/statusline/statusline.mjs",
    "refreshInterval": 1
  }
}
```

`refreshInterval` is what picks up each rewrite of the mods' files.
`/context-bar` and `/usage-bar` toggle each bar, and the choice is kept across sessions.
The script prints ANSI, not theme keys, so its category colors are the dark theme's.

To add your own rows, import `render` from the script and print around it.

## Settings that save context

Run `/context` in a fresh session to see where the tokens go before you trim anything.
`defer-artifact`, its skills set to `name-only`, and a `SessionStart` banner printed only where it applies took a new session's prompt from 29.6k to 18.2k tokens, with everything still loadable on demand.
The rest of what no plugin can set for you:

- **Turn off claude.ai connectors you do not use.** `"env": { "ENABLE_CLAUDEAI_MCP_SERVERS": "false" }` switches them off in every project at once, unlike the per-project `/mcp` disable. Twelve synced skills and six connectors that went unused across 255 sessions cost about 4.3k tokens every session.
- **Keep the skill listing under its budget.** The listing has a budget of about 5k tokens, and past it Claude Code truncates descriptions, so a skill the model should find on its own may not be found. In `skillOverrides`, set a skill you never use to `"off"`, and one you always invoke yourself with `/name` to `"name-only"`: it stays loadable but lists without its description.
- **Write short skill descriptions.** One trigger phrase per kind of request is enough; a list of near-synonyms costs tokens in every session and rarely helps the model pick.
- **Gate `SessionStart` hooks that print.** Whatever a `SessionStart` hook prints joins the context. Print only where it is useful, for example a GitHub CLI banner only when the project's `origin` is on github.com.
- **Compact earlier.** `"autoCompactWindow": 200000` compacts at about 168k instead of the model default. Manual `/compact` runs had a median of 245k, well before where a 1M model auto-compacts by default. Pair it with `compact-guard` so a big read does not get compacted halfway.

## Develop

Each plugin lives in `plugins/<name>/`, listed in `.claude-plugin/marketplace.json`.

```sh
claude plugin validate .                    # the marketplace, each manifest and each mod's hooks
claude plugin test plugins/context-bar      # a mod's tests
node --test statusline plugins/compact-guard
claude --plugin-dir plugins/context-bar     # a session with your working copy loaded
```

`validate` warns that no `version` is set. That is on purpose: without one, each commit is a new version (see [Stay up to date](#stay-up-to-date)).
`--plugin-dir` loads the working copy over an installed copy of the same plugin, so you can try a change before you push it.
`.claude-plugin/types/` inside a mod is written by Claude Code when the mod loads, for `tsc` and your editor, and ignores itself in git.

### What a mod can draw in the footer

These limits were found the hard way on Claude Code 2.1.288. Start any footer or status line change from them:

- The permission mode badge (`⏵⏵ auto mode on`) belongs to the engine. A `PromptHint` hook only replaces the hint text after it, and cannot hide, shorten or move the badge.
- A multi-row `PromptHint` tree starts after the badge, and its width is unknowable. Mods cannot read the live permission mode, and the mode text in `e.props.hint` is scraped from the previous frame, so it lags. A row left-aligned under the badge cannot be done.
- The statusLine row, between the prompt and the badge, is the place for full-width content. No mod element reaches it, so a mod hands data to the statusLine command through a file. The statusLine's stdin has the live `model.display_name`, `effort.level` and `rate_limits` (the `five_hour` and `seven_day` windows), but no permission mode, no `/context` breakdown and none of the per-model weekly limits `/usage` lists. A mod sees the effort only per model request (`turn.step`). Each line the command prints is a row.

### Testing in a real terminal

When you drive `claude` in a pty to check the footer:

- Set `CLAUDE_CODE_NO_FLICKER=1`. A fullscreen session killed before it has stayed up for 10 seconds counts as a failed start. Two failed starts write `fullscreenAutoDisabled` to `~/.claude.json`, and every session on the machine falls back to the classic renderer.
- Keep `/model` and `/effort` out of the test, or restore the result afterwards: they write into your `~/.claude/settings.json`.

## License

[MIT No Attribution](LICENSE).
