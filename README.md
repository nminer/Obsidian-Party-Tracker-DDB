# DDB Initiative

DDB Initiative displays the names in a selected saved party from the Obsidian
Initiative Tracker plugin. During active combat, party members are ordered by
initiative (highest first), with ties following Initiative Tracker's current
order; party members not in combat follow them. The current player's name is
bolded and highlighted with a pulsing glow; the next party member in turn order
has a faint orange border. Names have a dark outline for contrast. Current/max
hit points and a health bar appear beneath each name; the bar transitions from
green at full health toward red as hit points decrease.
Recognized active conditions appear as icons above player portraits, using
conditions read from D&D Beyond, and above the active monster portrait, using
conditions from Initiative Tracker.
Health refreshes when the roster opens and when combat advances to another
turn. The roster opens in a separate Obsidian window, with circular portraits
above the names in a horizontally scrolling row.

## Use

1. Enable **Initiative Tracker**.
2. Open **Settings → DDB Initiative** and choose a saved party.
3. Select **Sign in to D&D Beyond** in plugin settings. Sign in in the normal
   Chrome or Edge window, wait for **My Campaigns** to load, then close that
   window. If portraits or hit points are needed while signed out, the plugin
   opens this sign-in window automatically; sign in, close it, then retry the
   requested sync.
4. Optionally run **Import D&D Beyond character portraits** to import portraits
   before combat. The plugin opens the isolated
   browser profile with debugging enabled, finds the campaign whose lowercase,
   hyphenated name matches the party, and imports matching character portraits.
   Use **Refresh all portraits** in plugin settings to fetch them again and
   replace saved images when matching portraits are found.
5. To display the overlay, open the **TTRPG Tools - Player Screen** window. The
   roster appears there automatically during combat. **Open party roster**
   remains available if you also want a separate roster window; it is not
   required for the Player Screen overlay.

The roster loads current/max hit points when opened and refreshes them when
Initiative Tracker advances to another turn. The plugin reuses its dedicated
D&D Beyond browser and opens a temporary background tab for each matched
character so their hit points are read in parallel. Those tabs are closed after
the refresh. Run **Refresh d&d beyond hit points** to sync them manually, or
run **Restart dedicated browser** and confirm to close and reopen the
dedicated browser if it becomes unresponsive. The restart command does not
close unrelated Chrome or Edge windows.

The plugin does not collect your password. Chrome or Edge stores its login
session in `.ddb-browser-profile` inside this plugin folder so later imports
can reuse it. That profile contains session data and may be included in vault
sync or backups. Close the dedicated browser before removing that folder to
clear the saved session. Portrait URLs are stored in the plugin's `data.json`.
If a normal sign-in window is still using the profile, close it manually before
starting or restarting the dedicated browser.

When **TTRPG Tools - Player Screen** is enabled and its screen window is open,
the party roster appears as an overlay at the top during combat and is removed
when combat ends. At combat start, portraits missing for party members are
imported automatically from the matching D&D Beyond campaign. This integration
uses the screen view's current internal view type because the plugin does not
expose a public overlay API; changes to that plugin may require updating the
integration.

When a non-party combatant's turn comes up, its name and linked statblock image
appear centered on the screen while the party lineup remains visible. The image
is read from the statblock note's `image` field or, if absent, its first
embedded image. Non-party combatants do not show a health bar.

## Development

Install dependencies with `npm install`. Use `npm run dev` while developing,
`npm run build` for a production build, and `npm run lint` to check the source.
The production build emits the unknown-player and unknown-monster JPEGs and
condition SVG icons next to `main.js`; include these files with `main.js` and
`manifest.json` when packaging a release.
