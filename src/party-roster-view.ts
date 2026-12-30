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
import blindedIcon from './Conditons/blinded.svg';
import charmedIcon from './Conditons/charmed.svg';
import deafenedIcon from './Conditons/deafened.svg';
import exhaustionIcon from './Conditons/exhaustion.svg';
import frightenedIcon from './Conditons/frightened.svg';
import grappledIcon from './Conditons/grappled.svg';
import incapacitatedIcon from './Conditons/incapacitated.svg';
import invisibleIcon from './Conditons/invisible.svg';
import paralyzedIcon from './Conditons/paralyzed.svg';
import petrifiedIcon from './Conditons/petrified.svg';
import poisonedIcon from './Conditons/poisoned.svg';
import proneIcon from './Conditons/prone.svg';
import restrainedIcon from './Conditons/restrained.svg';
import silencedIcon from './Conditons/silenced.svg';
import sleepIcon from './Conditons/sleep.svg';
import stunnedIcon from './Conditons/stunned.svg';
import unconsciousIcon from './Conditons/unconscious.svg';
import unknownMonsterImage from './unknow-monster.jpeg';
import unknownPlayerImage from './unknow-player.jpeg';

export const PARTY_ROSTER_VIEW = 'ddb-initiative-party-roster';

const conditionIcons: Record<string, string> = {
	blinded: blindedIcon,
	charmed: charmedIcon,
	deafened: deafenedIcon,
	exhaustion: exhaustionIcon,
	frightened: frightenedIcon,
	grappled: grappledIcon,
	incapacitated: incapacitatedIcon,
	invisible: invisibleIcon,
	paralyzed: paralyzedIcon,
	petrified: petrifiedIcon,
	poisoned: poisonedIcon,
	prone: proneIcon,
	restrained: restrainedIcon,
	silenced: silencedIcon,
	sleep: sleepIcon,
	stunned: stunnedIcon,
	unconscious: unconsciousIcon,
};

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
	const activePlayerName = getActivePlayerName(combatState);
	const parties = getPartyRosters();
	if (!parties) {
		contentEl.empty();
		contentEl.addClass('ddb-initiative-roster');
		contentEl.createEl('p', {
			text: 'Enable or update initiative tracker to load party names.',
		});
		return;
	}

	const party = parties.find(
		(candidate) => candidate.name === plugin.settings.selectedParty,
	);
	if (!party) {
		contentEl.empty();
		contentEl.addClass('ddb-initiative-roster');
		contentEl.createEl('p', {
			text: 'Choose an available party in ddb initiative settings.',
		});
		return;
	}

	if (showPartyName && party.playerNames.length === 0) {
		contentEl.empty();
		contentEl.addClass('ddb-initiative-roster');
		contentEl.createEl('h2', { text: party.name });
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
	const activeCombatant = showPartyName
		? null
		: getActiveNonPartyCombatant(party.playerNames, combatState);
	const existingList = contentEl.querySelector<HTMLUListElement>(
		'.ddb-initiative-roster-list',
	);
	if (
		existingList &&
		canUpdateRosterInPlace(
			existingList,
			party.name,
			orderedPlayerNames,
			showPartyName,
		)
	) {
		updateRosterInPlace(
			existingList,
			plugin,
			party.name,
			activePlayerName,
			nextPlayerName,
			isCombatActive(combatState),
		);
		if (!showPartyName) {
			updateActiveNonPartyCombatant(contentEl, plugin, activeCombatant);
		}
		return;
	}

	const existingPortraits = new Map<string, HTMLImageElement>();
	for (const image of Array.from(
		contentEl.querySelectorAll<HTMLImageElement>(
			'.ddb-initiative-roster-portrait',
		),
	)) {
		existingPortraits.set(image.alt, image);
	}
	contentEl.empty();
	contentEl.addClass('ddb-initiative-roster');
	if (showPartyName) {
		contentEl.createEl('h2', { text: party.name });
	}
	if (activeCombatant) {
		renderActiveNonPartyCombatant(contentEl, plugin, activeCombatant);
	}
	if (party.playerNames.length === 0) {
		return;
	}

	const playerList = contentEl.createEl('ul');
	playerList.addClass('ddb-initiative-roster-list');
	playerList.dataset.partyName = party.name;
	playerList.dataset.showPartyName = String(showPartyName);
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
		playerItem.dataset.playerName = playerName;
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
		const portraitAlt = `${playerName} portrait`;
		const existingPortrait = existingPortraits.get(portraitAlt);
		if (existingPortrait?.getAttribute('src') === imageUrl) {
			playerItem.appendChild(existingPortrait);
		} else {
			playerItem.createEl('img', {
				attr: {
					src: imageUrl,
					alt: portraitAlt,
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
		renderPlayerHealth(playerItem, playerName, health);
		renderConditionIcons(
			playerItem,
			plugin,
			getPlayerConditions(health),
		);
	}
}

function getPlayerConditions(health: CharacterHealth | undefined): string[] {
	const conditions = health?.conditions ?? [];
	return health && health.current <= 0
		? [...conditions, 'unconscious']
		: conditions;
}

function renderConditionIcons(
	container: HTMLElement,
	plugin: DdbInitiativePlugin,
	conditions: string[],
) {
	const normalizedConditions = Array.from(
		new Set(
			conditions
				.map(normalizeConditionName)
				.filter((condition): condition is string => condition !== null),
		),
	);
	let conditionContainer = container.querySelector<HTMLElement>(
		'.ddb-initiative-condition-icons',
	);
	if (normalizedConditions.length === 0) {
		conditionContainer?.remove();
		return;
	}
	const conditionsKey = JSON.stringify(normalizedConditions);
	if (conditionContainer?.dataset.conditions === conditionsKey) {
		return;
	}
	if (!conditionContainer) {
		conditionContainer = container.createDiv({
			cls: 'ddb-initiative-condition-icons',
		});
	}
	container.insertBefore(conditionContainer, container.firstChild);
	conditionContainer.dataset.conditions = conditionsKey;
	conditionContainer.empty();
	for (const condition of normalizedConditions) {
		const iconPath = conditionIcons[condition];
		if (!iconPath) {
			continue;
		}
		const label = `${condition.charAt(0).toUpperCase()}${condition.slice(1)}`;
		conditionContainer.createEl('img', {
			attr: {
				src: getBundledImageUrl(plugin, iconPath),
				alt: `${label} condition`,
				title: label,
			},
			cls: 'ddb-initiative-condition-icon',
		});
	}
}

function normalizeConditionName(value: string): string | null {
	const normalized = value.trim().toLowerCase();
	return (
		Object.keys(conditionIcons).find(
			(condition) =>
				normalized === condition ||
				new RegExp(`^${condition}(?:\\b|\\s|\\()`).test(normalized),
		) ?? null
	);
}

function canUpdateRosterInPlace(
	list: HTMLUListElement,
	partyName: string,
	playerNames: string[],
	showPartyName: boolean,
): boolean {
	if (
		list.dataset.partyName !== partyName ||
		list.dataset.showPartyName !== String(showPartyName)
	) {
		return false;
	}
	const playerItems = Array.from(
		list.querySelectorAll<HTMLLIElement>('.ddb-initiative-roster-player'),
	);
	return (
		playerItems.length === playerNames.length &&
		playerNames.every(
			(playerName, index) =>
				playerItems[index]?.dataset.playerName === playerName,
		)
	);
}

function updateRosterInPlace(
	list: HTMLUListElement,
	plugin: DdbInitiativePlugin,
	partyName: string,
	activePlayerName: string | null,
	nextPlayerName: string | null,
	combatActive: boolean,
) {
	list.classList.toggle(
		'ddb-initiative-roster-list-combat-active',
		combatActive,
	);
	for (const playerItem of Array.from(
		list.querySelectorAll<HTMLLIElement>('.ddb-initiative-roster-player'),
	)) {
		const playerName = playerItem.dataset.playerName;
		if (!playerName) {
			continue;
		}
		const isActivePlayer = playerName === activePlayerName;
		const isNextPlayer =
			playerName.trim().toLowerCase() !==
				activePlayerName?.trim().toLowerCase() &&
			playerName.trim().toLowerCase() ===
				nextPlayerName?.trim().toLowerCase();
		playerItem.classList.toggle(
			'ddb-initiative-roster-player-active',
			isActivePlayer,
		);
		playerItem.classList.toggle(
			'ddb-initiative-roster-player-next',
			isNextPlayer,
		);

		const nameElement = playerItem.querySelector<HTMLElement>(
			'.ddb-initiative-roster-name',
		);
		if (nameElement) {
			const expectedTag = isActivePlayer ? 'STRONG' : 'SPAN';
			if (nameElement.tagName !== expectedTag) {
				const replacement = playerItem.createEl(
					isActivePlayer ? 'strong' : 'span',
					{
						text: playerName,
						cls: nameElement.className,
					},
				);
				nameElement.replaceWith(replacement);
			} else {
				nameElement.textContent = playerName;
			}
		}

		const health = plugin.settings.healthByParty?.[partyName]?.[playerName];
		renderPlayerHealth(playerItem, playerName, health);
		renderConditionIcons(
			playerItem,
			plugin,
			getPlayerConditions(health),
		);
	}
}

function renderPlayerHealth(
	playerItem: HTMLLIElement,
	playerName: string,
	health: CharacterHealth | undefined,
) {
	const validHealth =
		health &&
		Number.isFinite(health.current) &&
		Number.isFinite(health.max) &&
		health.current >= 0 &&
		health.max > 0;
	const hitPoints = playerItem.querySelector<HTMLElement>(
		'.ddb-initiative-roster-hit-points',
	);
	const healthBar = playerItem.querySelector<HTMLProgressElement>(
		'.ddb-initiative-roster-health-bar',
	);
	if (!validHealth) {
		hitPoints?.remove();
		healthBar?.remove();
		return;
	}

	const healthRatio = Math.min(1, health.current / health.max);
	const healthHue = Math.round(healthRatio ** 1.8 * 120);
	if (hitPoints) {
		hitPoints.textContent = `${health.current} / ${health.max} HP`;
	} else {
		playerItem.createSpan({
			text: `${health.current} / ${health.max} HP`,
			cls: 'ddb-initiative-roster-hit-points',
		});
	}

	if (healthBar) {
		healthBar.max = health.max;
		healthBar.value = Math.min(health.current, health.max);
		healthBar.setAttribute('aria-label', `${playerName} hit points`);
		healthBar.style.setProperty(
			'--ddb-initiative-health-hue',
			String(healthHue),
		);
	} else {
		const newHealthBar = playerItem.createEl('progress', {
			attr: {
				max: String(health.max),
				value: String(Math.min(health.current, health.max)),
				'aria-label': `${playerName} hit points`,
			},
			cls: 'ddb-initiative-roster-health-bar',
		});
		newHealthBar.style.setProperty(
			'--ddb-initiative-health-hue',
			String(healthHue),
		);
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
	card.dataset.combatantKey = getNonPartyCombatantKey(combatant);
	updateNonPartyCombatantCard(card, plugin, combatant);
}

function updateActiveNonPartyCombatant(
	contentEl: HTMLElement,
	plugin: DdbInitiativePlugin,
	combatant: ActiveNonPartyCombatant | null,
) {
	const existingCard = contentEl.querySelector<HTMLElement>(
		'.ddb-initiative-active-non-party-combatant',
	);
	if (!combatant) {
		existingCard?.remove();
		return;
	}
	if (existingCard?.dataset.combatantKey === getNonPartyCombatantKey(combatant)) {
		existingCard.classList.toggle(
			'ddb-initiative-active-non-party-combatant-dead',
			combatant.hp !== null && combatant.hp <= 0,
		);
		renderConditionIcons(existingCard, plugin, combatant.conditions);
		return;
	}
	existingCard?.remove();
	renderActiveNonPartyCombatant(contentEl, plugin, combatant);
}

function getNonPartyCombatantKey(combatant: ActiveNonPartyCombatant): string {
	return JSON.stringify([
		combatant.name,
		combatant.number,
		combatant.note,
		combatant.statblockLink,
		combatant.sourcePath,
	]);
}

function updateNonPartyCombatantCard(
	card: HTMLElement,
	plugin: DdbInitiativePlugin,
	combatant: ActiveNonPartyCombatant,
) {
	if (combatant.hp !== null && combatant.hp <= 0) {
		card.addClass('ddb-initiative-active-non-party-combatant-dead');
	}
	renderConditionIcons(card, plugin, combatant.conditions);
	const displayName =
		combatant.number !== null && combatant.number > 0
			? `${combatant.name}(${combatant.number})`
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
