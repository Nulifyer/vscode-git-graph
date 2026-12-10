// Captures the README screenshots and demo GIF from a headless VS Code, driven over the Chrome DevTools Protocol.
// Usage: bun run compile && bun scripts/capture-readme-media.ts
// Needs ffmpeg. Nothing appears on screen: VS Code runs with Chromium's headless Ozone platform.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import manifest from '../package.json';
import { createDemoRepository } from './readme-demo-repository';

const root = path.resolve(import.meta.dir, '..');
const output = path.join(root, 'resources', 'readme');
const WIDTH = 1400, HEIGHT = 800, SCALE = 2;

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
type Message = { id?: number; method?: string; params?: any; result?: any; error?: { message: string }; sessionId?: string };

class Cdp {
	private next = 0;
	private readonly pending = new Map<number, (message: Message) => void>();
	private readonly listeners = new Set<(message: Message) => void>();
	private constructor(private readonly socket: WebSocket) {
		socket.onmessage = event => {
			const message: Message = JSON.parse(event.data as string);
			if (message.id !== undefined) this.pending.get(message.id)?.(message);
			else for (const listener of this.listeners) listener(message);
		};
	}
	public static async connect(url: string) {
		const socket = new WebSocket(url);
		await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
		return new Cdp(socket);
	}
	public send(method: string, params: object = {}, sessionId?: string) {
		return new Promise<any>((resolve, reject) => {
			const id = ++this.next;
			this.pending.set(id, message => {
				this.pending.delete(id);
				if (message.error) reject(new Error(method + ': ' + message.error.message)); else resolve(message.result);
			});
			this.socket.send(JSON.stringify({ id, method, params, sessionId }));
		});
	}
	public on(listener: (message: Message) => void) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	public close() { this.socket.close(); }
}

// Real input goes through the workbench page; CDP routes it into webview frames as a user's input would be.
class Driver {
	private mouse: Point = { x: WIDTH / 2, y: HEIGHT / 2 };
	public constructor(public readonly cdp: Cdp) {}

	public async workbench<T>(expression: string): Promise<T> {
		const result = await this.cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
		if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
		return result.result.value;
	}

