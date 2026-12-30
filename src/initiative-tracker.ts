import type { EventRef } from 'obsidian';

export interface PartyRoster {
	name: string;
	playerNames: string[];
}

export interface ActiveNonPartyCombatant {
	name: string;
	number: number | null;
	hp: number | null;
	conditions: string[];
	note: string | null;
	statblockLink: string | null;
	sourcePath: string;
}

interface InitiativeTrackerBridge {
	plugin?: {
		data?: {
			parties?: unknown;
			players?: unknown;
			state?: unknown;
		};
		tracker?: {
			getOrderedCreatures?: () => unknown[];
			updateCreatures?: (...updates: InitiativeTrackerCreatureUpdate[]) => void;
		};
		updatePlayer?: (
			existing: Record<string, unknown>,
			player: Record<string, unknown>,
		) => Promise<void>;
	};
}

interface InitiativeTrackerCreatureUpdate {
	creature: unknown;
	change: {
		set_hp: number;
		set_max_hp: number;
		ac?: number;
	};
}

interface FantasyStatblocksBridge {
	isStatblockLink?: (link: string) => boolean;
	parseStatblockLink?: (link: string) => string;
	getCreatureFromBestiary?: (name: string) => unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function isUnknownArray(value: unknown): value is unknown[] {
	return Array.isArray(value);
}

declare global {
	interface Window {
		InitiativeTracker?: InitiativeTrackerBridge;
		FantasyStatblocks?: FantasyStatblocksBridge;
	}
}

declare module 'obsidian' {
	interface Workspace {
		on(
			name: 'initiative-tracker:save-state',
			callback: (state?: unknown) => void,
		): EventRef;
		on(
			name: 'initiative-tracker:unloaded',
			callback: () => void,
		): EventRef;
	}
}

export function getPartyRosters(): PartyRoster[] | null {
	const parties = window.InitiativeTracker?.plugin?.data?.parties;
	if (!Array.isArray(parties)) {
		return null;
	}

	const rosters: PartyRoster[] = [];
	for (const party of parties) {
		if (
			!isRecord(party) ||
			typeof party.name !== 'string' ||
			!Array.isArray(party.players)
		) {
			return null;
		}

		const playerNames: string[] = [];
		for (const playerName of party.players) {
			if (typeof playerName !== 'string') {
				return null;
			}
			playerNames.push(playerName);
		}
		rosters.push({ name: party.name, playerNames });
	}

	return rosters;
}

export function getActivePlayerName(state?: unknown): string | null {
	const combatState =
		state === undefined
			? window.InitiativeTracker?.plugin?.data?.state
			: state;
	if (
		!isRecord(combatState) ||
		combatState.state !== true ||
		!isUnknownArray(combatState.creatures)
	) {
		return null;
	}

	let activePlayerName: string | null = null;
	for (const creature of combatState.creatures) {
		if (
			!isRecord(creature) ||
			creature.player !== true ||
			creature.active !== true
		) {
			continue;
		}
		if (typeof creature.name !== 'string' || activePlayerName !== null) {
			return null;
		}
		activePlayerName = creature.name;
	}

	return activePlayerName;
}

export function getActiveNonPartyCombatant(
	playerNames: string[],
	state?: unknown,
): ActiveNonPartyCombatant | null {
	const combatState =
		state === undefined
			? window.InitiativeTracker?.plugin?.data?.state
			: state;
	if (
		!isRecord(combatState) ||
		combatState.state !== true ||
		!isUnknownArray(combatState.creatures)
	) {
		return null;
	}

	const partyNames = new Set(
		playerNames.map((playerName) => playerName.trim().toLowerCase()),
	);
	let activeCombatant: ActiveNonPartyCombatant | null = null;
	for (const creature of combatState.creatures) {
		if (!isRecord(creature) || creature.active !== true) {
			continue;
		}
		if (
			typeof creature.name !== 'string' ||
			creature.name.trim().length === 0 ||
			activeCombatant !== null
		) {
			return null;
		}
		if (partyNames.has(creature.name.trim().toLowerCase())) {
			return null;
		}
		activeCombatant = {
			name: creature.name,
			number:
				typeof creature.number === 'number' &&
				Number.isSafeInteger(creature.number)
					? creature.number
					: null,
			hp:
				typeof creature.currentHP === 'number' &&
				Number.isFinite(creature.currentHP)
					? creature.currentHP
					: null,
			conditions: Array.isArray(creature.status)
				? creature.status.flatMap((status) => {
						if (typeof status === 'string') {
							return [status];
						}
						if (isRecord(status) && typeof status.name === 'string') {
							return [status.name];
						}
						return [];
					})
				: [],
			note: typeof creature.note === 'string' ? creature.note : null,
			statblockLink:
				typeof creature['statblock-link'] === 'string'
					? creature['statblock-link']
					: null,
			sourcePath:
				typeof creature.path === 'string' && creature.path.length > 0
					? creature.path
					: '/',
		};
	}

	return activeCombatant;
}

export function isCombatActive(state?: unknown): boolean {
	const combatState =
		state === undefined
			? window.InitiativeTracker?.plugin?.data?.state
			: state;
	return isRecord(combatState) && combatState.state === true;
}

export function getPartyPlayersInInitiativeOrder(
	playerNames: string[],
	state?: unknown,
): string[] {
	const combatState =
		state === undefined
			? window.InitiativeTracker?.plugin?.data?.state
			: state;
	if (
		!isRecord(combatState) ||
		combatState.state !== true ||
		!isUnknownArray(combatState.creatures)
	) {
		return [...playerNames];
	}

	const combatOrder = new Map<
		string,
		{ initiative: number | null; index: number }
	>();
	combatState.creatures.forEach((creature, index) => {
		if (
			!isRecord(creature) ||
			creature.player !== true ||
			typeof creature.name !== 'string'
		) {
			return;
		}
		const key = creature.name.trim().toLowerCase();
		if (combatOrder.has(key)) {
			return;
		}
		combatOrder.set(key, {
			initiative:
				typeof creature.initiative === 'number' &&
				Number.isFinite(creature.initiative)
					? creature.initiative
					: null,
			index,
		});
	});

	return playerNames
		.map((name, partyIndex) => ({
			name,
			partyIndex,
			order: combatOrder.get(name.trim().toLowerCase()),
		}))
		.sort((left, right) => {
			if (left.order && right.order) {
				if (
					left.order.initiative !== null &&
					right.order.initiative !== null &&
					left.order.initiative !== right.order.initiative
				) {
					return right.order.initiative - left.order.initiative;
				}
				return left.order.index - right.order.index;
			}
			if (left.order) {
				return -1;
			}
			if (right.order) {
				return 1;
			}
			return left.partyIndex - right.partyIndex;
		})
		.map(({ name }) => name);
}

export function getNextPartyPlayerName(
	playerNames: string[],
	state?: unknown,
): string | null {
	const combatState =
		state === undefined
			? window.InitiativeTracker?.plugin?.data?.state
			: state;
	if (
		!isRecord(combatState) ||
		combatState.state !== true ||
		!isUnknownArray(combatState.creatures) ||
		combatState.creatures.length === 0
	) {
		return null;
	}

	const activeIndex = combatState.creatures.findIndex(
		(creature) => isRecord(creature) && creature.active === true,
	);
	if (activeIndex < 0) {
		return null;
	}

	const partyNames = new Set(
		playerNames.map((playerName) => playerName.trim().toLowerCase()),
	);
	for (let offset = 1; offset <= combatState.creatures.length; offset += 1) {
		const creature =
			combatState.creatures[
				(activeIndex + offset) % combatState.creatures.length
			];
		if (
			isRecord(creature) &&
			creature.player === true &&
			typeof creature.name === 'string' &&
			partyNames.has(creature.name.trim().toLowerCase())
		) {
			return creature.name;
		}
	}
	return null;
}

export function getActiveTurnKey(state?: unknown): string | null {
	const combatState =
		state === undefined
			? window.InitiativeTracker?.plugin?.data?.state
			: state;
	if (
		!isRecord(combatState) ||
		combatState.state !== true ||
		!isUnknownArray(combatState.creatures)
	) {
		return null;
	}

	const activeIndex = combatState.creatures.findIndex(
		(creature) => isRecord(creature) && creature.active === true,
	);
	const activeCreature = combatState.creatures[activeIndex];
	if (
		activeIndex < 0 ||
		!isRecord(activeCreature) ||
		typeof activeCreature.name !== 'string'
	) {
		return null;
	}

	const identity =
		typeof activeCreature.id === 'string'
			? activeCreature.id
			: activeCreature.name;
	const round =
		typeof combatState.round === 'number' ? combatState.round : 0;
	return `${round}:${activeIndex}:${identity}`;
}
