import { Modal, Notice, Plugin, Setting, type WorkspaceLeaf } from 'obsidian';
import {
	DdbAutomator,
	type DdbCharacterHealth,
} from './ddb-automator';
import {
	getActiveTurnKey,
	getPartyRosters,
	isCombatActive,
} from './initiative-tracker';
import {
	PartyRosterView,
	PARTY_ROSTER_VIEW,
	renderPartyRoster,
} from './party-roster-view';
import {
	DEFAULT_SETTINGS,
	DdbInitiativeSettings,
	DdbInitiativeSettingTab,
} from './settings';

const PLAYER_SCREEN_VIEW_TYPE = 'ttrpg-tools-screen-view';

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

export default class DdbInitiativePlugin extends Plugin {
	settings!: DdbInitiativeSettings;
	private ddbAutomator!: DdbAutomator;
	private lastHealthTurnKey: string | null = null;
	private healthRefreshRunning = false;
	private portraitImportRunning = false;
	private healthRefreshPending = false;
	private healthErrorNoticeShown = false;
	private armorClassNoticeShown = false;
	private trackerSyncNoticeShown = false;
	private readonly automaticPortraitImportAttempts = new Set<string>();
	private readonly playerScreenOverlays = new Map<WorkspaceLeaf, HTMLElement>();

	async onload() {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			(await this.loadData()) as Partial<DdbInitiativeSettings>,
		);
		this.ddbAutomator = new DdbAutomator(this);
		this.register(() => this.ddbAutomator.close());
		this.register(() => this.clearPlayerScreenOverlays());

		this.registerView(
			PARTY_ROSTER_VIEW,
			(leaf) => new PartyRosterView(leaf, this),
		);
		this.registerEvent(
			this.app.workspace.on(
				'initiative-tracker:save-state',
				(state) => {
					if (!isCombatActive(state)) {
						this.automaticPortraitImportAttempts.clear();
					}
					for (const leaf of this.app.workspace.getLeavesOfType(
						PARTY_ROSTER_VIEW,
					)) {
						if (leaf.view instanceof PartyRosterView) {
							leaf.view.refresh(state);
						}
					}
					this.refreshPlayerScreenOverlay(state);
					const turnKey = getActiveTurnKey(state);
					if (turnKey !== this.lastHealthTurnKey) {
						this.lastHealthTurnKey = turnKey;
						if (
							turnKey &&
							(this.app.workspace.getLeavesOfType(PARTY_ROSTER_VIEW).length ||
								this.playerScreenOverlays.size > 0)
						) {
							this.requestPartyHealthRefresh();
						}
					}
				},
			),
		);
		this.registerEvent(
			this.app.workspace.on('initiative-tracker:unloaded', () => {
				this.lastHealthTurnKey = null;
				this.automaticPortraitImportAttempts.clear();
				this.refreshPlayerScreenOverlay(null);
				for (const leaf of this.app.workspace.getLeavesOfType(
					PARTY_ROSTER_VIEW,
				)) {
					if (leaf.view instanceof PartyRosterView) {
						leaf.view.refresh(null);
					}
				}
			}),
		);
		this.registerEvent(
			this.app.workspace.on('layout-change', () =>
				this.refreshPlayerScreenOverlay(),
			),
		);
		this.addSettingTab(new DdbInitiativeSettingTab(this.app, this));