	public async key(key: string, modifiers = 0) {
		const codes: Record<string, number> = { Enter: 13, Escape: 27, F1: 112 };
		await this.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, modifiers, windowsVirtualKeyCode: codes[key] });
		await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, modifiers, windowsVirtualKeyCode: codes[key] });
	}

	public async type(text: string, delay = 0) {
		if (!delay) return this.cdp.send('Input.insertText', { text });
		for (const character of text) {
			await this.cdp.send('Input.insertText', { text: character });
			await Bun.sleep(delay);
		}
	}

	public async command(title: string) {
		await this.key('F1'); await Bun.sleep(400);
		await this.type(title); await Bun.sleep(600);
		await this.key('Enter'); await Bun.sleep(600);
	}

	// Moves the pointer along an eased path, so a recording shows the motion.
	public async move(to: Point, steps = 1) {
		const from = this.mouse;
		for (let i = 1; i <= steps; i++) {
			const t = i / steps, eased = t < .5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
			this.mouse = { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased };
			await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: this.mouse.x, y: this.mouse.y });
			await this.workbench('window.__mediaCursor?.move(' + this.mouse.x + ',' + this.mouse.y + ')');
			if (steps > 1) await Bun.sleep(16);
		}
	}

	public async click(at: Point, options: { modifiers?: number; steps?: number; button?: 'left' | 'right' } = {}) {
		await this.move(at, options.steps ?? 1);
		const event = { x: at.x, y: at.y, button: options.button ?? 'left', clickCount: 1, modifiers: options.modifiers ?? 0 };
		await this.workbench('window.__mediaCursor?.press(true)');
		await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...event });
		await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...event });
		await Bun.sleep(80);
		await this.workbench('window.__mediaCursor?.press(false)');
	}

	public async box(selector: string) {
		return this.workbench<Box | null>('(() => { const element = document.querySelector(' + JSON.stringify(selector) + '); if (!element) return null; const box = element.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height }; })()');
	}

	public async screenshot(file: string, clip: Box) {
		const shot = await this.cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
		await writeFile(file, Buffer.from(shot.data, 'base64'));
	}

	// Finds the webview whose document satisfies `probe`.
	public async webview(probe: string, timeout = 20000) {
		const deadline = Date.now() + timeout;
		for (;;) {
			const { targetInfos } = await this.cdp.send('Target.getTargets');
			for (const target of targetInfos.filter((info: { type: string; url: string }) => info.type === 'iframe' && info.url.startsWith('vscode-webview://'))) {
				const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
				const view = new Webview(this, sessionId, new URL(target.url).searchParams.get('id')!);
				try {
					if (await view.eval(probe)) return view;
				} catch { /* The frame is still loading. */ }
				await this.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
			}
			if (Date.now() > deadline) throw new Error('No webview matches ' + probe);
			await Bun.sleep(250);
		}
	}

	// Draws a pointer for recordings, because headless Chromium draws none.
	public async showCursor(visible: boolean) {
		await this.workbench(`(() => {
			if (!window.__mediaCursor) {
				const cursor = document.createElement('div');
				// The workbench enforces Trusted Types, so the arrow is built without innerHTML.
				const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), arrow = document.createElementNS('http://www.w3.org/2000/svg', 'path');
				for (const [name, value] of [['width', '22'], ['height', '26'], ['viewBox', '0 0 22 26']]) svg.setAttribute(name, value);
				for (const [name, value] of [['d', 'M2 2 L2 21 L7 16.5 L10.5 24 L14 22.5 L10.6 15.2 L17 15 Z'], ['fill', '#fff'], ['stroke', '#000'], ['stroke-width', '1.4'], ['stroke-linejoin', 'round']]) arrow.setAttribute(name, value);
				svg.appendChild(arrow); cursor.appendChild(svg);
				Object.assign(cursor.style, { position: 'fixed', left: '0', top: '0', zIndex: '2147483647', pointerEvents: 'none', transformOrigin: '2px 2px', transition: 'scale 80ms', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,.5))' });
				document.body.appendChild(cursor);
				window.__mediaCursor = { element: cursor, move: (x, y) => { cursor.style.translate = (x - 2) + 'px ' + (y - 2) + 'px'; }, press: down => { cursor.style.scale = down ? '.85' : '1'; } };
			}
			window.__mediaCursor.element.hidden = ${!visible};
			window.__mediaCursor.move(${this.mouse.x}, ${this.mouse.y});
		})()`);
	}
}

class Webview {
	public constructor(private readonly driver: Driver, private readonly sessionId: string, private readonly id: string) {}

	// Evaluates `expression` against the webview's content document. The webview's CSP forbids eval, so the code runs in the host frame.
	public async eval<T = any>(expression: string): Promise<T> {
		const wrapped = '(async () => { const frame = document.getElementById(\'active-frame\'); if (!frame?.contentDocument?.body) throw new Error(\'Webview not ready\'); return await (function (document, window) { return (' + expression + '); })(frame.contentDocument, frame.contentWindow); })()';
		const result = await this.driver.cdp.send('Runtime.evaluate', { expression: wrapped, returnByValue: true, awaitPromise: true }, this.sessionId);
		if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
		return result.result.value;
	}

	public async until(expression: string, name: string, timeout = 20000) {
		const deadline = Date.now() + timeout;
		for (;;) {
			try {
				if (await this.eval(expression)) return;
			} catch { /* Retry until the deadline. */ }
			if (Date.now() > deadline) throw new Error('Timed out waiting for ' + name);
			await Bun.sleep(100);
		}
	}

