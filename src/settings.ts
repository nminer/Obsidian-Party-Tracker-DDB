import { App, PluginSettingTab, Setting } from 'obsidian';
import { getPartyRosters } from './initiative-tracker';
import DdbInitiativePlugin from './main';

export interface DdbInitiativeSettings {
	selectedParty: string;
	portraitsByParty: Record<string, Record<string, string>>;
	healthByParty: Record<string, Record<string, CharacterHealth>>;
}

export interface CharacterHealth {
	current: number;
	max: number;
	ac?: number;
	conditions?: string[];
}

export const DEFAULT_SETTINGS: DdbInitiativeSettings = {
	selectedParty: '',
	portraitsByParty: {},
	healthByParty: {},
};

export class DdbInitiativeSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: DdbInitiativePlugin,
	) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		const parties = getPartyRosters();
		const description =
			parties === null
				? 'Enable Initiative Tracker to choose a saved party.'
				: parties.length === 0
					? 'Create a party in Initiative Tracker before choosing one.'
					: 'Choose which saved party to display.';

		new Setting(containerEl)
			.setName('Initiative tracker party')
			.setDesc(description)
			.addDropdown((dropdown) => {
				dropdown.addOption(
					'',
					parties?.length ? 'Select a party' : 'No parties available',
				);
				for (const party of parties ?? []) {
					dropdown.addOption(party.name, party.name);
				}

				const selectedParty = this.plugin.settings.selectedParty;
				if (
					selectedParty &&
					!parties?.some((party) => party.name === selectedParty)
				) {
					dropdown.addOption(
						selectedParty,
						`${selectedParty} (unavailable)`,
					);
				}
				dropdown.setValue(selectedParty);
				dropdown.setDisabled(!parties?.length);
				dropdown.onChange(async (value) => {
					this.plugin.settings.selectedParty = value;
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName('D&D Beyond account')
			.setDesc(
				'Sign in or refresh the saved D&D Beyond session used for portraits and hit points.',
			)
			.addButton((button) =>
				button
					.setButtonText('Sign in to D&D Beyond')
					.onClick(() => void this.plugin.openDdbLoginBrowser()),
			);

		new Setting(containerEl)
			.setName('Player portraits')
			.setDesc(
				'Re-fetch portraits for every member of the selected party and replace saved images when a match is found.',
			)
			.addButton((button) =>
				button
					.setButtonText('Refresh all portraits')
					.onClick(() => void this.plugin.refreshDdbPortraits()),
			);
	}
}
