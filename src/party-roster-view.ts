import { ItemView, WorkspaceLeaf } from 'obsidian';
import {
	getActivePlayerName,
	getNextPartyPlayerName,
	getPartyPlayersInInitiativeOrder,
	getPartyRosters,
} from './initiative-tracker';
import DdbInitiativePlugin from './main';
import type { CharacterHealth } from './settings';

export const PARTY_ROSTER_VIEW = 'ddb-initiative-party-roster';

export class PartyRosterView extends ItemView {
	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: DdbInitiativePlugin,
	) {
		super(leaf);
	}

	getViewType() {
		return PARTY_ROSTER_VIEW;
	}

	getDisplayText() {
		return 'Party roster';
	}

	getIcon() {
		return 'users';
	}

	async onOpen() {
		this.refresh();
	}

	refresh(combatState?: unknown) {
		renderPartyRoster(this.contentEl, this.plugin, combatState);
	}
}

export function renderPartyRoster(
	contentEl: HTMLElement,
	plugin: DdbInitiativePlugin,
	combatState?: unknown,
	showPartyName = true,
) {
	contentEl.empty();
	contentEl.addClass('ddb-initiative-roster');
	const activePlayerName = getActivePlayerName(combatState);

	const parties = getPartyRosters();
	if (!parties) {
		contentEl.createEl('p', {
			text: 'Enable or update initiative tracker to load party names.',
		});
		return;
	}

	const party = parties.find(
		(candidate) => candidate.name === plugin.settings.selectedParty,
	);
	if (!party) {
		contentEl.createEl('p', {
			text: 'Choose an available party in ddb initiative settings.',
		});
		return;
	}

	if (showPartyName) {
		contentEl.createEl('h2', { text: party.name });
	}
	if (party.playerNames.length === 0) {
		contentEl.createEl('p', { text: 'This party has no players.' });
		return;
	}

	const orderedPlayerNames = getPartyPlayersInInitiativeOrder(
		party.playerNames,
		combatState,
	);
	const nextPlayerName = getNextPartyPlayerName(
		party.playerNames,
		combatState,
	);
	const playerList = contentEl.createEl('ul');
	playerList.addClass('ddb-initiative-roster-list');
	if (!showPartyName) {
		playerList.addClass('ddb-initiative-roster-list-player-screen');
		playerList.style.setProperty(
			'--ddb-initiative-player-count',
			String(orderedPlayerNames.length),
		);
	}
	for (const playerName of orderedPlayerNames) {
		const playerItem = playerList.createEl('li');
		playerItem.addClass('ddb-initiative-roster-player');
		const isActivePlayer = playerName === activePlayerName;
		const isNextPlayer =
			playerName.trim().toLowerCase() !==
				activePlayerName?.trim().toLowerCase() &&
			playerName.trim().toLowerCase() ===
			nextPlayerName?.trim().toLowerCase();
		if (isActivePlayer) {
			playerItem.addClass('ddb-initiative-roster-player-active');
		}
		if (isNextPlayer) {
			playerItem.addClass('ddb-initiative-roster-player-next');
		}
		const imageUrl =
			plugin.settings.portraitsByParty?.[party.name]?.[playerName];
		if (imageUrl) {
			playerItem.createEl('img', {
				attr: {
					src: imageUrl,
					alt: `${playerName} portrait`,
					loading: 'lazy',
				},
				cls: 'ddb-initiative-roster-portrait',
			});
		}
		if (isActivePlayer) {
			playerItem.createEl('strong', {
				text: playerName,
				cls: 'ddb-initiative-roster-name',
			});
		} else {
			playerItem.createSpan({
				text: playerName,
				cls: 'ddb-initiative-roster-name',
			});
		}

		const health: CharacterHealth | undefined =
			plugin.settings.healthByParty?.[party.name]?.[playerName];
		if (
			health &&
			Number.isFinite(health.current) &&
			Number.isFinite(health.max) &&
			health.current >= 0 &&
			health.max > 0
		) {
			const healthRatio = Math.min(1, health.current / health.max);
			const healthHue = Math.round(healthRatio ** 1.8 * 120);
			playerItem.createSpan({
				text: `${health.current} / ${health.max} HP`,
				cls: 'ddb-initiative-roster-hit-points',
			});
			const healthBar = playerItem.createEl('progress', {
				attr: {
					max: String(health.max),
					value: String(Math.min(health.current, health.max)),
					'aria-label': `${playerName} hit points`,
				},
				cls: 'ddb-initiative-roster-health-bar',
			});
			healthBar.style.setProperty(
				'--ddb-initiative-health-hue',
				String(healthHue),
			);
		}
	}
}