	// The point at fractions (fx, fy) of an element, in workbench coordinates. `element` is an expression or a CSS selector.
	public async point(element: string, fx = .5, fy = .5): Promise<Point> {
		const find = element.startsWith('=') ? element.slice(1) : 'document.querySelector(' + JSON.stringify(element) + ')';
		const box = await this.eval<Box | null>('(() => { const element = ' + find + '; if (!element) return null; const box = element.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height }; })()');
		if (!box) throw new Error('Missing element ' + element);
		const outer = await this.driver.workbench<Point | null>('(() => { const frame = [...document.querySelectorAll(\'iframe\')].find(frame => frame.src.includes(' + JSON.stringify('id=' + this.id) + ')); if (!frame) return null; const box = frame.getBoundingClientRect(); return { x: box.x, y: box.y }; })()');
		const inner = await this.driver.cdp.send('Runtime.evaluate', { expression: '(() => { const box = document.getElementById(\'active-frame\').getBoundingClientRect(); return { x: box.x, y: box.y }; })()', returnByValue: true }, this.sessionId);
		if (!outer) throw new Error('Webview frame not found');
		return { x: outer.x + inner.result.value.x + box.x + box.width * fx, y: outer.y + inner.result.value.y + box.y + box.height * fy };
	}
}

// Records the workbench while `act` runs, then encodes the frames as a looping GIF.
async function record(driver: Driver, clip: Box, file: string, scratch: string, act: () => Promise<void>) {
	const frames: { file: string; time: number }[] = [];
	await mkdir(scratch, { recursive: true });
	const writes: Promise<unknown>[] = [];
	const stop = driver.cdp.on(message => {
		if (message.method !== 'Page.screencastFrame') return;
		const frame = path.join(scratch, String(frames.length).padStart(5, '0') + '.png');
		frames.push({ file: frame, time: message.params.metadata.timestamp });
		writes.push(writeFile(frame, Buffer.from(message.params.data, 'base64')));
		driver.cdp.send('Page.screencastFrameAck', { sessionId: message.params.sessionId }).catch(() => undefined);
	});
	await driver.cdp.send('Page.startScreencast', { format: 'png', maxWidth: WIDTH, maxHeight: HEIGHT, everyNthFrame: 1 });
	const started = Date.now() / 1000;
	await act();
	const ended = Date.now() / 1000;
	await driver.cdp.send('Page.stopScreencast');
	stop();
	await Promise.all(writes);
	if (!frames.length) throw new Error('The screencast produced no frames');
	frames[0].time = Math.min(frames[0].time, started);
	const list = frames.map((frame, index) => 'file \'' + frame.file + '\'\nduration ' + Math.max(.02, (frames[index + 1]?.time ?? ended) - frame.time).toFixed(3)).join('\n') + '\nfile \'' + frames.at(-1)!.file + '\'\n';
	await writeFile(path.join(scratch, 'frames.txt'), list);
	const filter = 'crop=' + Math.round(clip.width) + ':' + Math.round(clip.height) + ':' + Math.round(clip.x) + ':' + Math.round(clip.y) + ',scale=1200:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle';
	const ffmpeg = Bun.spawn(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(scratch, 'frames.txt'), '-filter_complex', filter, '-fps_mode', 'vfr', '-loop', '0', file], { stdout: 'inherit', stderr: 'inherit' });
	if (await ffmpeg.exited) throw new Error('ffmpeg failed');
}

