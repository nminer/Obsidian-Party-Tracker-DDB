import {
	ItemView,
	normalizePath,
	parseLinktext,
	TFile,
	WorkspaceLeaf,
} from 'obsidian';
import {
	type ActiveNonPartyCombatant,
	getActiveNonPartyCombatant,
	getActivePlayerName,
	getNextPartyPlayerName,
	getPartyPlayersInInitiativeOrder,
	getPartyRosters,
	isCombatActive,
} from './initiative-tracker';
import DdbInitiativePlugin from './main';
import type { CharacterHealth } from './settings';
import unknownMonsterImage from './unknow-monster.jpeg';
import unknownPlayerImage from './unknow-player.jpeg';

export const PARTY_ROSTER_VIEW = 'ddb-initiative-party-roster';

const statblockPathsByName = new WeakMap<
	DdbInitiativePlugin,
	Map<string, string>
>();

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
	if (showPartyName && party.playerNames.length === 0) {
		contentEl.createEl('p', { text: 'This party has no players.' });
		return;
	}

	if (!showPartyName) {
		const activeCombatant = getActiveNonPartyCombatant(
			party.playerNames,
			combatState,
		);
		if (activeCombatant) {
			renderActiveNonPartyCombatant(contentEl, plugin, activeCombatant);
		}
	}

	if (party.playerNames.length === 0) {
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
	if (isCombatActive(combatState)) {
		playerList.addClass('ddb-initiative-roster-list-combat-active');
	}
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
			plugin.settings.portraitsByParty?.[party.name]?.[playerName] ||
			getBundledImageUrl(plugin, unknownPlayerImage);
		playerItem.createEl('img', {
			attr: {
				src: imageUrl,
				alt: `${playerName} portrait`,
				loading: 'lazy',
			},
			cls: 'ddb-initiative-roster-portrait',
		});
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

function renderActiveNonPartyCombatant(
	contentEl: HTMLElement,
	plugin: DdbInitiativePlugin,
	combatant: ActiveNonPartyCombatant,
) {
	const card = contentEl.createDiv({
		cls: 'ddb-initiative-active-non-party-combatant',
	});
	if (combatant.hp !== null && combatant.hp <= 0) {
		card.addClass('ddb-initiative-active-non-party-combatant-dead');
	}
	const displayName =
		combatant.number !== null && combatant.number > 0
			? `${combatant.name}(${combatant.number + 1})`
			: combatant.name;
	const imageUrl =
		getStatblockImageUrl(plugin, combatant) ??
		getBundledImageUrl(plugin, unknownMonsterImage);
	card.createEl('img', {
		attr: {
			src: imageUrl,
			alt: `${combatant.name} statblock image`,
		},
		cls: 'ddb-initiative-active-non-party-combatant-image',
	});
	card.createEl('strong', {
		text: displayName,
		cls: 'ddb-initiative-active-non-party-combatant-name',
	});
}

function getBundledImageUrl(
	plugin: DdbInitiativePlugin,
	assetPath: string,
): string {
	const pluginDirectory =
		plugin.manifest.dir ??
		`${plugin.app.vault.configDir}/plugins/${plugin.manifest.id}`;
	return plugin.app.vault.adapter.getResourcePath(
		normalizePath(`${pluginDirectory}/${assetPath}`),
	);
}

function getStatblockImageUrl(
	plugin: DdbInitiativePlugin,
	combatant: ActiveNonPartyCombatant,
): string | null {
	const statblockReferences = [
		combatant.statblockLink,
		combatant.note,
	].filter((reference): reference is string => Boolean(reference));
	for (const reference of statblockReferences) {
		const normalizedReference = normalizeStatblockReference(reference);
		const { path } = parseLinktext(normalizedReference);
		const statblockFile = plugin.app.metadataCache.getFirstLinkpathDest(
			path,
			combatant.sourcePath,
		);
		if (statblockFile) {
			const imageUrl = getImageUrlFromStatblock(plugin, statblockFile);
			if (imageUrl) {
				return imageUrl;
			}
		}
	}

	const namedStatblock = findStatblockByName(plugin, combatant.name);
	if (namedStatblock) {
		const imageUrl = getImageUrlFromStatblock(plugin, namedStatblock);
		if (imageUrl) {
			return imageUrl;
		}
	}

	const bestiaryCreature =
		window.FantasyStatblocks?.getCreatureFromBestiary?.(combatant.name);
	if (
		typeof bestiaryCreature === 'object' &&
		bestiaryCreature !== null &&
		'image' in bestiaryCreature
	) {
		const imageReference = getImageReference(bestiaryCreature.image);
		if (imageReference) {
			return resolveImageReference(
				plugin,
				imageReference,
				combatant.sourcePath,
			);
		}
	}

	return null;
}

function findStatblockByName(
	plugin: DdbInitiativePlugin,
	name: string,
): TFile | null {
	const normalizedName = name.trim().toLowerCase();
	let cachedPaths = statblockPathsByName.get(plugin);
	if (!cachedPaths) {
		cachedPaths = new Map();
		statblockPathsByName.set(plugin, cachedPaths);
	}

	const cachedPath = cachedPaths.get(normalizedName);
	if (cachedPath) {
		const cachedFile = plugin.app.vault.getAbstractFileByPath(cachedPath);
		if (cachedFile instanceof TFile) {
			const cachedName: unknown = plugin.app.metadataCache
				.getFileCache(cachedFile)
				?.frontmatter?.name;
			if (
				typeof cachedName === 'string' &&
				cachedName.trim().toLowerCase() === normalizedName
			) {
				return cachedFile;
			}
		}
		cachedPaths.delete(normalizedName);
	}

	const statblockFile = plugin.app.vault
		.getMarkdownFiles()
		.find((file) => {
			const frontmatterName: unknown =
				plugin.app.metadataCache.getFileCache(file)?.frontmatter?.name;
			return (
				typeof frontmatterName === 'string' &&
				frontmatterName.trim().toLowerCase() === normalizedName
			);
		});
	if (statblockFile) {
		cachedPaths.set(normalizedName, statblockFile.path);
	}
	return statblockFile ?? null;
}

function getImageUrlFromStatblock(
	plugin: DdbInitiativePlugin,
	statblockFile: TFile,
): string | null {
	const cache = plugin.app.metadataCache.getFileCache(statblockFile);
	const imageReference =
		getImageReference(cache?.frontmatter?.image) ??
		getImageReference(cache?.embeds?.[0]?.link);
	return imageReference
		? resolveImageReference(plugin, imageReference, statblockFile.path)
		: null;
}

function normalizeStatblockReference(reference: string): string {
	const fantasyStatblocks = window.FantasyStatblocks;
	const normalizedReference =
		fantasyStatblocks?.isStatblockLink?.(reference) &&
		fantasyStatblocks.parseStatblockLink
			? fantasyStatblocks.parseStatblockLink(reference)
			: reference;
	return (
		normalizedReference.match(/\[.+?\]\((.+?)\)/)?.[1] ??
		normalizedReference.match(/\[\[(.+?)(?:\|.+?)?\]\]/)?.[1] ??
		normalizedReference
	);
}

function resolveImageReference(
	plugin: DdbInitiativePlugin,
	imageReference: string,
	sourcePath: string,
): string | null {
	if (/^https?:\/\//i.test(imageReference)) {
		return imageReference;
	}

	const { path: imagePath } = parseLinktext(imageReference);
	const imageFile = plugin.app.metadataCache.getFirstLinkpathDest(
		imagePath,
		sourcePath,
	);
	return imageFile ? plugin.app.vault.getResourcePath(imageFile) : null;
}

function getImageReference(value: unknown): string | null {
	if (typeof value !== 'string') {
		return null;
	}

	const normalizedValue = value.trim().replace(/^!/, '');
	const imageReference =
		normalizedValue.match(/^\[.*?\]\((.+?)\)$/)?.[1] ??
		normalizedValue.match(/^\[\[(.+?)\]\]$/)?.[1] ??
		normalizedValue;
	return imageReference.length > 0 ? imageReference : null;
}
