import { FileSystemAdapter, Notice, requestUrl } from 'obsidian';
import type { Plugin } from 'obsidian';

const DDB_ORIGIN = 'https://www.dndbeyond.com';
const CAMPAIGN_LIST_URL = `${DDB_ORIGIN}/my-campaigns`;
const PROFILE_FOLDER = '.ddb-browser-profile';
const PAGE_CONTENT_TIMEOUT_MS = 60_000;

interface CdpTarget {
	type: string;
	url: string;
	webSocketDebuggerUrl: string;
}

interface CdpPending {
	resolve: (result: Record<string, unknown>) => void;
	reject: (error: Error) => void;
}

interface NodeRequire {
	(moduleName: string): Record<string, unknown>;
}

interface FileSystemModule {
	existsSync(path: string): boolean;
	mkdirSync(path: string, options?: { recursive?: boolean }): void;
	readFileSync(path: string, encoding: string): string;
	unlinkSync(path: string): void;
}

interface PathModule {
	join(...parts: string[]): string;
}

interface OperatingSystemModule {
	platform(): string;
}

interface ChildProcessModule {
	spawn(
		command: string,
		args: string[],
		options: { detached: boolean; stdio: 'ignore' },
	): { unref(): void };
}

export interface DdbCharacterPortrait {
	name: string;
	imageUrl: string;
}

export interface DdbCharacterHealth {
	current: number;
	max: number;
	ac?: number;
	conditions: string[];
}

export interface DdbCharacterHealthSync {
	healthByName: Record<string, DdbCharacterHealth>;
	missingNames: string[];
}

interface DdbCampaignCharacter {
	name: string;
	imageUrl: string | null;
	characterUrl: string | null;
}