		this.addCommand({
			id: 'open-party-roster',
			name: 'Open party roster',
			callback: () => this.openPartyRoster(),
		});
		this.addCommand({
			id: 'import-ddb-portraits',
			name: 'Import d&d beyond character portraits',
			callback: () => this.refreshDdbPortraits(),
		});
		this.addCommand({
			id: 'sign-in-dnd-beyond',
			name: 'Sign in to D&D Beyond',
			callback: () => this.openDdbLoginBrowser(),
		});
		this.addCommand({
			id: 'refresh-ddb-health',
			name: 'Refresh d&d beyond hit points',
			callback: () => this.requestPartyHealthRefresh(),
		});
		this.addCommand({
			id: 'restart-ddb-browser',
			name: 'Restart dedicated browser',
			callback: () =>
				new RestartBrowserConfirmationModal(this.app, () =>
					this.restartDdbBrowser(),
				).open(),
		});
		this.refreshPlayerScreenOverlay();
	}

	async saveSettings() {
		await this.saveData(this.settings);
		this.refreshPlayerScreenOverlay();
	}

	async openDdbLoginBrowser() {
		if (this.portraitImportRunning || this.healthRefreshRunning) {
			new Notice('A browser sync is already running. Try again when it finishes.');
			return;
		}
		try {
			await this.ddbAutomator.openLoginBrowser();
		} catch (error) {
			console.error('DDB Initiative could not open D&D Beyond sign-in.', error);
			const message =
				error instanceof Error ? error.message : 'Unknown browser error.';
			new Notice(`Could not open D&D Beyond sign-in: ${message}`);
		}
	}

	private refreshPlayerScreenOverlay(combatState?: unknown) {
		const screenLeaves = this.app.workspace.getLeavesOfType(
			PLAYER_SCREEN_VIEW_TYPE,
		);
		const screenLeafSet = new Set(screenLeaves);
		const activeCombat = isCombatActive(combatState);

		for (const [leaf, overlay] of this.playerScreenOverlays) {
			if (
				!screenLeafSet.has(leaf) ||
				!overlay.isConnected ||
				overlay.parentElement !== leaf.view?.containerEl
			) {
				overlay.remove();
				this.playerScreenOverlays.delete(leaf);
			}
		}
		if (!activeCombat) {
			for (const leaf of screenLeaves) {
				leaf.view?.containerEl
					.querySelectorAll('.ddb-initiative-player-screen-overlay')
					.forEach((overlay) => overlay.remove());
			}
			for (const overlay of this.playerScreenOverlays.values()) {
				overlay.remove();
			}
			this.playerScreenOverlays.clear();
			return;
		}

		let overlayCreated = false;
		for (const leaf of screenLeaves) {
			const view = leaf.view;
			if (!view) {
				continue;
			}
			const existingOverlays = Array.from(
				view.containerEl.querySelectorAll<HTMLElement>(
					'.ddb-initiative-player-screen-overlay',
				),
			);
			let overlay =
				this.playerScreenOverlays.get(leaf) ??
				existingOverlays.shift() ??
				null;
			for (const duplicate of existingOverlays) {
				if (duplicate !== overlay) {
					duplicate.remove();
				}
			}
			if (!overlay || overlay.parentElement !== view.containerEl) {
				overlay = view.containerEl.createDiv({
					cls: 'ddb-initiative-player-screen-overlay',
				});
				overlayCreated = true;
			}
			this.playerScreenOverlays.set(leaf, overlay);
			renderPartyRoster(overlay, this, combatState, false);
		}
		if (screenLeaves.length > 0) {
			const party = getPartyRosters()?.find(
				(candidate) => candidate.name === this.settings.selectedParty,
			);
			if (party) {
				this.requestMissingPortraitImport(party.name, party.playerNames);
			}
		}
		if (overlayCreated) {
			this.requestPartyHealthRefresh();
		}
	}

	private requestMissingPortraitImport(partyName: string, playerNames: string[]) {
		const savedPortraits = this.settings.portraitsByParty?.[partyName] ?? {};
		const missingNames = playerNames.filter(
			(playerName) => !savedPortraits[playerName],
		);
		if (
			missingNames.length === 0 ||
			this.portraitImportRunning ||
			this.healthRefreshRunning
		) {
			return;
		}

		const attemptKey = JSON.stringify([
			partyName,
			[...missingNames].sort((left, right) => left.localeCompare(right)),
		]);
		if (this.automaticPortraitImportAttempts.has(attemptKey)) {
			return;
		}
		this.automaticPortraitImportAttempts.add(attemptKey);
		this.portraitImportRunning = true;
		this.healthRefreshPending = true;
		void this.importMissingDdbPortraits(partyName, missingNames).finally(() =>
			this.finishPortraitImport(),
		);
	}

	private async importMissingDdbPortraits(
		partyName: string,
		playerNames: string[],
	) {
		try {
			const ddbPortraits =
				await this.ddbAutomator.getCharacterPortraits(partyName);
			const portraitsByName = new Map(
				ddbPortraits.map((portrait) => [
					portrait.name.trim().toLowerCase(),
					portrait.imageUrl,
				]),
			);
			const partyPortraits = {
				...(this.settings.portraitsByParty?.[partyName] ?? {}),
			};
			let importedCount = 0;
			for (const playerName of playerNames) {
				if (partyPortraits[playerName]) {
					continue;
				}
				const imageUrl = portraitsByName.get(playerName.trim().toLowerCase());
				if (imageUrl) {
					partyPortraits[playerName] = imageUrl;
					importedCount += 1;
				}
			}

			if (importedCount === 0) {
				new Notice(
					`No D&D Beyond portraits matched new party members: ${playerNames.join(', ')}.`,
				);
				return;
			}

			this.settings.portraitsByParty = {
				...this.settings.portraitsByParty,
				[partyName]: partyPortraits,
			};
			await this.saveSettings();
			for (const leaf of this.app.workspace.getLeavesOfType(
				PARTY_ROSTER_VIEW,
			)) {
				if (leaf.view instanceof PartyRosterView) {
					leaf.view.refresh();
				}
			}
			new Notice(
				`Automatically imported portraits for ${importedCount} new party member${importedCount === 1 ? '' : 's'}.`,
			);
		} catch (error) {
			console.error(
				'DDB Initiative could not automatically import missing portraits.',
				error,
			);
			const message =
				error instanceof Error ? error.message : 'Unknown browser error.';
			new Notice(`Could not automatically import portraits: ${message}`);
		}
	}

	private finishPortraitImport() {
		this.portraitImportRunning = false;
		this.refreshPlayerScreenOverlay();
		if (!this.healthRefreshPending || this.portraitImportRunning) {
			return;
		}

		this.healthRefreshPending = false;
		if (
			isCombatActive() &&
			(this.playerScreenOverlays.size > 0 ||
				this.app.workspace.getLeavesOfType(PARTY_ROSTER_VIEW).length > 0)
		) {
			this.requestPartyHealthRefresh();
		}
	}

	private clearPlayerScreenOverlays() {
		for (const overlay of this.playerScreenOverlays.values()) {
			overlay.remove();
		}
		this.playerScreenOverlays.clear();
	}

	private async openPartyRoster() {
		const parties = getPartyRosters();
		if (!parties) {
			new Notice(
				'Enable or update initiative tracker before opening a party roster.',
			);
			return;
		}

		if (!parties.some((party) => party.name === this.settings.selectedParty)) {
			new Notice('Choose an available party in ddb initiative settings.');
			return;
		}

		const existingLeaf =
			this.app.workspace.getLeavesOfType(PARTY_ROSTER_VIEW)[0];
		const leaf = existingLeaf ?? this.app.workspace.getLeaf('window');
		await leaf.setViewState({ type: PARTY_ROSTER_VIEW, active: true });
		await this.app.workspace.revealLeaf(leaf);

		if (leaf.view instanceof PartyRosterView) {
			leaf.view.refresh();
		}
		this.requestPartyHealthRefresh();
	}

	async refreshDdbPortraits() {
		const parties = getPartyRosters();
		const party = parties?.find(
			(candidate) => candidate.name === this.settings.selectedParty,
		);
		if (!party) {
			new Notice('Choose an available initiative tracker party first.');
			return;
		}
		if (this.portraitImportRunning || this.healthRefreshRunning) {
			new Notice('A browser sync is already running. Try again when it finishes.');
			return;
		}

		this.portraitImportRunning = true;
		let importedPortraits = false;
		try {
			const ddbPortraits = await this.ddbAutomator.getCharacterPortraits(
				party.name,
			);
			const portraitsByName = new Map(
				ddbPortraits.map((portrait) => [
					portrait.name.trim().toLowerCase(),
					portrait.imageUrl,
				]),
			);
			const partyPortraits = {
				...(this.settings.portraitsByParty?.[party.name] ?? {}),
			};
			let importedCount = 0;
			for (const playerName of party.playerNames) {
				const imageUrl = portraitsByName.get(playerName.trim().toLowerCase());
				if (imageUrl) {
					partyPortraits[playerName] = imageUrl;
					importedCount += 1;
				}
			}

			if (importedCount === 0) {
				new Notice(
					'No d&d beyond character names matched the selected party.',
				);
				return;
			}

			this.settings.portraitsByParty = {
				...this.settings.portraitsByParty,
				[party.name]: partyPortraits,
			};
			await this.saveSettings();
			importedPortraits = true;
			for (const leaf of this.app.workspace.getLeavesOfType(
				PARTY_ROSTER_VIEW,
			)) {
				if (leaf.view instanceof PartyRosterView) {
					leaf.view.refresh();
				}
			}
			new Notice(
				`Imported portraits for ${importedCount} of ${party.playerNames.length} party members.`,
			);
		} catch (error) {
			console.error('DDB Initiative could not import D&D Beyond portraits.', error);
			const message =
				error instanceof Error ? error.message : 'Unknown browser error.';
			new Notice(`Could not import D&D Beyond portraits: ${message}`);
		} finally {
			this.portraitImportRunning = false;
			this.refreshPlayerScreenOverlay();
			if (importedPortraits) {
				this.requestPartyHealthRefresh();
			}
		}
	}

	private requestPartyHealthRefresh() {
		if (this.healthRefreshRunning) {
			return;
		}
		if (this.portraitImportRunning) {
			this.healthRefreshPending = true;
			return;
		}

		this.healthRefreshRunning = true;
		void this.refreshPartyHealth().finally(() => {
			this.healthRefreshRunning = false;
			this.refreshPlayerScreenOverlay();
		});
	}

	private async refreshPartyHealth() {
		const party = getPartyRosters()?.find(
			(candidate) => candidate.name === this.settings.selectedParty,
		);
		if (!party) {
			return;
		}

		try {
			const fallbackMaxByName: Record<string, number> = {};
			for (const [playerName, health] of Object.entries(
				this.settings.healthByParty?.[party.name] ?? {},
			)) {
				if (Number.isFinite(health.max) && health.max > 0) {
					fallbackMaxByName[playerName] = health.max;
				}
			}
			const result = await this.ddbAutomator.getCharacterHealth(
				party.name,
				party.playerNames,
				fallbackMaxByName,
			);
			const currentPartyHealth = {
				...(this.settings.healthByParty?.[party.name] ?? {}),
				...result.healthByName,
			};
			this.settings.healthByParty = {
				...(this.settings.healthByParty ?? {}),
				[party.name]: currentPartyHealth,
			};
			await this.saveSettings();
			this.healthErrorNoticeShown = false;

			const missingArmorClassNames = Object.entries(result.healthByName)
				.filter(([, health]) => health.ac === undefined)
				.map(([playerName]) => playerName);
			if (missingArmorClassNames.length > 0) {
				if (!this.armorClassNoticeShown) {
					new Notice(
						`Could not find D&D Beyond AC for: ${missingArmorClassNames.join(', ')}.`,
					);
					this.armorClassNoticeShown = true;
				}
			} else {
				this.armorClassNoticeShown = false;
			}

			try {
				const missingTrackerPlayers =
					await this.syncInitiativeTrackerStats(
						party.playerNames,
						result.healthByName,
					);
				if (missingTrackerPlayers.length > 0) {
					if (!this.trackerSyncNoticeShown) {
						new Notice(
							`Could not find Initiative Tracker player data for: ${missingTrackerPlayers.join(', ')}.`,
						);
						this.trackerSyncNoticeShown = true;
					}
				} else {
					this.trackerSyncNoticeShown = false;
				}
			} catch (error) {
				console.error(
					'DDB Initiative could not sync D&D Beyond stats to Initiative Tracker.',
					error,
				);
				if (!this.trackerSyncNoticeShown) {
					const message =
						error instanceof Error ? error.message : 'Unknown tracker error.';
					new Notice(`Could not update Initiative Tracker stats: ${message}`);
					this.trackerSyncNoticeShown = true;
				}
			}

			for (const leaf of this.app.workspace.getLeavesOfType(
				PARTY_ROSTER_VIEW,
			)) {
				if (leaf.view instanceof PartyRosterView) {
					leaf.view.refresh();
				}
			}
			if (result.missingNames.length > 0) {
				new Notice(
					`Could not find D&D Beyond hit points for: ${result.missingNames.join(', ')}.`,
				);
			}
		} catch (error) {
			console.error('DDB Initiative could not refresh D&D Beyond hit points.', error);
			if (!this.healthErrorNoticeShown) {
				const message =
					error instanceof Error ? error.message : 'Unknown browser error.';
				new Notice(`Could not refresh D&D Beyond hit points: ${message}`);
				this.healthErrorNoticeShown = true;
			}
		}
	}

	private async syncInitiativeTrackerStats(
		playerNames: string[],
		healthByName: Record<string, DdbCharacterHealth>,
	): Promise<string[]> {
		const trackerPlugin = window.InitiativeTracker?.plugin;
		if (!trackerPlugin) {
			throw new Error('Initiative Tracker is unavailable.');
		}

		const playerRecords = trackerPlugin.data?.players;
		if (!Array.isArray(playerRecords)) {
			throw new Error('Initiative Tracker player data is unavailable.');
		}

		const healthByNormalizedName = new Map(
			Object.entries(healthByName).map(([name, health]) => [
				name.trim().toLowerCase(),
				health,
			]),
		);
		const profileUpdates: Array<{
			existing: Record<string, unknown>;
			updated: Record<string, unknown>;
		}> = [];
		const missingTrackerPlayers: string[] = [];

		for (const playerName of playerNames) {
			const health = healthByNormalizedName.get(
				playerName.trim().toLowerCase(),
			);
			if (!health) {
				continue;
			}
			const playerRecord = playerRecords.find(
				(record): record is Record<string, unknown> =>
					isRecord(record) &&
					typeof record.name === 'string' &&
					record.name.trim().toLowerCase() ===
						playerName.trim().toLowerCase(),
			);
			if (!playerRecord) {
				missingTrackerPlayers.push(playerName);
				continue;
			}

			const updatedRecord: Record<string, unknown> = {
				...playerRecord,
				hp: health.max,
			};
			if (health.ac !== undefined) {
				updatedRecord.ac = health.ac;
			}
			profileUpdates.push({
				existing: playerRecord,
				updated: updatedRecord,
			});
		}

		if (profileUpdates.length > 0) {
			if (!trackerPlugin.updatePlayer) {
				throw new Error(
					'This Initiative Tracker version cannot update saved player data.',
				);
			}
			for (const update of profileUpdates) {
				await trackerPlugin.updatePlayer(update.existing, update.updated);
			}
		}

		if (isCombatActive()) {
			const tracker = trackerPlugin.tracker;
			if (!tracker?.getOrderedCreatures || !tracker.updateCreatures) {
				throw new Error(
					'This Initiative Tracker version cannot update active combat stats.',
				);
			}

			const combatantUpdates = tracker
				.getOrderedCreatures()
				.flatMap((creature) => {
					if (
						!isRecord(creature) ||
						creature.player !== true ||
						typeof creature.name !== 'string'
					) {
						return [];
					}
					const health = healthByNormalizedName.get(
						creature.name.trim().toLowerCase(),
					);
					if (!health) {
						return [];
					}
					return [
						{
							creature,
							change: {
								set_hp: health.current,
								set_max_hp: health.max,
								...(health.ac !== undefined ? { ac: health.ac } : {}),
							},
						},
					];
				});
			if (combatantUpdates.length > 0) {
				tracker.updateCreatures(...combatantUpdates);
			}
		}

		return missingTrackerPlayers;
	}

	private async restartDdbBrowser() {
		try {
			await this.ddbAutomator.restartBrowser();
			new Notice('The dedicated browser was restarted.');
		} catch (error) {
			console.error('DDB Initiative could not restart the D&D Beyond browser.', error);
			const message =
				error instanceof Error ? error.message : 'Unknown browser error.';
			new Notice(`Could not restart the dedicated browser: ${message}`);
		}
	}
}

class RestartBrowserConfirmationModal extends Modal {
	constructor(
		app: DdbInitiativePlugin['app'],
		private readonly onConfirm: () => Promise<void>,
	) {
		super(app);
	}

	onOpen() {
		this.contentEl.createEl('h2', {
			text: 'Restart dedicated browser',
		});
		this.contentEl.createEl('p', {
			text: 'This closes and reopens the dedicated browser used by this plugin. Any open tabs in that browser will close.',
		});
		new Setting(this.contentEl)
			.addButton((button) =>
				button.setButtonText('Cancel').onClick(() => this.close()),
			)
			.addButton((button) =>
				button
					.setButtonText('Restart browser')
					.setCta()
					.onClick(() => {
						this.close();
						void this.onConfirm();
					}),
			);
	}

	onClose() {
		this.contentEl.empty();
	}
}