async function launch(executable: string, directory: string, folder: string) {
	const profile = path.join(directory, 'profile');
	await mkdir(path.join(profile, 'User'), { recursive: true });
	await writeFile(path.join(profile, 'User', 'settings.json'), JSON.stringify({
		'workbench.startupEditor': 'none', 'workbench.tips.enabled': false, 'workbench.enableExperiments': false, 'chat.disableAIFeatures': true,
		'workbench.activityBar.location': 'hidden', 'workbench.secondarySideBar.defaultVisibility': 'hidden', 'window.restoreWindows': 'none',
		'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'extensions.autoCheckUpdates': false, 'security.workspace.trust.enabled': false,
		'git.autofetch': false, 'git.openRepositoryInParentFolders': 'never', 'git-graphity.repository.commits.fetchAvatars': false, 'git-graphity.commitDetailsView.autoCenter': false
	}));
	const child = Bun.spawn([executable, '--ozone-platform=headless', '--ozone-override-screen-size=' + WIDTH + ',' + HEIGHT, '--window-size=' + WIDTH + ',' + HEIGHT, '--remote-debugging-port=0',
		'--no-sandbox', '--disable-gpu', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-telemetry', '--extensionDevelopmentPath=' + root,
		'--user-data-dir=' + profile, '--extensions-dir=' + path.join(directory, 'extensions'), '--new-window', folder], { stdout: 'ignore', stderr: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, TZ: 'Europe/Berlin' } });
	const deadline = Date.now() + 60000;
	for (;;) {
		try {
			const port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
			const targets = await (await fetch('http://127.0.0.1:' + port + '/json')).json() as { type: string; url: string; webSocketDebuggerUrl: string }[];
			const page = targets.find(target => target.type === 'page' && target.url.includes('workbench.html'));
			if (page) return { cdp: await Cdp.connect(page.webSocketDebuggerUrl), child };
		} catch { /* VS Code is still starting. */ }
		if (Date.now() > deadline) { child.kill(); throw new Error('VS Code did not start'); }
		await Bun.sleep(250);
	}
}

const row = (text: string) => '=[...document.querySelectorAll(\'#commitTable tr.commit\')].find(row => row.textContent.includes(' + JSON.stringify(text) + '))';
const menuItem = (text: string) => '=[...document.querySelectorAll(\'[role=menuitem]\')].find(item => item.textContent.startsWith(' + JSON.stringify(text) + '))';
const pathOption = (base: string) => '=[...document.querySelectorAll(\'.omniboxOption\')].find(option => option.querySelector(\'.omniboxPathBase\')?.textContent === ' + JSON.stringify(base) + ')';
const treeFile = (name: string) => '=[...document.querySelectorAll(\'.trow\')].find(row => row.querySelector(\'.cell:last-child .name\')?.textContent === ' + JSON.stringify(name) + ')';
const say = (text: string) => process.stdout.write(text + '\n');