function getNodeRequire(): NodeRequire {
	const nodeRequire = (window as unknown as { require?: NodeRequire }).require;
	if (!nodeRequire) {
		throw new Error('Node APIs are unavailable in this Obsidian environment.');
	}
	return nodeRequire;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

class CdpConnection {
	private socket: WebSocket | null = null;
	private nextCommandId = 1;
	private readonly pendingCommands = new Map<number, CdpPending>();

	isOpen(): boolean {
		return this.socket?.readyState === WebSocket.OPEN;
	}

	async connect(url: string): Promise<void> {
		await new Promise<void>((resolve, reject) => {
			const socket = new WebSocket(url);
			this.socket = socket;
			socket.onopen = () => resolve();
			socket.onerror = () => reject(new Error('Could not connect to the browser control endpoint.'));
			socket.onclose = () => {
				if (this.socket === socket) {
					this.socket = null;
				}
				for (const pending of this.pendingCommands.values()) {
					pending.reject(new Error('Browser control connection closed.'));
				}
				this.pendingCommands.clear();
			};
			socket.onmessage = (event) => {
				const message = JSON.parse(String(event.data)) as {
					id?: number;
					result?: Record<string, unknown>;
					error?: { message?: string };
				};
				if (message.id === undefined) {
					return;
				}
				const pending = this.pendingCommands.get(message.id);
				if (!pending) {
					return;
				}
				this.pendingCommands.delete(message.id);
				if (message.error) {
					pending.reject(new Error(message.error.message ?? 'Browser command failed.'));
				} else {
					pending.resolve(message.result ?? {});
				}
			};
		});
	}

	send(
		method: string,
		params?: Record<string, unknown>,
		sessionId?: string,
	): Promise<Record<string, unknown>> {
		const socket = this.socket;
		if (!socket || socket.readyState !== WebSocket.OPEN) {
			return Promise.reject(new Error('Browser control connection is not open.'));
		}

		const id = this.nextCommandId++;
		return new Promise((resolve, reject) => {
			this.pendingCommands.set(id, { resolve, reject });
			socket.send(JSON.stringify({ id, method, params, sessionId }));
		});
	}

	close(): void {
		if (!this.socket) {
			return;
		}
		this.socket.close();
		this.socket = null;
		for (const pending of this.pendingCommands.values()) {
			pending.reject(new Error('Browser control connection closed.'));
		}
		this.pendingCommands.clear();
	}
}

export class DdbAutomator {
	private socket: WebSocket | null = null;
	private debugPort: number | null = null;
	private nextCommandId = 1;
	private readonly pendingCommands = new Map<number, CdpPending>();
	private browserConnection: CdpConnection | null = null;
	private readonly campaignUrlsByParty = new Map<string, string>();

	constructor(private readonly plugin: Plugin) {}

	/**
	 * Opens a normal Chrome/Edge window (NO remote debugging flags) using the
	 * plugin's saved profile folder so Google OAuth works without being blocked.
	 * Close the window after signing in and reaching My Campaigns.
	 */
	async openLoginBrowser(showNotice = true): Promise<void> {
		await this.closeDebugBrowserForLogin();
		const profilePath = this.getProfilePath();
		const nodeRequire = getNodeRequire();
		const fs = nodeRequire('fs') as unknown as FileSystemModule;
		const os = nodeRequire('os') as unknown as OperatingSystemModule;
		const childProcess = nodeRequire(
			'child_process',
		) as unknown as ChildProcessModule;

		const executable = findBrowserExecutable(fs, os.platform());
		if (!executable) {
			throw new Error(
				'Could not find Google Chrome or Microsoft Edge. Install one and try again.',
			);
		}
		fs.mkdirSync(profilePath, { recursive: true });

		const proc = childProcess.spawn(
			executable,
			[
				`--user-data-dir=${profilePath}`,
				'--no-first-run',
				'--no-default-browser-check',
				CAMPAIGN_LIST_URL,
			],
			{ detached: true, stdio: 'ignore' },
		);
		proc.unref();

		if (showNotice) {
			new Notice(
				'Sign in to D&D Beyond in the browser window, wait for My Campaigns to load, then close the window before retrying the sync.',
				8_000,
			);
		}
	}

	async getCharacterPortraits(
		partyName: string,
	): Promise<DdbCharacterPortrait[]> {
		await this.openCampaign(partyName);
		const characters = await this.readCampaignCharacters();
		const portraits = characters.flatMap((character) => {
			if (!character.imageUrl) {
				return [];
			}
			const imageUrl = normalizePortraitUrl(character.imageUrl);
			return imageUrl
				? [{ name: character.name, imageUrl }]
				: [];
		});

		if (portraits.length === 0) {
			throw new Error(
				'No character portraits were found on the D&D Beyond campaign page.',
			);
		}
		return portraits;
	}

	async getCharacterHealth(
		partyName: string,
		playerNames: string[],
		fallbackMaxByName: Record<string, number> = {},
	): Promise<DdbCharacterHealthSync> {
		console.log('Getting health for', partyName, 'and players', playerNames);
		await this.openCampaign(partyName);
		const characters = await this.readCampaignCharacters();
		const normalizedFallbackMaxByName = new Map(
			Object.entries(fallbackMaxByName).map(([name, max]) => [
				name.trim().toLowerCase(),
				max,
			]),
		);
		const charactersByName = new Map(
			characters.map((character) => [
				character.name.trim().toLowerCase(),
				character,
			]),
		);
		const healthByName: Record<string, DdbCharacterHealth> = {};
		const matchedCharacters = playerNames.flatMap((playerName) => {
			const character = charactersByName.get(playerName.trim().toLowerCase());
			const characterUrl = character?.characterUrl;
			return characterUrl
				? [
						{
							playerName,
							characterUrl,
							fallbackMax:
								normalizedFallbackMaxByName.get(
									playerName.trim().toLowerCase(),
								) ?? null,
						},
					]
				: [];
		});
		const missingNames = playerNames.filter(
			(playerName) =>
				!charactersByName.get(playerName.trim().toLowerCase())?.characterUrl,
		);
		const results = await Promise.allSettled(
			matchedCharacters.map(async ({ playerName, characterUrl, fallbackMax }) => ({
				playerName,
				health: await this.readCharacterHealthInBackground(
					playerName,
					characterUrl,
					fallbackMax,
				),
			})),
		);
		results.forEach((result, index) => {
			const matchedCharacter = matchedCharacters[index];
			if (!matchedCharacter) {
				throw new Error('D&D Beyond returned an inconsistent character result.');
			}
			const { playerName } = matchedCharacter;
			if (result.status === 'fulfilled') {
				healthByName[playerName] = result.value.health;
			} else {
				missingNames.push(playerName);
				console.error(
					`DDB Initiative could not read hit points for ${playerName}.`,
					result.reason,
				);
			}
		});

		if (Object.keys(healthByName).length === 0) {
			throw new Error(
				`Could not read hit points for any party members. ${missingNames.join(', ')}`,
			);
		}

		return { healthByName, missingNames };
	}

	private async openCampaign(partyName: string): Promise<string> {
		await this.ensureBrowserConnected();
		const initialUrl = await this.getCurrentUrl();
		const knownCampaignUrl = this.campaignUrlsByParty.get(partyName);
		if (
			knownCampaignUrl === initialUrl &&
			(await this.hasCharacterCards())
		) {
			return knownCampaignUrl;
		}

		if (!initialUrl.startsWith(CAMPAIGN_LIST_URL)) {
			await this.navigateTo(CAMPAIGN_LIST_URL);
		} else {
			await this.waitForLoad();
		}

		const campaignListLoaded = await this.waitForCampaignList();
		if (!campaignListLoaded) {
			const finalUrl = await this.getCurrentUrl();
			const signedIn = await this.isLoggedIn();
			if (this.isAuthenticationUrl(finalUrl) || !signedIn) {
				try {
					await this.openLoginBrowser(false);
				} catch (error) {
					this.close();
					const message =
						error instanceof Error ? error.message : 'Unknown browser error.';
					throw new Error(
						`D&D Beyond sign-in is required, but the sign-in window could not open: ${message}`,
					);
				}
				this.close();
				throw new Error(
					'D&D Beyond sign-in is required. A normal browser window was opened. Sign in, wait for My Campaigns to load, close that window, then retry.',
				);
			}
			this.close();
			throw new Error(
				'The My Campaigns campaign cards did not appear within 60 seconds. Confirm the page is loaded in the Sign in to D&D Beyond browser, close that window, then retry.',
			);
		}

		const campaignUrl = await this.waitForCampaignUrl(partyName);
		await this.navigateTo(campaignUrl);
		await this.waitForCharacterCards();
		this.campaignUrlsByParty.set(partyName, campaignUrl);
		return campaignUrl;
	}

	private async hasCharacterCards(): Promise<boolean> {
		return this.evaluate<boolean>(
			'Boolean(document.querySelector(".ddb-campaigns-character-card-wrapper"))',
		);
	}

	async restartBrowser(): Promise<void> {
		const profilePath = this.getProfilePath();
		const port = this.debugPort ?? this.readDebugPort(profilePath);
		if (port === null) {
			throw new Error(
				'No dedicated D&D Beyond browser is running. Close any normal sign-in window using this profile, then retry.',
			);
		}

		const browserWebSocketUrl = await this.fetchBrowserWebSocketUrl(port);
		if (!browserWebSocketUrl) {
			throw new Error(
				'The dedicated D&D Beyond browser is not reachable. Close any browser window using its profile, then try again.',
			);
		}
		this.debugPort = port;
		this.validateWebSocketUrl(browserWebSocketUrl);
		this.browserConnection?.close();
		const connection = new CdpConnection();
		await connection.connect(browserWebSocketUrl);
		this.browserConnection = connection;

		const closeRequest = connection.send('Browser.close');
		void closeRequest.catch(() => undefined);
		const start = Date.now();
		while (Date.now() - start < 10_000) {
			if (!(await this.fetchBrowserWebSocketUrl(port))) {
				this.close();
				this.removeStaleDebugPort(profilePath);
				this.debugPort = null;
				await this.ensureBrowserConnected();
				return;
			}
			await delay(250);
		}
		throw new Error(
			'The dedicated D&D Beyond browser did not close. Close its window and try restarting again.',
		);
	}

	close() {
		this.closePageConnection();
		this.browserConnection?.close();
		this.browserConnection = null;
	}

	private closePageConnection() {
		if (this.socket) {
			this.socket.close();
		}
		this.socket = null;
		for (const pending of this.pendingCommands.values()) {
			pending.reject(new Error('D&D Beyond browser connection closed.'));
		}
		this.pendingCommands.clear();
	}

	private async closeDebugBrowserForLogin(): Promise<void> {
		const profilePath = this.getProfilePath();
		const port = this.debugPort ?? this.readDebugPort(profilePath);
		if (port === null) {
			this.close();
			return;
		}

		const browserWebSocketUrl = await this.fetchBrowserWebSocketUrl(port);
		if (!browserWebSocketUrl) {
			throw new Error(
				'Could not verify whether the dedicated browser is closed. Close its window and retry signing in.',
			);
		}
		this.debugPort = port;
		this.validateWebSocketUrl(browserWebSocketUrl);
		const browserConnection = new CdpConnection();
		await browserConnection.connect(browserWebSocketUrl);
		void browserConnection.send('Browser.close').catch(() => undefined);

		const start = Date.now();
		while (Date.now() - start < 10_000) {
			if (!(await this.fetchBrowserWebSocketUrl(port))) {
				browserConnection.close();
				this.close();
				this.removeStaleDebugPort(profilePath);
				this.debugPort = null;
				return;
			}
			await delay(250);
		}

		browserConnection.close();
		throw new Error(
			'The dedicated browser did not close. Close its window before signing in.',
		);
	}

	private async ensureBrowserConnected() {
		if (
			this.socket?.readyState === WebSocket.OPEN &&
			this.browserConnection?.isOpen()
		) {
			return;
		}

		const profilePath = this.getProfilePath();
		const existingPort = this.readDebugPort(profilePath);
		if (existingPort !== null) {
			const existingTargets = await this.fetchTargets(existingPort);
			if (existingTargets !== null) {
				await this.connectToBrowser(existingPort, existingTargets);
				return;
			}
			this.removeStaleDebugPort(profilePath);
		}

		this.launchBrowser(profilePath);
		const { port, targets } = await this.waitForBrowserTargets(
			profilePath,
			20_000,
		);
		await this.connectToBrowser(port, targets);
	}

	private async connectToBrowser(port: number, targets: CdpTarget[]) {
		const browserWebSocketUrl = await this.fetchBrowserWebSocketUrl(port);
		if (!browserWebSocketUrl) {
			throw new Error(
				'Could not connect to the dedicated D&D Beyond browser control endpoint.',
			);
		}
		this.debugPort = port;
		this.validateWebSocketUrl(browserWebSocketUrl);
		this.closePageConnection();
		this.browserConnection?.close();
		this.browserConnection = new CdpConnection();
		await this.browserConnection.connect(browserWebSocketUrl);

		const pageTarget = targets.find((target) => target.type === 'page');
		if (!pageTarget) {
			throw new Error('The D&D Beyond browser did not open a usable page.');
		}
		this.validateWebSocketUrl(pageTarget.webSocketDebuggerUrl);
		await this.connectWebSocket(pageTarget.webSocketDebuggerUrl);
		await this.sendCommand('Page.enable');
		await this.sendCommand('Runtime.enable');
	}

	private async fetchBrowserWebSocketUrl(
		port: number,
	): Promise<string | null> {
		try {
			const response = await requestUrl({
				url: `http://127.0.0.1:${port}/json/version`,
				method: 'GET',
			});
			if (
				response.status !== 200 ||
				!isRecord(response.json) ||
				typeof response.json.webSocketDebuggerUrl !== 'string'
			) {
				return null;
			}
			return response.json.webSocketDebuggerUrl;
		} catch {
			return null;
		}
	}

	private async readCharacterHealthInBackground(
		characterName: string,
		characterUrl: string,
		fallbackMax: number | null,
	): Promise<DdbCharacterHealth> {
		const browserConnection = this.browserConnection;
		if (!browserConnection) {
			throw new Error('Not connected to the D&D Beyond browser.');
		}
		console.log('Opening browser tab for: ', characterName);
		const targetResult = await browserConnection.send('Target.createTarget', {
			url: 'about:blank',
			background: true,
		});
		if (typeof targetResult.targetId !== 'string') {
			throw new Error(`Could not open a background tab for ${characterName}.`);
		}

		const targetId = targetResult.targetId;
		try {
			const sessionResult = await browserConnection.send(
				'Target.attachToTarget',
				{ targetId, flatten: true },
			);
			if (typeof sessionResult.sessionId !== 'string') {
				throw new Error(`Could not connect to ${characterName}'s page.`);
			}
			const sessionId = sessionResult.sessionId;
			await browserConnection.send('Page.enable', undefined, sessionId);
			await browserConnection.send('Runtime.enable', undefined, sessionId);
			await browserConnection.send(
				'Page.navigate',
				{ url: characterUrl },
				sessionId,
			);
			return await this.readCharacterHealthInSession(
				characterName,
				sessionId,
				fallbackMax,
			);
		} finally {
			await browserConnection.send('Target.closeTarget', { targetId });
		}
	}

	private removeStaleDebugPort(profilePath: string) {
		const nodeRequire = getNodeRequire();
		const fs = nodeRequire('fs') as unknown as FileSystemModule;
		const path = nodeRequire('path') as unknown as PathModule;
		const portFile = path.join(profilePath, 'DevToolsActivePort');
		if (fs.existsSync(portFile)) {
			fs.unlinkSync(portFile);
		}
	}

	private getProfilePath(): string {
		const adapter = this.plugin.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) {
			throw new Error(
				'D&D Beyond browser login requires a local vault filesystem.',
			);
		}

		const path = getNodeRequire()('path') as unknown as PathModule;
		return path.join(
			adapter.getBasePath(),
			this.plugin.app.vault.configDir,
			'plugins',
			this.plugin.manifest.id,
			PROFILE_FOLDER,
		);
	}

	private launchBrowser(profilePath: string) {
		const nodeRequire = getNodeRequire();
		const fs = nodeRequire('fs') as unknown as FileSystemModule;
		const os = nodeRequire('os') as unknown as OperatingSystemModule;
		const childProcess = nodeRequire(
			'child_process',
		) as unknown as ChildProcessModule;

		const executable = findBrowserExecutable(fs, os.platform());
		if (!executable) {
			throw new Error(
				'Could not find Google Chrome or Microsoft Edge. Install one and try again.',
			);
		}
		fs.mkdirSync(profilePath, { recursive: true });

		const process = childProcess.spawn(
			executable,
			[
				'--remote-debugging-address=127.0.0.1',
				'--remote-debugging-port=0',
				'--remote-allow-origins=app://obsidian.md',
				`--user-data-dir=${profilePath}`,
				'--no-first-run',
				'--no-default-browser-check',
				CAMPAIGN_LIST_URL,
			],
			{ detached: true, stdio: 'ignore' },
		);
		process.unref();
	}

	private readDebugPort(profilePath: string): number | null {
		const nodeRequire = getNodeRequire();
		const fs = nodeRequire('fs') as unknown as FileSystemModule;
		const path = nodeRequire('path') as unknown as PathModule;
		const portFile = path.join(profilePath, 'DevToolsActivePort');
		if (!fs.existsSync(portFile)) {
			return null;
		}

		const port = Number(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
		if (!Number.isInteger(port) || port < 1 || port > 65535) {
			throw new Error(
				'The saved D&D Beyond browser profile has an invalid debugging port. Close Chrome or Edge and try again.',
			);
		}
		return port;
	}

	private async waitForBrowserTargets(
		profilePath: string,
		timeoutMs: number,
	): Promise<{ port: number; targets: CdpTarget[] }> {
		const start = Date.now();
		while (Date.now() - start < timeoutMs) {
			const port = this.readDebugPort(profilePath);
			if (port !== null) {
				const targets = await this.fetchTargets(port);
				if (targets?.length) {
					return { port, targets };
				}
			}
			await delay(300);
		}
		throw new Error(
			'Timed out waiting for the dedicated D&D Beyond browser. Close any browser already using this profile and retry.',
		);
	}

	private async fetchTargets(port: number): Promise<CdpTarget[] | null> {
		try {
			const response = await requestUrl({
				url: `http://127.0.0.1:${port}/json/list`,
				method: 'GET',
			});
			if (response.status !== 200 || !Array.isArray(response.json)) {
				return null;
			}
			return response.json.filter(
				(target: unknown): target is CdpTarget =>
					isRecord(target) &&
					target.type === 'page' &&
					typeof target.url === 'string' &&
					typeof target.webSocketDebuggerUrl === 'string',
			);
		} catch {
			return null;
		}
	}

	private validateWebSocketUrl(webSocketUrl: string) {
		const url = new URL(webSocketUrl);
		if (
			url.protocol !== 'ws:' ||
			(url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') ||
			Number(url.port) !== this.debugPort
		) {
			throw new Error(
				'D&D Beyond returned an unexpected browser connection URL.',
			);
		}
	}

	private connectWebSocket(webSocketUrl: string): Promise<void> {
		return new Promise((resolve, reject) => {
			const socket = new WebSocket(webSocketUrl);
			this.socket = socket;
			socket.onopen = () => resolve();
			socket.onerror = () =>
				reject(new Error('Could not connect to the D&D Beyond browser.'));
			socket.onclose = () => {
				if (this.socket === socket) {
					this.socket = null;
				}
				for (const pending of this.pendingCommands.values()) {
					pending.reject(new Error('D&D Beyond browser tab closed.'));
				}
				this.pendingCommands.clear();
			};
			socket.onmessage = (event) => {
				const message = JSON.parse(String(event.data)) as {
					id?: number;
					result?: Record<string, unknown>;
					error?: { message?: string };
				};
				if (message.id === undefined) {
					return;
				}
				const pending = this.pendingCommands.get(message.id);
				if (!pending) {
					return;
				}
				this.pendingCommands.delete(message.id);
				if (message.error) {
					pending.reject(
						new Error(message.error.message ?? 'Browser command failed.'),
					);
				} else {
					pending.resolve(message.result ?? {});
				}
			};
		});
	}

	private sendCommand(
		method: string,
		params?: Record<string, unknown>,
	): Promise<Record<string, unknown>> {
		const socket = this.socket;
		if (!socket || socket.readyState !== WebSocket.OPEN) {
			return Promise.reject(
				new Error('Not connected to the D&D Beyond browser.'),
			);
		}

		const id = this.nextCommandId++;
		return new Promise((resolve, reject) => {
			this.pendingCommands.set(id, { resolve, reject });
			socket.send(JSON.stringify({ id, method, params }));
		});
	}

	private async navigateTo(url: string) {
		const destination = new URL(url);
		if (destination.origin !== DDB_ORIGIN) {
			throw new Error('Navigation is limited to D&D Beyond.');
		}
		await this.sendCommand('Page.navigate', { url: destination.href });
		await this.waitForLoad();
	}

	private async getCurrentUrl(): Promise<string> {
		const url = await this.evaluate<string>('window.location.href');
		if (typeof url !== 'string') {
			throw new Error('Could not read the D&D Beyond page URL.');
		}
		return url;
	}

	private async waitForLoad(timeoutMs = PAGE_CONTENT_TIMEOUT_MS) {
		const start = Date.now();
		while (Date.now() - start < timeoutMs) {
			try {
				const readyState = await this.evaluate<string>('document.readyState');
				if (readyState === 'complete' || readyState === 'interactive') {
					return;
				}
			} catch {
				// Retry while the page is navigating.
			}
			await delay(250);
		}
		throw new Error('D&D Beyond did not finish loading in time.');
	}

	private async waitForCharacterCards(): Promise<void> {
		const start = Date.now();
		let previousCounts = '';
		let stableChecks = 0;

		while (Date.now() - start < PAGE_CONTENT_TIMEOUT_MS) {
			try {
				const counts = await this.evaluate<unknown>(`(() => {
					const cards = Array.from(
						document.querySelectorAll(".ddb-campaigns-character-card-wrapper")
					);
					const portraits = cards.filter((card) => {
						const portrait = card.querySelector(
							".ddb-campaigns-character-card-header-upper-portrait .image"
						);
						return portrait instanceof HTMLElement &&
							getComputedStyle(portrait).backgroundImage !== "none";
					}).length;
					return {
						ready: document.readyState === "complete",
						cards: cards.length,
						portraits
					};
				})()`);

				if (
					isRecord(counts) &&
					counts.ready === true &&
					typeof counts.cards === 'number' &&
					counts.cards > 0 &&
					typeof counts.portraits === 'number'
				) {
					const currentCounts = `${counts.cards}:${counts.portraits}`;
					if (currentCounts === previousCounts) {
						stableChecks += 1;
					} else {
						previousCounts = currentCounts;
						stableChecks = 0;
					}
					if (stableChecks >= 5) {
						return;
					}
				} else {
					previousCounts = '';
					stableChecks = 0;
				}
			} catch {
				previousCounts = '';
				stableChecks = 0;
			}

			await delay(1_000);
		}

		throw new Error(
			'D&D Beyond character cards or portraits did not finish loading within 60 seconds.',
		);
	}

	private async waitForCampaignList(): Promise<boolean> {
		const start = Date.now();
		let consecutiveMatches = 0;
		while (Date.now() - start < PAGE_CONTENT_TIMEOUT_MS) {
			try {
				const loaded = await this.evaluate<boolean>(
					'Boolean(document.querySelector(".ddb-campaigns-list-item-wrapper"))',
				);
				if (loaded) {
					consecutiveMatches += 1;
					if (consecutiveMatches >= 3) {
						return true;
					}
				} else {
					consecutiveMatches = 0;
					const currentUrl = await this.getCurrentUrl();
					const signInPromptVisible = await this.evaluate<boolean>(`(() => {
						if (document.readyState !== "complete") return false;
						return Array.from(document.querySelectorAll("a, button")).some((element) => {
							const text = (element.textContent || "").trim().toLowerCase();
							return element instanceof HTMLElement &&
								element.getClientRects().length > 0 &&
								(text === "sign in" || text === "log in");
						});
					})()`);
					if (
						this.isAuthenticationUrl(currentUrl) ||
						signInPromptVisible
					) {
						return false;
					}
				}
			} catch {
				consecutiveMatches = 0;
			}
			await delay(1_000);
		}
		return false;
	}

	private async findCampaignUrl(partyName: string): Promise<string | null> {
		const slug = partyName.trim().toLowerCase().replace(/\s+/g, '-');
		const href = await this.evaluate<unknown>(`(() => {
			const targetClass = ${JSON.stringify(`ddb-campaigns-list-item-${slug}`)};
			const campaigns = Array.from(
				document.querySelectorAll(".ddb-campaigns-list-item")
			);
			const campaign = campaigns.find((item) =>
				item.classList.contains(targetClass)
			);
			const link = campaign?.querySelector(
				'a.ddb-campaigns-list-item-footer-buttons-item[href^="/campaigns/"]'
			);
			return link instanceof HTMLAnchorElement ? link.href : null;
		})()`);

		if (href === null) {
			return null;
		}
		if (typeof href !== 'string') {
			throw new Error('D&D Beyond returned an invalid campaign link.');
		}
		const campaignUrl = new URL(href, DDB_ORIGIN);
		if (
			campaignUrl.origin !== DDB_ORIGIN ||
			!/^\/campaigns\/[A-Za-z0-9-]+\/?$/.test(campaignUrl.pathname)
		) {
			throw new Error('D&D Beyond returned an unexpected campaign link.');
		}
		return campaignUrl.href;
	}

	private async waitForCampaignUrl(partyName: string): Promise<string> {
		const start = Date.now();
		while (Date.now() - start < PAGE_CONTENT_TIMEOUT_MS) {
			const campaignUrl = await this.findCampaignUrl(partyName);
			if (campaignUrl) {
				return campaignUrl;
			}
			await delay(500);
		}
		throw new Error(
			`No D&D Beyond campaign matched "${partyName}". Check the campaign name and its D&D Beyond URL slug.`,
		);
	}

	private async readCampaignCharacters(): Promise<DdbCampaignCharacter[]> {
		const result = await this.evaluate<unknown>(`(() => {
			const cards = Array.from(
				document.querySelectorAll(".ddb-campaigns-character-card-wrapper")
			);
			return cards.map((card) => {
				const name = card.querySelector(
					".ddb-campaigns-character-card-header-upper-character-info-primary"
				)?.textContent?.trim();
				const portrait = card.querySelector(
					".ddb-campaigns-character-card-header-upper-portrait .image"
				);
				const background = portrait instanceof HTMLElement
					? getComputedStyle(portrait).backgroundImage
					: "";
				const match = background.match(
					/url\\((?:"([^"]+)"|'([^']+)'|([^)]*))\\)/i
				);
				const imageUrl = match?.[1] ?? match?.[2] ?? match?.[3]?.trim() ?? null;
				const characterLink =
					card.querySelector(
						"a.ddb-campaigns-character-card-footer-links-item-view[href]"
					) ??
					card.querySelector(
						"a.ddb-campaigns-character-card-header-upper-details-link[href]"
					) ??
					card.querySelector(
						"a[href*='/characters/']:not([href*='/builder'])"
					);
				return {
					name: name ?? null,
					imageUrl,
					characterUrl: characterLink instanceof HTMLAnchorElement
						? characterLink.href
						: null
				};
			});
		})()`);
		if (!Array.isArray(result)) {
			throw new Error('D&D Beyond returned an invalid character list.');
		}
		const characters: DdbCampaignCharacter[] = [];
		for (const entry of result) {
			if (
				!isRecord(entry) ||
				typeof entry.name !== 'string' ||
				!entry.name.trim()
			) {
				continue;
			}
			const characterUrl =
				typeof entry.characterUrl === 'string'
					? normalizeCharacterUrl(entry.characterUrl)
					: null;
			characters.push({
				name: entry.name.trim(),
				imageUrl:
					typeof entry.imageUrl === 'string' ? entry.imageUrl : null,
				characterUrl,
			});
		}
		return characters;
	}

	private async readCharacterHealthInSession(
		characterName: string,
		sessionId: string,
		fallbackMax: number | null,
	): Promise<DdbCharacterHealth> {
		const start = Date.now();
		let lastError: unknown;
		while (Date.now() - start < PAGE_CONTENT_TIMEOUT_MS) {
			try {
				const result = await this.evaluateInSession<unknown>(
					`(() => {
						if (document.readyState !== "complete") return null;
						const currentLabel = Array.from(document.querySelectorAll("label"))
							.find((label) =>
								label.textContent?.trim().toLowerCase() === "current" &&
								Boolean(label.getAttribute("for"))
							);
						const currentButton = currentLabel
							? document.getElementById(currentLabel.htmlFor)
							: null;
						const maxElement = document.querySelector('[data-testid="max-hp"]');
						const currentText = currentButton?.textContent?.trim() ?? "";
						const maxText = maxElement?.textContent?.trim() ?? "";
						const deathSavesVisible = Boolean(document.querySelector(
							".ct-status-summary-mobile__deathsaves, [class*='deathSaves__']"
						));
						const current = currentText
							? Number(currentText)
							: deathSavesVisible
								? 0
								: NaN;
						const parsedMax = Number(maxText);
						const max =
							Number.isFinite(parsedMax) && parsedMax > 0
								? parsedMax
								: ${fallbackMax !== null && Number.isFinite(fallbackMax) && fallbackMax > 0 ? fallbackMax : 'null'};
						if (!Number.isFinite(current) || !Number.isFinite(max) || max <= 0 || current < 0) {
							return null;
						}
						const readArmorClass = (text) => {
							const value = text.trim();
							if (/^\\d{1,3}$/.test(value)) return Number(value);
							const match = value.match(/(?:armor\\s*class|\\bAC\\b)\\D{0,12}(\\d{1,3})\\b/i);
							return match ? Number(match[1]) : null;
						};
						const armorClassSelectors = [
							'[data-testid="armor-class"]',
							'[data-testid="armor-class-value"]',
							'[data-testid="ac"]',
							".ct-quick-info__ability--armor-class",
							".ddbc-character-summary__ability--armor-class"
						];
						let ac = null;
						for (const selector of armorClassSelectors) {
							const element = document.querySelector(selector);
							ac = readArmorClass(element?.textContent?.trim() ?? "");
							if (ac !== null) break;
						}
						if (ac === null) {
							const label = Array.from(document.querySelectorAll("label, span, div"))
								.find((element) =>
									element.children.length === 0 &&
									/^(armor class|ac)$/i.test(element.textContent?.trim() ?? "")
								);
							const containerText =
								label?.parentElement?.textContent?.trim() ??
								label?.parentElement?.parentElement?.textContent?.trim() ??
								"";
							ac = readArmorClass(containerText);
						}
						if (!Number.isInteger(ac) || ac <= 0 || ac > 100) ac = null;
						const conditionNames = [
							"blinded", "charmed", "deafened", "exhaustion",
							"frightened", "grappled", "incapacitated", "invisible",
							"paralyzed", "petrified", "poisoned", "prone",
							"restrained", "silenced", "sleep", "stunned", "unconscious"
						];
						const foundConditions = new Set();
						const conditionElements = document.querySelectorAll(
							"[data-condition], [class*='condition'], [class*='Condition'], [data-testid*='condition'], [aria-label], [title]"
						);
						for (const element of conditionElements) {
							const className =
								typeof element.className === "string" ? element.className : "";
							const testId = element.getAttribute("data-testid") ?? "";
							const dataCondition = element.getAttribute("data-condition") ?? "";
							const ariaLabel = element.getAttribute("aria-label") ?? "";
							const title = element.getAttribute("title") ?? "";
							const hasConditionContext =
								/condition|status/i.test(className + " " + testId) ||
								dataCondition.length > 0;
							const attributes = [
								dataCondition, ariaLabel, title, testId, className
							];
							if (hasConditionContext && element.children.length === 0) {
								attributes.push(element.textContent?.trim() ?? "");
							}
							for (const condition of conditionNames) {
								const word = new RegExp("(^|[^a-z])" + condition + "([^a-z]|$)", "i");
								const isDirectLabel = attributes.some((attribute) =>
									new RegExp(
										"^(?:(?:active\\\\s+)?condition\\\\s*:?\\\\s*)?" +
										condition +
										"(?:\\\\s+(?:condition|active))?(?:\\\\s*\\\\([^)]*\\\\))?$",
										"i"
									).test(attribute.trim())
								);
								if (
									isDirectLabel ||
									(hasConditionContext && attributes.some((attribute) => word.test(attribute)))
								) {
									foundConditions.add(condition);
								}
							}
						}
						return { current, max, ac, conditions: Array.from(foundConditions) };
					})()`,
					sessionId,
				);
				if (
					isRecord(result) &&
					typeof result.current === 'number' &&
					typeof result.max === 'number' &&
					Number.isFinite(result.current) &&
					Number.isFinite(result.max) &&
					result.current >= 0 &&
					result.max > 0
				) {
					return {
						current: result.current,
						max: result.max,
						...(typeof result.ac === 'number' &&
						Number.isSafeInteger(result.ac) &&
						result.ac > 0 &&
						result.ac <= 100
							? { ac: result.ac }
							: {}),
						conditions: Array.isArray(result.conditions)
							? result.conditions.filter(
									(condition): condition is string =>
										typeof condition === 'string',
								)
							: [],
					};
				}
			} catch (error) {
				lastError = error;
			}
			await delay(500);
		}
		if (lastError instanceof Error) {
			throw new Error(
				`Could not read current and maximum hit points for ${characterName}: ${lastError.message}`,
			);
		}
		throw new Error(
			`Could not read current and maximum hit points for ${characterName}.`,
		);
	}

	private async evaluateInSession<T>(
		expression: string,
		sessionId: string,
	): Promise<T> {
		const browserConnection = this.browserConnection;
		if (!browserConnection) {
			throw new Error('Not connected to the D&D Beyond browser.');
		}
		const result = await browserConnection.send(
			'Runtime.evaluate',
			{
				expression,
				awaitPromise: true,
				returnByValue: true,
			},
			sessionId,
		);
		if (result.exceptionDetails) {
			throw new Error('Could not read the D&D Beyond character page.');
		}
		const remoteResult = result.result;
		if (!isRecord(remoteResult)) {
			throw new Error('D&D Beyond returned an empty character page response.');
		}
		return remoteResult.value as T;
	}

	private async evaluate<T>(expression: string): Promise<T> {
		const result = await this.sendCommand('Runtime.evaluate', {
			expression,
			awaitPromise: true,
			returnByValue: true,
		});
		if (result.exceptionDetails) {
			throw new Error('Could not read the D&D Beyond campaign page.');
		}
		const remoteResult = result.result;
		if (!isRecord(remoteResult)) {
			throw new Error('D&D Beyond returned an empty page response.');
		}
		return remoteResult.value as T;
	}

	private isAuthenticationUrl(url: string): boolean {
		const lowerUrl = url.toLowerCase();
		return (
			lowerUrl.includes('/login') ||
			lowerUrl.includes('/sign-in') ||
			lowerUrl.includes('/signin') ||
			lowerUrl.includes('/oauth') ||
			lowerUrl.includes('/callback') ||
			lowerUrl.includes('/sso') ||
			lowerUrl.includes('auth.dndbeyond.com') ||
			lowerUrl.includes('myaccounts.wizards.com') ||
			lowerUrl.includes('accounts.wizards.com') ||
			lowerUrl.includes('accounts.google.com')
		);
	}

	private async isLoggedIn(): Promise<boolean> {
		try {
			return await this.evaluate<boolean>(`(() => {
				if (document.readyState !== "complete") return false;

				const hasCampaignContent = Boolean(
					document.querySelector(".ddb-campaigns-list-item, .ddb-campaigns-character-card-wrapper")
				);
				if (hasCampaignContent) return true;

				const links = Array.from(document.querySelectorAll("a, button"));
				const hasSignIn = links.some((element) => {
					const text = (element.textContent || "").trim().toLowerCase();
					const visible =
						element instanceof HTMLElement &&
						element.getClientRects().length > 0;
					return visible && (text === "sign in" || text === "log in");
				});
				if (hasSignIn) return false;

				const hasUserMenu = Boolean(
					document.querySelector('a[href*="/logout"], a[href*="/account"], .user-interactions-profile, [data-testid="user-menu"]')
				);
				return hasCampaignContent || hasUserMenu;
			})()`);
		} catch {
			return false;
		}
	}
}

function normalizePortraitUrl(source: string): string | null {
	let url: URL;
	try {
		url = new URL(source, DDB_ORIGIN);
	} catch {
		return null;
	}
	if (url.origin !== DDB_ORIGIN) {
		return null;
	}

	const thumbnail = url.pathname.match(
		/^\/avatars\/thumbnails\/(\d+)\/(\d+)\/\d+\/\d+\/([^/]+)$/,
	);
	if (thumbnail) {
		url.pathname = `/avatars/${thumbnail[1]}/${thumbnail[2]}/${thumbnail[3]}`;
	}
	if (!url.pathname.startsWith('/avatars/')) {
		return null;
	}
	url.hash = '';
	return url.href;
}

function normalizeCharacterUrl(source: string): string | null {
	let url: URL;
	try {
		url = new URL(source, DDB_ORIGIN);
	} catch {
		return null;
	}
	const characterId =
		url.pathname.match(/^\/characters\/(\d+)(?:\/edit)?\/?$/)?.[1] ??
		url.pathname.match(/^\/profile\/[^/]+\/characters\/(\d+)\/?$/)?.[1];
	if (url.origin !== DDB_ORIGIN || !characterId) {
		return null;
	}
	url.pathname = `/characters/${characterId}`;
	url.search = '';
	url.hash = '';
	return url.href;
}

function findBrowserExecutable(
	fs: FileSystemModule,
	platform: string,
): string | null {
	const candidates =
		platform === 'win32'
			? [
					'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
					'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
					'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
					'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
				]
			: platform === 'darwin'
				? [
						'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
						'/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
					]
				: [
						'/usr/bin/google-chrome',
						'/usr/bin/chromium',
						'/usr/bin/chromium-browser',
						'/usr/bin/microsoft-edge',
					];

	return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

function delay(milliseconds: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}