import { Modal, Notice, Plugin, Setting } from 'obsidian';
import { DdbAutomator } from './ddb-automator';
import { getActiveTurnKey, getPartyRosters } from './initiative-tracker';
import { PartyRosterView, PARTY_ROSTER_VIEW } from './party-roster-view';
import {
	DEFAULT_SETTINGS,
	DdbInitiativeSettings,
	DdbInitiativeSettingTab,
} from './settings';

export default class DdbInitiativePlugin extends Plugin {
	settings!: DdbInitiativeSettings;
	private ddbAutomator!: DdbAutomator;
	private lastHealthTurnKey: string | null = null;
	private healthRefreshRunning = false;
	private healthErrorNoticeShown = false;

	async onload() {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			(await this.loadData()) as Partial<DdbInitiativeSettings>,
		);
		this.ddbAutomator = new DdbAutomator(this);
		this.register(() => this.ddbAutomator.close());

		this.registerView(
			PARTY_ROSTER_VIEW,
			(leaf) => new PartyRosterView(leaf, this),
		);
		this.registerEvent(
			this.app.workspace.on(
				'initiative-tracker:save-state',
				(state) => {
					for (const leaf of this.app.workspace.getLeavesOfType(
						PARTY_ROSTER_VIEW,
					)) {
						if (leaf.view instanceof PartyRosterView) {
							leaf.view.refresh(state);
						}
					}
					const turnKey = getActiveTurnKey(state);
					if (turnKey !== this.lastHealthTurnKey) {
						this.lastHealthTurnKey = turnKey;
						if (
							turnKey &&
							this.app.workspace.getLeavesOfType(PARTY_ROSTER_VIEW).length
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
				for (const leaf of this.app.workspace.getLeavesOfType(
					PARTY_ROSTER_VIEW,
				)) {
					if (leaf.view instanceof PartyRosterView) {
						leaf.view.refresh(null);
					}
				}
			}),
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
			callback: () => this.importDdbPortraits(),
		});
		this.addCommand({
			id: 'sign-in-dnd-beyond',
			name: 'Sign in to D&D Beyond',
			callback: () => {
				this.ddbAutomator.openLoginBrowser();
			},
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
	}

	async saveSettings() {
		await this.saveData(this.settings);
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

	private async importDdbPortraits() {
		const parties = getPartyRosters();
		const party = parties?.find(
			(candidate) => candidate.name === this.settings.selectedParty,
		);
		if (!party) {
			new Notice('Choose an available initiative tracker party first.');
			return;
		}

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
			this.requestPartyHealthRefresh();
		} catch (error) {
			console.error('DDB Initiative could not import D&D Beyond portraits.', error);
			const message =
				error instanceof Error ? error.message : 'Unknown browser error.';
			new Notice(`Could not import D&D Beyond portraits: ${message}`);
		}
	}

	private requestPartyHealthRefresh() {
		if (this.healthRefreshRunning) {
			return;
		}

		this.healthRefreshRunning = true;
		void this.refreshPartyHealth().finally(() => {
			this.healthRefreshRunning = false;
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
			const result = await this.ddbAutomator.getCharacterHealth(
				party.name,
				party.playerNames,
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