const executable = process.env['VSCODE_EXECUTABLE_PATH'] ?? await downloadAndUnzipVSCode(manifest.engines.vscode.slice(1));
const directory = await mkdtemp(path.join(os.tmpdir(), 'git-graphity-media-'));
let host: Awaited<ReturnType<typeof launch>> | null = null;
try {
	const repo = await createDemoRepository(path.join(directory, 'fixture'));
	await mkdir(output, { recursive: true });
	host = await launch(executable, directory, repo);
	const driver = new Driver(host.cdp);
	await host.cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: SCALE, mobile: false });
	await Bun.sleep(4000);
	await driver.command('View: Close Primary Side Bar');
	await driver.command('View: Close Secondary Side Bar');
	await driver.command('Notifications: Clear All Notifications');
	await driver.command('Git Graphity: View Git Graphity');
	const graph = await driver.webview('Number(document.getElementById(\'commitTable\')?.dataset.totalCommits) > 0');
	await Bun.sleep(1000);
	// VS Code can reopen the secondary side bar while it restores the layout.
	for (let attempt = 0; attempt < 5 && ((await driver.box('.part.auxiliarybar'))?.width ?? 0) > 0; attempt++) {
		await driver.command('View: Close Secondary Side Bar');
		await Bun.sleep(500);
	}
	const editor = (await driver.box('.part.editor'))!;
	const rest = { x: editor.x + editor.width - 4, y: editor.y + editor.height - 4 };
	// Webviews swallow pointer moves, so the workbench keeps the last position it saw and can show a stale hover there. A move over the status bar updates it.
	const settle = async () => {
		const status = (await driver.box('.part.statusbar'))!;
		await driver.move({ x: status.x + status.width * .6, y: status.y + status.height / 2 });
		await Bun.sleep(300);
	};
	// `bottom` crops the shot below that workbench y coordinate.
	const shoot = async (name: string, bottom?: number) => {
		await driver.move(rest); await Bun.sleep(500);
		await driver.screenshot(path.join(output, name), bottom === undefined ? editor : { ...editor, height: Math.min(editor.height, Math.ceil(bottom - editor.y)) });
		say('Captured ' + name);
	};
	const closeCompare = async () => {
		const close = await driver.workbench<Point | null>('(() => { const tab = [...document.querySelectorAll(\'.tab\')].find(tab => tab.textContent.includes(\'↔\')); const button = tab?.querySelector(\'.tab-actions .action-label\'); if (!button) return null; const box = button.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()');
		if (close) await driver.click(close);
		await Bun.sleep(800);
		await settle();
	};
	// Compares main with the checked-out branch from the branch label's context menu.
	const openCompare = async (steps: number) => {
		for (let attempt = 0; ; attempt++) {
			await driver.click(await graph.point('.gitRef.head[data-name="main"] .gitRefName'), { steps: attempt ? 1 : steps, button: 'right' });
			try {
				await graph.until('document.querySelector(\'[role=menuitem]\')', 'branch context menu', 2000);
				break;
			} catch (error) {
				if (attempt === 2) throw error;
			}
		}
		await Bun.sleep(steps > 1 ? 900 : 300);
		await driver.click(await graph.point(menuItem('Compare with Current Branch'), .3), { steps: Math.ceil(steps / 2) });
		const compare = await driver.webview('document.querySelectorAll(\'.trow\').length > 0');
		await Bun.sleep(steps > 1 ? 1200 : 300);
		return compare;
	};

	// The graph with a commit's details open.
	await graph.eval('document.getElementById(\'view\').scrollTo({ top: 0 })');
	await driver.click(await graph.point(row('split view with live preview'), .5));
	await graph.until('document.getElementById(\'cdv\')?.textContent.includes(\'preview.css\')', 'commit details');
	await shoot('graph.png');
	await graph.eval('document.getElementById(\'cdvClose\').click()');

	// The search box: files to filter to, matching commits, and a search of all history.
	await driver.click(await graph.point('#findInput'));
	await driver.type('preview');
	await graph.until('document.querySelector(\'#omniboxList:not([hidden]) .omniboxSearchAll\') && document.querySelectorAll(\'.omniboxOption\').length > 4', 'search suggestions');
	await Bun.sleep(400);
	await shoot('search.png');
	await graph.eval('document.getElementById(\'findClose\').click()');
	await Bun.sleep(400);

	// The graph filtered to one file, following it through a rename.
	await driver.click(await graph.point('#findInput'));
	await driver.type('indexeddb');
	await graph.until(pathOption('indexeddb.ts').slice(1), 'path suggestion');
	await driver.click(await graph.point(pathOption('indexeddb.ts'), .5));
	await graph.until('document.querySelector(\'#pathFilterBar:not([hidden]) .pathFilterCount\')?.textContent === \'2 commits\'', 'file filter');
	await driver.click(await graph.point('.pathFilterFollow'));
	await graph.until('document.querySelector(\'.pathFilterCount\')?.textContent === \'4 commits\'', 'renames followed');
	await driver.click(await graph.point(row('persist notes in IndexedDB'), .5));
	await graph.until('document.getElementById(\'cdv\')?.textContent.includes(\'storage.ts\')', 'filtered commit details');
	await shoot('filter.png', (await graph.point('#cdv', 0, 1)).y + 12);
	await graph.eval('document.getElementById(\'cdvClose\')?.click()');
	await driver.click(await graph.point('.pathFilterClear'));
	await graph.until('document.getElementById(\'pathFilterBar\').hidden', 'cleared filter');
	await Bun.sleep(600);

	// The Compare view, with only the branch's own changes.
	let compare = await openCompare(1);
	await driver.click(await compare.point('#modeSeg [data-value="since"]'));
	await compare.until('document.getElementById(\'modeSeg\').querySelector(\'[aria-checked="true"]\')?.dataset.value === \'since\'', 'branch-only changes');
	await Bun.sleep(600);
	await driver.click(await compare.point(treeFile('main.ts'), .75));
	await compare.until('document.getElementById(\'code\')?.textContent.includes(\'livePreview\')', 'file comparison');
	await shoot('compare.png');
	await closeCompare();
	await graph.eval('document.getElementById(\'cdvClose\')?.click()');

	// The visual rebase planner.
	await driver.click(await graph.point('[aria-label="More actions"]')); await Bun.sleep(300);
	await driver.click(await graph.point(menuItem('Visual rebase'))); await Bun.sleep(600);
	await graph.eval('(() => { const base = document.querySelector(\'dialog[open] [name=base]\'); base.value = \'main\'; base.dispatchEvent(new Event(\'input\', { bubbles: true })); document.querySelector(\'dialog[open] form\').requestSubmit(); })()');
	await graph.until('document.querySelectorAll(\'.rebaseRow\').length === 5', 'rebase plan');
	await graph.eval('(() => { const actions = document.querySelectorAll(\'.rebaseRow select\'); for (const [index, action] of [[2, \'squash\'], [4, \'fixup\']]) { actions[index].value = action; actions[index].dispatchEvent(new Event(\'change\', { bubbles: true })); } })()');
	await shoot('rebase.png');
	await driver.key('Escape'); await Bun.sleep(400);
	await graph.eval('document.querySelector(\'dialog[open]\')?.close()');

	// The demo: open a commit, filter the graph to a file and follow its renames, then compare two branches.
	await graph.eval('document.getElementById(\'view\').scrollTo({ top: 0 })');
	await settle();
	await driver.move({ x: editor.x + editor.width * .62, y: editor.y + editor.height * .55 });
	await driver.showCursor(true);
	await Bun.sleep(300);
	await record(driver, editor, path.join(output, 'demo.gif'), path.join(directory, 'frames'), async () => {
		await Bun.sleep(1200);
		await driver.click(await graph.point(row('split view with live preview'), .35), { steps: 28 });
		await graph.until('document.getElementById(\'cdv\')?.textContent.includes(\'preview.css\')', 'commit details');
		await Bun.sleep(2200);
		await graph.eval('document.getElementById(\'cdvClose\').click()');
		await driver.click(await graph.point('#findInput', .3), { steps: 30 });
		await Bun.sleep(300);
		await driver.type('indexeddb', 140);
		await graph.until(pathOption('indexeddb.ts').slice(1), 'path suggestion');
		await Bun.sleep(1400);
		await driver.click(await graph.point(pathOption('indexeddb.ts'), .3), { steps: 20 });
		await graph.until('document.querySelector(\'.pathFilterCount\')?.textContent === \'2 commits\'', 'file filter');
		await Bun.sleep(1500);
		await driver.click(await graph.point('.pathFilterFollow', .2), { steps: 22 });
		await graph.until('document.querySelector(\'.pathFilterCount\')?.textContent === \'4 commits\'', 'renames followed');
		await Bun.sleep(2200);
		await driver.click(await graph.point('.pathFilterClear'), { steps: 24 });
		await graph.until('document.getElementById(\'pathFilterBar\').hidden', 'cleared filter');
		await Bun.sleep(900);
		compare = await openCompare(26);
		await driver.click(await compare.point('#modeSeg [data-value="since"]'), { steps: 22 });
		await Bun.sleep(1200);
		await driver.click(await compare.point(treeFile('main.ts'), .75), { steps: 24 });
		await Bun.sleep(2600);
		const tab = await driver.workbench<Point>('(() => { const box = [...document.querySelectorAll(\'.tab\')].find(tab => tab.textContent.includes(\'Git Graphity\')).getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()');
		await driver.click(tab, { steps: 26 });
		await Bun.sleep(1000);
	});
	say('Captured demo.gif');
} catch (error) {
	if (host) {
		const failure = path.join(os.tmpdir(), 'git-graphity-media-failure.png');
		const shot = await host.cdp.send('Page.captureScreenshot', { format: 'png' }).catch(() => null);
		if (shot) { await writeFile(failure, Buffer.from(shot.data, 'base64')); say('The window at the failure: ' + failure); }
	}
	throw error;
} finally {
	host?.cdp.close();
	host?.child.kill();
	await host?.child.exited;
	await rm(directory, { recursive: true, force: true });
}
