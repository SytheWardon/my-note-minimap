'use strict';

const obsidian = require('obsidian');
const { Plugin, MarkdownView, PluginSettingTab, Setting, Platform, Notice, Modal, Menu, TFile, TFolder, ItemView, debounce, setIcon, requestUrl } = obsidian;

// Obsidian's own setting for the pull-down Quick Action (Settings > Interface > Configure mobile Quick Action; older
// versions had it under Settings > Mobile).
// Obsidian 1.15 has a real "off": an empty value (shown as "Disabled") and a pull-down then does nothing at all.
// Before 1.15 there was no off: with nothing assigned, every pull-down showed an "Action not configured" prompt. So
// there the action is set to this plugin's own command, which does nothing; Obsidian counts it as configured.
const QUICK_ACTION_KEY = 'mobilePullAction';
const QUICK_ACTION_LEGACY_OFF = 'my-note-minimap:pull-nothing';
const REAL_OFF_SINCE = '1.15.0';
// The value that means "off" on the Obsidian that is running.
function quickActionOff() {
	const v = obsidian.apiVersion;
	return typeof v === 'string' && cmpVer(v, REAL_OFF_SINCE) >= 0 ? '' : QUICK_ACTION_LEGACY_OFF;
}

// A source line counts as at least this many characters of a page, so blank and short lines still take their place.
const PAGE_MIN = 40;

// Where updates come from: the latest GitHub release of this repository (owner/name). The release carries main.js,
// manifest.json and styles.css, exactly what the release workflow publishes.
const UPDATE_REPO = 'SytheWardon/my-note-minimap';
const UPDATE_EVERY_MS = 24 * 60 * 60 * 1000; // the automatic check runs at most once a day

// The version of this code. It travels inside main.js, so it is always the version that is actually running (Obsidian
// only reads manifest.json at start-up, and reading it from disk ourselves caused a hitch). Keep it equal to the
// version in manifest.json; the release workflow refuses to publish if they differ.
const PLUGIN_VERSION = '11.2.38';

// The oldest Obsidian this version works with. It is built for Obsidian 1.16's bars (floating header, native bottom bar,
// the new Find bar); on an older one the plugin does nothing but say so. Keep it equal to minAppVersion in manifest.json.
const MIN_OBSIDIAN = '1.16.2';
function obsidianTooOld() {
	const v = obsidian.apiVersion;
	return typeof v === 'string' && cmpVer(v, MIN_OBSIDIAN) < 0;
}

// 1 if version a is newer than b, -1 if older, 0 if the same ("1.2.3" style, a leading "v" is ignored).
function cmpVer(a, b) {
	const pa = String(a).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
	const pb = String(b).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = (pa[i] || 0) - (pb[i] || 0);
		if (d) return d > 0 ? 1 : -1;
	}
	return 0;
}

const DEFAULTS = {
	autoUpdate: false, // opt-in: look for a new version about once a day, when Obsidian starts (it only tells you; installing is a tap)
	lastUpdateCheck: 0,
	style: 'scrollbar', // 'scrollbar' or 'minimap'
	thumbWidth: null, // px, visible thumb. null = automatic: 14 on a typical phone, nudged a little up or down with screen size
	hitWidth: 64, // px, invisible touch area around the thumb
	thumbColor: '', // '' = Auto: the theme's interactive accent colour (the colour the Find bar and the rest of the plugin use)
	thumbOpacity: 0.75,
	shape: 'pill', // 'pill', 'rounded' or 'square'
	showTrack: true,
	trackIdle: 'fade', // when the bar is idle: 'fade' (the track fades away, and comes back when the note moves) or 'stay'
	glow: false,
	// null = automatic: worked out for this device (see device()). A number is your own choice.
	insetTop: null, // px trimmed off the top of the scrollbar
	insetBottom: null, // px trimmed off the bottom of the scrollbar
	insetEdge: null, // px gap between the scrollbar and the screen edge
	mapTop: null, // px between the header and the top of the minimap (null = measured on this device)
	mapBottom: null, // px between the bottom bar and the bottom of the minimap (null = measured on this device)
	mapEdge: null, // px gap between the minimap and the screen edge (null = automatic, see MAP_EDGE)
	touchEnabled: true, // false = the strip ignores touches (they reach the note)
	touchButton: true, // show an on/off button in the note header
	hideScrollbar: false, // long-press the header button to hide / show the whole strip
	hideNativeScrollbar: true, // hide Obsidian's own scrollbar in notes (the old hide-scrollbar.css snippet, now built in)
	showArrows: true,
	arrowSize: 52, // px height of each arrow button (also its touch zone)
	stepSize: 120, // px scrolled per arrow tap
	holdSpeed: 200, // px per second while an arrow is held; slow enough for the eye to follow the text as it moves
	smooth: true,
	holdGuard: true, // while an arrow is held, a sudden jump of the note that the text did not make with it is put back, not kept
	animateBars: true, // slide/fade the top header and bottom bar while scrolling (with the strip, and Obsidian's own hide-on-scroll)
	barsMs: 450, // length of that slide, in milliseconds
	nativeHdrMs: 380, // Native interface: how long the page's part of the header (the note's title) takes to slide away and back
	menuKeepBars: true, // menus stay between the status bar and the bottom bar; one too tall for that is shown as a scrolling pop-up
	nativeHdrClassic: false, // Native interface: the header has the buttons it had before (no right-sidebar box; Reading/Editing button back)
	nativeHdrDelay: 0, // Native interface: how long it waits before it starts, so it can be matched to Android's own slide
	pageBubble: true, // a small circle with the page number pops out of the bar while the note scrolls
	arrowTap: 'heading', // what tapping an arrow does: 'step' (scroll Step per tap) or 'heading' (jump to the next or previous heading)
	pageHaptics: true, // phone or tablet: a light buzz when the page changes (works with the bubble off too)
	pageLen: 1800, // how much text is one page, in characters (counted in the note's text, so no screen can change it)
	barsStyle: 'slide-fade', // 'slide-fade', 'slide' or 'fade'
	smoothMs: 340, // length of the glide animation
	diagnostics: false, // after letting go of an arrow, show how smoothly the screen kept up
	refreshRate: 0, // Hz of the screen. 0 = automatic (measured from the frame times); otherwise the scrolling is timed to it
	startPrep: true, // get notes and animations ready behind Obsidian's loading screen, so the first scroll is smooth
	refreshAsked: false, // the refresh-rate question is only asked once
	holdLite: true, // faster loading (open from memory, leave the hidden reading view for later, read ahead) and, while an arrow is held, no blur behind the header and bottom bar and the editor draws the next stretch early
	glowColor: '', // '' = same as thumb
	glowBlur: 8,
	glowSpread: 1,
	glowOpacity: 0.8,
	side: 'right',
	width: 12, // % of the note width
	top: 0, // % of the free space (between the header and the bottom bar) left empty above the minimap
	height: 100, // % of that free space
	fastRender: true, // faster minimap: painted on one canvas, and rebuilt almost at once after an edit (the wait grows with what a rebuild costs, so heavy notes stay light)
	dragSlop: 6, // px: while a finger or pointer is held on the strip, movement smaller than this is ignored (0 = off)
	exclusions: [],
	// EXPERIMENTAL: Full Screen Guard (see FullScreenGuard). Off unless switched on under Settings > Experimental.
	zoomOn: false, // Note zoom: pinch to make a note's text bigger or smaller. Off by default
	zoomPct: 100, // the zoom shared by every note (percent)
	zoomPerNote: false, // each note keeps its own zoom instead
	zoomNotes: {}, // note path -> its own zoom, used with zoomPerNote
	zoomShow: true, // a small pill with the percent while zooming
	zoomSvg: true, // embedded SVG drawings (SVG images and inline SVG) zoom with the text
	zoomMin: 100, // the smallest zoom (percent): 100 means a note can only be made bigger than normal
	zoomMax: 300, // the largest zoom (percent)
	searchFind: false, // a tap on the search button opens Find in the note (long press is unchanged). Off by default
	taOn: false, // Tab arrows (the old Tab Arrows plugin): the bottom bar's left and right arrows switch tabs. Off by default
	taWrap: true, // from the last tab, "next" goes to the first (and the other way round)
	taPill: true, // a small pill above the bottom bar saying which tab you are on; while on, the tab button shows a tabs icon
	taTabButton: 'current', // what the tab button shows while the pill is off: 'current' | 'fraction'
	taBuzz: false, // a tiny buzz when the tab changes
	taDebug: false, // a small notice for every tap, to see what it sees
	fsgEnabled: false,
	fsgForce: true, // keep the status bar hidden
	fsgKeepAuto: true, // keep Obsidian's own "Auto full screen" setting on
	fsgCameraEdge: 'device-top', // device-top | top | left | right
	fsgPadding: 0, // least space (px) kept clear on the camera's edge; 0 = no manual minimum (the detected space still applies)
	fsgAuto: true, // find the camera's space automatically (what Android reports, remembered, or measured once with a brief status bar probe)
	fsgLearned: { top: 0, side: 0, tried: false, fails: 0 }, // what was found for this phone: space at the top, at a side, and whether the probe already ran
	rgfEnabled: true, // Rotation fix (the old Rotation Glitch Fix plugin): one clean relayout when the phone turns. On by default
	rgfSettleMs: 160, // ms the screen size must stay unchanged before the layout is released
	rgfHide: true, // paint a clean background instead of the half-resized frames while turning
	rgfRestore: true, // keep the same line at the top of the note after turning
	rgfTrace: false, // record what happens around each turn, for a report (Settings, Rotation fix)
	// Attachments: hidden until switched on by typing "/ attachment(s) enable" into the settings search (see AttachmentsFeature).
	attOn: false,
	attExpanded: [], // folders left open in the Attachments view
	attIgnored: 'canvas, base', // file types left out of the Attachments view (they stay visible in Files)
	attHideEmpty: true, // leave out folders that hold no attachments
	attHideInExplorer: true, // keep attachments out of the Files explorer
	bookmarksOn: true, // long-press the search button: bookmark this page / list of bookmarks
	bookmarks: [], // { id, path, name, line, page, total, t, del }  (del: when the note was deleted; kept for a while, see bookmarkKeepDays)
	bookmarkKeepDays: 3, // days the bookmarks of a deleted note are kept in case the note comes back (0 = remove at once)
};

// The minimap's own edge gap when you have not set one: about where the header's buttons end on a phone, so the
// panel lines up with them instead of hugging the glass.
const MAP_EDGE = 12;
const DESKTOP_INSETS = { insetTop: 0, insetBottom: 0, insetEdge: 0 };
const LINE_H = 2; // px per bar
const GAP = 1; // px between bars
const MAX_ROWS = 3000; // very long notes are sampled
const ROW = LINE_H + GAP; // px from one bar to the next
// One clock for everything that fades in and out while the note moves (the page bubble and the scrollbar's track):
// how long the note must be still before they start to go (just long enough to ride over a single stalled frame),
// and how long they take to go and to come back. Both parts always move together on these.
const NM_QUIET = 260;
const NM_HIDE_MS = 1000;
const NM_SHOW_MS = 320;
// The highlighted band on the minimap is always this tall, wherever you are and however much of the note fits on screen.
const MAP_BAND_H = 40;
const NM_EASE = 'cubic-bezier(0.4, 0, 0.2, 1)';
const NM_EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const H_KEYS = ['', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']; // palette keys by heading level (no string built per row)

const CAN_BUZZ = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';

const FENCE_RE = /^(```|~~~)/;
const HEADING_RE = /^#{1,6}\s/;
const HR_RE = /^(-{3,}|\*{3,}|_{3,})$/;
const LIST_RE = /^([-*+]|\d+[.)])\s/;
const EM_RE = /\*\*[^*]+\*\*|==[^=]+==|(^|[^*])\*[^*\s][^*]*\*/;
const CALLOUT_RE = /^>\s*\[!([\w-]+)\]/;
const LIST_MARK_RE = /^([-*+]|\d+[.)])\s/;
const INLINE_TEST = /[*=`\[~$#_]/;
// Words inside a line that have their own colour in the note: bold, italic, highlight, inline code, links,
// tags, strikethrough, inline maths. Group 1 is only set for a tag (it needs a space or the line start before it).
const INLINE_RE = /\*\*[^*\n]+\*\*|__[^_\n]+__|==[^=\n]+==|`[^`\n]+`|\[\[[^\]\n]+\]\]|\[[^\]\n]*\]\([^)\n]*\)|~~[^~\n]+~~|\$[^$\n]+\$|\*[^*\s][^*\n]*\*|(^|\s)#[A-Za-z][\w/-]*/g;

// Returns a flat list [from, to, colourKey, from, to, colourKey, ...] in characters of the trimmed line, or null.
function inlineRuns(t) {
	let out = null;
	let n = 0;
	let mt;
	INLINE_RE.lastIndex = 0;
	while (n < 24 && (mt = INLINE_RE.exec(t))) {
		const s = mt[0];
		let a = mt.index;
		let key;
		if (mt[1] !== undefined) {
			a += mt[1].length;
			key = 'tag';
		} else {
			const c = s.charCodeAt(0);
			key = c === 42 ? (s.charCodeAt(1) === 42 ? 'b' : 'i') : c === 95 ? 'b' : c === 61 ? 'hl' : c === 96 ? 'ic' : c === 91 ? (s.charCodeAt(1) === 91 ? 'wl' : 'ml') : c === 126 ? 's' : 'mt';
		}
		(out || (out = [])).push(a, mt.index + s.length, key);
		n++;
	}
	return out;
}

// The class of one trimmed line that is not front matter or inside a code fence. The first
// character rules out most of the patterns, so a plain line costs a couple of comparisons
// instead of five regular expressions.
function classifyPlain(t) {
	if (t === '') return 'nm-blank';
	const c = t.charCodeAt(0);
	if (c === 35 && HEADING_RE.test(t)) {
		let n = 1;
		while (t.charCodeAt(n) === 35) n++;
		return 'nm-h' + n;
	}
	if ((c === 45 || c === 42 || c === 95) && HR_RE.test(t)) return 'nm-hr';
	if (c === 62) return 'nm-quote';
	if ((c === 45 || c === 42 || c === 43 || (c >= 48 && c <= 57)) && LIST_RE.test(t)) return 'nm-list';
	// Emphasis needs a '*' or '==' somewhere, so most lines never reach the regular expression.
	if ((t.indexOf('*') !== -1 || t.indexOf('==') !== -1) && EM_RE.test(t)) return 'nm-em';
	return 'nm-text';
}

// Turns note text into one descriptor per line (class + length + indent). Very long notes are
// sampled: only every `step`-th line is described, but every line is still scanned for the front
// matter / code fence state, so the result is exactly what describing every line and then picking
// every `step`-th one would give, at a fraction of the work.
function classify(text, maxRows) {
	const len = text.length;
	// Count the lines without creating them: only the sampled lines (and lines that can change the
	// front matter / fence state) are ever sliced out of the text.
	let total = 1;
	for (let p = text.indexOf('\n'); p !== -1; p = text.indexOf('\n', p + 1)) total++;
	const step = maxRows ? Math.max(1, Math.ceil(total / maxRows)) : 1;
	const out = [];
	let firstEnd = text.indexOf('\n');
	if (firstEnd === -1) firstEnd = len;
	let inFront = text.slice(0, firstEnd).trim() === '---';
	let fence = null;
	let callout = null; // type of the callout the current line sits in, or null
	let pos = 0;

	for (let n = 0; n < total; n++) {
		let end = text.indexOf('\n', pos);
		if (end === -1) end = len;
		const keep = n % step === 0;

		// A line that is not sampled only matters if it can change the front matter / fence state. With no
		// such state open, that means it has to open a fence: its first real character is a backtick or
		// tilde. Most lines start with some other plain ASCII character and are skipped without being
		// sliced out. Anything unusual (control or non-ASCII leading characters) takes the normal path.
		if (!keep && !inFront && fence === null && callout === null) {
			let i = pos;
			let c = text.charCodeAt(i);
			while (i < end && (c === 32 || c === 9)) c = text.charCodeAt(++i);
			if (i >= end || (c > 32 && c < 127 && c !== 96 && c !== 126 && c !== 62)) {
				pos = end + 1;
				continue;
			}
		}

		const raw = text.slice(pos, end);
		pos = end + 1;
		const t = raw.trim();
		let cls;
		let coKey = null;

		if (inFront) {
			cls = 'nm-frontmatter';
			if (n > 0 && (t === '---' || t === '...')) inFront = false;
		} else if (fence) {
			cls = 'nm-code';
			if (t.startsWith(fence)) fence = null;
		} else if ((t.charCodeAt(0) === 96 || t.charCodeAt(0) === 126) && FENCE_RE.test(t)) {
			fence = t.slice(0, 3);
			cls = 'nm-code';
		} else {
			// A callout starts at "> [!type]" and runs for as long as the lines keep starting with ">".
			const c0 = t.charCodeAt(0);
			let title = false;
			if (c0 === 62) {
				if (callout === null) {
					const cm = CALLOUT_RE.exec(t);
					if (cm) {
						callout = cm[1].toLowerCase();
						title = true;
					}
				}
				coKey = callout;
			} else {
				callout = null;
			}
			if (!keep) continue; // not sampled; the state above is all it changes
			cls = c0 === 62 ? (coKey === null ? 'nm-quote' : title ? 'nm-callout-title' : 'nm-callout') : classifyPlain(t);
		}

		if (keep) {
			const item = { cls, len: t.length, indent: raw.length - raw.trimStart().length, ln: n };
			if (coKey !== null) item.co = coKey;
			// Words with their own colour. Headings, code, front matter and rules are one colour all the way along.
			if (cls !== 'nm-code' && cls !== 'nm-frontmatter' && cls !== 'nm-hr' && !(cls.charCodeAt(3) === 104 && cls.charCodeAt(4) >= 49 && cls.charCodeAt(4) <= 54)) {
				let runs = t.length > 1 && INLINE_TEST.test(t) ? inlineRuns(t) : null;
				if (cls === 'nm-list') {
					const lm = LIST_MARK_RE.exec(t);
					if (lm) (runs = runs || []).unshift(0, lm[0].length - 1, 'lm');
				}
				if (runs) item.runs = runs;
			}
			out.push(item);
		}
	}
	return { items: out, step };
}

const clamp01 = (n) => Math.min(1, Math.max(0, n));

// Accepts #RGB, #RRGGBB (with or without #) and returns '#rrggbb', or null.
function normalizeHex(v) {
	let h = String(v).trim().replace(/^#/, '');
	if (/^[0-9a-f]{3}$/i.test(h)) h = h.split('').map((c) => c + c).join('');
	return /^[0-9a-f]{6}$/i.test(h) ? '#' + h.toLowerCase() : null;
}

function hexToRgba(hex, a) {
	const n = parseInt(hex.slice(1), 16);
	return 'rgba(' + ((n >> 16) & 255) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ', ' + a + ')';
}

function hexToHsl(hex) {
	const n = parseInt(hex.slice(1), 16);
	const r = ((n >> 16) & 255) / 255;
	const g = ((n >> 8) & 255) / 255;
	const b = (n & 255) / 255;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const l = (max + min) / 2;
	const d = max - min;
	let h = 0;
	let s = 0;
	if (d) {
		s = d / (1 - Math.abs(2 * l - 1));
		if (max === r) h = ((g - b) / d) % 6;
		else if (max === g) h = (b - r) / d + 2;
		else h = (r - g) / d + 4;
		h *= 60;
		if (h < 0) h += 360;
	}
	return { h, s, l };
}

function hslToHex(h, s, l) {
	h = ((h % 360) + 360) % 360;
	const c = (1 - Math.abs(2 * l - 1)) * s;
	const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
	const m = l - c / 2;
	let rgb;
	if (h < 60) rgb = [c, x, 0];
	else if (h < 120) rgb = [x, c, 0];
	else if (h < 180) rgb = [0, c, x];
	else if (h < 240) rgb = [0, x, c];
	else if (h < 300) rgb = [x, 0, c];
	else rgb = [c, 0, x];
	return '#' + rgb.map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('');
}

// Black or white, whichever reads better on top of this colour.
function readableOn(hex) {
	const n = parseInt(hex.slice(1), 16);
	const lin = (v) => {
		v /= 255;
		return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
	};
	const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
	return lum > 0.4 ? '#000000' : '#ffffff';
}

// Turns whatever getComputedStyle returned (rgb(), rgba(), color(srgb ...)) into '#rrggbb', or null if
// it is missing / see-through.
function computedColorToHex(value) {
	if (!value) return null;
	let m = value.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/);
	let rgb = null;
	let alpha = 1;
	if (m) {
		rgb = [+m[1], +m[2], +m[3]];
		if (m[4] !== undefined) alpha = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
	} else if ((m = value.match(/^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/))) {
		rgb = [+m[1] * 255, +m[2] * 255, +m[3] * 255];
		if (m[4] !== undefined) alpha = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
	}
	if (!rgb || alpha < 0.5) return null;
	return '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

// Theme variables worth offering as quick picks. Anything a theme does not define is skipped, so this
// is safe to keep long. Themes that follow a wallpaper / system colour usually drive these.
const THEME_COLOURS = [
	['--interactive-accent', 'Accent'],
	['--interactive-accent-hover', 'Accent (hover)'],
	['--color-accent', 'Accent base'],
	['--color-accent-1', 'Accent 1'],
	['--color-accent-2', 'Accent 2'],
	['--text-accent', 'Text accent'],
	['--text-accent-hover', 'Text accent (hover)'],
	['--link-color', 'Link'],
	['--tag-color', 'Tag'],
	['--md-sys-color-primary', 'Primary'],
	['--md-sys-color-secondary', 'Secondary'],
	['--md-sys-color-tertiary', 'Tertiary'],
	['--md-sys-color-primary-container', 'Primary container'],
	['--md-sys-color-secondary-container', 'Secondary container'],
	['--md-sys-color-tertiary-container', 'Tertiary container'],
];

const PALETTE_COLOURS = [
	['--color-red', 'Red'],
	['--color-orange', 'Orange'],
	['--color-yellow', 'Yellow'],
	['--color-green', 'Green'],
	['--color-cyan', 'Cyan'],
	['--color-blue', 'Blue'],
	['--color-purple', 'Purple'],
	['--color-pink', 'Pink'],
];

// Reads the live theme and returns the groups of quick-pick swatches: [{ label, items: [{ hex, name }] }].
function collectSwatchGroups(hostEl) {
	const probe = hostEl.createSpan();
	probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;';
	const seen = new Set();
	const resolveVars = (list) => {
		const out = [];
		// What an undefined variable falls back to (the inherited text colour) is not a real swatch.
		probe.style.color = 'rgba(0, 0, 0, 0)';
		const inherited = computedColorToHex(getComputedStyle(hostEl).color);
		for (const [name, label] of list) {
			probe.style.color = 'var(' + name + ', rgba(0, 0, 0, 0))';
			const hex = computedColorToHex(getComputedStyle(probe).color);
			if (!hex || hex === inherited || seen.has(hex)) continue;
			seen.add(hex);
			out.push({ hex, name: label });
		}
		return out;
	};

	const groups = [];
	let theme = [];
	let palette = [];
	try {
		theme = resolveVars(THEME_COLOURS);
		const base = theme.length ? theme[0].hex : null;

		if (base) {
			const { h, s } = hexToHsl(base);
			const sat = Math.max(s, 0.35); // keep greys from producing a row of grey
			const shades = [];
			for (const l of [0.28, 0.4, 0.52, 0.64, 0.76, 0.88]) {
				const hex = hslToHex(h, sat, l);
				if (!seen.has(hex)) {
					seen.add(hex);
					shades.push({ hex, name: 'Shade ' + Math.round(l * 100) + '%' });
				}
			}
			const { l: baseL } = hexToHsl(base);
			const near = [];
			for (const dh of [-40, -20, 20, 40]) {
				const hex = hslToHex(h + dh, sat, Math.min(0.75, Math.max(0.35, baseL)));
				if (!seen.has(hex)) {
					seen.add(hex);
					near.push({ hex, name: 'Hue ' + (dh > 0 ? '+' : '') + dh });
				}
			}
			groups.push({ label: 'From your theme', items: theme });
			if (shades.length) groups.push({ label: 'Shades of your accent', items: shades });
			if (near.length) groups.push({ label: 'Nearby hues', items: near });
		} else if (theme.length) {
			groups.push({ label: 'From your theme', items: theme });
		}

		palette = resolveVars(PALETTE_COLOURS);
		if (palette.length) groups.push({ label: 'Palette', items: palette });
	} finally {
		probe.remove();
	}
	return groups;
}

// Builds an SVG element with its attributes and children in one go.
function svgEl(tag, attrs, kids) {
	const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
	for (const k in attrs) el.setAttribute(k, attrs[k]);
	if (kids) for (const c of kids) el.appendChild(c);
	return el;
}

// Sets inline styles with !important, so nothing in a theme can override them.
// Refresh rates screens really have. A measured frame time within 5% of one of these is treated as exactly that rate,
// so the physics step is the same on every frame instead of wobbling with the timestamps.
const STD_HZ = [30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 240];
function nearestHz(hz) {
	let best = 0;
	let bd = Infinity;
	for (const r of STD_HZ) {
		const d = Math.abs(hz - r) / r;
		if (d < bd) {
			bd = d;
			best = r;
		}
	}
	return bd < 0.05 ? best : 0;
}

function lockStyle(el, styles) {
	for (const k in styles) el.style.setProperty(k, styles[k], 'important');
}

// Obsidian's own scrollbar in notes (editing, preview and reading views). This is the old hide-scrollbar.css snippet; the
// plugin now injects it itself at start-up, so the snippet file is no longer needed.
const NATIVE_SCROLLBAR_STYLE_ID = 'my-note-minimap-hide-native-scrollbar';
const NATIVE_SCROLLBAR_CSS = `
.markdown-source-view .cm-scroller,
.markdown-preview-view,
.markdown-reading-view {
	scrollbar-width: none;
}
.markdown-source-view .cm-scroller::-webkit-scrollbar,
.markdown-preview-view::-webkit-scrollbar,
.markdown-reading-view::-webkit-scrollbar {
	display: none;
}
`;

// ---------------------------------------------------------------------------------------------------------------
// Full Screen Guard (EXPERIMENTAL, off by default; merged in from the separate Full Screen Guard plugin)
//
// Two jobs, both for the phone app, and both only while Settings > Experimental > Full Screen Guard is on:
//   1. Keep the Android status bar hidden. Obsidian's own "Auto full screen" hides it while you scroll down and shows
//      it again when you scroll up or close the keyboard; this stops it coming back.
//   2. Keep the note and Obsidian's bars clear of the camera cutout. Obsidian positions everything with the CSS
//      variables --safe-area-inset-top/right/bottom/left (from what Android reports). With the status bar hidden
//      Android can report 0 although the screen still reaches under the camera, so this keeps space clear on the
//      camera's edge. How much is found automatically (Settings > Experimental > Full Screen Guard > Detect the space
//      automatically, on by default): whenever Android reports a space it is remembered for this phone, and if it has
//      never reported one, the status bar is hidden and shown once, and two things are read: what Android reports for
//      the camera edge, and how much SHORTER the app's view gets when the status bar comes back (Obsidian's layout sits
//      below the status bar, so Android reports 0 for it, but the view loses exactly its height). If neither can be
//      measured the standard 24 px status bar height is used as an estimate. The slider is a minimum on top of that.
//      The space used is the largest of what Android reports now, what was detected, and the slider.
//
// How it reaches the status bar (checked against Obsidian 1.15.0's app.js): Obsidian holds the status bar as a
// Capacitor plugin and calls StatusBar.hide() / StatusBar.show({animation}) on it. Capacitor sends every such call
// through window.Capacitor.nativePromise(pluginName, methodName, options), looked up at call time. So this
//   - calls nativePromise('StatusBar', 'hide') itself, and
//   - wraps nativePromise so that Obsidian's StatusBar.show() is ignored while full screen is forced.
// Every step is guarded: if a piece is missing in some version, that step is skipped and nothing else is affected.
//
// While the feature is off nothing here runs: no wrapper, no listeners, no timers, no probe element. Switching it off
// (or unloading the plugin) undoes everything: the wrapper comes off, the space variables are removed and the status
// bar is shown again.
// ---------------------------------------------------------------------------------------------------------------
const FSG_EDGE_VARS = {
	top: '--safe-area-inset-top',
	right: '--safe-area-inset-right',
	bottom: '--safe-area-inset-bottom',
	left: '--safe-area-inset-left',
};
const FSG_EDGES = ['top', 'right', 'bottom', 'left'];
const FSG_CAMERA_EDGES = ['device-top', 'top', 'left', 'right'];
// Used only when nothing could be measured at all: Android's status bar is 24 dp high and taller on phones with a big camera cutout, so a slightly generous 32 is used (a CSS pixel is a dp in the app).
const FSG_ESTIMATE = 32;

function fsgCapacitor() {
	const cap = window.Capacitor;
	return cap && typeof cap.nativePromise === 'function' ? cap : null;
}

class FullScreenGuard {
	constructor(plugin) {
		this.plugin = plugin;
		this.app = plugin.app;
		this.isReady = false; // the workspace is up (nothing starts before that)
		this.running = false;
		this.sig = ''; // the settings the running guard last applied
		this._timers = new Set();
		this._offs = []; // one function per listener, each takes its listener off again
		this._observer = null;
		this._origNative = null;
		this._wrappedNative = null;
		this._applied = ''; // "side:value" while a space override is on the page
		this._reserved = null; // { side, value } of that override, read by the minimap's own measuring
		this._selfResize = false;
		this._wasHiddenNav = false;
		this._probe = null;
		this._soonT = null;
		this._soonFrom = 0;
		this._probing = false; // the status bar is shown on purpose for a moment, to read the space it takes
	}

	get s() {
		return this.plugin.settings;
	}

	signature() {
		const s = this.s;
		return [s.fsgForce, s.fsgKeepAuto, s.fsgCameraEdge, s.fsgPadding, s.fsgAuto].join('|');
	}

	// On only when it was switched on, on the phone app, once the workspace is up, and while the plugin is loaded.
	wanted() {
		return !this.plugin._unloaded && this.isReady && Platform.isMobileApp && this.s.fsgEnabled === true;
	}

	ready() {
		this.isReady = true;
		this.sync();
	}

	// Brings the guard in line with the settings: starts it, stops it, or applies a changed value. Cheap when nothing
	// that matters changed, so it is safe to call after every settings save.
	sync() {
		if (!this.wanted()) {
			if (this.running) this.stop();
			return;
		}
		if (!this.running) {
			this.start();
			return;
		}
		const sig = this.signature();
		if (sig === this.sig) return;
		this.sig = sig;
		this.refresh();
	}

	// Used after a settings save. Switching the guard on or off happens at once. A changed value (the slider, the plus and
	// minus buttons) is applied once the finger pauses, never on every step: applying means reading the phone's insets,
	// rewriting the page's space variables and laying everything out again, and doing that on every step of a drag or a
	// held button is what made those controls stutter. At most 0.9 s passes before a long drag is applied too.
	syncSoon() {
		const want = this.wanted();
		if (want !== this.running) {
			this.cancelSoon();
			this.sync();
			return;
		}
		if (!want || this.signature() === this.sig) return;
		const now = performance.now();
		if (this._soonT) {
			clearTimeout(this._soonT);
		} else {
			this._soonFrom = now;
		}
		const wait = Math.max(0, Math.min(250, 900 - (now - this._soonFrom)));
		this._soonT = setTimeout(() => {
			this._soonT = null;
			this.sync();
		}, wait);
	}

	cancelSoon() {
		if (this._soonT) clearTimeout(this._soonT);
		this._soonT = null;
	}

	// ----- start / stop ----------------------------------------------------------------------------------------

	listen(target, type, fn) {
		if (!target || typeof target.addEventListener !== 'function') return;
		target.addEventListener(type, fn);
		this._offs.push(() => target.removeEventListener(type, fn));
	}

	watch(owner, ref) {
		this._offs.push(() => owner.offref(ref));
	}

	start() {
		if (this.running) return;
		this.running = true;
		this.sig = this.signature();
		this.learn(this.reportedAll(this.measure())); // the status bar is normally still showing now: whatever Android reports is remembered before it is hidden
		this.installShowBlocker();

		// Obsidian shows the status bar again when the bars come back (the is-hidden-nav class is removed) and when the
		// keyboard closes. The blocker above ignores those calls; this is the second line of defence.
		this._wasHiddenNav = document.body.classList.contains('is-hidden-nav');
		this._observer = new MutationObserver(() => {
			const now = document.body.classList.contains('is-hidden-nav');
			if (this._wasHiddenNav && !now) this.scheduleHide([60, 400]);
			this._wasHiddenNav = now;
		});
		this._observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });

		const settle = () => {
			this.scheduleHide([0, 250, 900]);
			this.scheduleApply([0, 150, 500, 1200]);
		};
		this.listen(window, 'resize', () => {
			if (this._selfResize) return;
			this.scheduleApply([0, 200]);
		});
		this.listen(window, 'orientationchange', settle);
		this.listen(window, 'focus', settle);
		this.listen(window, 'keyboardWillHide', () => this.scheduleHide([60, 400]));
		this.listen(window, 'keyboardDidHide', () => this.scheduleHide([0, 300]));
		this.listen(document, 'visibilitychange', () => {
			if (document.visibilityState === 'visible') settle();
		});
		if (window.screen && window.screen.orientation) this.listen(window.screen.orientation, 'change', settle);

		this.watch(this.app.workspace, this.app.workspace.on('layout-change', () => this.scheduleApply([0])));
		this.watch(this.app.workspace, this.app.workspace.on('css-change', () => this.scheduleApply([0])));
		// Obsidian's own event for a changed app setting.
		this.watch(
			this.app.vault,
			this.app.vault.on('config-changed', (key) => {
				if (key === 'autoFullScreen') this.later(() => this.enforceAutoFullScreen(), 0);
			})
		);

		this.refresh();
		settle();
	}

	stop() {
		if (!this.running) return;
		this.cancelSoon();
		this.running = false; // from here on shouldHideStatusBar() is false, so a wrapper still in the chain lets everything through
		for (const t of this._timers) clearTimeout(t);
		this._timers.clear();
		if (this._observer) {
			this._observer.disconnect();
			this._observer = null;
		}
		for (const off of this._offs.splice(0)) {
			try {
				off();
			} catch (e) {
				/* already gone */
			}
		}
		this._probing = false;
		if (this._verifyT) clearTimeout(this._verifyT);
		this._verifyT = null;
		this.removeProbe();
		const had = this._applied;
		this.clearOverrides();
		if (had) this.nudgeLayout();
		this.removeShowBlocker();
		this.restoreStatusBar();
		if (!this.plugin._unloaded) this.plugin.guardInsetsChanged();
	}

	refresh() {
		if (!this.running) return;
		this.enforceAutoFullScreen();
		if (this.shouldHideStatusBar()) this.scheduleHide([0, 250, 900]);
		else this.restoreStatusBar();
		this.scheduleApply([0, 150, 500]);
		this.later(() => this.probe(false), 1400); // after the hiding above has settled
	}

	later(fn, ms) {
		const t = setTimeout(() => {
			this._timers.delete(t);
			if (this.running) fn();
		}, ms);
		this._timers.add(t);
	}

	// ----- status bar ------------------------------------------------------------------------------------------

	shouldHideStatusBar() {
		return this.running && !!this.s.fsgForce;
	}

	installShowBlocker() {
		const cap = fsgCapacitor();
		if (!cap || this._origNative) return; // _origNative still set: our wrapper is still in the chain (see removeShowBlocker)
		const orig = cap.nativePromise;
		const self = this;
		const wrapped = function (plugin, method) {
			if (plugin === 'StatusBar' && method === 'show' && self.shouldHideStatusBar()) return Promise.resolve();
			return orig.apply(this, arguments);
		};
		this._origNative = orig;
		this._wrappedNative = wrapped;
		cap.nativePromise = wrapped;
	}

	// Takes our wrapper off only if nobody wrapped it again after us. If someone did, it stays in their chain and just
	// passes everything through (shouldHideStatusBar() is false once stopped), and a later start reuses it.
	removeShowBlocker() {
		const cap = fsgCapacitor();
		if (cap && this._wrappedNative && cap.nativePromise === this._wrappedNative) {
			cap.nativePromise = this._origNative;
			this._origNative = null;
			this._wrappedNative = null;
		}
	}

	callNative(method, options) {
		this.callPlugin('StatusBar', method, options).catch(() => {});
	}

	// Asks the phone app itself (through Capacitor) for something. Always returns a promise; it rejects when the app has no
	// such plugin or method, so callers must catch.
	callPlugin(plugin, method, options) {
		const cap = fsgCapacitor();
		if (!cap) return Promise.reject(new Error('no Capacitor'));
		const call = this._origNative || cap.nativePromise;
		try {
			return Promise.resolve(call.call(cap, plugin, method, options || {}));
		} catch (e) {
			return Promise.reject(e);
		}
	}

	withTimeout(p, ms) {
		let t;
		const limit = new Promise((_, reject) => {
			t = setTimeout(() => reject(new Error('timeout')), ms);
		});
		return Promise.race([p, limit]).finally(() => clearTimeout(t));
	}

	// Whether the app says its status bar is showing: true / false, or null when it cannot say.
	async statusBarVisible() {
		try {
			const r = await this.withTimeout(this.callPlugin('StatusBar', 'getInfo'), 900);
			return r && typeof r.visible === 'boolean' ? r.visible : null;
		} catch (e) {
			return null;
		}
	}

	// The variables the Android app writes onto the root element when the page loads (checked in Obsidian 1.15.1's native code:
	// it sets --safe-area-inset-top/bottom/left/right in px, and Obsidian's own layout reads them). They sit above the page's
	// own env() definition, so they can be right when env() says 0. The guard's own override lives on <body>, never read here.
	rootVars() {
		const cs = getComputedStyle(document.documentElement);
		const read = (name) => {
			const n = parseFloat(cs.getPropertyValue(name));
			return Number.isFinite(n) ? Math.max(0, n) : 0;
		};
		return { top: read(FSG_EDGE_VARS.top), right: read(FSG_EDGE_VARS.right), bottom: read(FSG_EDGE_VARS.bottom), left: read(FSG_EDGE_VARS.left) };
	}

	// What the page reports, from both places (env() and the root variables): the larger of the two on each edge.
	reportedAll(r) {
		const v = this.rootVars();
		const out = {};
		for (const e of FSG_EDGES) out[e] = Math.max((r && r[e]) || 0, v[e] || 0);
		return out;
	}

	// After hiding the status bar: asks the app whether it really is hidden. If it still shows, the hide is sent once more;
	// if it still shows after that, one notice says so. (Obsidian 1.15.1 has only the StatusBar plugin, so there is no second route.)
	async verifyHidden() {
		if (!this.shouldHideStatusBar() || this._probing) return;
		this._barVisible = await this.statusBarVisible();
		if (this._barVisible !== true || !this.running) return;
		this.callNative('hide');
		await new Promise((resolve) => setTimeout(resolve, 500));
		if (!this.running || this._probing) return;
		this._barVisible = await this.statusBarVisible();
		if (this._barVisible === true && !this._warned) {
			this._warned = true;
			new Notice('Full screen: the status bar would not hide. Android or another plugin is keeping it.', 8000);
		}
	}

	hideStatusBar() {
		if (this._probing) return; // it is shown on purpose for a moment (see probe())
		if (this.shouldHideStatusBar()) {
			this.callNative('hide');
			if (!this._verifyT) {
				this._verifyT = setTimeout(() => {
					this._verifyT = null;
					if (this.running) this.verifyHidden();
				}, 700);
			}
		}
	}

	restoreStatusBar() {
		// Bring the status bar back, unless Obsidian's own bars are hidden right now (then it should stay hidden too).
		if (!document.body.classList.contains('is-hidden-nav')) this.callNative('show', { animation: 'FADE' });
	}

	scheduleHide(delays) {
		for (const ms of delays) this.later(() => this.hideStatusBar(), ms);
	}

	enforceAutoFullScreen() {
		if (!this.s.fsgKeepAuto || !Platform.isPhone) return;
		const v = this.app.vault;
		try {
			if (v && typeof v.getConfig === 'function' && typeof v.setConfig === 'function' && v.getConfig('autoFullScreen') !== true) {
				v.setConfig('autoFullScreen', true);
			}
		} catch (e) {
			/* leave Obsidian's setting as it is */
		}
	}

	// ----- camera cutout ---------------------------------------------------------------------------------------

	// A zero-size element whose padding is env(safe-area-inset-*): reading its computed padding gives what Android
	// reports right now, in pixels. It reads env() directly, so it is not affected by the variables set below.
	ensureProbe() {
		if (this._probe && this._probe.isConnected) return this._probe;
		const el = document.body.createDiv({ cls: 'full-screen-guard-probe' });
		el.style.cssText =
			'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;box-sizing:content-box;' +
			'padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);';
		this._probe = el;
		return el;
	}

	removeProbe() {
		if (this._probe) this._probe.remove();
		this._probe = null;
	}

	// What Android reports for each edge, in px.
	measure() {
		const cs = getComputedStyle(this.ensureProbe());
		const num = (v) => {
			const n = parseFloat(v);
			return Number.isFinite(n) ? n : 0;
		};
		return { top: num(cs.paddingTop), right: num(cs.paddingRight), bottom: num(cs.paddingBottom), left: num(cs.paddingLeft) };
	}

	// ----- finding the camera's space automatically ------------------------------------------------------------

	// Remembers what Android reports, for this phone: the largest space seen at the top (portrait: the status bar, which holds
	// the camera) and at either side (landscape: the cutout itself). It only ever grows, so a moment when Android reports less
	// (the status bar hidden) cannot make the space jump back and forth. Returns true when something new was learned.
	learn(reported) {
		if (!this.s.fsgAuto) return false;
		const L = this.s.fsgLearned;
		const round = (n) => Math.min(160, Math.round((Number(n) || 0) * 10) / 10);
		const top = round(reported.top);
		const side = round(Math.max(reported.left, reported.right));
		let changed = false;
		if (top > L.top) {
			L.top = top;
			changed = true;
		}
		if (side > L.side) {
			L.side = side;
			changed = true;
		}
		if (changed) this.save();
		return changed;
	}

	save() {
		this.plugin.saveDirty = true;
		this.plugin.saveSoon();
	}

	// The space found for an edge: at a side the cutout's own depth if it was seen, else the top's; 0 when automatic detection is off.
	auto(side) {
		if (!this.s.fsgAuto) return 0;
		const L = this.s.fsgLearned || {};
		const found = side === 'left' || side === 'right' ? L.side || L.top || 0 : L.top || 0;
		// The measuring ran and found nothing at all: use the standard status bar height rather than nothing (the slider can raise it).
		return found || (L.tried ? FSG_ESTIMATE : 0);
	}

	// How much space to keep clear on an edge: the largest of what Android reports, what was found, and the slider.
	spaceFor(side, reported) {
		const pad = Math.max(0, Number(this.s.fsgPadding) || 0);
		return Math.max(reported ? reported[side] : 0, this.auto(side), pad);
	}

	// Measures the space the status bar takes, on this phone, once. The status bar is hidden, then shown with no animation, and
	// two things are read: what Android reports for the camera edge (env), and how much shorter the app's view got (Obsidian's
	// layout sits below the status bar, so Android reports 0 for it, but the view loses exactly its height). The larger is kept. Then
	// it is hidden again. It runs only with automatic detection on, only while nothing is known yet, and only once per phone unless
	// "Detect again" is used. `done(found)` is called when it ends (found = px, 0 when nothing could be measured).
	probe(force, done) {
		if (!this.running || this._probing || !this.s.fsgAuto) {
			if (done) done(0);
			return;
		}
		const L = this.s.fsgLearned;
		if (!force && (L.top > 0 || L.side > 0 || L.tried)) {
			if (done) done(L.top || L.side);
			return;
		}
		if (!fsgCapacitor()) {
			L.tried = true;
			this.save();
			if (done) done(0);
			return;
		}
		this._probing = true;
		const diag = { at: Date.now() };
		this.callNative('hide'); // already hidden is fine; the view is measured without the bar first
		const finish = () => {
			const shown = this.viewHeight();
			const env = this.measure();
			const root = this.rootVars();
			diag.shownH = shown;
			diag.envShown = env.top;
			diag.rootTop = root.top;
			const lost = Math.max(0, (diag.hiddenH || shown) - shown);
			diag.lost = Math.round(lost * 10) / 10;
			// Everything found is combined: the largest value wins.
			{
				if (!this.running) {
					if (done) done(0);
					return;
				}
				const found = Math.min(160, Math.round(Math.max(lost, env.top, root.top) * 10) / 10);
				if (found > L.top) L.top = found;
				const side = Math.round(Math.max(env.left, env.right, root.left, root.right) * 10) / 10;
				if (side > L.side) L.side = side;
				if (found > 0 || side > 0) {
					L.fails = 0;
					L.tried = true;
				} else {
					// Nothing came back: try again a little later (up to three tries in all) before settling for the estimate.
					L.fails = (L.fails || 0) + 1;
					L.tried = L.fails >= 3;
					if (!L.tried) this.later(() => this.probe(true), 2500 * L.fails);
				}
				this._diag = diag;
				this._probing = false;
				this.save();
				this.scheduleHide([0, 200, 600]);
				this.scheduleApply([0, 150, 500, 1200]);
				this.later(() => this.plugin.guardInsetsChanged(), 700);
				if (done) done(found);
			}
		};
		this.later(() => {
			if (!this._probing) return;
			diag.hiddenH = this.viewHeight();
			diag.envHidden = this.measure().top;
			this.callNative('show', { animation: 'NONE' }); // goes around the blocker, which only stops Obsidian's own calls
			let polls = 0;
			const poll = () => {
				if (!this._probing) return;
				// Android updates the view and its numbers a moment after the bar appears: wait for them, but not for ever.
				if (diag.hiddenH - this.viewHeight() >= 8 || this.measure().top > 0 || ++polls >= 14) {
					this.later(finish, 120); // one more beat, so a view that is still settling has settled
				} else {
					this.later(poll, 110);
				}
			};
			this.later(poll, 160);
		}, 450);
	}

	// Forgets what was found and measures again. `done(found)` is called when it is finished.
	redetect(done) {
		const L = this.s.fsgLearned;
		L.top = 0;
		L.side = 0;
		L.tried = false;
		L.fails = 0;
		this._diag = null;
		this.save();
		if (!this.running) {
			if (done) done(0);
			return;
		}
		this.scheduleApply([0]);
		this.probe(true, done);
	}

	// The height of the app's view in px (the status bar being shown or hidden changes it).
	viewHeight() {
		return window.innerHeight;
	}

	// The screen edge the camera is on right now.
	cameraSide() {
		const mode = this.s.fsgCameraEdge;
		if (mode === 'top' || mode === 'left' || mode === 'right') return mode;
		// The camera is at the top of the phone, so its screen edge changes when the phone is turned. angle 0 = upright,
		// 90 = turned so the top of the phone points left, 180 = upside down, 270 = the top points right.
		let angle = window.screen && window.screen.orientation && typeof window.screen.orientation.angle === 'number' ? window.screen.orientation.angle : window.orientation || 0;
		angle = ((Math.round(angle) % 360) + 360) % 360;
		return { 0: 'top', 90: 'left', 180: 'bottom', 270: 'right' }[angle] || 'top';
	}

	clearOverrides() {
		const o = this._origInline || {};
		for (const edge of FSG_EDGES) {
			document.body.style.removeProperty(FSG_EDGE_VARS[edge]);
			if (o[edge]) document.body.style.setProperty(FSG_EDGE_VARS[edge], o[edge]); // whatever was there before the guard
		}
		document.body.style.removeProperty('--window-inset-top');
		this._origInline = null;
		this._applied = '';
		this._reserved = null;
	}

	// The space this guard is holding clear right now ({ side, value }), or null. The minimap reads it so its own
	// margins follow the camera space, which it cannot see through env().
	reserved() {
		return this.running ? this._reserved : null;
	}

	scheduleApply(delays) {
		for (const ms of delays) this.later(() => this.applyInsets(), ms);
	}

	// Sets the safe-area variable of the camera's edge to the space wanted there (see spaceFor): the largest of what Android
	// reports, what was found automatically, and the slider. Plain pixel numbers are used on purpose: Obsidian reads these
	// variables with parseFloat, which cannot read a max() expression. When Android already reports at least that much, and for
	// every other edge, Obsidian's own values are left exactly as they are.
	applyInsets() {
		if (!this.running) return;
		const reported = this.measure();
		if (this.learn(this.reportedAll(reported))) this.later(() => this.plugin.guardInsetsChanged(), 0);
		const side = this.cameraSide();
		const want = this.spaceFor(side, reported);
		if (want <= 0 || want <= reported[side]) {
			if (this._applied) {
				this.clearOverrides();
				this.nudgeLayout();
				this.plugin.guardInsetsChanged();
			}
			return;
		}
		const value = Math.round(want * 100) / 100;
		const key = side + ':' + value;
		if (key === this._applied) return;
		if (!this._origInline) {
			this._origInline = {};
			for (const edge of FSG_EDGES) this._origInline[edge] = document.body.style.getPropertyValue(FSG_EDGE_VARS[edge]);
		}
		for (const edge of FSG_EDGES) {
			if (edge === side) document.body.style.setProperty(FSG_EDGE_VARS[edge], value + 'px');
			else document.body.style.removeProperty(FSG_EDGE_VARS[edge]);
		}
		// Obsidian 1.16 (Android) also keeps the real top inset in --window-inset-top, which the native header, the sheets and
		// the pop-up windows are placed from instead of --safe-area-inset-top. Left alone it says 0 with the status bar
		// hidden, and those parts sit up behind the camera, so it is given the same space (on <body>, over the app's own).
		if (side === 'top') document.body.style.setProperty('--window-inset-top', value + 'px');
		else document.body.style.removeProperty('--window-inset-top');
		this._applied = key;
		this._reserved = { side, value };
		this.nudgeLayout();
		this.plugin.guardInsetsChanged();
	}

	// Let Obsidian (and other plugins) re-measure after the variables changed.
	nudgeLayout() {
		this._selfResize = true;
		try {
			window.dispatchEvent(new Event('resize'));
		} finally {
			this._selfResize = false;
		}
	}

	// The line shown under the settings: what Android reports, which edge, what was found, and the space in use.
	describe() {
		if (!Platform.isMobileApp) return 'Not available on desktop.';
		const r = this.measure();
		if (!this.running) this.removeProbe(); // measured only for this line; nothing stays on the page while the guard is off
		const side = this.cameraSide();
		const used = this.spaceFor(side, r);
		const fmt = (n) => Math.round(n * 10) / 10 + ' px';
		const L = this.s.fsgLearned || {};
		let found;
		if (!this.s.fsgAuto) found = ' Automatic detection is off.';
		else if (L.top > 0 || L.side > 0) found = ' Found for this phone: top ' + fmt(L.top) + ', side ' + fmt(L.side) + '.';
		else if (L.tried) found = ' Could not measure, so an estimate of ' + FSG_ESTIMATE + ' px is used. Raise the slider if bars still touch the camera.';
		else found = ' Not measured yet.';
		const d = this._diag;
		if (d && d.hiddenH) found += ' Last check: view ' + Math.round(d.hiddenH) + ' px with the status bar hidden, ' + Math.round(d.shownH) + ' px showing (' + fmt(d.lost) + ' lost). Android: ' + fmt(d.envShown) + ', app variables: ' + fmt(d.rootTop || 0) + '.';
		if (this._barVisible === true) found += ' Status bar: still showing.';
		else if (this._barVisible === false) found += ' Status bar: hidden.';
		return (
			'Top ' + fmt(r.top) + ', right ' + fmt(r.right) + ', bottom ' + fmt(r.bottom) + ', left ' + fmt(r.left) +
			'. Camera edge: ' + side + '.' + found + ' Space used there: ' + fmt(used) + '.'
		);
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Page bookmarks
//
// Long-press the search button in Obsidian's bottom bar (phones) and a menu opens:
//     Bookmark this page (Page 23)
//     ---------------------------
//     Bookmarks (5)                 -> a list of every bookmarked page, in every note; tap one to go there
// "Bookmark this page" asks for a name, filled in as "Page 23" (the page the bubble shows) for you to keep or change.
//
// How it works with Obsidian (the bar is built in Obsidian's app.js as .mobile-navbar-action-quick-switcher, with a
// click handler directly on it that opens the quick switcher):
//   - a hold of about half a second, with the finger staying put, opens the menu; the click that follows when the
//     finger lifts is cancelled in the capture phase, before it reaches the button, so the quick switcher does not
//     open as well. A normal tap is never touched.
//   - a bookmark keeps the note's path and Obsidian's own scroll value for the top of the screen (a line number),
//     plus the page and page count it had then. Going there uses Obsidian's own way of moving to a place
//     (openFile with a scroll state, or setEphemeralState), the same one links and history use.
//   - bookmarks belong to notes, not to tabs: tapping one switches to the tab that already has that note open, or
//     opens the note in the current tab. They follow a note when it is renamed or moved. When the note is deleted they are put aside, hidden, for a few
//     days (Settings > Keep bookmarks of deleted notes, 3 days by default) and come back by themselves if a note with
//     that path appears again (a newer version put back under the same name); after that time they are removed.
// Everything is off (no listeners at all) while Settings > Page bookmarks is off.
// ---------------------------------------------------------------------------------------------------------------
const BM_HOLD_MS = 480; // how long the search button is held before the menu opens
const BM_MOVE_PX = 20; // moving the finger further than this is a swipe, not a hold (a thumb on a small screen drifts a little)
const BM_SLOP_UP = 22; // px: a press this far above the search button still counts as on it
const BM_SLOP_SIDE = 10; // px: and this far to either side (never into a neighbouring button)
const BM_DAY_MS = 24 * 60 * 60 * 1000;
const BM_PURGE_EVERY_MS = 60 * 60 * 1000; // how often kept bookmarks of deleted notes are checked for expiry

// ---------------------------------------------------------------------------------------------------------------
// Keeping a pop-up clear of the on-screen keyboard
//
// Phones and tablets differ in what the keyboard does to the page. Some shrink the web view (the pop-up is then already
// above the keyboard), some leave the view alone and draw the keyboard on top of it (the lower part of a centred pop-up,
// with its buttons, is hidden), and some change only the "visual viewport". Nothing is assumed: the keyboard's height is
// taken from every source there is (Obsidian's own keyboard events, its --keyboard-height variable, the visual
// viewport), the part of it that has not already shrunk the view is kept, and the pop-up is moved up by exactly as much
// as it needs, with the same ease as the bars. A pop-up taller than the free space is given a maximum height (its
// content then scrolls) so that the title never leaves the screen. When the keyboard goes, the pop-up glides back.
// Nothing changes while no text box in the pop-up has the keyboard.
// ---------------------------------------------------------------------------------------------------------------
// The window's height with no keyboard in it. It is read whenever the window changes size while no text box has the
// keyboard (the plugin keeps it up to date from start-up), so a pop-up that opens while a keyboard is already up still
// knows how much of the keyboard has already shrunk the view.
const KB_VIEW = { full: 0 };
function kbTyping(within) {
	const f = document.activeElement;
	return !!(f && (!within || within.contains(f)) && (f.tagName === 'INPUT' || f.tagName === 'TEXTAREA' || f.isContentEditable));
}
function kbRememberView() {
	if (!kbTyping()) KB_VIEW.full = window.innerHeight;
}

class KeyboardLift {
	constructor(modal) {
		this.modal = modal;
		this.el = modal.modalEl;
		this.on = false;
		this.offs = [];
		this.timers = new Set();
		this.raf = 0;
		this.told = 0; // the keyboard height an event reported last (0 once it has gone)
		this.shift = 0; // how far the pop-up is moved up now
		this.capped = false;
		this.probe = null;
	}

	start() {
		if (this.on || !this.el || !Platform.isMobile) return;
		this.on = true;
		if (!KB_VIEW.full) kbRememberView();
		this.el.addClass('nm-kb-lift');
		const add = (target, type, fn, opts) => {
			if (!target || typeof target.addEventListener !== 'function') return;
			target.addEventListener(type, fn, opts);
			this.offs.push(() => target.removeEventListener(type, fn, opts));
		};
		const shown = (e) => {
			const h = Number(e && e.keyboardHeight);
			this.told = Number.isFinite(h) && h > 0 ? h : this.told;
			this.settle();
		};
		const hidden = () => {
			this.told = 0;
			this.settle();
		};
		add(window, 'keyboardWillShow', shown);
		add(window, 'keyboardDidShow', shown);
		add(window, 'keyboardWillHide', hidden);
		add(window, 'keyboardDidHide', hidden);
		add(window, 'resize', () => this.queue());
		add(window, 'orientationchange', () => this.settle());
		const vv = window.visualViewport;
		add(vv, 'resize', () => this.queue());
		add(vv, 'scroll', () => this.queue());
		add(this.el, 'focusin', () => this.settle());
		add(this.el, 'focusout', () => this.settle());
		// The text box takes the focus a moment after the pop-up opens, and keyboards take a while to arrive.
		this.settle();
	}

	stop() {
		if (!this.on) return;
		this.on = false;
		for (const off of this.offs.splice(0)) off();
		for (const t of this.timers) window.clearTimeout(t);
		this.timers.clear();
		if (this.raf) window.cancelAnimationFrame(this.raf);
		this.raf = 0;
		if (this.probe) this.probe.remove();
		this.probe = null;
		const el = this.el;
		if (el) {
			el.style.translate = '';
			el.style.maxHeight = '';
			el.removeClass('nm-kb-lift');
		}
		this.shift = 0;
	}

	// Looks again now, and a few times while a keyboard is arriving or leaving (some phones send no event at all).
	settle() {
		this.queue();
		for (const ms of [80, 200, 380, 650]) {
			const t = window.setTimeout(() => {
				this.timers.delete(t);
				this.queue();
			}, ms);
			this.timers.add(t);
		}
	}

	queue() {
		if (!this.on || this.raf) return;
		this.raf = window.requestAnimationFrame(() => {
			this.raf = 0;
			if (this.on) this.apply();
		});
	}

	typing() {
		return kbTyping(this.el);
	}

	cssHeight() {
		try {
			return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--keyboard-height')) || 0;
		} catch (e) {
			return 0;
		}
	}

	// How much of the bottom the visual viewport has lost (iOS, and browsers that keep the layout and shrink the viewport).
	viewportLoss() {
		const vv = window.visualViewport;
		const loss = vv ? window.innerHeight - (vv.height + (vv.offsetTop || 0)) : 0;
		return Number.isFinite(loss) ? Math.max(0, loss) : 0;
	}

	// The part of the keyboard that is on top of the view: what is reported, minus whatever already shrank the view.
	keyboard() {
		if (!this.typing()) return 0;
		const resized = Math.max(0, (KB_VIEW.full || window.innerHeight) - window.innerHeight);
		const told = Math.max(this.told, this.cssHeight());
		return Math.max(this.viewportLoss(), told - resized, 0);
	}

	// The notch or status bar at the top of the screen.
	safeTop() {
		if (!this.probe || !this.probe.isConnected) {
			const el = document.body.createDiv();
			el.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top);';
			this.probe = el;
		}
		return parseFloat(getComputedStyle(this.probe).paddingTop) || 0;
	}

	apply() {
		const el = this.el;
		if (!el || !el.isConnected) return;
		const kb = this.keyboard();
		let shift = 0;
		if (kb > 0) {
			const gap = 10;
			const keyTop = window.innerHeight - kb - gap;
			const room = Math.max(160, keyTop - this.safeTop() - 8);
			// offsetTop and offsetHeight ignore the move below, so the pop-up's own place is read without undoing it.
			el.style.maxHeight = '';
			const parent = el.offsetParent;
			const pt = () => (parent ? parent.getBoundingClientRect().top : 0) + el.offsetTop;
			if (el.offsetHeight > room) {
				el.style.maxHeight = Math.floor(room) + 'px';
				this.capped = true;
			} else {
				this.capped = false;
			}
			shift = Math.max(0, Math.ceil(pt() + el.offsetHeight - keyTop));
		} else if (this.capped) {
			el.style.maxHeight = '';
			this.capped = false;
		}
		if (shift === this.shift) return;
		this.shift = shift;
		el.style.translate = shift ? '0 ' + -shift + 'px' : '';
	}
}

class BookmarkNameModal extends Modal {
	constructor(app, opts) {
		super(app);
		this.opts = opts;
	}

	onOpen() {
		const { contentEl } = this;
		this.lift = new KeyboardLift(this); // moves this pop-up up out of the way of the keyboard, on any device
		this.lift.start();
		contentEl.addClass('nm-bm-modal');
		this.titleEl.setText(this.opts.title);
		if (this.opts.subtitle) contentEl.createDiv({ cls: 'nm-bm-sub', text: this.opts.subtitle });
		const input = contentEl.createEl('input', { type: 'text', cls: 'nm-bm-input' });
		input.setAttribute('placeholder', 'Bookmark name');
		input.setAttribute('enterkeyhint', 'done');
		input.setAttribute('maxlength', '80');
		input.value = this.opts.value;
		const row = contentEl.createDiv({ cls: 'nm-bm-actions' });
		const cancel = row.createEl('button', { text: 'Cancel' });
		const save = row.createEl('button', { text: 'Save', cls: 'mod-cta' });
		const done = () => {
			const v = input.value.trim() || this.opts.fallback || this.opts.value;
			this.close();
			this.opts.onSubmit(v);
		};
		save.addEventListener('click', done);
		cancel.addEventListener('click', () => this.close());
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				done();
			}
		});
		window.setTimeout(() => {
			input.focus();
			input.select();
		}, 60);
	}

	onClose() {
		if (this.lift) this.lift.stop();
		this.contentEl.empty();
	}
}

// Wraps the searched words in <mark>, only where the element holds nothing but plain text (shared by the settings search
// and the bookmark filter).
function markWords(el, words) {
	if (!el || !words || !words.length) return;
	for (const n of Array.from(el.childNodes)) if (n.nodeType !== 3) return;
	const text = el.textContent || '';
	const low = text.toLowerCase();
	const spans = [];
	for (const w of words) {
		if (!w) continue;
		let i = low.indexOf(w);
		while (i !== -1) {
			spans.push([i, i + w.length]);
			i = low.indexOf(w, i + w.length);
		}
	}
	if (!spans.length) return;
	spans.sort((a, b) => a[0] - b[0]);
	const merged = [];
	for (const sp of spans) {
		const last = merged[merged.length - 1];
		if (last && sp[0] <= last[1]) last[1] = Math.max(last[1], sp[1]);
		else merged.push([sp[0], sp[1]]);
	}
	const frag = document.createDocumentFragment();
	let pos = 0;
	for (const [a, b] of merged) {
		if (a > pos) frag.appendChild(document.createTextNode(text.slice(pos, a)));
		const m = document.createElement('mark');
		m.className = 'nm-sr-mark';
		m.textContent = text.slice(a, b);
		frag.appendChild(m);
		pos = b;
	}
	if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
	el.empty();
	el.appendChild(frag);
}

// A CSS-style cubic-bezier(x1, y1, x2, y2) as a function of time (0..1) -> progress (0..1), for movement driven from the script.
function cubicBezier(x1, y1, x2, y2) {
	const cx = 3 * x1;
	const bx = 3 * (x2 - x1) - cx;
	const ax = 1 - cx - bx;
	const cy = 3 * y1;
	const by = 3 * (y2 - y1) - cy;
	const ay = 1 - cy - by;
	const X = (t) => ((ax * t + bx) * t + cx) * t;
	const Y = (t) => ((ay * t + by) * t + cy) * t;
	const dX = (t) => (3 * ax * t + 2 * bx) * t + cx;
	return (u) => {
		if (u <= 0) return 0;
		if (u >= 1) return 1;
		let t = u;
		for (let i = 0; i < 8; i++) {
			const e = X(t) - u;
			if (Math.abs(e) < 1e-5) return Y(t);
			const d = dX(t);
			if (Math.abs(d) < 1e-6) break;
			t -= e / d;
		}
		let lo = 0;
		let hi = 1;
		t = u;
		for (let i = 0; i < 24; i++) {
			const e = X(t) - u;
			if (Math.abs(e) < 1e-5) break;
			if (e > 0) hi = t;
			else lo = t;
			t = (lo + hi) / 2;
		}
		return Y(t);
	};
}

// The theme's interactive accent colour as #rrggbb: what "Auto" shows, and where the colour picker starts when you choose Custom.
function themeAccentHex() {
	try {
		const el = document.createElement('span');
		el.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;color:var(--interactive-accent)';
		document.body.appendChild(el);
		const col = getComputedStyle(el).color;
		el.remove();
		const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(col);
		if (m) return '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('');
	} catch (e) {
		/* the theme could not be read */
	}
	return '#a32100';
}

function prefersReducedMotion() {
	return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

// One entrance for everything a search brings back or shows, the same in every search (settings, bookmarks, attachments):
// rows rise a little and settle, one after another, with a long soft landing (a quint ease-out). A single motion, never a loop.
const SR_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

// Only what is on screen is animated. A search that is cleared can bring back a hundred rows at once; each animated row is a graphics
// layer of its own, which is what made the weaker phone lag and the warm one stutter. Rows below the fold are in place, with nothing
// to see, by the time anyone scrolls to them. At most SR_RISE_MAX rows move, and the stagger counts only the rows that do.
const SR_RISE_MAX = 16;

function srRise(els) {
	if (prefersReducedMotion()) return;
	const vh = window.innerHeight || 800;
	let i = 0;
	for (const el of els) {
		if (!el || !el.animate) continue;
		const r = el.getBoundingClientRect(); // the layout is worked out once for all of them
		if ((!r.width && !r.height) || r.bottom < 0 || r.top > vh) continue;
		el.animate([{ opacity: 0, transform: 'translateY(14px) scale(0.985)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }], {
			duration: 420,
			delay: Math.min(i, 10) * 28,
			easing: SR_EASE,
			fill: 'backwards',
		});
		if (++i >= SR_RISE_MAX) break;
	}
}

// The "nothing matches" message and the answer to a typed command come in the same way, as one piece.
function srEmptyIn(el) {
	if (prefersReducedMotion() || !el || !el.animate) return;
	el.animate([{ opacity: 0, transform: 'translateY(14px) scale(0.97)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }], { duration: 420, easing: SR_EASE, fill: 'backwards' });
}

// Tapping the clear button (or Esc) gives the bar a small press that settles back, so the tap is felt before the list moves.
// It animates the separate `scale` property, not `transform`: the bar already has a transform of its own while it has focus (a
// small lift and growth), and an animation of `transform` replaces it for as long as it runs and then lets go, which showed as
// the bar dropping a few pixels and snapping back when the press ended. `scale` stacks on top of the transform instead.
function srPulse(field) {
	if (prefersReducedMotion() || !field || !field.animate) return;
	field.animate([{ scale: '1' }, { scale: '0.985', offset: 0.28 }, { scale: '1' }], { duration: 360, easing: SR_EASE });
}

// Swiping sideways in a search box is for the text (moving the cursor, selecting), not for Obsidian's own swipe, which slides the
// sidebars and the note. Obsidian's swipe handler skips anything inside an element marked data-ignore-swipe (it does the same for its
// sliders and resize handles), so the search bars carry that mark. `own` is false when the element already had it before us.
function srNoSwipe(el) {
	if (!el || !el.dataset) return false;
	if (el.dataset.ignoreSwipe === 'true') return false;
	el.dataset.ignoreSwipe = 'true';
	return true;
}

// Putting the keyboard away (the back gesture) leaves the box focused, so it keeps its focus colour, and the next tap anywhere near
// it (the buttons at the bottom, the view switcher) hands the focus back and brings the keyboard up again. So the box lets go of the
// focus when the keyboard goes. `isMine(input)` says which boxes. Returns the function that stops listening.
function srLetGoWithKeyboard(isMine) {
	const fn = () =>
		window.setTimeout(() => {
			const a = document.activeElement;
			if (a && a.tagName === 'INPUT' && isMine(a)) a.blur();
		}, 30);
	window.addEventListener('keyboardDidHide', fn);
	return () => window.removeEventListener('keyboardDidHide', fn);
}

// Closing Find (see FindStyle.leave): how long the field and buttons take to rise away and fade. The note then glides up for as long as
// the bars take to slide away (a little less), and the same safety applies as everywhere else: whatever happens to the animation, Find
// is closed shortly after, so it can never get stuck open.
const FIND_LEAVE_MS = 170;

class BookmarksModal extends Modal {
	constructor(app, bm) {
		super(app);
		this.bm = bm;
		this.filter = '';
	}

	onOpen() {
		this.lift = new KeyboardLift(this); // the filter box raises the keyboard too
		this.lift.start();
		this.titleEl.setText('Page bookmarks');
		this.contentEl.addClass('nm-bm-modal');
		// The darkness behind the list (see .nm-bm-glass) belongs to this page alone: the long-press popup has none, so
		// nothing is swapped when the page opens. The darkness settles in slowly while the list rises into place.
		this.containerEl.addClass('nm-bm-glass');
		const bg = this.containerEl.querySelector('.modal-bg');
		const panel = this.containerEl.querySelector('.modal');
		if (!prefersReducedMotion()) {
			try {
				if (bg && bg.animate) bg.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 380, easing: 'cubic-bezier(0.22, 0.61, 0.36, 1)', fill: 'backwards' });
				if (panel && panel.animate) {
					panel.animate(
						[{ opacity: 0, transform: 'translateY(18px) scale(0.97)' }, { opacity: 1, transform: 'none' }],
						{ duration: 360, delay: 40, easing: 'cubic-bezier(0.2, 0.9, 0.25, 1)', fill: 'backwards' }
					);
				}
			} catch (e) {
				/* no animation */
			}
		}
		this.render();
	}

	onClose() {
		if (this.lift) this.lift.stop();
		this.contentEl.empty();
	}

	// Leaving: the list sinks and fades quickly (180 ms), and the darkness behind it lifts more slowly (320 ms), so the note
	// is uncovered after the list is gone. `after` (optional) runs once the list itself is gone, so whatever follows (going
	// to a bookmark) never overlaps the closing, which is what raised and dropped the keyboard; the lifting darkness then
	// finishes over the note that was gone to. Whatever happens to the animations, the pop-up is closed shortly after, so
	// it can never get stuck open.
	close(after) {
		if (this._closing) return;
		const run = typeof after === 'function' ? after : null;
		const el = this.containerEl;
		const panel = el ? el.querySelector('.modal') : null;
		const bg = el ? el.querySelector('.modal-bg') : null;
		if (!el || !panel || !panel.animate || prefersReducedMotion()) {
			this._closing = true;
			super.close();
			if (run) window.setTimeout(run, 0);
			return;
		}
		this._closing = true;
		let ran = false;
		let done = false;
		const runAfter = () => {
			if (ran) return;
			ran = true;
			if (run) window.setTimeout(run, 0);
		};
		const finish = () => {
			if (done) return;
			done = true;
			super.close();
			runAfter();
		};
		try {
			const p = panel.animate(
				[{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(14px) scale(0.97)' }],
				{ duration: 180, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' }
			);
			p.onfinish = runAfter;
			if (bg && bg.animate) {
				const b = bg.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 320, easing: 'cubic-bezier(0.2, 0.6, 0.3, 1)', fill: 'forwards' });
				b.onfinish = finish;
			} else {
				p.onfinish = finish;
			}
		} catch (e) {
			finish();
		}
		window.setTimeout(finish, 440);
	}

	render() {
		const c = this.contentEl;
		c.empty();
		const all = this.bm.list;
		if (!all.length) {
			this.keptNote(c);
			c.createDiv({ cls: 'nm-bm-empty', text: 'No bookmarks yet. Hold the search button and choose "Bookmark this page".' });
			return;
		}
		this.sr = null;
		if (all.length > 8) this.mountFilter(c, () => listEl);
		const listEl = c.createDiv({ cls: 'nm-bm-list' });
		this.renderList(listEl, false);
		this.keptNote(c);
	}

	// The same search bar as the settings page: a pill with a search icon, a result count and a clear button, the accent
	// outline with a faint glow on focus, matches marked, and the rows rising into place after each change.
	mountFilter(c, getList) {
		const bar = c.createDiv({ cls: 'nm-sr nm-bm-sr' });
		const field = bar.createDiv({ cls: 'nm-sr-field' });
		setIcon(field.createSpan({ cls: 'nm-sr-icon' }), 'search');
		const input = field.createEl('input', {
			cls: 'nm-sr-input',
			type: 'text',
			attr: { placeholder: 'Filter bookmarks', 'aria-label': 'Filter bookmarks', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search' },
		});
		input.value = this.filter;
		const count = field.createSpan({ cls: 'nm-sr-count', attr: { 'aria-live': 'polite' } });
		const clear = field.createEl('button', { cls: 'nm-sr-clear', attr: { type: 'button', 'aria-label': 'Clear filter' } });
		setIcon(clear, 'x');
		bar.toggleClass('has-value', input.value.length > 0);
		this.sr = { bar, input, count };
		const apply = () => {
			this.filter = input.value;
			bar.toggleClass('has-value', input.value.length > 0);
			const list = getList();
			this.renderList(list, true);
			list.scrollTop = 0;
		};
		input.addEventListener('input', apply);
		clear.addEventListener('click', () => {
			srPulse(field);
			input.value = '';
			apply();
			input.focus();
		});
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Escape' && input.value) {
				e.preventDefault();
				e.stopPropagation(); // clears the filter first, instead of closing the list
				srPulse(field);
				input.value = '';
				apply();
			} else if (e.key === 'Enter') {
				e.preventDefault();
				input.blur(); // puts the keyboard away so the list can be scrolled
			}
		});
		if (!prefersReducedMotion() && bar.animate) {
			bar.animate([{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 320, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' });
		}
	}

	// A quiet line for the bookmarks of deleted notes that are being kept: they are hidden, and come back if the note does.
	keptNote(c) {
		const kept = this.bm.kept;
		if (!kept.length) return;
		const ms = this.bm.keepMs();
		const first = Math.min(...kept.map((b) => b.del + ms));
		const row = c.createDiv({ cls: 'nm-bm-kept' });
		setIcon(row.createSpan({ cls: 'nm-bm-kept-icon' }), 'clock');
		const when = new Date(first).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
		row.createSpan({ cls: 'nm-bm-kept-text', text: kept.length + (kept.length === 1 ? ' bookmark' : ' bookmarks') + ' of deleted notes kept until ' + when + '. They return if the note comes back.' });
		const btn = row.createEl('button', { cls: 'nm-bm-kept-btn', text: 'Remove', attr: { type: 'button' } });
		btn.addEventListener('click', () => {
			this.bm.forgetKept();
			this.render();
		});
	}

	renderList(listEl, animate) {
		listEl.empty();
		const words = this.filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
		this.words = words;
		const here = this.bm.activePath();
		const match = (b) => {
			if (!words.length) return true;
			const hay = (b.name + ' ' + this.bm.noteName(b)).toLowerCase();
			return words.every((w) => hay.includes(w));
		};
		const mine = this.bm.list.filter((b) => b.path === here && match(b)).sort((a, b) => a.line - b.line);
		const other = this.bm.list
			.filter((b) => b.path !== here && match(b))
			.sort((a, b) => this.bm.noteName(a).localeCompare(this.bm.noteName(b)) || a.line - b.line);
		const total = mine.length + other.length;
		if (this.sr) this.sr.count.setText(words.length ? (total === 1 ? '1 result' : total + ' results') : '');
		if (!total) {
			const empty = listEl.createDiv({ cls: 'nm-sr-empty' });
			const art = empty.createDiv({ cls: 'nm-sr-empty-art' });
			const gi = typeof obsidian.getIcon === 'function' ? obsidian.getIcon('search-x') : null;
			setIcon(art, gi ? 'search-x' : 'search');
			empty.createDiv({ cls: 'nm-sr-empty-title', text: 'No bookmarks match \u201c' + this.filter.trim() + '\u201d' });
			empty.createDiv({ cls: 'nm-sr-empty-hint', text: 'Try a shorter or different word.' });
			if (animate) srEmptyIn(empty);
			return;
		}
		if (mine.length) {
			listEl.createDiv({ cls: 'nm-bm-head', text: 'This note' });
			for (const b of mine) this.row(listEl, b, false);
		}
		if (other.length) {
			if (mine.length) listEl.createDiv({ cls: 'nm-bm-head', text: 'Other notes' });
			for (const b of other) this.row(listEl, b, true);
		}
		// Rows rise into place one after another after a change (a short, single motion, never a loop).
		if (animate) srRise(Array.from(listEl.children));
	}

	row(parent, b, showNote) {
		const row = parent.createDiv({ cls: 'nm-bm-row' });
		const main = row.createDiv({ cls: 'nm-bm-main' });
		const ic = main.createSpan({ cls: 'nm-bm-icon' });
		setIcon(ic, 'bookmark');
		const txt = main.createDiv({ cls: 'nm-bm-text' });
		const nameEl = txt.createDiv({ cls: 'nm-bm-name', text: b.name });
		markWords(nameEl, this.words);
		const sub = (showNote ? this.bm.noteName(b) + ' \u00b7 ' : '') + (b.page ? 'Page ' + b.page + (b.total ? ' of ' + b.total : '') : 'Saved place');
		const noteEl = txt.createDiv({ cls: 'nm-bm-note', text: sub });
		markWords(noteEl, this.words);
		main.addEventListener('click', () => {
			// Put the keyboard away (the filter box may hold it), then go only once the list has closed.
			this.bm.blurTyping();
			this.close(() => this.bm.go(b));
		});
		const edit = row.createEl('button', { cls: 'nm-bm-btn clickable-icon', attr: { 'aria-label': 'Rename' } });
		setIcon(edit, 'pencil');
		edit.addEventListener('click', () => {
			new BookmarkNameModal(this.app, {
				title: 'Rename bookmark',
				subtitle: this.bm.noteName(b),
				value: b.name,
				onSubmit: (v) => {
					b.name = v;
					this.bm.changed();
					this.render();
				},
			}).open();
		});
		const del = row.createEl('button', { cls: 'nm-bm-btn clickable-icon', attr: { 'aria-label': 'Delete' } });
		setIcon(del, 'trash-2');
		del.addEventListener('click', () => {
			this.bm.remove(b);
			this.render();
		});
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Search button opens Find (off by default)
//
// With this on, a quick tap on the search button in the phone bottom bar opens Find in the note you are reading
// (Obsidian's own "Search in the current note" command, the same bar as Menu > Find...) instead of the quick switcher.
// Only a tap: holding the button still does what it did (the bookmark menu when Page bookmarks is on), so nothing is lost.
// When there is no note to search in (a graph, settings, an empty tab), the tap goes to Obsidian untouched.
// Nothing is listening while the setting is off.
// ---------------------------------------------------------------------------------------------------------------
function searchButtonOf(el) {
	const a = el && el.closest ? el.closest('.mobile-navbar-action') : null;
	if (!a) return null;
	if (a.classList.contains('mobile-navbar-action-quick-switcher')) return a;
	return a.querySelector('.lucide-search, [data-icon="search"]') ? a : null; // other builds of the bar
}

// ---------------------------------------------------------------------------------------------------------------
// The bottom bar's search button, under Obsidian 1.16's Native interface
//
// With Native interface on (Settings > Appearance, on by default), Android draws the bottom bar itself. It does not touch
// the DOM buttons: a tap calls the button's own onClick, and a long press is only handed on if the button has a menu
// that opens "on hold". So the touch listeners (SearchFind, PageBookmarks) never hear anything. Obsidian's own button
// object (app.mobileNavbar.buttons.get('quick-switcher')) is the door in:
//   - its onClick is wrapped: a tap opens Find in the note (when that setting is on and a note is open);
//   - a menu "on hold" is set that opens the bookmark popup (when Page bookmarks is on).
// With Native interface off the touch listeners work as before, and nothing is changed on the button. Everything is
// put back as it was when the setting is off or the plugin is turned off.
// ---------------------------------------------------------------------------------------------------------------
// Pop-up menus (a note's "..." menu and the like) on phones: Obsidian lets them run the full height of the screen, which puts
// them under the camera cut-out and the status bar above and the gesture bar below. This keeps each one inside the safe
// area, lets its list scroll when it does not fit, and moves it up or down just enough to stay in view. Bottom sheets
// (.mod-sheet) are Obsidian's own and are left alone.
// Obsidian's Native interface draws the header buttons itself, from what getAndroidHeader() returns. That list always ends
// with a button for the right sidebar and leaves out the note's Reading/Editing button. This wraps that one function so the
// header has the buttons it had before the Native interface: the plugin's buttons, the Reading/Editing button, the three
// dots. Anything unexpected leaves Obsidian's own list as it is.
class NativeHeader {
	constructor(plugin) {
		this.plugin = plugin;
		this.app = plugin.app;
		this._n = null;
	}

	get on() {
		return Platform.isMobile && this.plugin.settings.nativeHdrClassic === true;
	}

	start() {
		this.hook();
		this.poke();
	}

	stop() {
		const n = this._n;
		if (n) {
			this._n = null;
			// Only if it is still ours (see the tab arrows, which do the same for the bottom bar).
			if (n.chrome.getAndroidHeader === n.wrapper) {
				if (n.own) n.chrome.getAndroidHeader = n.original;
				else delete n.chrome.getAndroidHeader;
			}
			this.poke(n.chrome);
		}
	}

	hook() {
		const nc = this.app.nativeChrome;
		if (!nc || this._n || typeof nc.getAndroidHeader !== 'function') return;
		const original = nc.getAndroidHeader;
		const own = Object.prototype.hasOwnProperty.call(nc, 'getAndroidHeader');
		const self = this;
		const wrapper = function (...args) {
			const out = original.apply(this, args);
			try {
				self.patch(this, out);
			} catch (e) {
				/* the header stays Obsidian's own */
			}
			return out;
		};
		nc.getAndroidHeader = wrapper;
		this._n = { chrome: nc, original, own, wrapper };
	}

	// The Reading/Editing button of the note on show, if it has one.
	modeButton(nc) {
		if (typeof nc.getHeaderView !== 'function' || typeof nc.getHeaderButtons !== 'function') return null;
		const hb = nc.getHeaderButtons(nc.getHeaderView());
		if (!hb || !hb.el || !Array.isArray(hb.buttons)) return null;
		const kids = Array.from(hb.el.children || []);
		for (const el of kids) {
			const b = hb.buttons.find((x) => x && x.el === el);
			if (b && b.role === 'view-mode' && el.offsetParent !== null) return b;
		}
		return null;
	}

	patch(nc, out) {
		if (!this.on || !out || !Array.isArray(out.actions)) return;
		let acts = out.actions.filter((b) => !(b && b.id === 'view-actions:right-sidebar'));
		if (!acts.some((b) => b && b.id === 'view-actions:mode') && typeof nc.getNativeButton === 'function') {
			const mode = this.modeButton(nc);
			if (mode) {
				const nb = nc.getNativeButton('view-actions:mode', mode);
				const at = acts.findIndex((b) => b && b.id === 'view-actions:more');
				if (at >= 0) acts.splice(at, 0, nb);
				else acts.push(nb);
			}
		}
		out.actions = acts;
	}

	poke(nc) {
		try {
			const c = nc || this.app.nativeChrome;
			if (c && typeof c.requestPost === 'function') {
				c.lastMessage = null;
				c.requestPost();
			}
		} catch (e) {
			/* it is sent at the next change anyway */
		}
	}
}

// Where the small "Tab 2 of 5" pill goes, just above the bottom bar. A bar wide enough for it (more than the pill and a margin
// each side) gets the pill centred on it; a bar narrower than that (only the tab and search buttons) gets it lined up with the
// bar's left edge, the way the bookmark popup is. The bar's size is read each time the pill shows, so as the bar grows (an arrow
// appears) the pill moves to its middle. With the Native interface the bar is the pill Android draws at the left, not the red button.
function placeTabPill(plugin, el) {
	const vh = window.innerHeight;
	let barLeft = null;
	let barWidth = 0;
	let top = vh - 70;
	try {
		const bm = plugin.bookmarks;
		if (bm && typeof bm.nativeBar === 'function' && bm.nativeBar()) {
			const g = bm.nativeGeometry();
			barLeft = g.left;
			barWidth = g.width;
			top = g.top;
		} else {
			const nav = document.querySelector('.mobile-navbar');
			const r = nav && nav.isConnected ? nav.getBoundingClientRect() : null;
			if (r && r.height > 0 && r.width > 0) {
				barLeft = r.left;
				barWidth = r.width;
				top = r.top;
			}
		}
	} catch (e) {
		/* centred above where a bar of the usual size would be */
	}
	const pw = el.offsetWidth || 96;
	let cx = window.innerWidth / 2;
	if (barLeft !== null) cx = barWidth >= pw + 32 ? barLeft + barWidth / 2 : barLeft + pw / 2;
	el.style.left = Math.round(cx) + 'px';
	el.style.bottom = Math.max(16, Math.round(vh - top + 10)) + 'px';
}

class MenuFit {
	constructor(plugin) {
		this.plugin = plugin;
		this.mo = null;
		this.probe = null;
		this.pending = new Set();
		this.raf = 0;
		this.hooked = null;
		this.fallbackAt = 0;
		this.anchor = null;
		this.open = null;
		this.shownProto = null;
		this.mq = null;
		this.noGhost = 0;
	}

	wanted() {
		return !this.plugin._unloaded && Platform.isMobile;
	}

	start() {
		if (this.mo || !this.wanted()) return;
		this.hook();
		this.watchMenus();
		this.mo = new MutationObserver((list) => {
			for (const r of list) {
				for (const n of Array.from(r.addedNodes)) {
					if (n instanceof HTMLElement && n.classList.contains('menu') && !n.classList.contains('nm-menu-ghost')) {
						const mine = !!this.fallbackAt && performance.now() - this.fallbackAt < 1500;
						if (mine) n.classList.add('nm-menu-native');
						this.fallbackAt = 0;
						if (mine) {
							this.fit(n); // placed before it is shown, so it does not move once it is on its way in
							this.openAnim(n);
						}
						this.queue(n);
					}
				}
				for (const n of Array.from(r.removedNodes)) {
					if (n instanceof HTMLElement && n.classList.contains('nm-menu-native') && !n.classList.contains('nm-menu-ghost')) this.closeAnim(n);
				}
			}
		});
		this.mo.observe(document.body, { childList: true });
		for (const m of Array.from(document.body.querySelectorAll(':scope > .menu'))) this.queue(m);
	}

	stop() {
		this.unhook();
		this.unwatchMenus();
		for (const g of Array.from(document.querySelectorAll('.nm-menu-ghost'))) g.remove();
		if (this.mo) this.mo.disconnect();
		this.mo = null;
		if (this.raf) cancelAnimationFrame(this.raf);
		this.raf = 0;
		this.pending.clear();
		if (this.probe) this.probe.remove();
		this.probe = null;
		for (const m of Array.from(document.body.querySelectorAll(':scope > .menu'))) this.reset(m);
	}

	queue(menu) {
		this.pending.add(menu);
		if (this.raf) return;
		// two frames: Obsidian positions the menu after it is added
		this.raf = requestAnimationFrame(() => {
			this.raf = requestAnimationFrame(() => {
				this.raf = 0;
				const all = Array.from(this.pending);
				this.pending.clear();
				for (const m of all) this.fit(m);
			});
		});
	}

	// With Obsidian's Native interface Android draws the menus, and it lets one run the whole height of the screen: under the status
	// bar and over the bottom bar. The plugin cannot size Android's menu, so a menu that is too tall for the space between the two bars
	// is handed back to Obsidian, which shows it as its own pop-up, and that one is kept between the bars and scrolls (see fit).
	// Android's menu grows out of the button and fades; Obsidian's pop-up just appears and vanishes. This one grows out of the point the
	// menu was opened from, and on the way out a copy of it fades while the real one is already gone (Obsidian takes the menu off the
	// page the moment it closes).
	openAnim(menu) {
		try {
			if (prefersReducedMotion() || !menu.animate) return;
			const r = menu.getBoundingClientRect();
			const a = this.anchor;
			const ox = a ? Math.max(0, Math.min(r.width, a.x - r.left)) : r.width;
			const oy = a ? Math.max(0, Math.min(r.height, a.y - r.top)) : 0;
			menu.style.transformOrigin = ox + 'px ' + oy + 'px';
			menu.animate([{ opacity: 0, transform: 'scale(0.86)' }, { opacity: 1, transform: 'scale(1)' }], { duration: 210, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
		} catch (e) {
			/* it just appears */
		}
	}

	// A menu is opened at the button that was tapped. When the screen turns that place is somewhere else (or not there at all), and the
	// menu stays where it was, half off the screen. Android's own menus close when the screen turns, so any menu that is open does too.
	watchMenus() {
		try {
			const proto = Menu && Menu.prototype;
			if (proto && typeof proto.showAtPosition === 'function' && !proto.showAtPosition.nmSeen) {
				const self = this;
				const orig = proto.showAtPosition;
				const seen = function (...args) {
					self.open = this;
					return orig.apply(this, args);
				};
				seen.nmSeen = true;
				this.shownProto = { proto, orig, seen };
				proto.showAtPosition = seen;
			}
		} catch (e) {
			this.shownProto = null;
		}
		try {
			this.mq = window.matchMedia('(orientation: portrait)');
			this.onTurn = () => this.closeOpen();
			if (this.mq.addEventListener) this.mq.addEventListener('change', this.onTurn);
			else if (this.mq.addListener) this.mq.addListener(this.onTurn);
		} catch (e) {
			this.mq = null;
		}
	}

	unwatchMenus() {
		const h = this.shownProto;
		this.shownProto = null;
		try {
			if (h && h.proto.showAtPosition === h.seen) h.proto.showAtPosition = h.orig;
		} catch (e) {
			/* already gone */
		}
		try {
			if (this.mq && this.onTurn) {
				if (this.mq.removeEventListener) this.mq.removeEventListener('change', this.onTurn);
				else if (this.mq.removeListener) this.mq.removeListener(this.onTurn);
			}
		} catch (e) {
			/* gone */
		}
		this.mq = null;
		this.open = null;
	}

	closeOpen() {
		this.noGhost = performance.now(); // its copy would fade out at the old place
		for (const g of Array.from(document.querySelectorAll('.nm-menu-ghost'))) g.remove();
		let closed = false;
		try {
			const m = this.open;
			this.open = null;
			if (m && typeof m.hide === 'function') {
				m.hide();
				closed = true;
			}
		} catch (e) {
			/* try Escape below */
		}
		try {
			if (!closed && document.body.querySelector(':scope > .menu:not(.nm-menu-ghost)')) {
				document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
			}
		} catch (e) {
			/* it stays */
		}
	}

	closeAnim(menu) {
		try {
			if (this.noGhost && performance.now() - this.noGhost < 600) return;
			if (prefersReducedMotion() || !document.body) return;
			const g = menu.cloneNode(true);
			g.classList.add('nm-menu-ghost');
			document.body.appendChild(g);
			if (!g.animate) return g.remove();
			const an = g.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(0.9)' }], { duration: 150, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' });
			const gone = () => g.remove();
			an.onfinish = gone;
			window.setTimeout(gone, 400);
		} catch (e) {
			/* it just goes */
		}
	}

	hook() {
		try {
			const orig = Menu && Menu.nativePresenter;
			if (typeof orig !== 'function' || orig.nmFit) return;
			const self = this;
			const wrapped = function (menu, pos, doc) {
				try {
					if (self.wanted() && self.plugin.settings.menuKeepBars !== false && self.tooTall(menu)) {
						self.anchor = pos && Number.isFinite(pos.x) ? { x: pos.x, y: pos.y } : null;
						self.fallbackAt = performance.now(); // the pop-up Obsidian shows next is dressed like Android's menu (see styles.css)
						// On a phone Obsidian would show its menu as a sheet from the bottom of the screen, as tall as the menu and over the
						// bottom bar. Asked for a pop-up it is placed at the button, like Android's, and fit keeps it between the bars.
						if (typeof menu.setSheetOnPhone === 'function') menu.setSheetOnPhone(false);
						return null;
					}
				} catch (e) {
					/* Android draws it */
				}
				return orig.call(this, menu, pos, doc);
			};
			wrapped.nmFit = true;
			this.hooked = { orig, wrapped };
			Menu.nativePresenter = wrapped;
		} catch (e) {
			this.hooked = null;
		}
	}

	unhook() {
		const h = this.hooked;
		this.hooked = null;
		try {
			if (h && Menu.nativePresenter === h.wrapped) Menu.nativePresenter = h.orig;
		} catch (e) {
			/* already gone */
		}
	}

	// About how tall Android's menu will be: its rows are the standard 48 dp, and a divider between groups adds a little.
	nativeHeight(menu) {
		let rows = 0;
		let seps = 0;
		for (const it of menu.items || []) {
			if (it && it.titleEl) rows++;
			else if (it && it.dom && it.dom.classList && it.dom.classList.contains('menu-separator')) seps++;
		}
		return 16 + rows * 48 + seps * 17;
	}

	tooTall(menu) {
		const { minTop, maxBottom } = this.bounds();
		return this.nativeHeight(menu) > maxBottom - minTop;
	}

	// The space a menu may use: below the status bar (and the camera's space, when Full Screen Guard keeps it clear) and above the
	// bottom bar while that is showing.
	// Where the note's header ends. Obsidian hides the native header buttons while one of its own menus overlaps that row (it cannot draw
	// the web menu over them), so a pop-up that replaces an Android menu starts below it and the buttons stay where they are.
	headerBottom() {
		try {
			let b = 0;
			for (const el of Array.from(document.querySelectorAll('.view-header'))) {
				const r = el.getBoundingClientRect();
				if (r.height > 0 && r.width > 0 && r.top < window.innerHeight * 0.4 && r.bottom > b) b = r.bottom;
			}
			return b;
		} catch (e) {
			return 0;
		}
	}

	bounds(belowHeader) {
		const { top, bottom } = this.insets();
		const gap = 12;
		let t = top;
		try {
			const g = this.plugin.guard;
			if (g && g.running && g.cameraSide() === 'top') t = Math.max(t, g.spaceFor('top', g.measure()));
		} catch (e) {
			/* the insets alone */
		}
		let maxBottom = window.innerHeight - bottom - gap;
		const bt = this.barTop();
		if (bt !== null) maxBottom = Math.min(maxBottom, bt - gap);
		let minTop = t + gap;
		if (belowHeader) minTop = Math.max(minTop, this.headerBottom() + 8);
		return { minTop, maxBottom };
	}

	// Where the bottom bar starts, or null when it is not on the screen (slid away, or none).
	barTop() {
		try {
			const b = document.body;
			if (b.classList.contains('is-hidden-nav') || b.classList.contains('nm-bars-hidden')) return null;
			const bm = this.plugin.bookmarks;
			if (bm && typeof bm.nativeBar === 'function' && bm.nativeBar()) return bm.nativeGeometry().top;
			const nav = document.querySelector('.mobile-navbar');
			const r = nav && nav.isConnected ? nav.getBoundingClientRect() : null;
			if (r && r.height > 0 && r.width > 0 && r.top > window.innerHeight * 0.4 && r.top < window.innerHeight - 8) return r.top;
		} catch (e) {
			/* no bar to keep clear of */
		}
		return null;
	}

	insets() {
		if (!this.probe) {
			this.probe = document.body.createDiv();
			Object.assign(this.probe.style, {
				position: 'fixed',
				left: '0',
				top: '0',
				width: '0',
				height: '0',
				visibility: 'hidden',
				pointerEvents: 'none',
				paddingTop: 'max(var(--safe-area-inset-top, 0px), var(--window-inset-top, 0px), var(--view-header-top-offset, 0px))',
				paddingBottom: 'max(var(--safe-area-inset-bottom, 0px), var(--window-inset-bottom, 0px))',
			});
		}
		const cs = getComputedStyle(this.probe);
		return { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0 };
	}

	reset(menu) {
		menu.style.removeProperty('max-height');
		const sc = menu.querySelector(':scope > .menu-scroll');
		if (sc) {
			sc.style.removeProperty('overflow-y');
			sc.style.removeProperty('min-height');
			for (const c of Array.from(sc.children)) c.style.removeProperty('flex-shrink');
		}
	}

	fit(menu) {
		if (!this.wanted() || !menu.isConnected || menu.classList.contains('mod-sheet')) return;
		const { minTop, maxBottom } = this.bounds(menu.classList.contains('nm-menu-native'));
		const room = Math.max(160, maxBottom - minTop);
		menu.style.setProperty('max-height', room + 'px', 'important');
		const sc = menu.querySelector(':scope > .menu-scroll');
		if (sc) {
			sc.style.setProperty('overflow-y', 'auto', 'important');
			sc.style.setProperty('min-height', '0', 'important');
			for (const c of Array.from(sc.children)) c.style.setProperty('flex-shrink', '0');
		}
		const r = menu.getBoundingClientRect();
		let y = r.top;
		if (r.bottom > maxBottom) y = maxBottom - r.height;
		if (y < minTop) y = minTop;
		if (Math.abs(y - r.top) > 0.5) menu.style.setProperty('top', y + 'px', 'important');
	}
}

class NativeNav {
	constructor(plugin) {
		this.plugin = plugin;
		this.app = plugin.app;
		this.isReady = false;
		this.on = false;
		this.saved = null; // { ut, onClick, menu, wrapped, ours }
		this.mo = null;
		this.refs = [];
	}

	wanted() {
		return !this.plugin._unloaded && this.isReady && Platform.isMobile;
	}

	ready() {
		this.isReady = true;
		this.sync();
	}

	sync() {
		if (!this.wanted()) {
			this.stop();
			return;
		}
		if (!this.on) this.start();
		this.apply();
	}

	// Is the native bar the one in use right now?
	native() {
		try {
			const c = this.app.nativeChrome;
			return !!(c && typeof c.isShown === 'function' && c.isShown());
		} catch (e) {
			return false;
		}
	}

	button() {
		try {
			const nb = this.app.mobileNavbar;
			const g = nb && nb.buttons;
			const ut = g && typeof g.get === 'function' ? g.get('quick-switcher') : null;
			return ut && ut.state && typeof ut.setOnClick === 'function' && typeof ut.setMenu === 'function' ? ut : null;
		} catch (e) {
			return null;
		}
	}

	start() {
		this.on = true;
		// Native interface can be switched while the app runs: it adds or removes a class on the body.
		this.mo = new MutationObserver(() => this.apply());
		this.mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
		const ws = this.app.workspace;
		this.refs.push([ws, ws.on('layout-change', () => this.apply())]);
	}

	stop() {
		if (!this.on) return;
		this.on = false;
		if (this.mo) this.mo.disconnect();
		this.mo = null;
		for (const [owner, ref] of this.refs.splice(0)) {
			try {
				owner.offref(ref);
			} catch (e) {
				/* already gone */
			}
		}
		this.restore();
	}

	// The tap: Find in the note, when the setting is on and a note is open. true = handled.
	tap() {
		if (!this.native()) return false; // not native: the touch listeners (and the DOM click) do this
		const sf = this.plugin.searchFind;
		if (!sf || !sf.wanted() || !this.app.workspace.getActiveViewOfType(MarkdownView)) return false;
		sf.find();
		return true;
	}

	apply() {
		if (!this.on) return;
		const ut = this.button();
		if (!ut) return;
		if (this.saved && this.saved.ut !== ut) this.saved = null; // the bar was rebuilt: the old button is gone
		if (!this.saved) {
			const self = this;
			const saved = (this.saved = { ut, onClick: ut.state.onClick, menu: ut.state.menu, wrapped: null, ours: null });
			saved.wrapped = function (ev) {
				if (self.tap()) return undefined;
				return saved.onClick ? saved.onClick.apply(this, arguments) : undefined;
			};
			ut.setOnClick(saved.wrapped);
		}
		const bm = this.plugin.bookmarks;
		const hold = this.native() && !!bm && bm.wanted();
		const s = this.saved;
		if (hold) {
			if (!s.ours) s.ours = { on: 'hold', show: (pos) => bm.holdAt(pos) };
			if (ut.state.menu !== s.ours) ut.setMenu(s.ours);
		} else if (s.ours && ut.state.menu === s.ours) {
			ut.setMenu(s.menu);
		}
	}

	restore() {
		const s = this.saved;
		this.saved = null;
		if (!s) return;
		try {
			if (s.ut.state.onClick === s.wrapped) s.ut.setOnClick(s.onClick);
			if (s.ours && s.ut.state.menu === s.ours) s.ut.setMenu(s.menu);
		} catch (e) {
			/* the button is gone */
		}
	}
}

class SearchFind {
	constructor(plugin) {
		this.plugin = plugin;
		this.app = plugin.app;
		this.isReady = false;
		this.on = false;
		this.offs = [];
		this.press = null; // the press on the search button in progress / just ended: { t, x, y, moved, tap }
	}

	wanted() {
		return !this.plugin._unloaded && this.isReady && Platform.isMobile && this.plugin.settings.searchFind === true;
	}

	ready() {
		this.isReady = true;
		this.sync();
	}

	sync() {
		if (this.wanted()) this.start();
		else this.stop();
	}

	start() {
		if (this.on) return;
		this.on = true;
		const add = (type, fn) => {
			document.addEventListener(type, fn, { capture: true });
			this.offs.push(() => document.removeEventListener(type, fn, { capture: true }));
		};
		add('pointerdown', (e) => this.down(e));
		add('pointermove', (e) => this.move(e));
		add('pointerup', (e) => this.up(e));
		add('pointercancel', () => (this.press = null));
		add('click', (e) => this.click(e));
	}

	stop() {
		if (!this.on) return;
		this.on = false;
		for (const off of this.offs.splice(0)) off();
		this.press = null;
	}

	down(e) {
		this.press = null;
		if (e.pointerType === 'mouse' && e.button !== 0) return;
		if (!searchButtonOf(e.target)) return;
		this.press = { t: performance.now(), x: e.clientX, y: e.clientY, moved: false, tap: false };
	}

	move(e) {
		const pr = this.press;
		if (pr && !pr.moved && Math.hypot(e.clientX - pr.x, e.clientY - pr.y) > BM_MOVE_PX) pr.moved = true;
	}

	// A tap is a press that stayed put and ended before the hold time (the same time the bookmark menu waits for).
	up(e) {
		const pr = this.press;
		if (!pr) return;
		if (!pr.moved && Math.hypot(e.clientX - pr.x, e.clientY - pr.y) > BM_MOVE_PX) pr.moved = true;
		pr.tap = !pr.moved && performance.now() - pr.t < BM_HOLD_MS;
	}

	click(e) {
		if (!searchButtonOf(e.target)) return;
		const pr = this.press;
		this.press = null;
		if (pr && !pr.tap) return; // a hold or a swipe: not ours, whatever else is waiting for this click gets it
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view) return; // nothing to search in: the button does what Obsidian made it do
		e.preventDefault();
		e.stopImmediatePropagation();
		this.find();
	}

	find() {
		const cmds = this.app.commands;
		try {
			if (cmds && cmds.executeCommandById('editor:open-search')) return;
		} catch (err) {
			/* fall through to the quick switcher */
		}
		try {
			if (cmds) cmds.executeCommandById('switcher:open'); // Find could not open: do what the button did before
		} catch (err) {
			/* nothing more to try */
		}
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Find bar look
//
// Find (Menu > Find..., or the search button when "Search button opens Find" is on) is Obsidian's own bar, so it cannot be
// built the way the other search bars are. Instead its parts are recognised and tagged, and the look and motion are done in
// the style sheet: the bar glides in when it opens, its outline and glow follow the focus, the result count fades in once
// something is typed (and fades out again when the box is emptied), the X inside the field turns in and away with the text,
// the field turns red with a small nudge when nothing matches, the buttons give when pressed, and the matches in the note
// are marked in the accent colour with a short pop when the current match moves. The Find bar also follows the note's top
// bar: it rises into the room the bar leaves and goes back down when the bar returns, and the scrollbar strip, its arrows and
// the page circle move with it. Nothing is listening while the setting is off, and turning it off puts the bar back as
// Obsidian made it.
// ---------------------------------------------------------------------------------------------------------------
class FindStyle {
	constructor(plugin) {
		this.plugin = plugin;
		this.isReady = false;
		this.on = false;
		this.offs = [];
		this.items = new Map(); // the Find bar element -> { input, field, observer, none, refresh }
		this.barsUp = null; // the top bar is away (the Find bar has moved up into its place)
		this.barsObs = null;
		this.hooked = new Map(); // a note's renderer -> what is watching its match boxes (see hook)
		this.nat = new Map(); // a note's renderer -> the matches the browser paints itself (tables, code blocks), see paintNative
	}

	// ----- keeping Obsidian's match boxes on their words ------------------------------------------------------------------
	// In reading view Obsidian lays a box over every match. It works out where each box goes once and keeps that, so when the note
	// then shifts (sections above are measured as they are drawn, an image or a font loads) the boxes stay where the text used to
	// be until something makes Obsidian measure again. Here that is closed off at the source: every time Obsidian draws the boxes,
	// the saved places of a section are thrown away if the section has moved or changed size since they were taken, so the boxes
	// are always drawn from where the text is now; and when a section changes size, the boxes are drawn again at once, in the
	// same frame, before anything is painted. There is no later correction to be caught.
	activeRenderer() {
		try {
			const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
			return view && view.getMode && view.getMode() === 'preview' && view.previewMode ? view.previewMode.renderer || null : null;
		} catch (e) {
			return null;
		}
	}

	syncHook() {
		if (!this.on) return;
		let open = false;
		for (const el of this.items.keys()) {
			if (el.isConnected) {
				open = true;
				break;
			}
		}
		for (const rd of Array.from(this.hooked.keys())) if (!open || !rd.previewEl || !rd.previewEl.isConnected) this.unhook(rd);
		if (!open) return;
		const rd = this.activeRenderer();
		if (rd && !this.hooked.has(rd)) this.hook(rd);
	}

	hook(rd) {
		const orig = rd.renderHighlights;
		if (typeof orig !== 'function' || typeof rd.updateVirtualDisplay !== 'function' || !Array.isArray(rd.sections)) return;
		const watched = new Map(); // a section's element -> the section
		let busy = false;
		let last = null; // the range of sections Obsidian drew boxes for most recently
		let lastActive = null; // the match that was the current one at that time
		const boxLayers = () => Array.from(rd.sizerEl ? rd.sizerEl.children : []).filter((c) => c.classList && c.classList.contains('search-highlight'));
		// Draws the boxes again, from where the text is now, and moves the boxes that are already on screen to those places,
		// instead of throwing them away and building new ones. Obsidian does all the placing (the same call it uses for every
		// draw); only what happens to the finished boxes differs: they stay the same elements, so nothing flickers and the
		// small pop of the current match is not played again by a refresh.
		const refresh = () => {
			if (!last || !rd.sizerEl) {
				rd.updateVirtualDisplay();
				return;
			}
			const olds = boxLayers();
			rd.renderHighlights(last[0], last[1]); // this is the wrapped function: stale places are dropped, then Obsidian draws
			const all = boxLayers();
			if (all.length < 2) {
				// Nothing new was drawn: if an old layer is still there it belongs to matches that are gone.
				if (all.length === 1 && olds.length === 1 && all[0] === olds[0]) olds[0].remove();
				return;
			}
			const keep = all[0];
			const fresh = all[all.length - 1];
			for (const extra of all.slice(1, -1)) extra.remove();
			const a = keep.children;
			const b = fresh.children;
			if (a.length !== b.length) {
				keep.remove(); // not the same set of boxes any more: the new layer stands as Obsidian drew it
				return;
			}
			for (let i = 0; i < a.length; i++) {
				const x = a[i];
				const y = b[i];
				for (const p of ['left', 'top', 'width', 'height', 'clipPath', 'visibility']) if (x.style[p] !== y.style[p]) x.style[p] = y.style[p];
				if (x.classList.contains('is-active') !== y.classList.contains('is-active')) x.classList.toggle('is-active');
				x.nmNative = y.nmNative; // whether the browser paints this match itself (its box is then hidden)
			}
			fresh.remove();
		};
		// The quick way, for a table (or code block) that is moved sideways: only the one section it is in is measured again, and
		// only its boxes are moved, in the layer that is already there. Before, every box of every section on screen was built
		// again for every scroll event of the table, which is what made the boxes fall behind a quick finger. Obsidian still does
		// the measuring (the same call, for that one section); a few boxes get new numbers and nothing else is touched.
		// The quickest way: a table that is moved by dx, dy moves its text by exactly that, so the boxes of its matches are moved by
		// the same amount, as numbers, with nothing measured and nothing built. (The saved places of the matches are moved too, so a
		// later draw starts from the right ones.) Returns false when it cannot be sure which boxes are the table's.
		// While the table is moving the boxes are put a little ahead of where the text is according to the script: the browser
		// moves the text by its own clock, one frame or two ahead of what a script can know, so a box put exactly where the script
		// last saw the text is behind it. How far ahead is how fast the table is going times about a frame and a half; it is 0 when
		// the table is still, and the boxes settle onto the exact places a moment after the last move.
		const LEAD_MS = 26;
		const motion = new WeakMap(); // a table -> how it has been moving
		const timers = new Set();
		const place = (sec, tgt, dx, dy, lx, ly) => {
			if (tgt.nmL === undefined || !last || !rd.sizerEl) return false;
			const idx = rd.sections.indexOf(sec);
			if (idx < last[0] || idx > last[1]) return false;
			const layers = boxLayers();
			if (layers.length !== 1) return false;
			const r = rd.sizerEl.offsetParent;
			if (!r) return false;
			const o = r.getBoundingClientRect();
			const a = r.instanceOf && r.instanceOf(HTMLElement) ? r.offsetWidth / Math.round(o.width) || 1 : 1;
			const kids = layers[0].children;
			let start = 0;
			for (let l = last[0]; l < idx; l++) {
				const q = rd.sections[l];
				if (!q || !q.shown || !q.highlightRanges) continue;
				for (const v of q.highlightRanges) start += (v.rects || []).length;
			}
			// What the table covered before this move, and what its inner tables (if any) cover: those boxes are theirs.
			const area = (el, l0, t0) => {
				const b = el.getBoundingClientRect();
				const ox = b.left + el.clientLeft;
				const oy = b.top + el.clientTop;
				return { c0: ox - l0, c1: ox - l0 + el.scrollWidth, r0: oy - t0, r1: oy - t0 + el.scrollHeight };
			};
			const mine = area(tgt, tgt.nmL, tgt.nmT);
			const inner = (sec.nmCands || []).filter((el) => el !== tgt && el.isConnected && tgt.contains(el)).map((el) => area(el, el.scrollLeft, el.scrollTop));
			let k = start;
			let moved = 0;
			for (const v of sec.highlightRanges) {
				for (const rc of v.rects || []) {
					const box = kids[k++];
					if (!box) return false;
					if (box.nmNative) continue; // painted by the browser
					// where this box was (by the saved place, as of before this move)
					const cx = rc.x / a + o.x - r.scrollLeft + rc.width / a / 2;
					const cy = rc.y / a + o.y - r.scrollTop + rc.height / a / 2;
					if (cx < mine.c0 || cx > mine.c1 || cy < mine.r0 || cy > mine.r1) continue;
					if (inner.some((q) => cx >= q.c0 && cx <= q.c1 && cy >= q.r0 && cy <= q.r1)) continue;
					rc.x -= dx * a;
					rc.y -= dy * a;
					box.style.left = rc.x - lx * a + 'px';
					box.style.top = rc.y - ly * a + 'px';
					moved++;
				}
			}
			tgt.nmL = tgt.scrollLeft;
			tgt.nmT = tgt.scrollTop;
			if (moved) self.trimBoxes(rd, layers[0], idx, idx, false, start, lx, ly);
			return true;
		};
		const shift = (sec, tgt) => {
			if (tgt.nmL === undefined) return false;
			const dx = tgt.scrollLeft - tgt.nmL;
			const dy = tgt.scrollTop - tgt.nmT;
			const now = performance.now();
			const mo = motion.get(tgt) || { t: now - 16, vx: 0, vy: 0, lx: 0, ly: 0, timer: 0 };
			motion.set(tgt, mo);
			const dt = Math.max(8, Math.min(50, now - mo.t));
			mo.t = now;
			mo.vx = mo.vx * 0.4 + (dx / dt) * 0.6; // px per ms, smoothed
			mo.vy = mo.vy * 0.4 + (dy / dt) * 0.6;
			const lx = Math.max(-90, Math.min(90, mo.vx * LEAD_MS));
			const ly = Math.max(-90, Math.min(90, mo.vy * LEAD_MS));
			if (!dx && !dy && !mo.lx && !mo.ly) return true;
			if (!place(sec, tgt, dx, dy, lx, ly)) return false;
			mo.lx = lx;
			mo.ly = ly;
			// A moment after the last move the boxes settle onto the exact places.
			window.clearTimeout(mo.timer);
			timers.delete(mo.timer);
			mo.timer = window.setTimeout(() => {
				timers.delete(mo.timer);
				mo.vx = 0;
				mo.vy = 0;
				try {
					if (tgt.isConnected && (mo.lx || mo.ly)) {
						place(sec, tgt, tgt.scrollLeft - tgt.nmL, tgt.scrollTop - tgt.nmT, 0, 0);
						mo.lx = 0;
						mo.ly = 0;
					}
				} catch (err) {
					/* the page changed meanwhile */
				}
			}, 70);
			timers.add(mo.timer);
			return true;
		};
		const quick = (sec, tgt) => {
			if (!last || !rd.sizerEl) return false;
			// A table that was not known when the section was drawn (its columns had not found their width yet) is looked for now,
			// so it is cut off at its edges and, from its next move on, moved by the quickest way.
			const learned = !!tgt && !(sec.nmCands || []).includes(tgt);
			if (learned) {
				self.scrollBlocks(sec, true);
				// drawn in full once, so that a table found only now is painted by the browser from then on
				window.setTimeout(() => {
					if (busy || !rd.sizerEl) return;
					busy = true;
					try {
						sec.nmDirty = true;
						refresh();
					} catch (err) {
						/* leave them to Obsidian */
					}
					busy = false;
				}, 40);
			}
			const idx = rd.sections.indexOf(sec);
			if (idx < last[0] || idx > last[1]) return false;
			const layers = boxLayers();
			if (layers.length !== 1) return false;
			const keep = layers[0];
			let start = 0; // where the boxes of this section begin in the layer
			for (let l = last[0]; l < idx; l++) {
				const q = rd.sections[l];
				if (!q || !q.shown || !q.highlightRanges) continue;
				for (const v of q.highlightRanges) start += (v.rects || []).length;
			}
			let oldCount = 0;
			for (const v of sec.highlightRanges) oldCount += (v.rects || []).length;
			for (const v of sec.highlightRanges) v.rects = null; // measured again below, by Obsidian's own code
			sec.nmTop = sec.el.offsetTop;
			orig.call(rd, idx, idx);
			const all = boxLayers();
			const fresh = all[all.length - 1];
			if (all.length < 2 || fresh === keep) return false;
			self.trimBoxes(rd, fresh, idx, idx, false);
			const a = keep.children;
			const b = fresh.children;
			if (b.length !== oldCount || start + b.length > a.length) {
				fresh.remove();
				return false; // not the same set of boxes: the full way draws them again
			}
			for (let i = 0; i < b.length; i++) {
				const x = a[start + i];
				const y = b[i];
				if (x.nmNative) continue; // painted by the browser: its box stays hidden
				for (const p of ['left', 'top', 'width', 'height', 'clipPath', 'visibility']) if (x.style[p] !== y.style[p]) x.style[p] = y.style[p];
				if (x.classList.contains('is-active') !== y.classList.contains('is-active')) x.classList.toggle('is-active');
			}
			fresh.remove();
			for (const el of sec.nmCands || []) {
				el.nmL = el.scrollLeft; // where the blocks are now, for the quickest way
				el.nmT = el.scrollTop;
				const mo = motion.get(el);
				if (mo) {
					mo.lx = 0;
					mo.ly = 0;
					mo.vx = 0;
					mo.vy = 0;
				}
			}
			return true;
		};
		const ro = new ResizeObserver((entries) => {
			let changed = false;
			for (const en of entries) {
				const sec = watched.get(en.target);
				if (!sec) continue;
				const h = en.contentRect.height;
				if (sec.nmH === undefined) {
					sec.nmH = h; // the first report is just the size it has
					continue;
				}
				if (h !== sec.nmH) {
					sec.nmH = h;
					sec.nmDirty = true;
					changed = true;
				}
			}
			if (!changed || busy) return;
			let searching = false;
			for (const sec of watched.values()) {
				if (sec.highlightRanges && sec.highlightRanges.length) {
					searching = true;
					break;
				}
			}
			if (!searching) return;
			busy = true;
			try {
				refresh(); // draws the boxes again, from the new places, before this frame is painted
			} catch (e) {
				/* Obsidian built the page differently: leave them to it */
			}
			busy = false;
		});
		const self = this;
		const wrapped = function (e, t) {
			last = [e, t];
			try {
				if (rd.sizerEl) rd.sizerEl.querySelectorAll('.nm-hl-blk').forEach((x) => x.remove()); // the boxes kept inside tables
				self.freshen(rd, watched, ro, e, t, true);
			} catch (err) {
				/* draw them as Obsidian would */
			}
			const layersBefore = boxLayers().length;
			const out = orig.call(this, e, t);
			try {
				// Obsidian builds every box new on every draw, so the current match's pop would play on every draw. It is kept for
				// the moment the current match changes.
				let active = null;
				for (const sec of rd.sections) {
					const hr = sec && sec.highlightRanges;
					if (!hr) continue;
					active = hr.find((h) => h.active) || null;
					if (active) break;
				}
				const layers = boxLayers();
				const layer = layers.length > layersBefore ? layers[layers.length - 1] : null;
				const still = !!active && active === lastActive;
				if (layer) layer.classList.toggle('nm-find-still', still);
				lastActive = active;
				if (layer) self.trimBoxes(rd, layer, e, t, true);
				self.paintNative(rd, layer, e, t, still);
			} catch (err) {
				/* leave the boxes as Obsidian drew them */
			}
			return out;
		};
		rd.renderHighlights = wrapped;
		// A table (or a code block) that is moved sideways moves its text inside its section, and the section itself does not change
		// size or place, so nothing told the boxes. The scroll event of such a block does not bubble, but it can be caught on the
		// way down. The boxes of that one section are moved by the quick way above, in the same frame as the event.
		const onInnerScroll = (ev) => {
			const tgt = ev.target;
			if (!tgt || tgt.nodeType !== 1 || busy || !rd.sizerEl) return;
			let secEl = tgt;
			while (secEl && secEl.parentElement !== rd.sizerEl) secEl = secEl.parentElement;
			const sec = secEl ? watched.get(secEl) : null;
			if (!sec || !sec.highlightRanges || !sec.highlightRanges.length) return;
			if (sec.nmNativeBlocks && sec.nmNativeBlocks.has(tgt) && !sec.nmNativeMiss) return; // the browser moves its marks itself
			busy = true;
			try {
				if (!shift(sec, tgt) && !quick(sec, tgt)) {
					sec.nmDirty = true;
					refresh();
				}
			} catch (err) {
				/* leave them to Obsidian */
			}
			busy = false;
		};
		if (rd.sizerEl) rd.sizerEl.addEventListener('scroll', onInnerScroll, true);
		this.hooked.set(rd, { ro, watched, wrapped, onInnerScroll, timers });
	}

	// Obsidian puts a box over every match wherever the text is, also where the text has been scrolled out of the table or code
	// block it is in. Here each box is cut to the visible part of that block (and hidden when none of it is visible). The boxes
	// are matched to the matches in the order Obsidian makes them: section by section, match by match, piece by piece.
	// `again` is true after a full draw: the blocks of those sections are looked for again.
	trimBoxes(rd, layer, from, to, again, startAt, lx, ly) {
		const r = rd.sizerEl && rd.sizerEl.offsetParent;
		if (!r || !layer) return;
		const o = r.getBoundingClientRect();
		const a = r.instanceOf && r.instanceOf(HTMLElement) ? r.offsetWidth / Math.round(o.width) || 1 : 1;
		const kids = layer.children;
		let k = startAt || 0;
		for (let l = from; l <= to; l++) {
			if (l < 0 || l >= rd.sections.length) continue;
			const sec = rd.sections[l];
			if (!sec || !sec.shown) continue;
			const hr = sec.highlightRanges;
			if (!hr || !hr.length) continue;
			const blocks = this.scrollBlocks(sec, again);
			for (const v of hr) {
				for (const rc of v.rects || []) {
					const box = kids[k++];
					if (!box || box.nmNative) continue; // (a box that the browser paints for is left hidden)
					if (box.style.clipPath) box.style.clipPath = ''; // boxes that are moved in place may still be cut from before
					if (box.style.visibility) box.style.visibility = '';
					if (!blocks.length) continue;
					const left = rc.x / a + o.x - r.scrollLeft - (lx || 0);
					const top = rc.y / a + o.y - r.scrollTop - (ly || 0);
					const w = rc.width / a;
					const cy = top + rc.height / a / 2;
					let blk = null;
					for (const q of blocks) if (cy >= q.b.top - 1 && cy <= q.b.bottom + 1) blk = q; // the innermost one wins
					if (!blk) continue;
					const cut0 = Math.max(0, blk.b.left - left);
					const cut1 = Math.max(0, left + w - blk.b.right);
					if (cut0 >= w || cut1 >= w) box.style.visibility = 'hidden';
					else if (cut0 > 0 || cut1 > 0) box.style.clipPath = 'inset(0 ' + cut1 * a + 'px 0 ' + cut0 * a + 'px)';
				}
			}
		}
	}

	// The parts of a section that scroll sideways: the section's own element and the elements inside it whose content is wider than
	// they are and that scroll that way. Which elements those are is kept per section (it only changes when the section is drawn
	// again); where they are is read each time.
	scrollBlocks(sec, again) {
		if (again || !sec.nmCands) {
			const cands = [];
			for (const el of [sec.el, ...sec.el.querySelectorAll('*')]) {
				if (el.clientWidth <= 0 || !(el.scrollWidth > el.clientWidth + 1)) continue;
				const ox = getComputedStyle(el).overflowX;
				if (ox === 'auto' || ox === 'scroll') cands.push(el);
			}
			sec.nmCands = cands;
			for (const el of cands) {
				el.nmL = el.scrollLeft; // where each block is now: the quickest way moves boxes by how far it has moved since
				el.nmT = el.scrollTop;
			}
		}
		const out = [];
		for (const el of sec.nmCands) if (el.isConnected) out.push({ el, b: el.getBoundingClientRect() });
		return out;
	}

	// `always`: every full draw. Obsidian keeps the place of each match from the first time it measured it. A table (or code block) that
	// scrolls sideways moves its text without Obsidian or this script being told (the finger moves it, the browser's own scroll to
	// a match moves it, and taking it off the page and putting it back sets it to the start), so those saved places say where the
	// text WAS. Moving or resizing is not the only way a saved place goes stale, so on a full draw they are all measured again.
	freshen(rd, watched, ro, from, to, always) {
		const secs = rd.sections;
		const live = new Set();
		const lo = Math.max(0, from - 8);
		const hi = Math.min(secs.length - 1, to + 8);
		for (let i = lo; i <= hi; i++) {
			const sec = secs[i];
			if (!sec || !sec.shown || !sec.el || !sec.el.isConnected) continue;
			live.add(sec.el);
			if (!watched.has(sec.el)) {
				watched.set(sec.el, sec);
				ro.observe(sec.el);
			}
			const hr = sec.highlightRanges;
			if (!hr || !hr.length) continue;
			const top = sec.el.offsetTop;
			if (always || sec.nmDirty || (sec.nmTop !== undefined && sec.nmTop !== top)) for (const h of hr) h.rects = null;
			sec.nmDirty = false;
			sec.nmTop = top;
		}
		for (const el of Array.from(watched.keys())) {
			if (live.has(el)) continue;
			ro.unobserve(el);
			watched.delete(el);
		}
	}

	// ----- the matches in tables and code blocks: painted by the browser --------------------------------------------------------
	// A table (or a code block) that scrolls sideways moves its text on the graphics side, ahead of any script, so a box that a script
	// puts over a match there can only follow it late. So for the matches inside such a block no box is used: the browser's own
	// highlight (CSS.highlights) marks the text itself, and what it marks moves with the text on the graphics side, so it cannot lag or
	// be anywhere else, and the block cuts it off at its edges as it cuts the text. The range of each match is made the way Obsidian
	// makes it (the same walk over the section's text, the same offsets), so it is exactly the text Obsidian found. Obsidian's box for
	// such a match is kept but hidden. Where the browser has no such highlight, or a range cannot be made, boxes are used as before.

	natOk() {
		if (this._natOk === undefined) {
			try {
				this._natOk = !!(window.CSS && CSS.highlights && typeof Highlight === 'function' && CSS.supports('selector(::highlight(x))'));
			} catch (e) {
				this._natOk = false;
			}
		}
		return this._natOk;
	}

	// All the text nodes under an element, in order (what Obsidian's own walk collects).
	textNodes(root) {
		const out = [];
		const walk = (n) => {
			if (n.nodeType !== 3) for (let c = n.firstChild; c; c = c.nextSibling) walk(c);
			else out.push(n);
		};
		walk(root);
		return out;
	}

	// The range for the text between two offsets of those nodes' text put together, made as Obsidian makes it.
	textRange(nodes, start, end) {
		let r = 0;
		let o = null;
		let a = -1;
		let e = null;
		let l = -1;
		for (let c = 0; c < nodes.length; c++) {
			const u = r + (nodes[c].textContent || '').length;
			if (r <= start && start <= u) {
				o = nodes[c];
				a = start - r;
			}
			if (r <= end && end <= u) {
				e = nodes[c];
				l = end - r;
				break;
			}
			r = u;
		}
		if (!o || !e) return null;
		const g = document.createRange();
		try {
			g.setStart(o, a);
			g.setEnd(e, l);
		} catch (err) {
			return null;
		}
		return g;
	}

	// For every match inside a block that scrolls sideways, a copy of Obsidian's box is put inside the block, at the place of the text in
	// it: the box has its own look (rounded, the line under it, the ring and pop of the current one), and as it is part of what the block
	// scrolls the browser moves it with the text, so nothing lags. Each copy is checked after it is put there (does it end up where the
	// text is?), and a match whose copy does not is marked by the browser's own highlight instead. Obsidian's own box for the match stays
	// where it is, hidden.
	paintNative(rd, layer, from, to, still) {
		const kids = layer ? Array.from(layer.children) : [];
		const r = rd.sizerEl && rd.sizerEl.offsetParent;
		const o = r ? r.getBoundingClientRect() : null;
		const a = r && r.instanceOf && r.instanceOf(HTMLElement) ? r.offsetWidth / Math.round(o.width) || 1 : 1;
		const all = new Set();
		const act = new Set();
		const placed = [];
		let k = 0; // the boxes are matched to the matches in the order Obsidian makes them
		for (let l = from; l <= to; l++) {
			if (l < 0 || l >= rd.sections.length) continue;
			const sec = rd.sections[l];
			if (!sec) continue;
			sec.nmNativeBlocks = null;
			sec.nmNativeMiss = false;
			if (!sec.shown) continue;
			const hr = sec.highlightRanges;
			if (!hr || !hr.length) continue;
			const blocks = (sec.nmCands || [])
				.filter((el) => el.isConnected)
				.map((el) => {
					const b = el.getBoundingClientRect();
					return { el, ox: b.left + el.clientLeft, oy: b.top + el.clientTop, sl: el.scrollLeft, st: el.scrollTop, layer: null };
				});
			let nodes = null;
			for (const v of hr) {
				const n = (v.rects || []).length;
				if (blocks.length) {
					if (!nodes) nodes = this.textNodes(sec.el);
					const range = this.textRange(nodes, v.start, v.end);
					const blk = range ? blocks.filter((q) => q.el.contains(range.commonAncestorContainer)).pop() : null;
					if (blk) {
						(sec.nmNativeBlocks = sec.nmNativeBlocks || new Set()).add(blk.el);
						const clones = [];
						for (let i = 0; i < n; i++) {
							const box = kids[k + i];
							if (!box) continue;
							if (r && o) {
								const rc = v.rects[i];
								const left = rc.x / a + o.x - r.scrollLeft;
								const top = rc.y / a + o.y - r.scrollTop;
								const c = box.cloneNode(false); // keeps the class (is-active) and the size
								c.style.visibility = '';
								c.style.clipPath = '';
								c.style.left = (left - blk.ox + blk.sl) * a + 'px';
								c.style.top = (top - blk.oy + blk.st) * a + 'px';
								if (!blk.layer) blk.layer = this.blockLayer(blk.el, still);
								blk.layer.appendChild(c);
								clones.push({ c, cx: left + rc.width / a / 2, cy: top + rc.height / a / 2 });
							}
							box.style.visibility = 'hidden';
							box.nmNative = true;
						}
						placed.push({ v, range, clones });
					} else if (!range) {
						sec.nmNativeMiss = true; // its box stays, and is moved by script
					}
				}
				k += n;
			}
		}
		// Check the copies: one read of where they are, after all of them are in place.
		for (const p of placed) {
			let ok = p.clones.length > 0;
			// Where the text of the match really is now (the browser's own answer), one middle per line of it. A copy that only agrees
			// with the numbers it was made from proves nothing: if those were taken before the block was moved, both are wrong together.
			let real = null;
			try {
				real = Array.from(p.range.getClientRects()).filter((g) => g.width > 0 && g.height > 0).map((g) => ({ x: (g.left + g.right) / 2, y: (g.top + g.bottom) / 2 }));
			} catch (err) {
				real = null;
			}
			for (const q of p.clones) {
				// By the middle of the box: the current match is scaled about its middle for a moment when it appears.
				const b = q.c.getBoundingClientRect();
				const bx = (b.left + b.right) / 2;
				const by = (b.top + b.bottom) / 2;
				if (Math.abs(bx - q.cx) > 2.5 || Math.abs(by - q.cy) > 2.5 || !real || !real.some((g) => Math.abs(bx - g.x) <= 2.5 && Math.abs(by - g.y) <= 2.5)) {
					ok = false;
					break;
				}
			}
			if (!ok) {
				for (const q of p.clones) q.c.remove();
				(p.v.active ? act : all).add(p.range);
			}
		}
		this.nat.set(rd, { all: this.natOk() ? all : new Set(), act: this.natOk() ? act : new Set() });
		this.applyNative();
	}

	// The layer a block keeps the boxes of its matches in.
	blockLayer(el, still) {
		const L = document.createElement('div');
		L.className = 'search-highlight nm-hl-blk' + (still ? ' nm-find-still' : '');
		L.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;overflow:visible;pointer-events:none;';
		if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
		el.appendChild(L);
		return L;
	}

	applyNative() {
		if (!this.natOk()) return;
		const all = new Highlight();
		const act = new Highlight();
		for (const set of this.nat.values()) {
			for (const g of set.all) all.add(g);
			for (const g of set.act) act.add(g);
		}
		act.priority = 1; // the current match over the others
		if (all.size) CSS.highlights.set('nm-find-tbl', all);
		else CSS.highlights.delete('nm-find-tbl');
		if (act.size) CSS.highlights.set('nm-find-tbl-active', act);
		else CSS.highlights.delete('nm-find-tbl-active');
	}

	clearNative(rd) {
		if (!this.nat.has(rd)) return;
		this.nat.delete(rd);
		this.applyNative();
	}

	unhook(rd) {
		const info = this.hooked.get(rd);
		if (!info) return;
		this.clearNative(rd);
		try {
			if (rd.sizerEl) rd.sizerEl.querySelectorAll('.nm-hl-blk').forEach((x) => x.remove());
			if (rd.renderHighlights === info.wrapped) delete rd.renderHighlights; // back to Obsidian's own
			if (rd.sizerEl && info.onInnerScroll) rd.sizerEl.removeEventListener('scroll', info.onInnerScroll, true);
			if (info.timers) for (const t of info.timers) window.clearTimeout(t);
			info.ro.disconnect();
			info.watched.clear();
		} catch (e) {
			/* already gone */
		}
		this.hooked.delete(rd);
	}

	// Find sits below the note's top bar. When that bar leaves (this plugin's slide, or Obsidian's hide on scroll) the Find bar rises
	// into the space it leaves and stays there, and when the bar comes back the Find bar goes down again, over the same time and
	// curve. The layout changes at once (the style sheet takes the room the bar had out of the Find bar's top padding) and the
	// movement is played from the old position to the new one with transforms only, so each frame costs nothing but moving two
	// layers: the Find bar, and the note under it, which follows it.
	syncBarsUp(animate) {
		const b = document.body;
		const hidden = b.classList.contains('is-hidden-nav') || b.classList.contains('nm-bars-hidden');
		if (hidden === this.barsUp) return;
		const was = this.barsUp;
		this.barsUp = hidden;
		let bar = null;
		let field = null;
		let before = null;
		if (animate && was !== null) {
			bar = Array.from(document.querySelectorAll('.document-search-container')).find((el) => el.offsetHeight > 0) || null;
			field = bar && (bar.querySelector('.nm-find-field') || bar.querySelector('input'));
			if (field) before = field.getBoundingClientRect().top;
		}
		b.classList.toggle('nm-find-bars-up', hidden);
		const p = this.plugin;
		// The strip is placed below the Find bar, so it is placed again now, in the same moment (not a frame later), and it slides
		// with the bar instead of jumping to its new place ahead of it.
		const resync = () => {
			for (const st of p.states.values()) if (p.syncFind(st) && !st.running) p.updateViewport(st);
		};
		if (before === null || !bar || !field || prefersReducedMotion()) {
			p.findFlip = null;
			resync();
			return;
		}
		const d = before - field.getBoundingClientRect().top; // measuring here applies the new layout once
		if (!d || !bar.animate) {
			p.findFlip = null;
			resync();
			return;
		}
		const ms = parseFloat(b.style.getPropertyValue('--nm-bars-ms')) || 450;
		const easing = 'cubic-bezier(0.22, 0.9, 0.25, 1)';
		const frames = [{ transform: 'translateY(' + d + 'px)' }, { transform: 'translateY(0)' }];
		bar.animate(frames, { duration: ms, easing });
		const next = bar.nextElementSibling;
		if (next && next.animate) next.animate(frames, { duration: ms, easing });
		p.findFlip = { until: performance.now() + 250, ms, easing, fn: cubicBezier(0.22, 0.9, 0.25, 1) };
		resync();
	}

	wanted() {
		return !this.plugin._unloaded && this.isReady; // the Find bar look is always on: there is no setting for it
	}

	ready() {
		this.isReady = true;
		this.sync();
	}

	sync() {
		if (this.wanted()) this.start();
		else this.stop();
	}

	start() {
		if (this.on) return;
		this.on = true;
		document.body.classList.add('nm-find-look'); // the matches in the note are marked only while the look is on
		this.barsUp = null;
		this.syncBarsUp(false);
		// When the keyboard is put away (the back gesture) the Find box keeps the focus and its glow, and then the next tap anywhere
		// brings the keyboard back. So the box lets go of the focus when the keyboard goes; tapping the box asks for it again.
		const letGo = () => {
			const a = document.activeElement;
			if (a && a.closest && a.closest('.document-search-container') && a.tagName === 'INPUT') a.blur();
		};
		const kbHide = () => window.setTimeout(letGo, 30);
		window.addEventListener('keyboardDidHide', kbHide);
		this.offs.push(() => window.removeEventListener('keyboardDidHide', kbHide));
		this.barsObs = new MutationObserver(() => this.syncBarsUp(true));
		this.barsObs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
		const add = (type, fn) => {
			document.addEventListener(type, fn, { capture: true });
			this.offs.push(() => document.removeEventListener(type, fn, { capture: true }));
		};
		// Find puts the focus in its box as it opens, which is when a new bar is seen (before it is first drawn, so the glide-in
		// starts with it). Typing is followed through the input event.
		add('focusin', (e) => {
			this.touch(e.target);
			this.recheck(e.target);
		});
		add('input', (e) => {
			this.touch(e.target);
			this.typed(e.target);
		});
		// The box can hold text that was searched for in another note. Enter, a tap on the arrows or on the box then searches again
		// in this note, first, so the answer is not "0 / 0".
		add('keydown', (e) => {
			if (e.key === 'Enter' && !e.isComposing) this.recheck(e.target);
		});
		add('click', (e) => this.recheck(e.target));
		// Going to another note with Find open (and text in its box) searches it for that text, once the note is there.
		const ws = this.plugin.app.workspace;
		const onNote = () => this.noteChanged();
		const refs = [ws.on('file-open', onNote), ws.on('active-leaf-change', onNote)];
		this.offs.push(() => refs.forEach((ref) => ws.offref(ref)));
		for (const bar of Array.from(document.querySelectorAll('.document-search-container'))) this.enhance(bar, false); // already open
	}

	stop() {
		if (!this.on) return;
		this.on = false;
		document.body.classList.remove('nm-find-look', 'nm-find-bars-up');
		for (const rd of Array.from(this.hooked.keys())) this.unhook(rd);
		if (this.barsObs) this.barsObs.disconnect();
		this.barsObs = null;
		this.barsUp = null;
		for (const off of this.offs.splice(0)) off();
		for (const [bar, it] of this.items) this.release(bar, it);
		this.items.clear();
	}

	touch(target) {
		const bar = target && target.closest ? target.closest('.document-search-container') : null;
		if (!bar) return;
		const it = this.enhance(bar, true);
		if (it) it.refresh();
		this.syncHook(); // the match boxes are watched from the moment Find is used
	}

	// Recognises the parts of one Find bar once: the box, the field around it and the count. `animate`: it has just opened.
	enhance(bar, animate) {
		for (const [el, old] of this.items) {
			if (!el.isConnected) {
				this.release(el, old); // closed bars are forgotten
				this.items.delete(el);
			}
		}
		let it = this.items.get(bar);
		if (it) return it;
		const input = bar.querySelector('.document-search-input input') || bar.querySelector('input');
		if (!input) return null;
		const field = input.closest('.search-input-container') || input.parentElement;
		if (!field) return null;
		bar.classList.add('nm-find-sr');
		field.classList.add('nm-find-field');
		const ownSwipe = srNoSwipe(bar); // a sideways swipe in the bar moves the cursor, it does not slide the note
		// The X inside the field is the only X: with text in the box it clears the text, and tapped again (box empty) it clears
		// the replace box too and closes Find. Obsidian's own close X, at the end of the buttons, is hidden by the style sheet
		// (it is still clicked from here to close).
		const x = document.createElement('button');
		x.type = 'button';
		x.className = 'nm-find-clear';
		setIcon(x, 'x');
		x.addEventListener('mousedown', (e) => e.preventDefault()); // keeps the focus (and the keyboard) in the box
		x.addEventListener('click', (e) => {
			e.preventDefault();
			if (input.value.length) {
				input.value = '';
				input.dispatchEvent(new Event('input', { bubbles: true })); // Obsidian searches again, with nothing
				input.focus();
			} else {
				// The second tap: whatever is left (a word to replace with) is cleared too, and Find closes.
				const rep = bar.querySelector('.document-replace-input');
				if (rep && rep.value) {
					rep.value = '';
					rep.dispatchEvent(new Event('input', { bubbles: true }));
				}
				const close = bar.querySelector('.document-search-close-button');
				if (close) close.click();
			}
		});
		field.appendChild(x);
		it = { ownSwipe, input, field, x, observer: null, none: false, countEl: null, refresh: null, file: this.fileOf(bar), pending: false, pendingT: 0, text: null, loading: false, settleT: 0 };
		it.text = this.textOf(bar, it); // the text of the note the box last searched (see settle)
		const findCount = () => {
			if (it.countEl && it.countEl.isConnected) return it.countEl;
			let el = bar.querySelector('.document-search-count');
			if (!el) {
				// another build of the bar: the element that holds "3 / 12"
				for (const ch of Array.from(field.children)) {
					if (/\d+\s*\/\s*\d+/.test(ch.textContent || '')) {
						el = ch;
						break;
					}
				}
			}
			if (el) el.classList.add('nm-find-count');
			it.countEl = el || null;
			return it.countEl;
		};
		// Done in the observer itself (before the next paint), the same moment a :has() rule would have been applied.
		it.syncMode = () => {
			const hasMode = Array.from(field.children).some((c) => c.classList && c.classList.contains('document-search-mode-button'));
			if (field.classList.contains('nm-find-hasmode') !== hasMode) field.classList.toggle('nm-find-hasmode', hasMode);
		};
		it.refreshNow = () => {
			// The mode button (Obsidian shows it in the field while editing) makes room on the field's left: the style sheet is told
			// by a class, which costs the browser far less than a :has() selector watching the field's children.
			it.syncMode();
			const has = input.value.length > 0;
			const hadText = it.prevHas === true;
			it.prevHas = has;
			if (bar.classList.contains('nm-find-has') !== has) bar.classList.toggle('nm-find-has', has);
			x.setAttribute('aria-label', has ? 'Clear' : 'Close Find');
			const el = findCount();
			const text = el ? el.textContent || '' : '';
			if (text !== it.lastCount) {
				it.lastCount = text;
			}
			this.syncHook();
			// The count fades in by itself each time Obsidian shows it; Obsidian hides it (display: none) the moment the box is
			// emptied, which leaves nothing to fade. So the last count is remembered, and a copy of it fades out over the same spot.
			if (has && /\d+\s*\/\s*\d+/.test(text)) it.lastShown = text;
			else if (!has && hadText && it.lastShown) {
				const old = it.lastShown;
				it.lastShown = '';
				if (!prefersReducedMotion() && field.animate) {
					const ghost = document.createElement('span');
					ghost.className = 'nm-find-ghost';
					ghost.textContent = old;
					ghost.setAttribute('aria-hidden', 'true');
					field.appendChild(ghost);
					const a = ghost.animate([{ opacity: 1, transform: 'translate(0, -50%)' }, { opacity: 0, transform: 'translate(6px, -50%)' }], { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'forwards' });
					const gone = () => ghost.remove();
					a.onfinish = gone;
					a.oncancel = gone;
				}
			}
			const m = /(\d+)\s*\/\s*(\d+)/.exec(text);
			const noMatch = !!bar.querySelector('.mod-no-match');
			// Obsidian searches 150 ms after the last key, and until then the count still says "0 / 0" (what it says when nothing
			// matches), which flashed, and turned the box red, before the real count came. So after a key the count is held back while
			// it says 0 / 0, until it changes or Obsidian marks the box as without a match, or for at most 450 ms.
			if (it.pending && (text !== it.pendingText || noMatch !== it.pendingNoMatch)) this.endPending(it);
			// "1 / 0" (match 1 of none) can only be what a note says before it has been searched for this text, for instance a note
			// opened a moment ago: it is searched again, now and then, until the count is real.
			const loading = !!it.loading; // a note that is still being drawn: its count is not known yet, so none is shown (see settle)
			if (has && m && Number(m[1]) > 0 && Number(m[2]) === 0 && !it.pending && !loading && (it.heals || 0) < 8 && performance.now() - (it.healAt || 0) > 450) {
				it.heals = (it.heals || 0) + 1;
				it.healAt = performance.now();
				this.searchAgain(bar, it);
			}
			if (m && Number(m[2]) > 0) it.heals = 0;
			const hold = loading || (!!it.pending && !!m && Number(m[2]) === 0);
			if (bar.classList.contains('nm-find-hold') !== hold) bar.classList.toggle('nm-find-hold', hold);
			if (bar.classList.contains('nm-find-loading') !== loading) bar.classList.toggle('nm-find-loading', loading);
			// "0 / 0" is what Obsidian writes when nothing matches; it also puts mod-no-match on the box.
			const none = has && !hold && (noMatch || (m ? Number(m[2]) === 0 : /\bno (results|matches)\b/i.test(text)));
			if (none !== it.none) {
				it.none = none;
				bar.classList.toggle('nm-find-none', none);
				if (none && !prefersReducedMotion() && field.animate) {
					field.animate(
						[{ transform: 'translateX(0)' }, { transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'translateX(-2px)' }, { transform: 'translateX(0)' }],
						{ duration: 280, easing: 'ease-out' }
					);
				}
			}
		};
		// Typing, the count changing and the bar's classes changing can all arrive in a burst: they are folded into one look per frame.
		let raf = 0;
		it.refresh = () => {
			if (raf) return;
			raf = requestAnimationFrame(() => {
				raf = 0;
				if (it.dead) return;
				it.refreshNow();
			});
		};
		it.cancel = () => {
			it.dead = true;
			if (raf) cancelAnimationFrame(raf);
			raf = 0;
		};
		// The count changes as matches are found; the bar is small, so watching all of it is cheap.
		try {
			it.observer = new MutationObserver(() => {
				it.syncMode();
				it.refresh();
			});
			it.observer.observe(bar, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
		} catch (e) {
			it.observer = null;
		}
		// A tap on the close X is noted before Obsidian hears it (capture phase), and Find is told to close the slow way (see leave).
		it.onCloseTap = (e) => {
			const t = e.target;
			if (t && t.closest && t.closest('.document-search-close-button')) {
				it.userClose = performance.now();
				this.hookClose(bar, it);
			}
		};
		bar.addEventListener('click', it.onCloseTap, true);
		this.items.set(bar, it);
		// The field glides in. (Only the field moves: the bar itself keeps its place, because the minimap strip measures it.)
		if (animate && !prefersReducedMotion() && field.animate) {
			field.animate([{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 320, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' });
		}
		return it;
	}

	// --- Searching for text while it is typed, and in a note that was opened after the text was typed ---

	endPending(it) {
		if (!it.pending) return;
		it.pending = false;
		window.clearTimeout(it.pendingT);
		if (it.refresh) it.refresh();
	}

	typed(target) {
		const bar = target && target.closest ? target.closest('.document-search-container') : null;
		const it = bar ? this.items.get(bar) : null;
		if (!it) return;
		if (!it.input.value.length) {
			this.endPending(it);
			return;
		}
		const el = it.countEl && it.countEl.isConnected ? it.countEl : bar.querySelector('.document-search-count');
		it.pendingText = el ? el.textContent || '' : '';
		it.pendingNoMatch = !!bar.querySelector('.mod-no-match');
		if (!it.synth) it.heals = 0; // a key typed by the person starts the count of retries again; the plugin's own search does not
		if (!it.synth) it.text = this.textOf(bar, it) || it.text;
		it.pending = true;
		window.clearTimeout(it.pendingT);
		it.pendingT = window.setTimeout(() => this.endPending(it), 450);
		it.refresh();
	}

	// The note a Find bar is in now (null when it cannot be told).
	fileOf(bar) {
		let path = null;
		try {
			this.plugin.app.workspace.iterateAllLeaves((leaf) => {
				const v = leaf.view;
				if (v && v.containerEl && v.containerEl.contains(bar)) path = v.file ? v.file.path : null;
			});
		} catch (e) {
			/* not known */
		}
		return path;
	}

	// The box holds text, and the note it is in is not the one it last searched.
	stale(bar, it) {
		const p = this.fileOf(bar);
		return it.input.value.length > 0 && p !== null && p !== it.file;
	}

	// Obsidian's own search object for this bar (the one that counts the matches), when it can be found.
	componentOf(bar, input) {
		let found = null;
		try {
			this.plugin.app.workspace.iterateAllLeaves((leaf) => {
				const v = leaf.view;
				if (!v || !v.containerEl || !v.containerEl.contains(bar)) return;
				for (const holder of [v.previewMode, v.editMode, v.currentMode, v]) {
					const c = holder && holder.search;
					if (c && c.searchInputEl === input && typeof c.onSearchInput === 'function') found = c;
				}
			});
		} catch (e) {
			/* not found */
		}
		return found;
	}

	// How many matches there should be: the text of every section, searched for the text in the box (reading view).
	expectedCount(comp, q) {
		try {
			const secs = comp.renderer && comp.renderer.sections;
			if (!secs || !q) return null;
			const needle = q.toLowerCase();
			let n = 0;
			for (const sec of secs) {
				const text = sec && sec.el ? (sec.el.textContent || '').toLowerCase() : '';
				for (let v = 0; (v = text.indexOf(needle, v)) !== -1; v += needle.length) n++;
			}
			return n;
		} catch (e) {
			return null;
		}
	}

	// The reading view's renderer (what draws the sections the matches are counted in), when the search object belongs to a reading view.
	rendererOf(comp) {
		const rd = comp && comp.renderer;
		return rd && Array.isArray(rd.sections) ? rd : null;
	}

	// The text of the note that is in the view of this bar (reading view only; null when it cannot be told).
	textOf(bar, it) {
		const rd = this.rendererOf(this.componentOf(bar, it.input));
		return rd && typeof rd.text === 'string' ? rd.text : null;
	}

	// Has the reading view finished drawing the note it holds? This is the moment Obsidian itself calls onRenderComplete: the text
	// has been parsed (lastText is the text), nothing is queued or being parsed, and every section is drawn (`rendered` is the list
	// of callbacks that wait for the end, and is null again once the last one is done). A reading view that is not on screen is
	// never drawn, so it never gets there. Anything that is not a reading view has nothing to wait for.
	renderDone(rd) {
		try {
			if (!rd) return true;
			return rd.lastText === rd.text && !rd.queued && !rd.parsing && rd.rendered === null;
		} catch (e) {
			return true;
		}
	}

	// Searches again with the text that is in the box. Obsidian's reading view only counts the matches again when the note's text or
	// the text in the box has changed since it last counted, and it counts what is drawn at that moment: a section that is not drawn
	// yet is empty and has no matches. So the search object is made to forget the text it last counted for, and is asked at once
	// (no 150 ms wait). If the object cannot be found, a key is sent to the box, which is what Obsidian does when one is typed.
	searchAgain(bar, it) {
		if (!it || !it.input.isConnected || !it.input.value.length) return;
		it.file = this.fileOf(bar);
		const comp = this.componentOf(bar, it.input);
		const rd = this.rendererOf(comp);
		if (rd && typeof rd.text === 'string') it.text = rd.text;
		if (comp) {
			try {
				if ('lastQuery' in comp) comp.lastQuery = null;
				comp.onSearchInput();
				if (it.refresh) it.refresh();
				return;
			} catch (e) {
				/* the key below */
			}
		}
		it.synth = true;
		it.input.dispatchEvent(new Event('input', { bubbles: true }));
		it.synth = false;
	}

	recheck(target) {
		const bar = target && target.closest ? target.closest('.document-search-container') : null;
		const it = bar ? this.items.get(bar) : null;
		if (!it) return;
		if (it.loading) return; // the note is still being drawn: it is searched once, when it is (see settle)
		const el = it.countEl && it.countEl.isConnected ? it.countEl : bar.querySelector('.document-search-count');
		const m = /(\d+)\s*\/\s*(\d+)/.exec(el ? el.textContent || '' : '');
		if (this.stale(bar, it) || (m && Number(m[1]) > 0 && Number(m[2]) === 0 && it.input.value.length)) this.searchAgain(bar, it);
	}

	// Where a change of note stands for one Find bar: has the note changed since the box last searched (`moved`), and is the new
	// note there and drawn (`ready`).
	settleState(bar, it) {
		const comp = this.componentOf(bar, it.input);
		const rd = this.rendererOf(comp);
		const file = this.fileOf(bar);
		const newFile = file !== null && file !== it.file;
		const newText = !!rd && typeof it.text === 'string' && rd.text !== it.text;
		// From the moment the new file is named to the moment its text is put in the view, the view still holds the old note.
		const textIn = !rd || !newFile || typeof it.text !== 'string' || rd.text !== it.text || performance.now() - it.settleStart > 1500;
		return { comp, rd, moved: newFile || newText, ready: textIn && this.renderDone(rd) };
	}

	settled(it) {
		window.clearTimeout(it.settleT);
		it.settleT = 0;
		it.verifyUntil = 0;
		if (it.loading) {
			it.loading = false;
			if (it.refresh) it.refresh();
		}
	}

	// After going to another note (with text in the box). Obsidian's reading view counts a note's matches from what is drawn when it
	// counts, and draws a note a few sections at a time (and a long one is first parsed, which takes a while), so a note searched
	// at once, or again and again while it is drawn, is counted short (or at none: "0 / 0") and the view is moved to the first match
	// again each time, which is what shook the screen. Instead the box waits, with its count held back, until the note has been drawn
	// to the end, and then searches it once: one count, one move to the first match. Then, for a moment, the count is checked against
	// the text on the page and put right if something was added to the page after it was drawn (and the person has not moved on).
	noteChanged() {
		for (const [bar, it] of this.items) {
			if (!bar.isConnected || !it.input.value.length || it.pending) continue;
			this.settle(bar, it);
		}
	}

	settle(bar, it) {
		const now = performance.now();
		it.settleStart = now;
		it.settleEnd = now + 8000; // a view that never finishes (not on screen, or something in the note never loads) is searched as it is
		const st = this.settleState(bar, it);
		if (!st.moved && !it.loading) return; // the same note (the side bar opened, another pane got the focus): nothing to search
		if (!it.loading) {
			it.loading = true;
			it.verifyUntil = 0;
			it.verifies = 0;
			if (it.refresh) it.refresh();
		}
		if (it.settleT) return; // already waiting
		const tick = () => {
			it.settleT = 0;
			if (it.dead) return;
			if (!bar.isConnected || !it.input.isConnected || !it.input.value.length || it.pending) {
				this.settled(it); // gone, emptied, or being typed in: Obsidian's own search follows the keys
				return;
			}
			const at = performance.now();
			const s = this.settleState(bar, it);
			if (it.loading) {
				if (s.ready || at > it.settleEnd) {
					it.loading = false;
					this.searchAgain(bar, it);
					it.verifies = 0;
					it.verifyUntil = at + 1500;
					if (it.refresh) it.refresh();
				}
				it.settleT = window.setTimeout(tick, it.loading ? 40 : 150);
				return;
			}
			if (at > (it.verifyUntil || 0)) return;
			// the check: the count against the text on the page
			const el = it.countEl && it.countEl.isConnected ? it.countEl : bar.querySelector('.document-search-count');
			const m = /(\d+)\s*\/\s*(\d+)/.exec(el ? el.textContent || '' : '');
			if (s.rd) {
				const want = this.expectedCount(s.comp, it.input.value);
				const have = Array.isArray(s.comp.highlightRanges) ? s.comp.highlightRanges.length : 0;
				if (s.ready && want !== null && want !== have && (s.comp.selectedRange || 0) <= 0 && (it.verifies || 0) < 2) {
					it.verifies = (it.verifies || 0) + 1;
					this.searchAgain(bar, it);
				}
			} else if (m && Number(m[2]) === 0 && (it.verifies || 0) < 1 && at - (it.verifyUntil - 1500) > 200) {
				it.verifies = 1; // not a reading view: its count cannot be checked, but "0" gets one more try
				this.searchAgain(bar, it);
			}
			it.settleT = window.setTimeout(tick, 150);
		};
		it.settleT = window.setTimeout(tick, 30);
	}

	// Find closes through one method of Obsidian's search object (`close` in a reading view, `hide` in the editor), which takes the bar
	// off the page at once, so the note jumps up by the height of the bar. That method is replaced, on this object only, by one that
	// lets the bar leave first (see leave) and then does what Obsidian does. Only when it is the person's tap on the X that closes
	// Find: Find closed for any other reason (the note is closed, another file is opened) goes through as before, at once.
	hookClose(bar, it) {
		const comp = this.componentOf(bar, it.input);
		if (!comp || comp.nmCloseHooked) return;
		const key = typeof comp.hide === 'function' ? 'hide' : typeof comp.close === 'function' ? 'close' : null;
		if (!key) return;
		const orig = comp[key];
		const self = this;
		comp.nmCloseHooked = true;
		comp[key] = function (...args) {
			const mine = self.items.get(bar);
			const run = () => orig.apply(comp, args);
			if (!mine || mine.leaving || !mine.userClose || performance.now() - mine.userClose > 700 || !bar.isConnected || !bar.offsetHeight || prefersReducedMotion()) {
				if (mine && mine.leaving) return; // already on its way out: a second tap does nothing
				return run();
			}
			mine.userClose = 0;
			self.leave(bar, mine, run);
		};
	}

	glideMs() {
		const b = parseFloat(document.body.style.getPropertyValue('--nm-bars-ms')) || 450;
		return Math.round(Math.max(260, Math.min(420, b * 0.85)));
	}

	// The bar leaves the way it came (compare the glide in `enhance`): its field and buttons rise a little and fade, the match marks
	// fade with them and the line under the bar with them. Then Find really closes, and the note, which would jump up by the height of
	// the bar, is put back where it was and glides up into its place, with the minimap strip gliding with it (findFlip, the same ease
	// and time as the bars sliding away, see syncBarsUp). Only opacity and transform move: the bar itself keeps its size and place
	// until it is gone, because the minimap strip measures it. The keyboard goes down when the bar goes, in the same moment, so the strip moves once.
	leave(bar, it, done) {
		const p = this.plugin;
		const host = bar.parentElement;
		const next = bar.nextElementSibling;
		const barH = bar.getBoundingClientRect().height;
		it.leaving = true;
		bar.style.pointerEvents = 'none';
		if (host) host.classList.add('nm-find-leaving');
		// The note gets its own layer now, while the bar fades, so the glide that follows does not start with a pause to make one.
		if (next && next.style) next.style.willChange = 'transform';
		const anims = [];
		try {
			for (const el of Array.from(bar.children)) {
				if (!el.animate) continue;
				anims.push(
					el.animate([{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-8px)' }], { duration: FIND_LEAVE_MS, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' })
				);
			}
			const cs = getComputedStyle(bar);
			if (bar.animate && parseFloat(cs.borderBottomWidth) > 0) {
				anims.push(bar.animate([{ borderBottomColor: cs.borderBottomColor }, { borderBottomColor: 'transparent' }], { duration: FIND_LEAVE_MS, easing: 'ease-in', fill: 'forwards' }));
			}
		} catch (e) {
			/* the safety below closes it */
		}
		let over = false;
		let safety = 0;
		const finish = () => {
			if (over) return;
			over = true;
			window.clearTimeout(safety);
			const ms = this.glideMs();
			const ease = 'cubic-bezier(0.22, 0.9, 0.25, 1)';
			if (p) p.findFlip = { until: performance.now() + ms + 100, ms, easing: ease, fn: cubicBezier(0.22, 0.9, 0.25, 1) };
			const ref = this.noteRef(next); // where the note's text is now, before Find closes
			// The keyboard goes down in this same moment as the bar leaves the page, so the strip makes one move (the keyboard's and
			// the bar's together) instead of two one after the other: lowered at the start of the fade the keyboard sent the thumb
			// down, and then the bar's removal sent it back up.
			try {
				if (document.activeElement === it.input) it.input.blur();
			} catch (e) {
				/* nothing to lower */
			}
			try {
				done(); // Find really closes: the bar is off the page and the note is where it will stay
			} catch (e) {
				/* Obsidian's own close failed: nothing more to do here */
			}
			for (const a of anims) {
				try {
					a.cancel();
				} catch (e) {
					/* gone */
				}
			}
			bar.style.pointerEvents = '';
			it.leaving = false;
			if (host) host.classList.remove('nm-find-leaving');
			let glided = false;
			try {
				if (!prefersReducedMotion() && next && next.isConnected && ref) {
					const d = ref.top - this.noteRefTop(next, ref, 0); // how far the text jumped when Find closed
					if (d > 1 && Math.abs(d - barH) < Math.max(40, barH)) {
						this.glideNote(next, ref, ms);
						glided = true;
					}
				}
			} catch (e) {
				glided = false;
			}
			// The strip is placed again now, in the same moment, so it glides with the note instead of jumping ahead of it.
			try {
				if (p && p.states) for (const st of p.states.values()) if (p.syncFind(st) && !st.running) p.updateViewport(st);
			} catch (e) {
				/* the next measure puts it right */
			}
			if (!glided && p) p.findFlip = null;
			if (!glided && next && next.style) next.style.willChange = '';
		};
		safety = window.setTimeout(finish, FIND_LEAVE_MS + 140);
		if (anims.length) anims[0].onfinish = finish;
		else finish();
	}

	// A piece of the note's text near its top, and where it is on the screen. Find's close is followed by the text where it is
	// (measured), not where the bar's height says it should be: whatever else shifts the text in that moment (the page growing taller
	// as the keyboard goes, the note's own top spacing) is then part of the same glide instead of a second, opposite movement.
	noteRef(next) {
		try {
			if (!next || !next.isConnected) return null;
			const r = next.getBoundingClientRect();
			let el = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(60, r.height / 3));
			if (!el || el === next || !next.contains(el)) el = null;
			return { el, top: el ? el.getBoundingClientRect().top : r.top };
		} catch (e) {
			return null;
		}
	}

	// Where the reference is now without the glide's own offset (`tr` is the translate in force).
	noteRefTop(next, ref, tr) {
		const el = ref.el && ref.el.isConnected && next.contains(ref.el) ? ref.el : null;
		return (el ? el.getBoundingClientRect().top : next.getBoundingClientRect().top) - tr;
	}

	// The text is held where it was and let go of toward where it belongs, over `ms`, along the same curve as the strip. The glide is
	// one transform animation, which the browser plays on its own (it stays smooth while the page is busy). Only in the first
	// moments, before anything is drawn, is the distance measured again (a resize in the same frame can move the text a second time),
	// and the glide is started again from the corrected place, so the text only ever moves from where it was to where it ends up.
	glideNote(next, ref, ms) {
		if (next.nmGlide) next.nmGlide.stop();
		const ease = 'cubic-bezier(0.22, 0.9, 0.25, 1)';
		const t0 = performance.now();
		let anim = null;
		let ro = null;
		let from = 0;
		let over = false;
		const stop = () => {
			if (over) return;
			over = true;
			if (ro) ro.disconnect();
			ro = null;
			if (anim) {
				try {
					anim.cancel();
				} catch (e) {
					/* gone */
				}
			}
			anim = null;
			next.style.willChange = '';
			if (next.nmGlide && next.nmGlide.stop === stop) next.nmGlide = null;
		};
		const alive = () => !over && next.isConnected && !(ref.el && !ref.el.isConnected);
		const launch = (d, dur) => {
			if (anim) anim.cancel();
			from = d;
			anim = next.animate([{ transform: 'translateY(' + d + 'px)' }, { transform: 'translateY(0)' }], { duration: dur, easing: ease });
			anim.onfinish = stop;
		};
		// Where the text would be with no glide: where it is now, less the glide's own offset (read from the running animation).
		const natural = () => {
			let tr = 0;
			if (anim) {
				try {
					const m = getComputedStyle(next).transform;
					const mm = m && m !== 'none' ? new DOMMatrixReadOnly(m) : null;
					tr = mm ? mm.m42 : 0;
				} catch (e) {
					tr = 0;
				}
			}
			return this.noteRefTop(next, ref, tr);
		};
		next.nmGlide = { stop };
		if (!alive()) return stop();
		const d0 = ref.top - this.noteRefTop(next, ref, 0);
		if (!(Math.abs(d0) > 0.5)) return stop();
		launch(d0, ms);
		try {
			ro = new ResizeObserver(() => {
				if (!alive()) return stop();
				const age = performance.now() - t0;
				if (age > 90) {
					ro.disconnect();
					ro = null;
					return;
				}
				// The text moved again before it was drawn: the glide starts over from where the text was, to the new place.
				// (The running glide's own offset is taken out of what is measured; `from` is the distance the glide was started with.)
				const want = ref.top - natural();
				if (Math.abs(want - from) > 1.5) launch(want, Math.max(120, ms - age));
			});
			ro.observe(next);
		} catch (e) {
			ro = null;
		}
	}

	release(bar, it) {
		try {
			window.clearTimeout(it.pendingT);
			window.clearTimeout(it.settleT);
			if (it.onCloseTap) bar.removeEventListener('click', it.onCloseTap, true);
			if (it.cancel) it.cancel();
			if (it.observer) it.observer.disconnect();
			bar.classList.remove('nm-find-sr', 'nm-find-has', 'nm-find-none', 'nm-find-hold', 'nm-find-loading');
			if (it.ownSwipe) delete bar.dataset.ignoreSwipe;
			it.field.classList.remove('nm-find-field', 'nm-find-hasmode');
			if (it.countEl) it.countEl.classList.remove('nm-find-count');
			if (it.x) it.x.remove();
		} catch (e) {
			/* the bar is gone */
		}
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Outline search look
//
// The search box of the Outline pane (the search button in the pane's buttons opens it above the headings) is Obsidian's own
// (the same box the Files, Tags and Bookmarks lists use), so, like the Find bar, it is not built here: it is recognised and
// tagged, and the look and motion are done in the style sheet. It has the motion of the other search bars (the Attachments
// filter, the settings search, the Find bar) but not their pill: only the search icon, the box, and the line under it.
//   - the box glides in when the search opens; the icon turns to the accent colour and the line to the accent colour with a faint
//     glow while the box has the focus;
//   - a result count (headings that match) fades in beside the clear button once something is typed; the clear button turns in
//     and away with the text, and gives a small press when tapped;
//   - when no heading matches, the icon, the line and the count turn red, the box gives a small nudge, and a "nothing matches"
//     message rises into the empty list (Obsidian shows nothing there);
//   - after each change the headings rise into place one after another, and the matched words are marked like the other searches;
//   - touching anything outside the box lets go of the focus, so the keyboard goes away and the list can be scrolled.
// What matches is never decided here: the headings are counted with the very query object the Outline filters with, so the count
// and the red line always agree with the list. Nothing is listening before the layout is ready, and stopping puts the box back as
// Obsidian made it.
// ---------------------------------------------------------------------------------------------------------------
const OL_VIEW_TYPES = ['outline']; // the panes whose search box gets the look (the box is the same one in the other lists)

class OutlineSearch {
	constructor(plugin) {
		this.plugin = plugin;
		this.isReady = false;
		this.on = false;
		this.offs = [];
		this.items = new Map(); // an Outline view -> { box, input, count, empty, ... }
	}

	wanted() {
		return !this.plugin._unloaded && this.isReady; // always on: there is no setting for it
	}

	ready() {
		this.isReady = true;
		this.sync();
	}

	sync() {
		if (this.wanted()) this.start();
		else this.stop();
	}

	start() {
		if (this.on) return;
		this.on = true;
		const app = this.plugin.app;
		const ws = app.workspace;
		const scan = () => this.scan();
		const wsRefs = [ws.on('layout-change', scan), ws.on('active-leaf-change', scan), ws.on('file-open', () => this.kickAll())];
		this.offs.push(() => wsRefs.forEach((ref) => ws.offref(ref)));
		const mc = app.metadataCache;
		const mcRef = mc.on('changed', () => this.kickAll()); // the headings of the note changed: the count follows
		this.offs.push(() => mc.offref(mcRef));
		const add = (type, fn) => {
			document.addEventListener(type, fn, { capture: true });
			this.offs.push(() => document.removeEventListener(type, fn, { capture: true }));
		};
		const inBox = (t) => (t && t.closest ? t.closest('.nav-header .search-input-container') : null);
		// A view that is built when its pane is first opened is met here at the latest: the moment its box gets the focus.
		add('focusin', (e) => {
			if (inBox(e.target)) this.scan();
		});
		add('input', (e) => {
			const it = this.itemOf(e.target);
			if (it) this.kick(it, true);
		});
		// Obsidian's clear button empties the box without an input event, so a tap on it is followed here, and gives the bar a press.
		add('click', (e) => {
			const t = e.target;
			const btn = t && t.closest ? t.closest('.search-input-clear-button') : null;
			const it = btn ? this.itemOf(btn) : null;
			if (!it) return;
			srPulse(it.box);
			this.kick(it, true);
		});
		// While the box has the focus, touching anything outside it lets go of the focus first (as in the Attachments list), so the
		// keyboard goes away and the headings can be scrolled or tapped.
		add('pointerdown', (e) => {
			const a = document.activeElement;
			if (!a || a.tagName !== 'INPUT') return;
			for (const it of this.items.values()) {
				if (it.input !== a) continue;
				const t = e.target;
				if (t && it.box.contains(t)) return;
				a.blur();
				return;
			}
		});
		// The keyboard put away with the back gesture: the box lets go of the focus (see srLetGoWithKeyboard).
		this.offs.push(srLetGoWithKeyboard((el) => !!this.itemOf(el)));
		this.scan();
	}

	stop() {
		if (!this.on) return;
		this.on = false;
		for (const off of this.offs.splice(0)) off();
		for (const it of this.items.values()) this.release(it);
		this.items.clear();
	}

	itemOf(target) {
		const box = target && target.closest ? target.closest('.nm-ol-sr') : null;
		if (!box) return null;
		for (const it of this.items.values()) if (it.box === box) return it;
		return null;
	}

	// Finds the Outline views that are open and tags the ones not seen yet; forgets the ones that are gone.
	scan() {
		if (!this.on) return;
		const seen = new Set();
		try {
			this.plugin.app.workspace.iterateAllLeaves((leaf) => {
				const v = leaf.view;
				if (!v || typeof v.getViewType !== 'function' || OL_VIEW_TYPES.indexOf(v.getViewType()) < 0) return;
				seen.add(v);
				const cur = this.items.get(v);
				if (cur && cur.box.isConnected) return;
				if (cur) {
					this.release(cur);
					this.items.delete(v);
				}
				const it = this.enhance(v);
				if (it) this.items.set(v, it);
			});
		} catch (e) {
			/* the layout is not ready to be walked */
		}
		for (const [v, it] of Array.from(this.items)) {
			if (!seen.has(v) || !it.box.isConnected) {
				this.release(it);
				this.items.delete(v);
			}
		}
	}

	// Recognises the parts of one Outline search box once: the box, the field in it and Obsidian's clear button.
	enhance(view) {
		const root = view.containerEl;
		const box = root && root.querySelector ? root.querySelector('.nav-header .search-input-container') : null;
		const input = box ? box.querySelector('input') : null;
		if (!box || !input) return null; // the pane is not drawn yet; the next scan tries again
		const clearBtn = box.querySelector('.search-input-clear-button');
		const count = document.createElement('span');
		count.className = 'nm-ol-count';
		count.setAttribute('aria-live', 'polite');
		if (clearBtn) box.insertBefore(count, clearBtn);
		else box.appendChild(count);
		box.classList.add('nm-ol-sr');
		const ownSwipe = srNoSwipe(box); // a sideways swipe in the box moves the cursor, it does not slide the sidebar
		const sq = view.searchQuery;
		const it = {
			ownSwipe,
			view,
			box,
			input,
			count,
			empty: null,
			emptyQ: '',
			shown: false, // the box is open (Obsidian hides it with display: none)
			none: false,
			risingUntil: 0, // until then, rows that appear in the list rise into place (set when the text changes)
			pollUntil: 0, // until then, the look is worked out every frame while the filter catches up with the text
			rowObs: null,
			hooked: false,
			leaving: false, // the box is on its way out (see hideAnimated)
			exitAnims: [],
			exitT: 0,
			pinned: null,
			evalQ: sq && sq.query ? sq.query : '', // the text the list was last worked out for (a text restored with the pane does not make the rows rise)
			raf: 0,
			timers: [],
			obs: null,
			dead: false,
		};
		it.shown = this.isOpen(it);
		// Opening and closing the box, and its text being cleared by Obsidian (closing the search empties it), arrive as changes to the box.
		try {
			it.obs = new MutationObserver(() => this.refresh(it));
			it.obs.observe(box, { attributes: true, attributeFilter: ['style', 'class'] });
		} catch (e) {
			it.obs = null;
		}
		// Rows rise as they appear (see onRows).
		try {
			it.rowObs = new MutationObserver((recs) => this.onRows(it, recs));
			it.rowObs.observe(view.contentEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
		} catch (e) {
			it.rowObs = null;
		}
		this.hookToggle(it);
		this.refreshNow(it, false);
		return it;
	}

	release(it) {
		if (!it || it.dead) return;
		it.dead = true;
		try {
			if (it.raf) cancelAnimationFrame(it.raf);
			for (const t of it.timers) window.clearTimeout(t);
			it.timers.length = 0;
			if (it.obs) it.obs.disconnect();
			if (it.rowObs) it.rowObs.disconnect();
			this.cancelExit(it);
			if (it.hooked) delete it.box.toggle; // back to the element's own toggle
			it.box.classList.remove('nm-ol-sr', 'nm-ol-none');
			if (it.ownSwipe) delete it.box.dataset.ignoreSwipe;
			it.count.remove();
			if (it.empty) it.empty.remove();
		} catch (e) {
			/* the pane is gone */
		}
	}

	// ----- opening and closing the box -----------------------------------------------------------------------------------------
	// Obsidian opens and closes the box with a bare display: none, so it blinks in and out and the headings jump down or up into its
	// place. Here the box's own toggle is taken over (only on this element): opening glides the box in and the list down; closing
	// lifts the box away, fading, as the list glides up. The list is moved the way the Find bar moves the note: it is put where it was
	// the moment the layout changes and then eased to its new place (a transform, so the layout is worked out once, not every frame).
	hookToggle(it) {
		const proto = HTMLElement.prototype;
		if (typeof proto.toggle !== 'function' || typeof proto.hide !== 'function') return;
		const box = it.box;
		box.toggle = (on) => {
			if (!on) {
				if (!this.on || it.dead || it.leaving || !this.isOpen(it) || prefersReducedMotion() || !box.animate) {
					this.cancelExit(it);
					proto.hide.call(box);
				} else {
					this.hideAnimated(it);
				}
				return;
			}
			const wasOpen = this.isOpen(it);
			const back = it.leaving; // tapped again while it was on its way out: it stays
			this.cancelExit(it);
			proto.toggle.call(box, on);
			if (!wasOpen && this.on && !it.dead) this.showAnimated(it);
			else if (back) this.glideList(it, -this.heightOf(box) * 0.5, 240);
		};
		it.hooked = true;
	}

	// The room the box takes in the pane: its height and margins.
	heightOf(box) {
		const cs = getComputedStyle(box);
		return box.getBoundingClientRect().height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
	}

	// The list is drawn `from` px away from where the layout now puts it, and eased to it.
	glideList(it, from, ms) {
		const host = it.view.contentEl;
		if (!from || !host || !host.animate || prefersReducedMotion()) return;
		if (it.glide) it.glide.cancel();
		const a = host.animate([{ translate: '0 ' + from + 'px' }, { translate: '0 0' }], { duration: ms, easing: SR_EASE });
		it.glide = a;
		const gone = () => {
			if (it.glide === a) it.glide = null;
		};
		a.onfinish = gone;
		a.oncancel = gone;
	}

	showAnimated(it) {
		if (prefersReducedMotion() || !it.box.animate) return;
		it.shown = true;
		const h = this.heightOf(it.box); // measuring here works the new layout out once
		it.box.animate([{ opacity: 0, translate: '0 -8px' }, { opacity: 1, translate: '0 0' }], { duration: 320, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' });
		this.glideList(it, -h, 320);
	}

	hideAnimated(it) {
		const box = it.box;
		it.leaving = true;
		it.risingUntil = performance.now() + 900; // the headings that come back as the filter is cleared rise as usual
		it.input.blur(); // the keyboard goes now, with its focus colour
		const h = this.heightOf(box);
		// The box leaves the flow where it stands (so the list moves up at once, and is eased from where it was) and goes on fading.
		it.pinned = { position: box.style.position, top: box.style.top, left: box.style.left, width: box.style.width, margin: box.style.margin };
		const top = box.offsetTop;
		const left = box.offsetLeft;
		const width = box.offsetWidth;
		box.style.position = 'absolute';
		box.style.top = top + 'px';
		box.style.left = left + 'px';
		box.style.width = width + 'px';
		box.style.margin = '0';
		box.style.pointerEvents = 'none';
		this.glideList(it, h, 300);
		const move = box.animate([{ translate: '0 0' }, { translate: '0 ' + -h + 'px' }], { duration: 300, easing: SR_EASE, fill: 'forwards' });
		const fade = box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-in', fill: 'forwards' });
		it.exitAnims = [move, fade];
		const finish = () => {
			if (!it.leaving) return;
			this.cancelExit(it);
			if (!it.dead) HTMLElement.prototype.hide.call(box);
		};
		move.onfinish = finish;
		// Whatever happens to the animation, the box is closed shortly after, so it can never stay half-open.
		it.exitT = window.setTimeout(finish, 420);
	}

	// Ends the leaving: puts the box back where the layout had it (it is hidden or shown by the caller).
	cancelExit(it) {
		if (!it.leaving) return;
		it.leaving = false;
		window.clearTimeout(it.exitT);
		for (const a of it.exitAnims) {
			a.onfinish = null;
			a.cancel();
		}
		it.exitAnims = [];
		const b = it.box;
		const pin = it.pinned;
		it.pinned = null;
		if (pin) {
			b.style.position = pin.position;
			b.style.top = pin.top;
			b.style.left = pin.left;
			b.style.width = pin.width;
			b.style.margin = pin.margin;
		}
		b.style.pointerEvents = '';
	}

	isOpen(it) {
		const b = it.box;
		return b.isConnected && b.style.display !== 'none' && !b.classList.contains('is-hidden');
	}

	kickAll() {
		for (const it of this.items.values()) this.kick(it, false);
	}

	// Obsidian filters 150 ms after the last key, and until then the list still shows the text before. So the look is worked out
	// again now and then every frame until the filter has caught up (so the count, the red line and the message change in the very
	// frame the list does), and the last time also lets go of a text the filter could not read. `rise`: the person changed the text, so
	// the rows that appear in the next moments rise into place.
	kick(it, rise) {
		const now = performance.now();
		if (rise) {
			it.risingUntil = now + 900;
			it.needTop = true; // brought back to the first match in the very frame the filter lands, not before (see toTop)
		}
		it.pollUntil = now + 800;
		this.refresh(it);
		for (const t of it.timers) window.clearTimeout(t);
		it.timers = [window.setTimeout(() => this.refreshNow(it, true), 850)];
	}

	// The filter has landed: Obsidian filtered with the text that is in the box (its search query is that text), as opposed to the
	// moments after a key when the list still shows the text before.
	landed(it) {
		const q = it.input.value;
		const sq = it.view.searchQuery;
		return q ? !!sq && sq.query === q : !sq;
	}

	// Brings the list back to its first match. This is done in the frame the filter lands, never at the key itself: at the key the rows
	// drawn are those of the text before, placed where the list was scrolled to, so a jump then shows an empty list for a frame, then
	// the old rows at the top, and then the new ones. Straight away and not eased, since the rows below are being replaced; and the
	// list is laid out once for the new place (Obsidian does it 50 ms later by itself, and until then the rows are where they were).
	toTop(it) {
		it.needTop = false;
		const view = it.view;
		const inf = view && view.tree && view.tree.infinityScroll;
		const list = [];
		if (inf && inf.scrollEl) list.push(inf.scrollEl);
		let el = view && view.contentEl;
		for (let i = 0; el && i < 6; i++, el = el.parentElement) {
			list.push(el);
			if (el === view.containerEl) break;
		}
		let moved = false;
		for (const sc of list) {
			if (sc.scrollTop > 0) {
				sc.scrollTop = 0;
				moved = true;
			}
		}
		if (moved && inf && typeof inf.compute === 'function') {
			try {
				inf.compute();
			} catch (e) {
				/* Obsidian lays it out itself a moment later */
			}
		}
	}

	// Several changes can arrive in one burst: they are folded into one look per frame.
	refresh(it) {
		if (it.raf || it.dead) return;
		it.raf = requestAnimationFrame(() => {
			it.raf = 0;
			this.refreshNow(it, false);
		});
	}

	// How many headings match: counted with the query object the Outline itself filters with (`matchContent` on each heading, as its
	// own renderSearchMatches does), so the count and the list cannot disagree. Null: it cannot be told.
	countMatches(view, q) {
		try {
			const sq = view.searchQuery;
			if (!sq || sq.query !== q || typeof sq.matchContent !== 'function') return null;
			const heads = typeof view.getHeadings === 'function' ? view.getHeadings() : [];
			let n = 0;
			for (const h of heads) if (sq.matchContent(h.heading)) n++;
			return { n, total: heads.length };
		} catch (e) {
			return null;
		}
	}

	refreshNow(it, giveUp) {
		if (it.dead) return;
		const q = it.input.value;
		const open = this.isOpen(it);
		// The box glides in each time the search opens.
		if (open && !it.shown && !it.hooked && !prefersReducedMotion() && it.box.animate) {
			it.box.animate([{ opacity: 0, translate: '0 -8px' }, { opacity: 1, translate: '0 0' }], { duration: 320, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' });
		}
		if (!it.leaving) it.shown = open;
		let text = it.count.textContent;
		let none = it.none;
		if (!q) {
			text = '';
			none = false;
			it.evalQ = '';
		} else {
			const r = this.countMatches(it.view, q);
			if (r) {
				text = r.n === 1 ? '1 result' : r.n + ' results';
				none = r.n === 0 && r.total > 0; // a note without headings says so itself
				if (!r.total) text = '';
				it.evalQ = q;
			} else if (giveUp) {
				text = ''; // a text the filter could not use (it shows everything): nothing to count
				none = false;
			}
			// else: the filter has not caught up with the text yet, so the last answer stays (and is asked again next frame)
		}
		if (it.needTop && this.landed(it)) this.toTop(it); // the filter landed without a row changing
		if (giveUp) it.needTop = false; // the filter never landed (a text it could not use): the list stays where it is
		const pending = q ? !this.countMatches(it.view, q) : !!it.view.searchQuery;
		if (pending && !giveUp && performance.now() < it.pollUntil) this.refresh(it);
		if (it.count.textContent !== text) it.count.textContent = text;
		if (none !== it.none) {
			it.none = none;
			it.box.classList.toggle('nm-ol-none', none);
			if (none && open && !prefersReducedMotion() && it.box.animate) {
				it.box.animate([{ translate: '0' }, { translate: '-4px' }, { translate: '4px' }, { translate: '-2px' }, { translate: '0' }], { duration: 280, easing: 'ease-out' });
			}
		}
		this.fixMarks(it);
		this.syncEmpty(it, none && open, it.evalQ); // the message names the text the list was worked out for, not one still being typed
	}

	// Obsidian marks the matched words of a heading with the offsets found in the heading's raw text, but shows the heading with its
	// markup taken out ($ signs of a formula, link brackets, emphasis stars). Every piece of markup before the match moves the mark
	// that many letters to the right ("line" marked as "ne j" in a heading with a formula in front of it). The match is therefore
	// worked out again against the text that is shown, with the very query object the Outline filters with, and the marks are
	// redrawn only where they differ (so this does nothing when Obsidian got them right, and never loops).
	fixMarks(it) {
		try {
			const sq = it.view && it.view.searchQuery;
			if (!sq || !sq.query || typeof sq.matchContent !== 'function') return;
			const root = it.view.contentEl;
			if (!root) return;
			for (const el of root.querySelectorAll('.tree-item-inner.is-match')) {
				const text = el.textContent || '';
				const res = sq.matchContent(text);
				const want = res && Array.isArray(res.content) ? res.content : [];
				const have = [];
				let pos = 0;
				for (const n of Array.from(el.childNodes)) {
					const len = (n.textContent || '').length;
					if (n.nodeType === 1 && n.classList.contains('suggestion-highlight')) have.push([pos, pos + len]);
					pos += len;
				}
				if (have.length === want.length && have.every((h, i) => h[0] === want[i][0] && h[1] === want[i][1])) continue;
				while (el.firstChild) el.removeChild(el.firstChild);
				let at = 0;
				for (const [st, en] of want) {
					const s0 = Math.max(at, Math.min(st, text.length));
					const e0 = Math.max(s0, Math.min(en, text.length));
					if (s0 > at) el.appendChild(document.createTextNode(text.substring(at, s0)));
					if (e0 > s0) {
						const sp = document.createElement('span');
						sp.className = 'suggestion-highlight';
						sp.textContent = text.substring(s0, e0);
						el.appendChild(sp);
					}
					at = e0;
				}
				if (at < text.length) el.appendChild(document.createTextNode(text.substring(at)));
			}
		} catch (e) {
			/* Obsidian's own marks stay */
		}
	}

	// Rows rise into place the moment they appear (a row drawn in the list, or a filtered-out row shown again), in the very frame they
	// are drawn, so there is no flash of the finished row before it starts to rise. This is done while the text is being changed and
	// for a moment after, never while the list is scrolled. Only the opacity of the row and the position of its text are animated,
	// never the row's own box, because the Outline measures its rows to place them and a row moved or scaled while measured is placed
	// wrongly. (A single motion, never a loop.)
	onRows(it, recs) {
		if (it.dead) return;
		this.fixMarks(it);
		// Rows drawn before the filter has landed are those of the text before (the list is only redrawn): they neither rise nor move
		// the list, so nothing is shown twice.
		if (!this.landed(it)) return;
		if (it.needTop) this.toTop(it); // the filter has just changed the rows: the first match goes on top, in this very frame
		if (it.evalQ !== it.input.value) this.refreshNow(it, false); // and the count, the red line and the message change in this frame too
		if (performance.now() > it.risingUntil) return;
		// Each landing (a new text the filter has been applied for) settles every row that is on screen, once. Rows that stayed in the list
		// while others left it (a letter added) are not new nodes and no class changes on them, but they move: without this they snapped
		// into place in one frame, while a letter taken away (rows coming back) was animated.
		const q = it.input.value;
		const first = it.settledFor !== q;
		if (first) {
			it.settledFor = q;
			it.doneRows = new WeakSet();
			this.layoutNow(it); // whatever the motion setting: the rows are all drawn in this frame
		}
		if (prefersReducedMotion()) return;
		const items = new Set();
		for (const r of recs) {
			if (r.type === 'childList') {
				for (const n of r.addedNodes) {
					if (n.nodeType !== 1) continue;
					if (n.classList.contains('tree-item')) items.add(n);
					else if (n.querySelectorAll) n.querySelectorAll('.tree-item').forEach((x) => items.add(x));
				}
			} else if (r.type === 'attributes' && r.target.classList && r.target.classList.contains('tree-item')) {
				const was = /(^|\s)is-filtered-out(\s|$)/.test(r.oldValue || '');
				if (was && !r.target.classList.contains('is-filtered-out')) items.add(r.target);
			}
		}
		const rows = new Set();
		for (const item of items) {
			if (!item.isConnected || item.closest('.is-filtered-out')) continue;
			item.querySelectorAll(':scope .tree-item-self').forEach((self) => {
				if (!self.closest('.is-filtered-out')) rows.add(self);
			});
		}
		if (first) for (const self of this.rowsOnScreen(it)) rows.add(self);
		if (!rows.size) return;
		// Every row is on screen from the very first frame, none waits its turn (a row that is still invisible leaves a blank where the
		// list was), and none is much dimmer than the list it replaces (a dip in brightness reads as a pulse). So they only move: a few
		// pixels up into place, from a little under full strength, all together.
		const done = it.doneRows || (it.doneRows = new WeakSet());
		const opts = { duration: 240, easing: SR_EASE, fill: 'backwards' };
		for (const self of rows) {
			if (!self.animate || done.has(self)) continue;
			done.add(self);
			self.animate([{ opacity: 0.85 }, { opacity: 1 }], opts);
			const inner = self.querySelector('.tree-item-inner');
			if (inner) inner.animate([{ transform: 'translateY(8px) scale(0.99)' }, { transform: 'translateY(0) scale(1)' }], opts);
		}
	}

	// Obsidian lays its list out 50 ms after the filter changes (its infinite scroll waits that long before it draws the rows), and
	// until then only the rows it had drawn before are there, so the rest of the list was a blank for a few frames. It is asked for
	// now: the same work, done in the frame the filter lands, before it is painted. If the list cannot be reached, Obsidian does it
	// itself a moment later, as it always did.
	layoutNow(it) {
		const inf = it.view && it.view.tree && it.view.tree.infinityScroll;
		if (!inf || typeof inf.compute !== 'function') return;
		try {
			inf.compute();
		} catch (e) {
			/* Obsidian lays it out itself a moment later */
		}
	}

	// The rows that are on screen now (at most SR_RISE_MAX of them), in order.
	rowsOnScreen(it) {
		const out = [];
		const vh = window.innerHeight;
		for (const self of it.view.contentEl.querySelectorAll('.tree-item-self')) {
			if (self.closest('.is-filtered-out')) continue;
			const r = self.getBoundingClientRect();
			if (r.height === 0 || r.bottom < 0) continue;
			if (r.top > vh) break;
			out.push(self);
			if (out.length >= SR_RISE_MAX) break;
		}
		return out;
	}

	// Obsidian shows nothing at all when no heading matches. A message takes the place of the empty list.
	syncEmpty(it, show, q) {
		if (!show) {
			if (it.empty) {
				it.empty.remove();
				it.empty = null;
			}
			return;
		}
		const host = it.view.contentEl;
		if (!it.empty || !it.empty.isConnected) {
			const empty = host.createDiv({ cls: 'nm-sr-empty nm-ol-empty' });
			const art = empty.createDiv({ cls: 'nm-sr-empty-art' });
			const gi = typeof obsidian.getIcon === 'function' ? obsidian.getIcon('search-x') : null;
			setIcon(art, gi ? 'search-x' : 'search');
			empty.createDiv({ cls: 'nm-sr-empty-title' });
			empty.createDiv({ cls: 'nm-sr-empty-hint', text: 'Try a shorter or different word.' });
			it.empty = empty;
			it.emptyQ = null;
			srEmptyIn(empty);
		}
		if (it.emptyQ !== q) {
			it.emptyQ = q;
			const title = it.empty.querySelector('.nm-sr-empty-title');
			if (title) title.setText('No headings match \u201c' + q.trim() + '\u201d');
		}
	}
}

// ---------------------------------------------------------------------------------------------------------------
// The long-press popup (BookmarkSheet)
//
// Obsidian's own Menu is not used for this any more. On a phone it is a bottom sheet with a grabber and its own dark
// layer (.suggestion-bg), and that layer was swapped for a second one when the bookmarks page opened (a flash). This
// popup is the plugin's own: a card that sits on the bottom bar and grows out of the button you are holding, and has no dark
// layer at all. The darkness belongs to the bookmarks page (see BookmarksModal), so it is there only while that page is.
//
// It is plain DOM on document.body, so it needs nothing from Obsidian except setIcon, and the Escape key (through
// Obsidian's keymap scope, so the Android back gesture closes it like any other pop-up).
//   - Hold and slide: the finger that opened it can slide up onto a row (the row lights up, with a tick of vibration)
//     and lifting it there chooses it. Lifting anywhere else leaves the card open to be tapped.
//   - A tap outside the card closes it. That tap is caught by a see-through layer, so nothing under it is pressed.
//   - It opens with a short spring and closes with a short fade; with "reduce motion" on, it simply appears and goes.
// ---------------------------------------------------------------------------------------------------------------
// @sheet-start
class BookmarkSheet {
	// opts: { app, anchor: { left, top, width, height }, items: [{ icon, title, sub, badge, disabled, onChoose }], buzz, onClosed }
	constructor(opts) {
		this.opts = opts;
		this.root = null;
		this.sheet = null;
		this.itemEls = [];
		this.hot = -1;
		this.closing = false;
		this.scope = null;
		this.timer = 0;
		this.offs = [];
	}

	get isOpen() {
		return !!this.root && !this.closing;
	}

	static el(tag, cls, text) {
		const e = document.createElement(tag);
		if (cls) e.className = cls;
		if (text !== undefined && text !== null) e.textContent = text;
		return e;
	}

	open() {
		const o = this.opts;
		const mk = BookmarkSheet.el;
		const root = (this.root = mk('div', 'nm-sheet-root'));
		// A see-through layer over everything: a tap on it closes the card and presses nothing underneath.
		const catcher = mk('div', 'nm-sheet-catch');
		catcher.addEventListener('click', (e) => {
			e.preventDefault();
			e.stopPropagation();
			this.close();
		});
		catcher.addEventListener('contextmenu', (e) => e.preventDefault());
		const sheet = (this.sheet = mk('div', 'nm-sheet'));
		sheet.setAttribute('role', 'menu');
		o.items.forEach((it, i) => {
			const b = mk('button', 'nm-sheet-item');
			b.type = 'button';
			b.setAttribute('role', 'menuitem');
			b.style.setProperty('--i', String(i));
			if (it.disabled) {
				b.classList.add('is-disabled');
				b.setAttribute('aria-disabled', 'true');
			}
			const ic = mk('span', 'nm-sheet-ic');
			try {
				setIcon(ic, it.icon);
			} catch (e) {
				/* no icon */
			}
			const tx = mk('span', 'nm-sheet-tx');
			tx.appendChild(mk('span', 'nm-sheet-title', it.title));
			if (it.sub) tx.appendChild(mk('span', 'nm-sheet-sub', it.sub));
			b.appendChild(ic);
			b.appendChild(tx);
			if (it.badge) b.appendChild(mk('span', 'nm-sheet-badge', it.badge));
			b.addEventListener('click', (e) => {
				e.preventDefault();
				e.stopPropagation();
				this.choose(i);
			});
			sheet.appendChild(b);
			this.itemEls.push(b);
		});
		root.appendChild(catcher);
		root.appendChild(sheet);
		document.body.appendChild(root);
		this.place();

		// Escape (and the Android back gesture) through Obsidian's own keymap, like its other pop-ups.
		const Sc = obsidian.Scope;
		const km = o.app && o.app.keymap;
		if (Sc && km && typeof km.pushScope === 'function') {
			try {
				this.scope = new Sc();
				this.scope.register([], 'Escape', () => {
					this.close();
					return false;
				});
				km.pushScope(this.scope);
			} catch (e) {
				this.scope = null;
			}
		}
		const onResize = () => this.close();
		window.addEventListener('resize', onResize);
		this.offs.push(() => window.removeEventListener('resize', onResize));

		if (prefersReducedMotion()) {
			root.classList.add('is-in', 'is-still');
		} else {
			void root.offsetWidth; // the first state is drawn, then the card grows into the second
			root.classList.add('is-in');
		}
	}

	// Sits on the bottom bar: the same left and right edges and the same corner shape, a small gap above it. It still grows
	// out of the held button (the origin of the growth is the button's centre).
	place() {
		const a = this.opts.anchor;
		const sheet = this.sheet;
		const vh = window.innerHeight;
		sheet.style.left = Math.round(a.left) + 'px';
		if (a.fit) {
			// Starts at the bar's left edge but is as wide as its words need (never narrower than the bar, never off the screen).
			sheet.style.width = 'max-content';
			sheet.style.minWidth = Math.round(a.width) + 'px';
			sheet.style.maxWidth = Math.max(a.width, Math.round(window.innerWidth - a.left - 16)) + 'px';
		} else {
			sheet.style.width = Math.round(a.width) + 'px';
		}
		sheet.style.bottom = Math.max(8, Math.round(vh - a.top + 8)) + 'px';
		sheet.style.setProperty('--nm-ox', Math.round(a.originX) + 'px');
		if (a.radius) {
			sheet.style.borderRadius = a.radius + 'px';
			sheet.style.setProperty('--nm-r', a.radius + 'px');
		}
	}

	// The row under a point, or -1.
	itemAt(x, y) {
		for (let i = 0; i < this.itemEls.length; i++) {
			const r = this.itemEls[i].getBoundingClientRect();
			if (x >= r.left - 4 && x <= r.right + 4 && y >= r.top && y <= r.bottom) return i;
		}
		return -1;
	}

	setHot(i) {
		if (i === this.hot) return;
		if (this.hot >= 0 && this.itemEls[this.hot]) this.itemEls[this.hot].classList.remove('is-hot');
		this.hot = i;
		if (i >= 0 && this.itemEls[i]) {
			this.itemEls[i].classList.add('is-hot');
			if (typeof this.opts.buzz === 'function') this.opts.buzz();
		}
	}

	// A finger sliding over the card: the row under it lights up (a disabled row does not).
	highlightAt(x, y) {
		if (!this.isOpen) return;
		const i = this.itemAt(x, y);
		this.setHot(i >= 0 && !this.opts.items[i].disabled ? i : -1);
	}

	clearHot() {
		this.setHot(-1);
	}

	// The finger that slid here lifts: a row under it is chosen. Returns true when one was.
	releaseAt(x, y) {
		if (!this.isOpen) return false;
		const i = this.itemAt(x, y);
		this.clearHot();
		if (i < 0 || this.opts.items[i].disabled) return false;
		this.choose(i);
		return true;
	}

	choose(i) {
		const it = this.opts.items[i];
		if (!this.isOpen || !it || it.disabled) return;
		this.close();
		try {
			if (typeof it.onChoose === 'function') it.onChoose();
		} catch (e) {
			console.error('My Note Minimap: bookmark popup', e);
		}
	}

	release() {
		for (const off of this.offs.splice(0)) off();
		if (this.scope) {
			try {
				this.opts.app.keymap.popScope(this.scope);
			} catch (e) {
				/* already gone */
			}
			this.scope = null;
		}
	}

	close() {
		if (!this.root || this.closing) return;
		this.closing = true;
		this.release();
		this.clearHot();
		const root = this.root;
		const still = prefersReducedMotion();
		root.classList.remove('is-in');
		root.classList.add('is-out');
		const done = () => this.destroy();
		if (still) done();
		else this.timer = window.setTimeout(done, 200); // the fade is 150 ms; a little spare so it can never get stuck
	}

	// Gone at once, with no animation (the feature is switched off, or the plugin is unloading).
	destroy() {
		if (this.timer) window.clearTimeout(this.timer);
		this.timer = 0;
		this.release();
		const root = this.root;
		this.root = null;
		this.closing = true;
		if (root && root.parentNode) root.parentNode.removeChild(root);
		const cb = this.opts.onClosed;
		this.opts.onClosed = null;
		if (typeof cb === 'function') cb();
	}
}
// @sheet-end

class PageBookmarks {
	constructor(plugin) {
		this.plugin = plugin;
		this.app = plugin.app;
		this.isReady = false;
		this.on = false;
		this.offs = [];
		this.refs = [];
		this.timer = 0;
		this.hold = null;
		this.sheet = null; // the popup that is open (BookmarkSheet)
		this.sliding = false; // the finger that opened the popup is still down, and can slide onto a row
		this.pressEl = null; // the button that shows the hold ring
		this.eating = false; // the click that follows a long press is to be swallowed
		this.cleanups = new Set(); // follow-up checks still running after going to a bookmark
		this.purgeTimer = 0;
	}

	// Every stored bookmark, including those of deleted notes that are being kept for a while.
	get all() {
		const s = this.plugin.settings;
		if (!Array.isArray(s.bookmarks)) s.bookmarks = [];
		return s.bookmarks;
	}

	// The bookmarks that can be shown and used: those whose note exists. (A fresh array: change the stored list through all.)
	get list() {
		return this.all.filter((b) => typeof b.del !== 'number');
	}

	// The bookmarks put aside because their note was deleted.
	get kept() {
		return this.all.filter((b) => typeof b.del === 'number');
	}

	wanted() {
		return !this.plugin._unloaded && this.isReady && this.plugin.settings.bookmarksOn !== false;
	}

	ready() {
		this.isReady = true;
		this.sync();
	}

	// Starts or stops to match the setting. Cheap when nothing changed.
	sync() {
		if (this.wanted()) this.start();
		else this.stop();
	}

	// ----- the long press ---------------------------------------------------------------------------------------

	searchButton(el) {
		return searchButtonOf(el);
	}

	// The search button for a press: the button itself, or a press that lands just outside it (above the bar, in the
	// bar's padding, or beside the icon). The bar's buttons are small on a phone and a thumb rarely lands dead on one,
	// so the zone is the button's box made bigger, never reaching into the buttons next to it.
	searchHit(e) {
		const direct = this.searchButton(e.target);
		if (direct) return direct;
		if (e.pointerType === 'mouse') return null;
		const nav = document.querySelector('.mobile-navbar');
		const btn = nav ? nav.querySelector('.mobile-navbar-action-quick-switcher') : null;
		if (!btn || !btn.offsetParent) return null;
		const r = btn.getBoundingClientRect();
		if (!r.width || !r.height) return null;
		let left = r.left - BM_SLOP_SIDE;
		let right = r.right + BM_SLOP_SIDE;
		for (const sib of Array.from(nav.querySelectorAll('.mobile-navbar-action'))) {
			if (sib === btn) continue;
			const sr = sib.getBoundingClientRect();
			if (sr.right <= r.left + 1 && sr.right > left) left = Math.max(left, sr.right);
			if (sr.left >= r.right - 1 && sr.left < right) right = Math.min(right, sr.left);
		}
		const top = r.top - BM_SLOP_UP;
		const bottom = Math.max(r.bottom, window.innerHeight);
		const x = e.clientX;
		const y = e.clientY;
		return x >= left && x <= right && y >= top && y <= bottom ? btn : null;
	}

	start() {
		if (this.on) return;
		this.on = true;
		const add = (target, type, fn, opts) => {
			target.addEventListener(type, fn, opts);
			this.offs.push(() => target.removeEventListener(type, fn, opts));
		};
		add(document, 'pointerdown', (e) => this.down(e), { capture: true, passive: true });
		add(document, 'pointermove', (e) => this.move(e), { capture: true, passive: true });
		add(document, 'pointerup', (e) => this.up(e), { capture: true, passive: true });
		add(document, 'pointercancel', () => this.aborted(), { capture: true, passive: true });
		// While the finger slides over the popup the page must not start to scroll (that would cancel the touch).
		add(document, 'touchmove', (e) => {
			if (this.sliding && e.cancelable) e.preventDefault();
		}, { capture: true, passive: false });
		// Cancels the click that ends a long press, before it reaches the button's own handler (quick switcher).
		add(document, 'click', (e) => this.click(e), { capture: true });
		// Android also raises a context menu on a long press: not on this button.
		add(document, 'contextmenu', (e) => {
			if (this.hold || this.eating || this.sheet || this.searchButton(e.target)) e.preventDefault();
		}, { capture: true });
		const vault = this.app.vault;
		this.refs.push([vault, vault.on('rename', (f, old) => this.renamed(f, old))]);
		this.refs.push([vault, vault.on('delete', (f) => this.deleted(f))]);
		this.refs.push([vault, vault.on('create', (f) => this.created(f))]);
		// Bookmarks of notes that went while nothing was listening (or that a sync has not brought yet) are put aside, not lost.
		this.reconcile();
		this.purgeTimer = window.setInterval(() => this.purge(), BM_PURGE_EVERY_MS);
	}

	stop() {
		if (!this.on) return;
		this.on = false;
		this.cancel();
		this.sliding = false;
		if (this.sheet) this.sheet.destroy();
		this.sheet = null;
		if (this.purgeTimer) window.clearInterval(this.purgeTimer);
		this.purgeTimer = 0;
		this.eating = false;
		for (const f of Array.from(this.cleanups)) f(); // no follow-up check outlives the feature
		for (const off of this.offs.splice(0)) off();
		for (const [owner, ref] of this.refs.splice(0)) {
			try {
				owner.offref(ref);
			} catch (e) {
				/* already gone */
			}
		}
	}

	down(e) {
		this.eating = false; // a new touch begins: whatever click was waiting is over
		this.sliding = false;
		this.cancel();
		if (this.sheet && this.sheet.isOpen) return; // the popup is up: presses belong to it (or to the layer that closes it)
		if (e.pointerType === 'mouse' && e.button !== 0) return;
		const btn = this.searchHit(e);
		if (!btn) return;
		this.hold = { x: e.clientX, y: e.clientY, btn };
		// A ring grows on the button while it is held, so the hold is seen to be working (see .nm-bm-pressing).
		this.pressEl = btn;
		btn.classList.add('nm-bm-pressing');
		this.timer = window.setTimeout(() => this.fire(), BM_HOLD_MS);
	}

	move(e) {
		if (this.sliding && this.sheet) {
			this.sheet.highlightAt(e.clientX, e.clientY);
			return;
		}
		if (!this.hold || this.timer === 0) return;
		if (Math.hypot(e.clientX - this.hold.x, e.clientY - this.hold.y) > BM_MOVE_PX) this.cancel();
	}

	// The ring on the button goes away.
	unpress() {
		if (this.pressEl) this.pressEl.classList.remove('nm-bm-pressing');
		this.pressEl = null;
	}

	cancel() {
		if (this.timer) window.clearTimeout(this.timer);
		this.timer = 0;
		this.hold = null;
		this.unpress();
	}

	// The finger lifts. After a hold that opened the popup, lifting on a row chooses it; lifting anywhere else leaves the
	// popup open to be tapped.
	up(e) {
		const slid = this.sliding;
		this.sliding = false;
		this.cancel();
		if (slid && this.sheet && this.sheet.isOpen && e) this.sheet.releaseAt(e.clientX, e.clientY);
	}

	// The system took the touch over (a scroll, a call): nothing is chosen, the popup stays.
	aborted() {
		this.sliding = false;
		if (this.sheet) this.sheet.clearHot();
		this.cancel();
	}

	click(e) {
		if (!this.eating) return;
		this.eating = false;
		e.stopImmediatePropagation();
		e.preventDefault();
	}

	buzz(ms) {
		try {
			if (CAN_BUZZ && Platform.isMobile) navigator.vibrate(ms);
		} catch (err) {
			/* no buzz */
		}
	}

	fire() {
		const hold = this.hold;
		this.timer = 0;
		if (!hold || !this.wanted()) {
			this.cancel();
			return;
		}
		this.eating = true;
		this.buzz(14);
		this.unpress();
		this.sliding = true;
		this.showSheet(hold.btn);
	}

	// ----- the popup --------------------------------------------------------------------------------------------

	// A long press delivered by Obsidian's native bottom bar (see NativeNav): there is no DOM touch to follow, so the popup is
	// opened for tapping. `pos` is where Obsidian says the button is.
	holdAt(pos) {
		if (!this.wanted()) return;
		this.cancel();
		this.eating = false;
		this.sliding = false;
		this.buzz(14);
		this.showSheet(null, pos);
	}

	nativeBar() {
		try {
			const nc = this.app.nativeChrome;
			return document.body.classList.contains('has-native-chrome') && !!nc && (typeof nc.isShown !== 'function' || nc.isShown());
		} catch (e) {
			return false;
		}
	}

	// Where Android draws the bottom bar's pill. Its width follows how many buttons the bar has right now (read live, so it grows when
	// the arrows appear). Obsidian's own rectangle for it is not used: it puts the left edge at 28, where Android draws it at 16.
	nativeGeometry() {
		// How many buttons the bar has right now (it grows when an arrow appears).
		let n = 4;
		let safeLeft = 0;
		try {
			const nc = this.app.nativeChrome;
			const safe = typeof nc.getSafeArea === 'function' ? nc.getSafeArea() : { left: 0 };
			safeLeft = Number(safe.left) || 0;
			const tb = nc.getAndroidToolbar(false, safe);
			if (tb && Array.isArray(tb.buttons) && tb.buttons.length) n = tb.buttons.length;
		} catch (e) {
			/* the usual four buttons */
		}
		// Where the bar sits comes from the device, not from numbers: Obsidian places it by its own style rules
		// (--navbar-bottom-offset is the system's bottom inset, such as the three-button navigation bar, plus a gap;
		// --navbar-height is the bar's height, which differs between phones and tablets). Those rules hold calc() and var(),
		// which cannot be read back as text, so a hidden probe is given the same rules and the browser works them out.
		let left = safeLeft + 16;
		let height = 64;
		let top = window.innerHeight - 16 - height;
		try {
			const probe = document.createElement('div');
			document.body.appendChild(probe);
			probe.style.cssText =
				'position:fixed;visibility:hidden;pointer-events:none;width:0;left:calc(var(--safe-area-inset-left, 0px) + var(--size-4-4, 16px));bottom:var(--navbar-bottom-offset, 16px);height:var(--navbar-height, 64px)';
			const r = probe.getBoundingClientRect();
			probe.remove();
			if (r.height > 20 && r.bottom > r.height && r.bottom <= window.innerHeight + 1) {
				height = r.height;
				top = r.top;
				if (Number.isFinite(r.left) && r.left >= 0) left = r.left;
			}
		} catch (e) {
			/* the usual place */
		}
		return { left, width: n * 48 + 16, height, top, radius: height / 2 };
	}

	showSheet(btn, pos) {
		if (this.sheet) this.sheet.destroy();
		const here = this.here();
		const same = here ? this.findSame(here) : null;
		const n = this.list.length;
		if (!btn) btn = document.querySelector('.mobile-navbar-action-quick-switcher');
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		// The bottom bar (the pill the button sits in); the popup lines up with it. With the native bar the DOM bar is only a
		// ghost, but it is laid out where the native one is drawn. If it is not there (or slid off the screen), the popup sits
		// above where a bar of the usual size would be.
		const bar = btn ? btn.closest('.mobile-navbar-actions') || btn.closest('.mobile-navbar') || btn : null;
		let r = bar ? bar.getBoundingClientRect() : null;
		if (!r || r.width < 40 || r.height < 20 || r.top > vh - 20) {
			const w = Math.min(vw - 24, 316);
			r = { left: (vw - w) / 2, top: vh - 96, width: w, height: 64 };
		}
		const br = btn && btn.getBoundingClientRect().width ? btn.getBoundingClientRect() : { left: pos && typeof pos.x === 'number' ? pos.x : r.left + r.width / 2, width: pos && pos.width ? pos.width : 0 };
		let radius = bar ? parseFloat(getComputedStyle(bar).borderTopLeftRadius) : NaN;
		radius = Number.isFinite(radius) ? Math.max(18, Math.min(30, radius)) : 24;
		// Under the Native interface the bar Android draws is not the ghost one in the page: it is a fully rounded pill at the
		// left edge, not centred. Its size follows Obsidian's own constants (dPe 16 from the edge, 48 per button, 8 at each end,
		// --navbar-height high, --navbar-bottom-offset above the bottom), which matches a measured screenshot of it: 16 from the
		// edge, 208 wide with four buttons, 64 high, 16 above the bottom. The popup takes that left edge, width, height,
		// position and roundness (half the bar's height).
		let nativeFit = false;
		if (this.nativeBar()) {
			nativeFit = true;
			const nb = this.nativeGeometry();
			if (nb) {
				r = { left: nb.left, top: nb.top, width: nb.width, height: nb.height };
				radius = nb.radius;
			}
		}
		const sheet = new BookmarkSheet({
			app: this.app,
			anchor: { left: r.left, top: r.top, width: r.width, height: r.height, originX: br.left + br.width / 2 - r.left, radius, fit: nativeFit },
			buzz: () => this.buzz(6),
			items: [
				{
					icon: same ? 'bookmark-check' : 'bookmark-plus',
					title: same ? 'Edit this bookmark' : 'Bookmark this page',
					sub: !here ? 'Open a note first' : (same ? same.name : here.label) + ' \u00b7 ' + this.noteName(here),
					disabled: !here,
					onChoose: () => this.save(here, same),
				},
				{
					icon: 'bookmark',
					title: 'Bookmarks',
					sub: n ? 'All your saved pages' : 'None saved yet',
					badge: n ? String(n) : '',
					onChoose: () => this.open(),
				},
			],
			onClosed: () => {
				if (this.sheet === sheet) this.sheet = null;
			},
		});
		this.sheet = sheet;
		sheet.open();
	}

	open() {
		new BookmarksModal(this.app, this).open();
	}

	save(here, same) {
		new BookmarkNameModal(this.app, {
			title: same ? 'Edit bookmark' : 'Bookmark this page',
			subtitle: this.noteName(here),
			value: same ? same.name : here.label,
			fallback: here.label,
			onSubmit: (name) => {
				if (same) {
					same.name = name;
				} else {
					this.all.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), path: here.path, name, line: here.line, page: here.page, total: here.total, t: Date.now() });
				}
				this.changed();
				new Notice(same ? 'Bookmark updated.' : 'Bookmarked: ' + name);
			},
		}).open();
	}

	// ----- where you are ----------------------------------------------------------------------------------------

	activePath() {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		return view && view.file ? view.file.path : '';
	}

	noteName(b) {
		const p = b.path || '';
		const base = p.split('/').pop() || p;
		return base.replace(/\.md$/i, '');
	}

	// The note on screen, the place at the top of it (Obsidian's own scroll value) and the page number the bubble shows.
	here() {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view || !view.file) return null;
		let line = null;
		try {
			const v = view.currentMode.getScroll(); // where the note really is (null while a reading view is still being measured)
			if (typeof v === 'number' && Number.isFinite(v)) line = v;
		} catch (e) {
			/* try the next way */
		}
		if (line === null) {
			try {
				const e = view.getEphemeralState();
				if (e && typeof e.scroll === 'number') line = e.scroll;
			} catch (e) {
				/* leave it at the top */
			}
		}
		let info = null;
		try {
			const st = { view, scroller: this.plugin.findScroller(view), boundMode: view.getMode ? view.getMode() : 'source', peekWait: 0 };
			if (st.scroller) info = this.plugin.pageInfoCalc(st);
		} catch (e) {
			info = null;
		}
		const page = info ? info.page : null;
		return {
			path: view.file.path,
			line: line === null ? 0 : Math.round(line * 100) / 100,
			page,
			total: info ? info.total : null,
			label: page ? 'Page ' + page : 'Bookmark',
		};
	}

	// A bookmark already on this page of this note (a second one there would only repeat it).
	findSame(here) {
		return this.list.find((b) => b.path === here.path && (here.page ? b.page === here.page : Math.abs(b.line - here.line) < 1)) || null;
	}

	// ----- going there ------------------------------------------------------------------------------------------

	async go(b) {
		const app = this.app;
		const ws = app.workspace;
		const file = app.vault.getAbstractFileByPath(b.path);
		if (!file || !(file instanceof TFile)) {
			new Notice('That note is gone, so this bookmark cannot open.');
			return;
		}
		const open = ws.getLeavesOfType('markdown').filter((l) => l.view && l.view.file && l.view.file.path === b.path);
		let leaf = open.find((l) => l === ws.activeLeaf) || open[0] || null;
		try {
			if (leaf) {
				// Already open in a tab: switch to that tab.
				if (typeof ws.revealLeaf === 'function') await ws.revealLeaf(leaf);
				// No focus: focusing the editor is what raises the phone keyboard. A tap in the note brings it up as usual.
				ws.setActiveLeaf(leaf, { focus: false });
			} else {
				leaf = ws.getLeaf(false); // this tab
				await leaf.openFile(file, { eState: { scroll: b.line }, active: false });
				ws.setActiveLeaf(leaf, { focus: false });
			}
		} catch (e) {
			new Notice('Could not open that bookmark.');
			console.error('My Note Minimap: bookmark', e);
			return;
		}
		this.land(leaf, b.line);
	}

	// Puts the note on the bookmarked place and keeps checking for a moment. A large note is still being laid out when it
	// opens, and where it lands can slide while it is, so a few checks put it back, until you touch the screen.
	land(leaf, line) {
		const view = leaf && leaf.view;
		if (!(view instanceof MarkdownView)) return;
		// The note scrolls by itself here, up to four times. Obsidian reads every scroll as the reader's own and hides
		// or shows the top and bottom bars to match, so the bars flickered and slid on each check. For this short while
		// its hide-on-scroll is told to ignore the scrolling (it still keeps track of where the note is), and the bars
		// are put back in place.
		const unquiet = this.quietNav();
		this.showBars();
		const set = () => {
			try {
				view.setEphemeralState({ scroll: line });
			} catch (e) {
				/* not ready yet: the next check */
			}
		};
		set();
		let touched = false;
		this.blurTyping(); // an editor that took focus on its own would raise the keyboard
		const stop = () => {
			touched = true;
			unquiet(); // the reader's own scrolling is Obsidian's again from the first touch
		};
		const evs = ['pointerdown', 'wheel', 'keydown'];
		for (const ev of evs) document.addEventListener(ev, stop, true);
		const timers = [250, 700, 1500, 3000].map((ms) =>
			window.setTimeout(() => {
				if (touched || this.plugin._unloaded) return;
				this.blurTyping();
				let cur = null;
				try {
					cur = view.currentMode.getScroll();
				} catch (e) {
					/* unknown */
				}
				if (typeof cur !== 'number' || Math.abs(cur - line) > 2) set();
			}, ms)
		);
		const done = () => {
			for (const ev of evs) document.removeEventListener(ev, stop, true);
			timers.forEach((t) => window.clearTimeout(t));
			window.clearTimeout(endT);
			this.cleanups.delete(done);
			unquiet();
			if (!touched) this.showBars();
		};
		const endT = window.setTimeout(done, 3300);
		this.cleanups.add(done);
	}

	// Takes focus off a text box or the editor, which puts the phone keyboard away. Only a text field that is focused is
	// touched, so nothing else changes.
	blurTyping() {
		try {
			const a = document.activeElement;
			if (!a || a === document.body || typeof a.blur !== 'function') return;
			const tag = a.tagName;
			if (tag === 'INPUT' || tag === 'TEXTAREA' || a.isContentEditable) a.blur();
		} catch (e) {
			/* leave the focus alone */
		}
	}

	// Makes Obsidian's hide-on-scroll for the bars (mobileNavbar.onScroll) ignore scrolling until the returned function is
	// called. It still records where the note is, so the first scroll by the reader is measured from the right place.
	// Only one such hold at a time; a second call (another bookmark tapped quickly) gets a function that does nothing.
	quietNav() {
		const nav = this.app && this.app.mobileNavbar;
		if (!nav || typeof nav.onScroll !== 'function' || this._navHold) return () => {};
		const orig = nav.onScroll;
		const own = Object.prototype.hasOwnProperty.call(nav, 'onScroll');
		const hold = function (el, pos) {
			try {
				if (this.scrollTops && typeof this.scrollTops.set === 'function') this.scrollTops.set(el, pos);
			} catch (e) {
				/* nothing to keep track of */
			}
		};
		this._navHold = hold;
		nav.onScroll = hold;
		return () => {
			if (this._navHold !== hold) return; // already given back
			this._navHold = null;
			if (nav.onScroll !== hold) return; // something else took the method over meanwhile: leave it alone
			if (own) nav.onScroll = orig;
			else delete nav.onScroll;
		};
	}

	// Brings the top and bottom bars back if they are away (Obsidian's hide-on-scroll or this plugin's own slide).
	showBars() {
		try {
			const nav = this.app && this.app.mobileNavbar;
			if (nav && typeof nav.restoreNavigation === 'function') nav.restoreNavigation(true);
			if (typeof this.plugin.setBars === 'function') this.plugin.setBars(false);
		} catch (e) {
			/* the bars stay as they are */
		}
	}

	// ----- keeping the list ---------------------------------------------------------------------------------------

	changed() {
		this.plugin.saveDirty = true;
		this.plugin.saveSoon();
	}

	remove(b) {
		const all = this.all;
		const i = all.indexOf(b);
		if (i >= 0) all.splice(i, 1);
		this.changed();
	}

	// How long the bookmarks of a deleted note are kept (ms). 0 = not at all.
	keepMs() {
		const d = Number(this.plugin.settings.bookmarkKeepDays);
		return (Number.isFinite(d) && d >= 0 ? d : 3) * BM_DAY_MS;
	}

	// Removes the kept bookmarks whose time has run out. Returns true when any went.
	purge(now) {
		const t = typeof now === 'number' ? now : Date.now();
		const keep = this.keepMs();
		const all = this.all;
		const left = all.filter((b) => !(typeof b.del === 'number' && t - b.del >= keep));
		if (left.length === all.length) return false;
		this.plugin.settings.bookmarks = left;
		this.changed();
		return true;
	}

	// Removes every kept bookmark now (the button under the list).
	forgetKept() {
		const left = this.all.filter((b) => typeof b.del !== 'number');
		if (left.length === this.all.length) return;
		this.plugin.settings.bookmarks = left;
		this.changed();
	}

	renamed(file, oldPath) {
		let any = false;
		for (const b of this.all) {
			if (typeof b.del === 'number') continue; // a deleted note's bookmark has no note to follow
			if (b.path === oldPath) {
				b.path = file.path;
				any = true;
			} else if (b.path.startsWith(oldPath + '/')) {
				b.path = file.path + b.path.slice(oldPath.length); // a folder was renamed or moved
				any = true;
			}
		}
		// A note moved or renamed onto the path of a deleted one is that note's newer version: its bookmarks come back too.
		if (this.revive(file.path, !(file instanceof TFile))) any = true;
		if (any) this.changed();
	}

	// The note (or folder) is gone: its bookmarks are put aside with the time, and only removed once the keeping time is over.
	deleted(file) {
		const now = Date.now();
		let any = false;
		for (const b of this.all) {
			if (typeof b.del === 'number') continue; // already put aside, keep its first time
			if (b.path === file.path || b.path.startsWith(file.path + '/')) {
				b.del = now;
				any = true;
			}
		}
		if (!any) return;
		this.purge(now); // with "remove at once" they go right here
		this.changed();
	}

	created(file) {
		if (file instanceof TFile && this.revive(file.path, false)) this.changed();
	}

	// Brings back the bookmarks put aside for this path (for a folder: for the notes inside it), but only for notes that
	// really exist again. Returns true when any came back.
	revive(path, folder) {
		let any = false;
		for (const b of this.all) {
			if (typeof b.del !== 'number') continue;
			if (b.path !== path && !(folder && b.path.startsWith(path + '/'))) continue;
			if (!(this.app.vault.getAbstractFileByPath(b.path) instanceof TFile)) continue;
			delete b.del;
			any = true;
		}
		return any;
	}

	// Matches the list with the vault: a kept bookmark whose note is there again comes back, a bookmark whose note is missing
	// (deleted while the plugin was off, or not yet delivered by a sync) is put aside, and expired ones are removed.
	async reconcile() {
		const vault = this.app.vault;
		let any = false;
		for (const b of this.all.slice()) {
			if (!b || typeof b.path !== 'string') continue;
			const here = vault.getAbstractFileByPath(b.path) instanceof TFile;
			if (typeof b.del === 'number') {
				if (here) {
					delete b.del;
					any = true;
				}
			} else if (!here) {
				let real = true; // when it cannot be told, leave the bookmark alone
				try {
					real = await vault.adapter.exists(b.path);
				} catch (e) {
					real = true;
				}
				if (!real && typeof b.del !== 'number') {
					b.del = Date.now();
					any = true;
				}
			}
		}
		if (this.purge()) any = true;
		if (any) this.changed();
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Tab arrows (the Tab Arrows plugin 2.0.0, now a setting of this plugin; off by default)
//
// The left and right arrows in Obsidian's phone bottom bar normally step back and forward through history. With this on
// they go to the previous and next TAB, in the order of Obsidian's tab switcher, and holding an arrow still opens
// Obsidian's history list. A small pill above the bar says which tab you moved to ("Tab 2 of 5"); with the pill off the
// tab button in the bar can show the current tab instead of the count.
// It patches none of Obsidian's code: it listens for presses on the two arrows (a tap is handled when the finger lifts, so
// it does not depend on the browser sending a click) and calls Obsidian's own "switch to this tab". Switching the setting
// off, or the plugin off, gives the arrows, their labels and the tab button back to Obsidian exactly as they were.
// Everything is off (no listeners, no observers) while Settings > Tab arrows is off.
// ---------------------------------------------------------------------------------------------------------------
const TA_ACTION = '.mobile-navbar-action-back, .mobile-navbar-action-forward';
const TA_BACK = '.mobile-navbar-action-back .clickable-icon';
const TA_FORWARD = '.mobile-navbar-action-forward .clickable-icon';
// A mouse held this long opens Obsidian's history list (its own 400 ms timer). A touch hold is reported by the system
// as a "contextmenu" event instead, so for touch a press is only a hold if that event came, or it took very long.
const TA_MOUSE_HOLD = 380;
const TA_TOUCH_HOLD = 700;
// After a tap has been handled on pointer-up, the click that follows it is swallowed, not handled a second time.
const TA_CLICK_WINDOW = 800;
// A finger that moved further than this (px) between down and up was scrolling, not tapping.
const TA_SLOP = 14;

// Which tab a step from `current` lands on, or -1 if there is none (one tab only, or the end with no wrap-around).
// With no known current tab (-1), "next" goes to the first tab and "previous" to the last.
function taTargetIndex(count, current, dir, wrap) {
	if (count < 2) return -1;
	if (current < 0) return dir > 0 ? 0 : count - 1;
	let i = current + dir;
	if (i < 0 || i >= count) {
		if (!wrap) return -1;
		i = (i + count) % count;
	}
	return i;
}

class TabArrows {
	constructor(plugin) {
		this.plugin = plugin;
		this.app = plugin.app;
		this.isReady = false;
		this.on = false;
		this.offs = [];
		this.refs = [];
		this._down = null; // the press in progress: { dir, el, x, y, t, touch, held }
		this._handled = null; // the tap just handled on pointer-up: { dir, t }
		this._saved = null;
		this._watch = null;
		this._toast = null;
		this._toastText = null;
		this._toastAnim = null;
		this._toastShown = false;
		this._toastTimer = 0;
		this._tabWatch = null;
		this._tabIdx = undefined;
		this._warned = false;
		this._leaf = null; // the tab on screen at the last look (a swipe on the bar changes it without a tap)
		this._native = null; // Obsidian's native bar: { chrome, original, own }
		this._nativeBtns = null; // the bar's arrow buttons while they are taken over
	}

	get s() {
		return this.plugin.settings;
	}

	// The separate Tab Arrows plugin does the same job. With both on, every tap would be handled twice (two tabs at once).
	conflict() {
		try {
			const pl = this.app.plugins;
			return !!(pl && pl.enabledPlugins && pl.enabledPlugins.has('tab-arrows'));
		} catch (e) {
			return false;
		}
	}

	// On only when it was switched on, on a phone or tablet, once the workspace is up, while the plugin is loaded, and
	// while the separate Tab Arrows plugin is not doing the same thing.
	wanted() {
		return !this.plugin._unloaded && this.isReady && Platform.isMobile && this.s.taOn === true && !this.conflict();
	}

	ready() {
		this.isReady = true;
		this.sync();
	}

	// Starts or stops to match the setting, or applies a changed sub-setting. Cheap when nothing changed.
	sync() {
		if (this.s.taOn === true && this.isReady && Platform.isMobile && this.conflict()) {
			if (!this._warned) {
				this._warned = true;
				new Notice('Tab arrows: the separate Tab Arrows plugin is on. Turn it off, then switch this setting off and on again.', 9000);
			}
		} else {
			this._warned = false;
		}
		if (!this.wanted()) {
			this.stop();
			return;
		}
		if (!this.on) {
			this.start();
			return;
		}
		if (!this.s.taPill) this.hideToast(true);
		this.look();
	}

	say(msg) {
		if (this.s.taDebug) new Notice('Tab arrows: ' + msg, 2500);
	}

	// ----- start / stop -----------------------------------------------------------------------------------------

	start() {
		if (this.on) return;
		this.on = true;
		const add = (target, type, fn, opts) => {
			target.addEventListener(type, fn, opts);
			this.offs.push(() => target.removeEventListener(type, fn, opts));
		};
		// Capture phase on the document: runs before Obsidian's own handlers on the buttons, which can then be kept from
		// running. Only presses on the two arrows are touched.
		const cap = { capture: true };
		add(document, 'pointerdown', (e) => this.onDown(e), cap);
		add(document, 'pointerup', (e) => this.onUp(e), cap);
		add(document, 'pointercancel', () => (this._down = null), cap);
		add(document, 'contextmenu', (e) => this.onContext(e), cap);
		add(document, 'click', (e) => this.onClick(e), cap);
		// Obsidian greys the arrows by history, and sets that again whenever the active note changes. After its own
		// handlers have run, they are set again by tabs.
		const ws = this.app.workspace;
		this.refs.push([ws, ws.on('active-leaf-change', () => (this.seen(), this.look()))]);
		this.refs.push([ws, ws.on('layout-change', () => (this.seen(), this.look()))]);
		this._leaf = this.tabs().leaf;
		this.look();
	}

	stop() {
		if (!this.on) return;
		this.on = false;
		for (const off of this.offs.splice(0)) off();
		for (const [owner, ref] of this.refs.splice(0)) {
			try {
				owner.offref(ref);
			} catch (e) {
				/* already gone */
			}
		}
		if (this._tabWatch) this._tabWatch.disconnect();
		this._tabWatch = null;
		this._down = null;
		this._handled = null;
		this._leaf = null;
		this.hideToast(true);
		this.restoreTabButton();
		this.unhookNative();
		this.release();
	}

	// ----- tabs -------------------------------------------------------------------------------------------------

	// The tabs in the order of Obsidian's tab switcher (the same ones its tab count counts), and where you are.
	tabs() {
		const ws = this.app.workspace;
		const leaves = [];
		// Braces matter: Obsidian stops iterating when the callback returns a truthy value, and push() returns the length.
		ws.iterateRootLeaves((l) => {
			leaves.push(l);
		});
		let i = -1;
		for (const cand of [ws.activeLeaf, ws.getMostRecentLeaf && ws.getMostRecentLeaf()]) {
			if (cand && (i = leaves.indexOf(cand)) >= 0) break;
		}
		if (i < 0) i = leaves.findIndex((l) => l.containerEl && l.containerEl.offsetParent); // whichever tab is on screen
		return { leaves, i, leaf: i >= 0 ? leaves[i] : null };
	}

	go(dir) {
		const { leaves, i } = this.tabs();
		const j = taTargetIndex(leaves.length, i, dir, this.s.taWrap);
		if (j < 0) {
			this.toast(leaves.length < 2 ? 'Only one tab open' : 'No ' + (dir > 0 ? 'next' : 'previous') + ' tab', dir, true);
			this.say(leaves.length < 2 ? 'only one tab open' : 'no ' + (dir > 0 ? 'next' : 'previous') + ' tab');
			return false;
		}
		// Same call as Obsidian's own tab switcher. No "focus": that would put the cursor in the note, raise the keyboard
		// and hide the bottom bar.
		this._leaf = leaves[j]; // so the tab-change listener does not show the pill a second time
		this.app.workspace.setActiveLeaf(leaves[j]);
		this.toast('Tab ' + (j + 1) + ' of ' + leaves.length, dir);
		this.say('tab ' + (j + 1) + ' of ' + leaves.length);
		if (this.s.taBuzz && CAN_BUZZ) {
			try {
				navigator.vibrate(10);
			} catch (err) {
				/* no vibration on this device */
			}
		}
		return true;
	}

	// ----- the pill ---------------------------------------------------------------------------------------------

	// A small pill just above the bottom bar ("Tab 2 of 5"). One pill is reused: it rises in, a quick tap slides the new
	// text in from the side the arrow points to, and it sinks away a moment after the last tap.
	// `dir` is the arrow's direction (-1 / 1); `bad` marks a "nowhere to go" message, which nudges instead of sliding.
	toast(text, dir, bad) {
		if (!this.s.taPill) return;
		let el = this._toast;
		if (!el || !el.isConnected) {
			el = this._toast = document.body.createDiv({ cls: 'nm-ta-pill' });
			el.setAttribute('aria-hidden', 'true');
			this._toastText = el.createSpan();
			this._toastShown = false;
		}

		const calm = this.plugin.reducedMotion() || typeof el.animate !== 'function';
		const at = (x, y, sc) => 'translate(calc(-50% + ' + x + 'px), ' + y + 'px) scale(' + sc + ')';
		const wasShown = this._toastShown;
		const mid = wasShown && parseFloat(getComputedStyle(el).opacity) > 0.35; // still on screen, even if sinking away
		if (this._toastAnim) this._toastAnim.cancel();
		this._toastAnim = null;
		window.clearTimeout(this._toastTimer);

		this._toastText.textContent = text;
		placeTabPill(this.plugin, el);
		el.style.visibility = 'visible';
		el.style.opacity = '1';
		el.style.transform = 'translate(-50%,0)';
		this._toastShown = true;

		if (calm) {
			if (!mid && typeof el.animate === 'function') el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'ease-out' });
		} else if (!mid) {
			// Rises from a little below, overshoots a touch, and settles.
			this._toastAnim = el.animate(
				[
					{ opacity: 0, transform: at(0, 14, 0.9), offset: 0, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' },
					{ opacity: 1, transform: at(0, -2, 1.025), offset: 0.62, easing: 'ease-out' },
					{ opacity: 1, transform: at(0, 0, 1), offset: 1 },
				],
				{ duration: 340 }
			);
		} else if (bad) {
			this._toastAnim = el.animate(
				[0, -5, 4, -3, 1.5, 0].map((n, k, a) => ({ transform: at(n, 0, 1), offset: k / (a.length - 1) })),
				{ duration: 320, easing: 'ease-out' }
			);
		} else {
			// Already up: a small press, and the new text slides in from the side the arrow points to.
			this._toastAnim = el.animate(
				[
					{ transform: at(0, 0, 1), offset: 0, easing: 'ease-out' },
					{ transform: at(0, 0, 1.06), offset: 0.35, easing: 'ease-in-out' },
					{ transform: at(0, 0, 1), offset: 1 },
				],
				{ duration: 260 }
			);
			this._toastText.animate(
				[
					{ opacity: 0, transform: 'translateX(' + (dir || 1) * 14 + 'px)', filter: 'blur(2px)' },
					{ opacity: 1, transform: 'translateX(0)', filter: 'blur(0)' },
				],
				{ duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
			);
		}
		this._toastTimer = window.setTimeout(() => this.hideToast(false), 1300);
	}

	hideToast(now) {
		window.clearTimeout(this._toastTimer);
		const el = this._toast;
		if (!el) return;
		if (this._toastAnim) this._toastAnim.cancel();
		this._toastAnim = null;
		if (now) {
			el.remove();
			this._toast = null;
			this._toastShown = false;
			return;
		}
		if (this.plugin.reducedMotion() || typeof el.animate !== 'function') {
			el.style.opacity = '0';
			el.style.visibility = 'hidden';
			this._toastShown = false;
			return;
		}
		const done = () => {
			if (this._toastAnim !== anim) return; // shown again in the meantime
			this._toastAnim = null;
			this._toastShown = false;
			el.style.opacity = '0';
			el.style.visibility = 'hidden';
			anim.cancel(); // the resting style above now says the same, so the held end frame is not needed
		};
		// Sinks a little and shrinks as it fades.
		const anim = (this._toastAnim = el.animate(
			[
				{ opacity: 1, transform: 'translate(-50%, 0) scale(1)' },
				{ opacity: 0, transform: 'translate(-50%, 8px) scale(0.96)' },
			],
			{ duration: 220, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' }
		));
		anim.onfinish = done;
	}

	// ----- taps -------------------------------------------------------------------------------------------------

	actionOf(t) {
		if (!(t instanceof Element)) return null;
		const el = t.closest(TA_ACTION);
		if (!el || !el.closest('.mobile-navbar')) return null;
		return { el, dir: el.classList.contains('mobile-navbar-action-back') ? -1 : 1 };
	}

	onDown(e) {
		const a = this.actionOf(e.target);
		this._down = a ? { dir: a.dir, el: a.el, x: e.clientX, y: e.clientY, t: performance.now(), touch: e.pointerType !== 'mouse', held: false } : null;
	}

	// A touch hold: the system reports it as a context menu, and Obsidian opens its history list for it.
	onContext(e) {
		if (this._down && this.actionOf(e.target)) this._down.held = true;
	}

	// The tap is handled the moment the finger lifts, so it does not depend on the browser sending a click afterwards.
	onUp(e) {
		const d = this._down;
		this._down = null;
		if (!d) return;
		const a = this.actionOf(e.target);
		if (!a || a.el !== d.el) return; // lifted somewhere else
		const moved = Math.hypot(e.clientX - d.x, e.clientY - d.y) > TA_SLOP;
		const long = performance.now() - d.t >= (d.touch ? TA_TOUCH_HOLD : TA_MOUSE_HOLD);
		this._handled = { dir: d.dir, t: performance.now() };
		if (d.held || long || moved) return; // not a tap, and the click after it must not step history
		this.go(d.dir);
	}

	// Every click on the two arrows is taken over, so Obsidian's own history step never runs by accident. A click that
	// follows a tap already handled on pointer-up is just swallowed; one without (keyboard, no pointer events) is the tap.
	onClick(e) {
		const a = this.actionOf(e.target);
		if (!a) return;
		e.preventDefault();
		e.stopImmediatePropagation();
		const h = this._handled;
		this._handled = null;
		if (h && h.dir === a.dir && performance.now() - h.t < TA_CLICK_WINDOW) return;
		this.go(a.dir);
	}

	// ----- Obsidian 1.16: the swipe on the bar, and the native bar ---------------------------------------------

	// The tab on screen changed without one of our taps (a swipe on the bottom bar, a tab picked in the switcher): the pill
	// says which tab it is.
	seen() {
		if (!this.on) return;
		const { leaves, i, leaf } = this.tabs();
		if (!leaf || leaf === this._leaf) return;
		const was = this._leaf ? leaves.indexOf(this._leaf) : -1;
		const first = this._leaf === null;
		this._leaf = leaf;
		if (!first && leaves.length > 1) this.toast('Tab ' + (i + 1) + ' of ' + leaves.length, was >= 0 && i < was ? -1 : 1);
	}

	// With Native interface on, Android draws the bottom bar. A tap on an arrow then calls the button's own onClick (no DOM
	// click for the listeners above to see), and the arrow is drawn greyed when history is empty. So the two arrow buttons
	// of Obsidian's bar object are taken over (tap = switch tab, always enabled), and the tab button's label is built from
	// the chosen "Tab button" setting through a wrapper of getAndroidToolbar(). Hold on an arrow still opens history.
	hookNative() {
		const nc = this.app.nativeChrome;
		if (nc && !this._native && typeof nc.getAndroidToolbar === 'function') {
			const original = nc.getAndroidToolbar;
			const own = Object.prototype.hasOwnProperty.call(nc, 'getAndroidToolbar');
			const self = this;
			const wrapper = function (...args) {
				const out = original.apply(this, args);
				try {
					self.patchToolbar(out);
				} catch (e) {
					/* the label stays Obsidian's own */
				}
				return out;
			};
			nc.getAndroidToolbar = wrapper;
			this._native = { chrome: nc, original, own, wrapper };
		}
		this.hookArrows();
		this.pokeNative();
	}

	hookArrows() {
		if (this._nativeBtns) return;
		const g = this.app.mobileNavbar && this.app.mobileNavbar.buttons;
		if (!g || typeof g.get !== 'function') return;
		const saved = [];
		for (const [role, dir] of [['back', -1], ['forward', 1]]) {
			const ut = g.get(role);
			if (!ut || !ut.state || typeof ut.setOnClick !== 'function') continue;
			const orig = ut.state.onClick;
			const desc = Object.getOwnPropertyDescriptor(ut, 'enabled');
			ut.setOnClick(() => {
				if (this.on) this.go(dir);
				else if (orig) orig();
			});
			try {
				Object.defineProperty(ut, 'enabled', { configurable: true, get: () => true });
			} catch (e) {
				/* the arrow may look greyed, but it still works */
			}
			saved.push({ ut, orig, desc, wrapped: ut.state.onClick });
		}
		this._nativeBtns = saved;
	}

	unhookNative() {
		for (const b of this._nativeBtns || []) {
			try {
				if (b.ut.state.onClick === b.wrapped) b.ut.setOnClick(b.orig);
				delete b.ut.enabled;
				if (b.desc) Object.defineProperty(b.ut, 'enabled', b.desc);
			} catch (e) {
				/* the button is gone */
			}
		}
		this._nativeBtns = null;
		const n = this._native;
		this._native = null;
		// Only taken off if it is still ours: the tab pop-up (TabIndicator) wraps the same function, and putting the original
		// back over a wrapper that was put on top of ours would take that one off too. A wrapper left behind does nothing
		// while this feature is off (patchToolbar checks).
		if (n && n.chrome.getAndroidToolbar === n.wrapper) {
			if (n.own) n.chrome.getAndroidToolbar = n.original;
			else delete n.chrome.getAndroidToolbar;
		}
		this.pokeNative(n && n.chrome);
	}

	patchToolbar(bar) {
		if (!this.on || !bar || !Array.isArray(bar.buttons)) return;
		const btn = bar.buttons.find((b) => b && b.id === 'navbar:tabs');
		if (!btn) return;
		const { leaves, i } = this.tabs();
		if (!leaves.length || i < 0) return;
		btn.label = this.s.taPill === false && this.s.taTabButton === 'fraction' ? i + 1 + '/' + leaves.length : String(i + 1);
	}

	pokeNative(nc) {
		try {
			const c = nc || (this._native && this._native.chrome) || this.app.nativeChrome;
			if (c && typeof c.requestPost === 'function') c.requestPost();
			else if (c && typeof c.post === 'function') c.post();
		} catch (e) {
			/* it is sent at the next change anyway */
		}
	}

	// ----- how the arrows look ----------------------------------------------------------------------------------

	buttons() {
		const nb = this.app.mobileNavbar;
		const nav = (nb && nb.containerEl) || document.querySelector('.mobile-navbar');
		if (!nav) return null;
		const back = nav.querySelector(TA_BACK);
		const fwd = nav.querySelector(TA_FORWARD);
		return back && fwd ? { back, fwd } : null;
	}

	// Greyed out when there is no tab that way; labelled for what they now do.
	refresh() {
		if (!this.on) return;
		const b = this.buttons();
		if (!b) return;
		if (!this._saved) this._saved = { back: b.back.getAttribute('aria-label'), fwd: b.fwd.getAttribute('aria-label') };
		const { leaves, i } = this.tabs();
		const set = (el, attr, v) => {
			if (el.getAttribute(attr) !== v) el.setAttribute(attr, v); // only when it differs, so it cannot set itself off
		};
		set(b.back, 'aria-disabled', String(taTargetIndex(leaves.length, i, -1, this.s.taWrap) < 0));
		set(b.fwd, 'aria-disabled', String(taTargetIndex(leaves.length, i, 1, this.s.taWrap) < 0));
		set(b.back, 'aria-label', 'Previous tab');
		set(b.fwd, 'aria-label', 'Next tab');
	}

	// The bottom bar may not exist yet at start-up, or be rebuilt later: hook up whatever is still missing, then redraw.
	look() {
		if (!this.on) return;
		this.watchButtons();
		this.watchTabButton();
		this.refresh();
		this.refreshTabButton();
		this.hookNative(); // the native bar's label and arrows (does nothing where there is no native bar)
	}

	// ----- the tab button (the box with the tab count in the bottom bar) ----------------------------------------

	tabNumberEl() {
		const nb = this.app.mobileNavbar;
		return (nb && nb.tabButtonEl) || document.querySelector('.mobile-navbar-tabs-number');
	}

	// While the pop-up pill is on it already says which tab you are on, so the tab button shows a plain tabs icon
	// (no number) and the "Tab button" setting is not used. With the pill off, the chosen setting applies.
	tabButtonMode() {
		return this.s.taTabButton;
	}

	// What the tab button shows for tab `i` of `count`.
	tabButtonView(mode, i, count) {
		const n = i + 1;
		if (mode === 'icon') return { sig: 'icon', icon: true };
		if (mode === 'current') return { sig: 'c' + n, text: String(n) };
		if (mode === 'fraction') return { sig: 'f' + n + '/' + count, text: n + '/' + count, small: true };
		return null;
	}

	refreshTabButton() {
		if (!this.on) return;
		const el = this.tabNumberEl();
		if (!el) return;
		const mode = this.tabButtonMode();
		const { leaves, i } = this.tabs();
		if (!leaves.length || (i < 0 && mode !== 'icon')) return;
		const v = this.tabButtonView(mode, i, leaves.length);
		if (!v) return this.restoreTabButton();
		// Already showing exactly this? (Obsidian writing its own number over it makes this false.)
		const intact = v.icon
			? el.dataset.taSig === v.sig && el.firstElementChild && el.firstElementChild.dataset.ta === '2'
			: el.dataset.taSig === v.sig && !el.firstElementChild && el.textContent === v.text;
		if (intact) return;
		const changed = this._tabIdx !== undefined && this._tabIdx !== i;
		this._tabIdx = i;
		el.dataset.taSig = v.sig;
		el.textContent = '';
		el.style.fontSize = v.small ? 'calc(var(--icon-size) * 0.42)' : '';
		if (v.icon) {
			// A small browser-tab glyph: a page with a tab on its top-left corner. Drawn inline, so it takes the text colour.
			const NS = 'http://www.w3.org/2000/svg';
			const svg = document.createElementNS(NS, 'svg');
			svg.dataset.ta = '2';
			svg.setAttribute('viewBox', '0 0 24 24');
			svg.setAttribute('fill', 'none');
			svg.setAttribute('stroke', 'currentColor');
			svg.setAttribute('stroke-width', '2.2');
			svg.setAttribute('stroke-linecap', 'round');
			svg.setAttribute('stroke-linejoin', 'round');
			svg.setAttribute('aria-hidden', 'true');
			svg.style.cssText = 'display:block;width:calc(var(--icon-size, 24px) * 0.56);height:calc(var(--icon-size, 24px) * 0.56);';
			for (const [tag, attrs] of [
				['rect', { x: 3, y: 8, width: 18, height: 12, rx: 2.5 }],
				['path', { d: 'M3 8V6.5A2.5 2.5 0 0 1 5.5 4H9a2 2 0 0 1 2 2v2' }],
			]) {
				const part = document.createElementNS(NS, tag);
				for (const k in attrs) part.setAttribute(k, String(attrs[k]));
				svg.appendChild(part);
			}
			el.appendChild(svg);
		} else {
			el.textContent = v.text;
		}
		if (changed && !v.icon && !this.plugin.reducedMotion() && typeof el.animate === 'function') {
			// The new value drops in from just below and settles.
			el.animate([{ opacity: 0, transform: 'translateY(5px) scale(0.8)' }], { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
		}
	}

	// Gives the tab button back to Obsidian, which shows the number of tabs.
	restoreTabButton() {
		const el = this.tabNumberEl();
		if (!el || !el.dataset.taSig) return;
		delete el.dataset.taSig;
		el.style.fontSize = '';
		let n = 0;
		this.app.workspace.iterateRootLeaves(() => {
			n++;
		});
		el.textContent = String(n);
		this._tabIdx = undefined;
	}

	// Obsidian can set the greyed look again at any time (it does when the active note changes); this puts it right.
	watchButtons() {
		const b = this.buttons();
		if (!b || this._watch) return;
		this._watch = new MutationObserver(() => this.refresh());
		this._watch.observe(b.back, { attributes: true, attributeFilter: ['aria-disabled'] });
		this._watch.observe(b.fwd, { attributes: true, attributeFilter: ['aria-disabled'] });
	}

	// Obsidian writes its own tab count into the tab button whenever the layout changes; this writes ours back over it.
	watchTabButton() {
		const el = this.tabNumberEl();
		if (!el || this._tabWatch) return;
		this._tabWatch = new MutationObserver(() => this.refreshTabButton());
		this._tabWatch.observe(el, { childList: true, characterData: true, subtree: true });
	}

	// Gives the arrows back to Obsidian: its own look (by history) and its own labels.
	release() {
		if (this._watch) this._watch.disconnect();
		this._watch = null;
		const b = this.buttons();
		const nb = this.app.mobileNavbar;
		if (b && this._saved) {
			for (const [el, v] of [
				[b.back, this._saved.back],
				[b.fwd, this._saved.fwd],
			]) {
				if (v === null) el.removeAttribute('aria-label');
				else el.setAttribute('aria-label', v);
			}
		}
		this._saved = null;
		try {
			if (nb && typeof nb.onLeafChange === 'function') nb.onLeafChange(); // sets the look by history again
		} catch (err) {
			/* the arrows are fixed by the next change of note */
		}
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Tab pop-up
//
// Obsidian 1.16 switches tabs by swiping on the bottom bar, but never says which tab you are on: its tab button shows how
// many tabs are open. This shows a small pill above the bottom bar ("Tab 2 of 5") whenever the tab you are on changes, and
// makes the tab button show the number of the current tab. Phone and tablet only. It runs while Tab arrows is off; with
// Tab arrows on, that feature does the same and more.
// It switches no tabs itself. It listens to Obsidian's own events, and:
//   - the pill is one element of ours that rises in, changes its text on every new switch, and sinks away;
//   - the number in the tab button is Obsidian's DOM element, written back whenever Obsidian writes its own count over it;
//   - with Obsidian's Native interface on (Android draws the bottom bar), the label is built by Obsidian's
//     getAndroidToolbar(), so that one function is wrapped to put the current tab's number on the tab button.
// Switching the plugin off gives the number and the function back exactly as Obsidian had them.
// ---------------------------------------------------------------------------------------------------------------
class TabIndicator {
	constructor(plugin) {
		this.plugin = plugin;
		this.app = plugin.app;
		this.isReady = false;
		this.on = false;
		this.refs = [];
		this._leaf = null; // the tab that was on screen at the last look
		this._tabWatch = null;
		this._native = null; // { chrome, original, own }
		this._toast = null;
		this._toastText = null;
		this._toastAnim = null;
		this._toastShown = false;
		this._toastTimer = 0;
	}

	wanted() {
		return !this.plugin._unloaded && this.isReady && Platform.isMobile && this.plugin.settings.taOn !== true; // with Tab arrows on, TabArrows does this
	}

	ready() {
		this.isReady = true;
		this.sync();
	}

	sync() {
		if (!this.wanted()) this.stop();
		else if (!this.on) this.start();
		else this.look();
	}

	start() {
		if (this.on) return;
		this.on = true;
		const ws = this.app.workspace;
		this.refs.push([ws, ws.on('active-leaf-change', () => this.changed())]);
		this.refs.push([ws, ws.on('layout-change', () => this.changed())]);
		this._leaf = this.tabs().leaf;
		this.hookNative();
		this.look();
	}

	stop() {
		if (!this.on) return;
		this.on = false;
		for (const [owner, ref] of this.refs.splice(0)) {
			try {
				owner.offref(ref);
			} catch (e) {
				/* already gone */
			}
		}
		if (this._tabWatch) this._tabWatch.disconnect();
		this._tabWatch = null;
		this._leaf = null;
		this.hideToast(true);
		this.restoreTabButton();
		this.unhookNative();
	}

	// ----- tabs -------------------------------------------------------------------------------------------------

	// The tabs in the order of Obsidian's tab switcher (the ones its tab count counts), and which one you are on.
	tabs() {
		const ws = this.app.workspace;
		const leaves = [];
		// Braces matter: Obsidian stops iterating when the callback returns a truthy value, and push() returns the length.
		ws.iterateRootLeaves((l) => {
			leaves.push(l);
		});
		let i = -1;
		for (const cand of [ws.activeLeaf, ws.getMostRecentLeaf && ws.getMostRecentLeaf()]) {
			if (cand && (i = leaves.indexOf(cand)) >= 0) break;
		}
		if (i < 0) i = leaves.findIndex((l) => l.containerEl && l.containerEl.offsetParent); // whichever tab is on screen
		return { leaves, i, leaf: i >= 0 ? leaves[i] : null };
	}

	// The tab on screen may have changed. A pill only when it is another tab than a moment ago and there is more than one.
	changed() {
		if (!this.on) return;
		const { leaves, i, leaf } = this.tabs();
		const was = this._leaf ? leaves.indexOf(this._leaf) : -1;
		if (leaf && leaf !== this._leaf) {
			const showIt = this._leaf !== null && leaves.length > 1;
			this._leaf = leaf;
			if (showIt) this.toast('Tab ' + (i + 1) + ' of ' + leaves.length, was >= 0 && i < was ? -1 : 1);
		}
		this.look();
	}

	look() {
		if (!this.on) return;
		this.watchTabButton();
		this.refreshTabButton();
		this.refreshNative();
	}

	// ----- the pill ---------------------------------------------------------------------------------------------

	// One pill is reused: it rises in, a quick second switch slides the new text in from the side you moved to, and it
	// sinks away a moment after the last switch. `dir` is -1 / 1 (the way you moved).
	toast(text, dir) {
		let el = this._toast;
		if (!el || !el.isConnected) {
			el = this._toast = document.body.createDiv({ cls: 'nm-ta-pill' });
			el.setAttribute('aria-hidden', 'true');
			this._toastText = el.createSpan();
			this._toastShown = false;
		}

		const calm = this.plugin.reducedMotion() || typeof el.animate !== 'function';
		const at = (x, y, sc) => 'translate(calc(-50% + ' + x + 'px), ' + y + 'px) scale(' + sc + ')';
		const wasShown = this._toastShown;
		const mid = wasShown && parseFloat(getComputedStyle(el).opacity) > 0.35; // still on screen, even if sinking away
		if (this._toastAnim) this._toastAnim.cancel();
		this._toastAnim = null;
		window.clearTimeout(this._toastTimer);

		this._toastText.textContent = text;
		placeTabPill(this.plugin, el);
		el.style.visibility = 'visible';
		el.style.opacity = '1';
		el.style.transform = 'translate(-50%,0)';
		this._toastShown = true;

		if (calm) {
			if (!mid && typeof el.animate === 'function') el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'ease-out' });
		} else if (!mid) {
			// Rises from a little below, overshoots a touch, and settles.
			this._toastAnim = el.animate(
				[
					{ opacity: 0, transform: at(0, 14, 0.9), offset: 0, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' },
					{ opacity: 1, transform: at(0, -2, 1.025), offset: 0.62, easing: 'ease-out' },
					{ opacity: 1, transform: at(0, 0, 1), offset: 1 },
				],
				{ duration: 340 }
			);
		} else {
			// Already up: a small press, and the new text slides in from the side you moved to.
			this._toastAnim = el.animate(
				[
					{ transform: at(0, 0, 1), offset: 0, easing: 'ease-out' },
					{ transform: at(0, 0, 1.06), offset: 0.35, easing: 'ease-in-out' },
					{ transform: at(0, 0, 1), offset: 1 },
				],
				{ duration: 260 }
			);
			this._toastText.animate(
				[
					{ opacity: 0, transform: 'translateX(' + (dir || 1) * 14 + 'px)', filter: 'blur(2px)' },
					{ opacity: 1, transform: 'translateX(0)', filter: 'blur(0)' },
				],
				{ duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
			);
		}
		this._toastTimer = window.setTimeout(() => this.hideToast(false), 1300);
	}

	hideToast(now) {
		window.clearTimeout(this._toastTimer);
		const el = this._toast;
		if (!el) return;
		if (this._toastAnim) this._toastAnim.cancel();
		this._toastAnim = null;
		if (now) {
			el.remove();
			this._toast = null;
			this._toastShown = false;
			return;
		}
		if (this.plugin.reducedMotion() || typeof el.animate !== 'function') {
			el.style.opacity = '0';
			el.style.visibility = 'hidden';
			this._toastShown = false;
			return;
		}
		const done = () => {
			if (this._toastAnim !== anim) return; // shown again in the meantime
			this._toastAnim = null;
			this._toastShown = false;
			el.style.opacity = '0';
			el.style.visibility = 'hidden';
			anim.cancel(); // the resting style above now says the same, so the held end frame is not needed
		};
		// Sinks a little and shrinks as it fades.
		const anim = (this._toastAnim = el.animate(
			[
				{ opacity: 1, transform: 'translate(-50%, 0) scale(1)' },
				{ opacity: 0, transform: 'translate(-50%, 8px) scale(0.96)' },
			],
			{ duration: 220, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' }
		));
		anim.onfinish = done;
	}

	// ----- the tab button (the box with the tab count in the bottom bar) ----------------------------------------

	tabNumberEl() {
		const nb = this.app.mobileNavbar;
		return (nb && nb.tabButtonEl) || document.querySelector('.mobile-navbar-tabs-number');
	}

	// Writes the number of the tab you are on into the button, when it shows something else.
	refreshTabButton() {
		if (!this.on) return;
		const el = this.tabNumberEl();
		if (!el) return;
		const { leaves, i } = this.tabs();
		if (!leaves.length || i < 0) return;
		const text = String(i + 1);
		if (el.dataset.taSig === text && el.textContent === text) return; // already showing it (Obsidian writing its count over it makes this false)
		const changed = el.dataset.taSig !== undefined && el.dataset.taSig !== text;
		el.dataset.taSig = text;
		el.textContent = text;
		if (changed && !this.plugin.reducedMotion() && typeof el.animate === 'function') {
			// The new number drops in from just below and settles.
			el.animate([{ opacity: 0, transform: 'translateY(5px) scale(0.8)' }], { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
		}
	}

	// Gives the tab button back to Obsidian, which shows the number of tabs.
	restoreTabButton() {
		const el = this.tabNumberEl();
		if (!el || el.dataset.taSig === undefined) return;
		delete el.dataset.taSig;
		let n = 0;
		this.app.workspace.iterateRootLeaves(() => {
			n++;
		});
		el.textContent = String(n);
	}

	// Obsidian writes its own tab count into the tab button whenever the layout changes; this writes ours back over it.
	watchTabButton() {
		const el = this.tabNumberEl();
		if (!el || this._tabWatch) return;
		this._tabWatch = new MutationObserver(() => this.refreshTabButton());
		this._tabWatch.observe(el, { childList: true, characterData: true, subtree: true });
	}

	// ----- Obsidian's Native interface ---------------------------------------------------------------------------

	// Android draws the bottom bar itself and gets the tab button's label from getAndroidToolbar(). That one function is
	// wrapped, so the label is the number of the current tab. Anything unexpected leaves Obsidian's own label as it is.
	hookNative() {
		const nc = this.app.nativeChrome;
		if (!nc || this._native || typeof nc.getAndroidToolbar !== 'function') return;
		const original = nc.getAndroidToolbar;
		const own = Object.prototype.hasOwnProperty.call(nc, 'getAndroidToolbar');
		const self = this;
		const wrapper = function (...args) {
			const out = original.apply(this, args);
			try {
				self.patchToolbar(out);
			} catch (e) {
				/* the label stays Obsidian's own */
			}
			return out;
		};
		nc.getAndroidToolbar = wrapper;
		this._native = { chrome: nc, original, own, wrapper };
	}

	unhookNative() {
		const n = this._native;
		if (!n) return;
		this._native = null;
		// Only if it is still ours: Tab arrows wraps the same function, and putting the original back over a wrapper that was
		// put on top of this one would take that one off too. A wrapper left behind does nothing while this is off.
		if (n.chrome.getAndroidToolbar === n.wrapper) {
			if (n.own) n.chrome.getAndroidToolbar = n.original;
			else delete n.chrome.getAndroidToolbar;
		}
		this.pokeNative(n.chrome);
	}

	patchToolbar(bar) {
		if (!this.on || !bar || !Array.isArray(bar.buttons)) return;
		const btn = bar.buttons.find((b) => b && b.id === 'navbar:tabs');
		if (!btn) return;
		const { leaves, i } = this.tabs();
		if (leaves.length && i >= 0) btn.label = String(i + 1);
	}

	// Asks Obsidian to send the native bar again, so it picks up the new label.
	pokeNative(nc) {
		try {
			if (nc && typeof nc.requestPost === 'function') nc.requestPost();
			else if (nc && typeof nc.post === 'function') nc.post();
		} catch (e) {
			/* it is sent at the next change anyway */
		}
	}

	refreshNative() {
		if (this._native) this.pokeNative(this._native.chrome);
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Note zoom (off by default)
//
// Pinch with two fingers on a note to make its text bigger or smaller, on the phone or tablet. The text reflows as you pinch,
// and the place under your fingers stays under them (moving the fingers together scrolls). Only the note's text is scaled:
// headings, lists, tables, code and checkboxes follow it, while Obsidian's own menus, bars and the strip keep their size.
//   - It works in editing and reading view, and the same zoom is kept when you switch between them.
//   - The zoom is remembered: one level for every note, or (Zoom each note separately) one level for each note.
//   - A small pill shows the percent while you pinch. Commands zoom in, zoom out and reset, for the command palette.
//   - Drawings embedded in the note (SVG images, and inline SVG) are scaled with the text, by the same amount, and stay sharp.
//     A drawing that becomes wider than the note is panned sideways inside its own frame (Zoom embedded SVGs).
// How: a class on the note's view area and one variable; a few lines of the stylesheet turn it into the note's font size
// (see .nm-zoomed). At 100% nothing is added at all, so a note looks exactly as Obsidian draws it. Nothing is listening while
// the setting is off, and switching it off puts every note back at its normal size (the saved levels are kept).
// ---------------------------------------------------------------------------------------------------------------
const ZOOM_FLOOR = 25; // the smallest and largest the range setting can be set to
const ZOOM_CEIL = 500;
const ZOOM_STEP = 10; // the zoom in / zoom out commands
const ZOOM_SKIP = '.note-minimap, .document-search-container, .mobile-toolbar'; // pinching on these is not for the note

class NoteZoom {
	constructor(plugin) {
		this.plugin = plugin;
		this.app = plugin.app;
		this.isReady = false;
		this.on = false;
		this.offs = [];
		this.refs = [];
		this.g = null; // the pinch in progress
		this.pill = null;
		this.pillTimer = 0;
		this.applyRaf = 0;
		this.watchers = new Map(); // view -> ResizeObserver, while its SVG drawings are zoomed (to keep --nm-note-w current)
		this.markers = new Map(); // view -> MutationObserver, while its SVG drawings are zoomed (to tag them for the stylesheet)
	}

	get s() {
		return this.plugin.settings;
	}

	wanted() {
		return !this.plugin._unloaded && this.isReady && this.s.zoomOn === true;
	}

	ready() {
		this.isReady = true;
		this.sync();
	}

	// Starts, stops, or applies a changed setting (range, per note). Cheap when nothing changed.
	sync() {
		if (!this.wanted()) {
			this.stop();
			return;
		}
		this.tidy();
		this.start();
		this.applyAll();
	}

	start() {
		if (this.on) return;
		this.on = true;
		const add = (type, fn, opts) => {
			document.addEventListener(type, fn, opts);
			this.offs.push(() => document.removeEventListener(type, fn, opts));
		};
		if ('ontouchstart' in window || (navigator.maxTouchPoints || 0) > 0) {
			// Not passive: the pinch must be able to stop the page from scrolling or zooming itself.
			add('touchstart', (e) => this.touchStart(e), { capture: true, passive: false });
			add('touchmove', (e) => this.touchMove(e), { capture: true, passive: false });
			add('touchend', (e) => this.touchEnd(e), { capture: true });
			add('touchcancel', (e) => this.touchEnd(e), { capture: true });
		}
		const ws = this.app.workspace;
		for (const name of ['active-leaf-change', 'layout-change', 'file-open']) this.refs.push([ws, ws.on(name, () => this.queueApply())]);
		const vault = this.app.vault;
		// Each note's own level follows the note when it is renamed, and goes when it is deleted.
		this.refs.push([vault, vault.on('rename', (f, oldPath) => this.moved(oldPath, f && f.path))]);
		this.refs.push([vault, vault.on('delete', (f) => this.moved(f && f.path, null))]);
	}

	stop() {
		if (!this.on) return;
		this.on = false;
		for (const off of this.offs.splice(0)) off();
		for (const [owner, ref] of this.refs.splice(0)) {
			try {
				owner.offref(ref);
			} catch (e) {
				/* already gone */
			}
		}
		this.endPinch(false);
		if (this.applyRaf) window.cancelAnimationFrame(this.applyRaf);
		this.applyRaf = 0;
		window.clearTimeout(this.pillTimer);
		if (this.pill) this.pill.remove();
		this.pill = null;
		for (const view of this.views()) this.applyTo(view, 100); // every note back to its normal size
		for (const ro of this.watchers.values()) ro.disconnect();
		this.watchers.clear();
		for (const mo of this.markers.values()) mo.disconnect(); // notes that closed while zoomed
		this.markers.clear();
	}

	// ----- levels -----------------------------------------------------------------------------------------------

	// The smallest and largest zoom, as whole percents (a stored value that is not whole is rounded here, never passed on).
	range() {
		const min = Math.round(Number(this.s.zoomMin));
		const max = Math.round(Number(this.s.zoomMax));
		const lo = Math.max(ZOOM_FLOOR, Math.min(100, Number.isFinite(min) && min > 0 ? min : DEFAULTS.zoomMin));
		const hi = Math.min(ZOOM_CEIL, Math.max(100, Number.isFinite(max) && max > 0 ? max : DEFAULTS.zoomMax));
		return [lo, hi];
	}

	// A zoom level is always a whole percent between the smallest and the largest.
	clamp(v) {
		const [lo, hi] = this.range();
		const n = Math.round(Number(v));
		return Math.max(lo, Math.min(hi, Number.isFinite(n) && n > 0 ? n : 100));
	}

	// Whole numbers in the saved settings, so that what is stored is always what is shown and used.
	tidy() {
		const s = this.s;
		const [lo, hi] = this.range();
		let changed = false;
		for (const [key, v] of [
			['zoomMin', lo],
			['zoomMax', hi],
			['zoomPct', this.clamp(s.zoomPct)],
		]) {
			if (s[key] !== v) {
				s[key] = v;
				changed = true;
			}
		}
		if (changed) {
			this.plugin.saveDirty = true;
			this.plugin.saveSoon();
		}
	}

	views() {
		const out = [];
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view instanceof MarkdownView) out.push(leaf.view);
		});
		return out;
	}

	viewOf(host) {
		return this.views().find((v) => v.contentEl === host) || null;
	}

	// The level a note should be at: its own (Zoom each note separately) or the shared one. 100 is normal.
	levelFor(view) {
		const path = view && view.file && view.file.path;
		const own = this.s.zoomPerNote === true;
		return this.clamp(own ? (path && this.s.zoomNotes[path]) || 100 : this.s.zoomPct);
	}

	// Remembers a level (and saves it a moment later).
	remember(view, level) {
		const path = view && view.file && view.file.path;
		if (this.s.zoomPerNote === true) {
			if (!path) return;
			if (level === 100) delete this.s.zoomNotes[path];
			else this.s.zoomNotes[path] = level;
			const keys = Object.keys(this.s.zoomNotes);
			if (keys.length > 500) delete this.s.zoomNotes[keys[0]]; // the list stays small: the oldest goes
		} else {
			this.s.zoomPct = level;
		}
		this.plugin.saveDirty = true;
		this.plugin.saveSoon();
	}

	moved(from, to) {
		const map = this.s.zoomNotes;
		if (!from || !map || map[from] === undefined) return;
		if (to) map[to] = map[from];
		delete map[from];
		this.plugin.saveDirty = true;
		this.plugin.saveSoon();
	}

	queueApply() {
		if (this.applyRaf || !this.on) return;
		this.applyRaf = window.requestAnimationFrame(() => {
			this.applyRaf = 0;
			if (this.on) this.applyAll();
		});
	}

	applyAll() {
		for (const view of this.views()) this.applyTo(view, this.levelFor(view));
	}

	// The width of the note's text column in px (without its padding). A drawing may be as wide as this times the zoom (see styles.css).
	columnWidth(view) {
		const root = view && view.contentEl;
		if (!root) return 0;
		const preview = view.getMode && view.getMode() === 'preview';
		const el = root.querySelector(preview ? '.markdown-preview-section, .markdown-preview-sizer' : '.cm-content');
		if (!el) return 0;
		const cs = getComputedStyle(el);
		return Math.max(0, Math.round(el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0)));
	}

	// Keeps --nm-note-w (the column width) on the note while its SVG drawings are zoomed, and current when the note changes width
	// (turning the phone, a split pane, the sidebar). Nothing is kept for a note whose drawings are not zoomed.
	watchColumn(view, on) {
		const el = view && view.contentEl;
		if (!el) return;
		if (!on) {
			el.style.removeProperty('--nm-note-w');
			const ro = this.watchers.get(view);
			if (ro) ro.disconnect();
			this.watchers.delete(view);
			return;
		}
		// Already watched: the observer below keeps the width current, so a zoom step (which does not change it) reads nothing.
		if (this.watchers.has(view)) return;
		const set = () => {
			const w = this.columnWidth(view);
			if (w > 0) el.style.setProperty('--nm-note-w', w + 'px');
		};
		set();
		if (typeof ResizeObserver === 'function') {
			let raf = 0;
			const ro = new ResizeObserver(() => {
				if (raf) return;
				raf = window.requestAnimationFrame(() => {
					raf = 0;
					set();
				});
			});
			ro.observe(el);
			this.watchers.set(view, ro);
		}
	}

	// Tags the SVG drawings of a zoomed note for the stylesheet, which used to find them with :has() (slow to invalidate) and
	// beat a note's own inline max-width with !important. Frames of SVG images get nm-svg-embed, the block that holds a drawing
	// gets nm-svg-host, and an inline max-width on an inline <svg> is lifted off (kept in data-nm-mw) while the note is zoomed.
	markSvgs(view, on) {
		const root = view && view.contentEl;
		if (!root) return;
		const IMG = 'img[src*=".svg" i], img[src^="data:image/svg+xml" i]';
		const DRAWING = 'svg:not(.svg-icon):not(.MathJax svg):not([jax] svg):not(.callout-icon svg):not(.metadata-container svg):not(button svg):not(.clickable-icon svg)';
		const host = (el) => {
			const par = el.parentElement;
			if (par && par.matches('p, div, figure')) par.classList.add('nm-svg-host');
		};
		if (!on) {
			const mo = this.markers.get(view);
			if (mo) mo.disconnect();
			this.markers.delete(view);
			for (const el of root.querySelectorAll('.nm-svg-embed')) el.classList.remove('nm-svg-embed');
			for (const el of root.querySelectorAll('.nm-svg-host')) el.classList.remove('nm-svg-host');
			for (const el of root.querySelectorAll('[data-nm-mw]')) {
				const mw = el.getAttribute('data-nm-mw');
				el.removeAttribute('data-nm-mw');
				if (mw) el.style.setProperty('max-width', mw);
			}
			return;
		}
		const tagImg = (img) => {
			const emb = img.closest('.image-embed');
			if (emb) emb.classList.add('nm-svg-embed');
			host(img);
		};
		const tagDrawing = (svg) => {
			host(svg);
			const mw = svg.style && svg.style.getPropertyValue('max-width');
			if (mw) {
				svg.setAttribute('data-nm-mw', mw);
				svg.style.removeProperty('max-width');
			}
		};
		// Looks at a part of the note: the element itself and whatever is inside it.
		const scan = (scope) => {
			if (scope.matches(IMG)) tagImg(scope);
			else if (scope.matches(DRAWING)) tagDrawing(scope);
			for (const img of scope.querySelectorAll(IMG)) tagImg(img);
			for (const svg of scope.querySelectorAll(DRAWING)) tagDrawing(svg);
		};
		if (this.markers.has(view)) return; // already tagged, and the observer below keeps it that way (this runs on every pinch step)
		scan(root);
		if (typeof MutationObserver === 'function') {
			// Only what was added since the last look is scanned (typing in the editor adds and removes lines all the time),
			// and only once per frame, instead of searching the whole note again each time.
			let raf = 0;
			const added = new Set();
			const mo = new MutationObserver((list) => {
				for (const r of list) {
					for (const n of r.addedNodes) if (n.nodeType === 1) added.add(n);
				}
				if (raf || !added.size) return;
				raf = window.requestAnimationFrame(() => {
					raf = 0;
					const todo = Array.from(added);
					added.clear();
					for (const n of todo) if (n.isConnected) scan(n);
				});
			});
			mo.observe(root, { childList: true, subtree: true });
			this.markers.set(view, mo);
		}
	}

	// Puts a note at a level: at 100 every trace is removed. Returns true when something changed.
	applyTo(view, level) {
		const el = view && view.contentEl;
		if (!el) return false;
		const now = el.classList.contains('nm-zoomed') ? el.style.getPropertyValue('--nm-zoom') : '';
		// Embedded SVGs follow the zoom only when asked to (and only while the note is zoomed at all).
		const svg = level !== 100 && this.s.zoomSvg !== false;
		const svgChanged = el.classList.contains('nm-zoom-svg') !== svg;
		el.classList.toggle('nm-zoom-svg', svg);
		if (svg || svgChanged || this.watchers.has(view) || this.markers.has(view)) {
			this.watchColumn(view, svg);
			this.markSvgs(view, svg);
		}
		if (level === 100) {
			if (!now) return svgChanged;
			el.classList.remove('nm-zoomed');
			el.style.removeProperty('--nm-zoom');
		} else {
			const v = String(level / 100);
			if (now === v) return svgChanged;
			el.classList.add('nm-zoomed');
			el.style.setProperty('--nm-zoom', v);
		}
		const cm = view.editor && view.editor.cm;
		if (cm && typeof cm.requestMeasure === 'function') cm.requestMeasure(); // the editor measures its text again
		return true;
	}

	// ----- keeping the place under the fingers ------------------------------------------------------------------

	// Notes what is at the point (x, y) of the screen: in the editor the line (by the editor's own layout, which also knows
	// lines that are not drawn), in reading view the block of text, and failing both the same fraction of the note.
	anchorAt(view, x, y) {
		const sc = this.plugin.findScroller(view);
		if (!sc) return null;
		const a = { sc, y };
		const cm = view.editor && view.editor.cm;
		try {
			if (view.getMode() !== 'preview' && cm && typeof cm.posAtCoords === 'function' && typeof cm.lineBlockAt === 'function') {
				const pos = cm.posAtCoords({ x, y }, false);
				if (pos !== null && pos !== undefined) {
					const blk = cm.lineBlockAt(pos);
					a.cm = cm;
					a.pos = pos;
					a.f = blk.height ? (y - (cm.documentTop + blk.top)) / blk.height : 0;
					return a;
				}
			}
			const hit = document.elementFromPoint(x, y);
			const blk = hit && hit.closest ? hit.closest('.markdown-preview-section > *, .cm-line') : null;
			if (blk && sc.contains(blk)) {
				const r = blk.getBoundingClientRect();
				a.el = blk;
				a.f = r.height ? (y - r.top) / r.height : 0;
				return a;
			}
		} catch (e) {
			/* the fraction below */
		}
		const top = sc.getBoundingClientRect().top;
		a.rel = y - top;
		a.frac = sc.scrollHeight ? (sc.scrollTop + a.rel) / sc.scrollHeight : 0;
		return a;
	}

	// After the text changed size: scrolls so that what was at the anchor is at (y) again.
	holdAnchor(a, y) {
		if (!a) return;
		const sc = a.sc;
		try {
			let now;
			if (a.cm) {
				a.cm.measure(); // heights of the lines, measured at the new size, right now
				const blk = a.cm.lineBlockAt(a.pos);
				now = a.cm.documentTop + blk.top + a.f * blk.height;
			} else if (a.el) {
				if (!a.el.isConnected) return;
				const r = a.el.getBoundingClientRect();
				now = r.top + a.f * r.height;
			} else {
				sc.scrollTop = a.frac * sc.scrollHeight - (y - sc.getBoundingClientRect().top);
				return;
			}
			const d = now - y;
			if (Math.abs(d) >= 0.5) sc.scrollTop += d;
		} catch (e) {
			/* the text keeps its size and the scroll stays where it is */
		}
	}

	// Puts the note (and, with one shared zoom, every open note) at a level. Returns true when something changed.
	// `targets` limits it to the notes on screen while a pinch is going on (the ones behind are set when the fingers lift).
	applyLevel(view, level, targets) {
		const list = targets || (this.s.zoomPerNote !== true ? this.views() : [view]);
		let changed = false;
		for (const v of list) changed = this.applyTo(v, level) || changed;
		return changed;
	}

	// The notes that are drawn right now and follow this note's zoom.
	shownViews(view) {
		if (this.s.zoomPerNote === true) return [view];
		return this.views().filter((v) => v === view || (v.contentEl && v.contentEl.isConnected && v.contentEl.offsetParent !== null));
	}

	// Zooms a note to a level, keeping the point (x, y) fixed. Used by the commands.
	zoomTo(view, level, x, y) {
		level = this.clamp(level);
		const a = this.anchorAt(view, x, y);
		if (this.applyLevel(view, level)) this.holdAnchor(a, y);
		return level;
	}

	// ----- the pinch --------------------------------------------------------------------------------------------

	touchStart(e) {
		if (e.touches.length !== 2) {
			if (this.g && e.touches.length > 2) this.endPinch(true); // a third finger: the pinch is over
			return;
		}
		if (this.g) this.endPinch(true);
		const a = e.touches[0];
		const b = e.touches[1];
		const ta = a.target instanceof Element ? a.target : null;
		const tb = b.target instanceof Element ? b.target : null;
		if (!ta || !tb || ta.closest(ZOOM_SKIP) || tb.closest(ZOOM_SKIP)) return;
		const hostA = ta.closest('.view-content');
		if (!hostA || hostA !== tb.closest('.view-content')) return;
		const view = this.viewOf(hostA);
		if (!view) return;
		const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
		if (dist < 10) return;
		const x = (a.clientX + b.clientX) / 2;
		const y = (a.clientY + b.clientY) / 2;
		const level = this.levelFor(view);
		this.g = {
			view,
			dist,
			start: level,
			level,
			x,
			y,
			raf: 0,
			anchor: this.anchorAt(view, x, y), // what is under the fingers now, and stays under them however the text changes
			quiet: this.plugin.bookmarks ? this.plugin.bookmarks.quietNav() : () => {}, // Obsidian's bars ignore this scrolling
			targets: this.shownViews(view),
			diag: this.s.diagnostics ? { steps: 0, work: [], gaps: [], last: 0 } : null, // Scroll diagnostics: how the pinch kept up
		};
		document.body.classList.add('nm-pinching');
		if (e.cancelable) e.preventDefault(); // the page must not start scrolling or zooming itself
		this.showPill(this.g.level, view);
	}

	touchMove(e) {
		const g = this.g;
		if (!g) return;
		if (e.touches.length < 2) return;
		if (e.cancelable) e.preventDefault();
		const a = e.touches[0];
		const b = e.touches[1];
		const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
		g.x = (a.clientX + b.clientX) / 2;
		g.y = (a.clientY + b.clientY) / 2;
		g.next = this.clamp(g.start * (dist / g.dist));
		if (!g.raf) g.raf = window.requestAnimationFrame(() => this.frame());
	}

	// One step per screen frame, however many touch events came: the text is resized once.
	frame() {
		const g = this.g;
		if (!g) return;
		g.raf = 0;
		if (g.next === undefined) return;
		const level = g.next;
		const t0 = g.diag ? performance.now() : 0;
		if (level !== g.level) {
			this.applyLevel(g.view, level, g.targets);
			g.level = level;
			this.showPill(level);
		}
		this.holdAnchor(g.anchor, g.y); // the point stays under the fingers, which also lets two fingers moving together scroll
		if (g.diag) {
			const d = g.diag;
			d.steps++;
			d.work.push(performance.now() - t0);
			if (d.last) d.gaps.push(t0 - d.last);
			d.last = t0;
		}
	}

	// Scroll diagnostics: what a pinch cost, shown once when the fingers lift. "work" is the time the note took to be resized and
	// held in place for one step; "gap" is the time between two steps (more than 20 ms is a step the eye can see).
	report(d, notes) {
		if (!d || d.steps < 3) return;
		const pct = (a, q) => {
			const b = a.slice().sort((x, y) => x - y);
			return b[Math.min(b.length - 1, Math.floor(q * (b.length - 1)))];
		};
		const f = (n) => Math.round(n * 10) / 10;
		const late = d.gaps.filter((x) => x > 20).length;
		new Notice(
			'Pinch: ' + d.steps + ' steps, ' + notes + ' note' + (notes === 1 ? '' : 's') + ' resized. Work per step: median ' + f(pct(d.work, 0.5)) + ' ms, worst ' + f(pct(d.work, 1)) +
				' ms. Gap between steps: median ' + f(pct(d.gaps, 0.5)) + ' ms, worst ' + f(pct(d.gaps, 1)) + ' ms; ' + late + ' of ' + d.gaps.length + ' over 20 ms.',
			12000
		);
	}

	touchEnd(e) {
		if (!this.g) return;
		if (e.touches && e.touches.length >= 2) return;
		this.endPinch(true);
	}

	// Finishes the pinch: the last size is applied and remembered, and the bars are handed back to Obsidian a moment later.
	endPinch(save) {
		const g = this.g;
		if (!g) return;
		this.g = null; // from here on the scrollbar and the bubble follow the note again
		if (g.raf) window.cancelAnimationFrame(g.raf);
		const final = save && g.next !== undefined ? g.next : g.level;
		// Every note that follows the zoom (also the ones behind, which were left alone during the pinch) is put at the last size.
		const changed = this.applyLevel(g.view, final);
		g.level = final;
		if (save && changed) this.holdAnchor(g.anchor, g.y);
		if (save) this.remember(g.view, g.level);
		document.body.classList.remove('nm-pinching');
		this.report(g.diag, g.targets ? g.targets.length : 0);
		try {
			this.plugin.afterPinch();
		} catch (err) {
			/* the strip catches up at its next move */
		}
		this.hidePill(900);
		window.setTimeout(g.quiet, 300);
	}

	// ----- commands ---------------------------------------------------------------------------------------------

	// Zoom in / out by a step, or back to normal (to === 100), around the middle of the note on the screen.
	step(delta, to) {
		if (!this.on) {
			new Notice('Note zoom is off. Turn it on in Settings > My Note Minimap > Note zoom.');
			return;
		}
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view) {
			new Notice('Open a note first.');
			return;
		}
		const sc = this.plugin.findScroller(view);
		const r = sc ? sc.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
		const now = this.levelFor(view);
		const next = to !== undefined ? to : Math.round((now + delta) / ZOOM_STEP) * ZOOM_STEP;
		const level = this.zoomTo(view, next, r.left + r.width / 2, r.top + r.height / 2);
		this.remember(view, level);
		this.showPill(level, view);
		this.hidePill(900);
	}

	// ----- the percent pill -------------------------------------------------------------------------------------

	showPill(level, view) {
		if (this.s.zoomShow === false) return;
		window.clearTimeout(this.pillTimer);
		if (!this.pill || !this.pill.isConnected) {
			this.pill = document.body.createDiv({ cls: 'nm-zoom-pill' });
			this.pill.setAttribute('aria-hidden', 'true');
		}
		this.pill.textContent = level + '%';
		// Placed when it appears, not again on every step of a pinch: the bar it sits under does not move meanwhile.
		if (!(this.g && this.pill.classList.contains('nm-show') && this.pill.dataset.top)) {
			this.placePill(view || (this.g && this.g.view) || this.app.workspace.getActiveViewOfType(MarkdownView));
		}
		this.pill.classList.add('nm-show');
	}

	// The pill sits just below the note's top bar, wherever that bar is. Its height and its distance from the top of the screen
	// differ between phones and themes, and with Full Screen Guard (experimental) the camera's space is held clear above it, which a
	// fixed distance cannot know. So the bar is measured: the pill goes 10 px under its bottom edge (or under the Find bar when that
	// is open), and never higher than the safe space at the top of the screen, which is where it stays when the bar slides away.
	placePill(view) {
		const pill = this.pill;
		if (!pill) return;
		let bottom = 0;
		try {
			const root = view && view.containerEl;
			const bar = root && root.querySelector('.view-header');
			if (bar && bar.offsetHeight) bottom = bar.getBoundingClientRect().bottom;
			const find = root && root.querySelector('.document-search-container');
			if (find && find.offsetHeight) bottom = Math.max(bottom, find.getBoundingClientRect().bottom);
		} catch (e) {
			/* the safe space below is still used */
		}
		// The safe space is read when the pill starts to show, not again on every step of a pinch.
		if (!pill.classList.contains('nm-show') || this.pillInset === undefined) {
			try {
				this.pillInset = (this.plugin.readSafeInsets && this.plugin.readSafeInsets().top) || 0; // includes what Full Screen Guard holds clear
			} catch (e) {
				this.pillInset = 0;
			}
		}
		const y = Math.round(Math.max(bottom, this.pillInset) + 10);
		if (pill.dataset.top !== String(y)) {
			pill.dataset.top = String(y);
			pill.style.top = y + 'px';
		}
	}

	hidePill(ms) {
		window.clearTimeout(this.pillTimer);
		this.pillTimer = window.setTimeout(() => {
			if (this.pill) this.pill.classList.remove('nm-show');
		}, ms);
	}
}

// ---- Rotation fix (merged from the Rotation Glitch Fix plugin) ----------------------------------------------------
// Obsidian relays out the whole workspace on every window "resize". Turning an Android phone fires a burst of them at
// in-between sizes, so the editor re-wraps several times: stale-width frames, the header sitting on top of the text and
// the scroll position jumping. While this is on, a flip between portrait and landscape is handled like this:
//   1. the resize burst is swallowed (capture phase on window, before Obsidian's own listener),
//   2. the workspace is hidden so the in-between frames are never painted,
//   3. once the screen size has stopped changing, ONE synthetic resize is released,
//   4. the note goes back to the line that was at the top before turning (again as its layout settles, and once more a moment after
//      it is shown, unless it has been touched), and the workspace fades back in as soon as the layout has stopped changing.
// Keyboard resizes (same orientation) pass straight through untouched. Phone and tablet only.
const RGF_FLAG = '__nmRotationRelease';
const NM_RECHECK_MS = [40, 100, 200, 400, 700, 1200, 2000, 3500]; // when an unfinished note on the screen is looked at again (ms after the last look)
const RGF_HELD_MS = 30000; // a very long note: how long the line is held while Obsidian is still measuring it (ms)
const RGF_GUARD_MS = 2500; // how long after the note is shown a change in its height is kept from moving the line (ms)
const RGF_RENDER_WAIT = 1500; // the longest a long note may be held back while it works out its layout (ms)
const RGF_MAX_WAIT = 1200; // never hold the screen longer than this (ms)

class RotationFix {
	constructor(plugin) {
		this.plugin = plugin;
		this.app = plugin.app;
		this.isReady = false;
		this.on = false;
		this.offs = [];
		this.refs = [];
		this.rotating = false;
		this.history = []; // recent scroll snapshots
		this.snap = null;
		this.lastRec = 0;
		this.lastKey = null;
		this.settleTimer = 0;
		this.maxTimer = 0;
		this.unmaskTimer = 0;
		this.revealTimer = 0;
		this.dimLandscape = false;
		this.refW = 0; // the width and height the screen had when the last resize passed through, to tell a turn from a keyboard
		this.refH = 0;
		this.layRaf = 0;
		this.lateTimer = 0;
		this.touched = 0;
		this.releasedAt = 0;
		this.guardRo = null;
		this.guardOff = null;
		this.guardTimer = 0;
		this.approx = false; // the note is held by what is on the screen, not yet by Obsidian's own layout (see domPlace)
		this.trc = null; // the trace being recorded (see traceBegin)
		this.trcWrapped = null;
		this.trcEndTimer = 0;
		this.ours = false; // true while the plugin itself moves the note (the trace says who moved it)
		this.lastReport = ''; // the last few turns, newest first
		this.lastReportAt = 0;
		this.reports = [];
	}

	get s() {
		return this.plugin.settings;
	}

	wanted() {
		return !this.plugin._unloaded && this.isReady && Platform.isMobile && this.s.rgfEnabled !== false;
	}

	ready() {
		this.isReady = true;
		this.sync();
	}

	// Starts or stops with the setting. Cheap when nothing changed (the other values are read when they are used).
	sync() {
		if (this.wanted()) this.start();
		else this.stop();
	}

	start() {
		if (this.on) return;
		this.on = true;
		this.rotating = false;
		this.snap = null;
		this.lastKey = null;
		this.dimLandscape = this.isDimLandscape();
		this.refW = window.innerWidth;
		this.refH = window.innerHeight;
		const add = (target, type, fn, opts) => {
			target.addEventListener(type, fn, opts);
			this.offs.push(() => target.removeEventListener(type, fn, opts));
		};
		// Swallow the resize burst before Obsidian sees it.
		add(window, 'resize', (e) => this.onResizeCapture(e), { capture: true });
		// The orientation API fires before the resizes on some WebViews and after them on others.
		const so = window.screen && window.screen.orientation;
		if (so && so.addEventListener) add(so, 'change', () => this.onOrientationEvent());
		// A finger or key on the note after the turn: the late correction (see release) then leaves the note where the person put it.
		for (const ev of ['touchstart', 'wheel', 'keydown']) {
			add(
				document,
				ev,
				() => {
					this.touched = performance.now();
					if (this.trc) this.tr('input: ' + ev);
				},
				{ capture: true, passive: true }
			);
		}
		// "Last good" scroll positions, so the note can be put back.
		add(document, 'scroll', () => this.onScroll(), { capture: true, passive: true });
		const ws = this.app.workspace;
		for (const name of ['active-leaf-change', 'file-open']) this.refs.push([ws, ws.on(name, () => this.record(true))]);
		this.record(true);
	}

	stop() {
		if (!this.on) return;
		if (this.rotating) this.release(); // do not leave a swallowed resize behind
		this.on = false;
		for (const off of this.offs.splice(0)) off();
		for (const [owner, ref] of this.refs.splice(0)) {
			try {
				owner.offref(ref);
			} catch (e) {
				/* already gone */
			}
		}
		window.clearTimeout(this.settleTimer);
		window.clearTimeout(this.maxTimer);
		window.clearTimeout(this.unmaskTimer);
		window.clearTimeout(this.revealTimer);
		window.clearTimeout(this.lateTimer);
		this.stopGuard();
		this.traceEnd('plugin stopped');
		if (this.layRaf) window.cancelAnimationFrame(this.layRaf);
		this.layRaf = 0;
		document.body.removeClass('nm-rgf-freeze');
		document.body.removeClass('nm-rgf-reveal');
		this.rotating = false;
		this.snap = null;
		this.history = [];
	}

	// ----- helpers -----

	isDimLandscape() {
		return window.innerWidth > window.innerHeight;
	}

	viewportKey() {
		const vv = window.visualViewport;
		return window.innerWidth + 'x' + window.innerHeight + '@' + (vv ? Math.round(vv.width) + 'x' + Math.round(vv.height) : '-');
	}

	settleMs() {
		const v = Number(this.s.rgfSettleMs);
		return Math.min(400, Math.max(80, isFinite(v) && v > 0 ? v : DEFAULTS.rgfSettleMs));
	}

	// ----- rotation detection -----

	onResizeCapture(e) {
		if (e[RGF_FLAG]) {
			this.tr('resize (the clean one) goes to Obsidian: ' + this.viewportKey());
			return; // our own synthetic release: let Obsidian handle it
		}
		if (!this.rotating) {
			if (!this.looksLikeTurn()) {
				// A keyboard, or a window being dragged a little at a time: it passes through, and is what the next one is compared with.
				this.refW = window.innerWidth;
				this.refH = window.innerHeight;
				this.tr('resize passes through (not a turn): ' + this.viewportKey());
				return;
			}
			this.startRotation();
		}
		this.tr('resize held back: ' + this.viewportKey());
		e.stopImmediatePropagation();
		this.lastKey = this.viewportKey(); // the size at this event: if it is still the size when the wait ends, the turn is over
		this.armSettle();
	}

	// A turn flips the screen from portrait to landscape or back. The first resize of it can come at an in-between size that has not
	// flipped yet (a width of 500 on the way from 360 x 760 to 760 x 360), and that one must not reach Obsidian either, so a big jump of
	// the width together with the height counts as well. A keyboard changes the height only, and dragging a window moves both a little.
	looksLikeTurn() {
		if (this.isDimLandscape() !== this.dimLandscape) return true;
		const dw = Math.abs(window.innerWidth - this.refW);
		const dh = Math.abs(window.innerHeight - this.refH);
		// A slow phone can pause between the sizes of one turn for longer than the settle delay. A size change just after a release is
		// the rest of that turn, not a keyboard, and must not reach Obsidian on its own either.
		if (this.releasedAt && performance.now() - this.releasedAt < 900 && (dw >= 24 || dh >= 24)) return true;
		return dw >= Math.max(48, this.refW * 0.2) && dh >= 24;
	}

	onOrientationEvent() {
		if (!this.rotating) this.startRotation();
		this.tr('orientation event: ' + this.viewportKey());
		this.lastKey = this.viewportKey();
		this.armSettle();
	}

	startRotation() {
		this.rotating = true;
		window.clearTimeout(this.lateTimer);
		this.stopGuard();
		if (this.layRaf) window.cancelAnimationFrame(this.layRaf);
		this.layRaf = 0;
		this.traceBegin();
		this.snap = this.pickSnapshot(Date.now());
		this.traceState('turn noticed; remembered place ' + (this.snap ? this.snap.scroll : 'none'));
		if (this.s.rgfHide !== false) {
			window.clearTimeout(this.unmaskTimer);
			window.clearTimeout(this.revealTimer);
			document.body.removeClass('nm-rgf-reveal');
			document.body.addClass('nm-rgf-freeze');
		}
		window.clearTimeout(this.maxTimer);
		this.maxTimer = window.setTimeout(() => this.release(), RGF_MAX_WAIT);
	}

	armSettle() {
		window.clearTimeout(this.settleTimer);
		this.settleTimer = window.setTimeout(() => this.checkStable(), this.settleMs());
	}

	checkStable() {
		const key = this.viewportKey();
		if (key !== this.lastKey) {
			// still moving: wait another interval
			this.lastKey = key;
			this.armSettle();
			return;
		}
		this.release();
	}

	// ----- release -----

	release() {
		if (!this.rotating) return;
		window.clearTimeout(this.settleTimer);
		window.clearTimeout(this.maxTimer);
		this.rotating = false;
		this.dimLandscape = this.isDimLandscape();
		this.refW = window.innerWidth;
		this.refH = window.innerHeight;
		this.releasedAt = performance.now();
		this.tr('release: size is steady at ' + this.viewportKey());

		// Obsidian puts a reading view back at the position it has stored (view.scroll) after every resize, and it stores a position on
		// every scroll event, so the scrolls the turn caused have left a wrong one there. Put the right one back first, and its own
		// correction then agrees with ours instead of undoing it a moment after the note is shown.
		this.fixStored();

		// One clean resize for Obsidian (and every plugin listening to it).
		const ev = new Event('resize');
		ev[RGF_FLAG] = true;
		window.dispatchEvent(ev);

		// Re-measure the editor, put the scroll back as the text settles, and show the note once its layout has stopped changing.
		window.clearTimeout(this.unmaskTimer);
		this.settleLayout();
	}

	// The note that is on the screen, to see when it has stopped changing size.
	noteBox() {
		try {
			const view = this.app.workspace.getActiveViewOfType(MarkdownView);
			const root = view && (view.contentEl || view.containerEl);
			return root ? root.querySelector(view.getMode && view.getMode() === 'preview' ? '.markdown-preview-view' : '.cm-scroller') : null;
		} catch (e) {
			return null;
		}
	}

	// Waits, a frame at a time, until the window and the note have kept their size for three frames (never longer than 450 ms: a long
	// note draws its parts one after the other), putting the scroll back whenever the size changed on the way, then reveals. A fixed
	// 100 ms was too little for a long note and too much for a short one.
	settleLayout() {
		if (this.layRaf) window.cancelAnimationFrame(this.layRaf);
		const t0 = performance.now();
		let last = '';
		let still = 0;
		let frame = 0;
		const step = () => {
			this.layRaf = 0;
			if (!this.on || this.rotating) return;
			frame++;
			if (frame === 2) this.nudgeEditor();
			const box = this.noteBox();
			// The line that was at the top is put back in every frame, before that frame is drawn. A reading view that cannot do it yet
			// (it is still working out the height of the sections above the line) is not settled, whatever its size says.
			const busy = !this.restore();
			// While the line is held by the section on the screen, the height above keeps changing for as long as Obsidian is measuring, and
			// waiting for that to stop is waiting for the whole note: the size of the window is what has to be steady.
			const sig = window.innerWidth + 'x' + window.innerHeight + '/' + (box && !this.approx ? box.scrollHeight + 'x' + box.clientHeight : '-');
			if (this.trc && this.trc.busy !== busy) {
				this.trc.busy = busy;
				this.tr('settle frame ' + frame + ': ' + (busy ? 'cannot put the line back yet (layout still being worked out)' : 'line can be put back'));
			}
			if (sig === last) still++;
			else {
				still = 0;
				last = sig;
			}
			if (busy) still = 0;
			const waited = performance.now() - t0;
			if ((still >= 3 && frame >= 4) || waited > (busy ? RGF_RENDER_WAIT : 450)) {
				this.tr('showing the note: frame ' + frame + ', ' + Math.round(waited) + ' ms after release, ' + (still >= 3 && frame >= 4 ? 'layout steady' : 'time limit') + (busy ? ', line NOT placed yet' : ''));
				this.restore();
				this.fixStored();
				this.reveal();
				return;
			}
			this.layRaf = window.requestAnimationFrame(step);
		};
		this.layRaf = window.requestAnimationFrame(step);
	}

	reveal() {
		if (!this.on) return;
		const late = this.snap;
		document.body.addClass('nm-rgf-reveal');
		document.body.removeClass('nm-rgf-freeze');
		window.clearTimeout(this.revealTimer);
		this.revealTimer = window.setTimeout(() => document.body.removeClass('nm-rgf-reveal'), 300);
		this.snap = null;
		this.traceState('note shown');
		window.clearTimeout(this.trcEndTimer);
		if (this.trc) this.trcEndTimer = window.setTimeout(() => this.traceEnd('4 s after the note was shown'), 4000);
		// The position the note was just put back to is a good one to remember. Asking the note for it now could give nothing at all (a
		// reading view that has not finished its layout cannot say where it is), and the next turn would then have nothing to go back to.
		if (late && Number.isFinite(late.scroll)) {
			this.history.push({ t: Date.now(), path: late.path, mode: late.mode, scroll: late.scroll });
			if (this.history.length > 12) this.history.shift();
		} else this.record(true);
		// Pictures, diagrams and formulas above the line finish loading after the note is shown and push it down. That is held in place
		// at the moment it happens (see guard), and a long note that is still drawing gets one more look a little later as well,
		// unless a finger or key has touched the note since (then it stays where the person put it).
		if (late && this.s.rgfRestore !== false) {
			const shownAt = performance.now();
			this.startGuard(late, shownAt);
			window.clearTimeout(this.lateTimer);
			this.lateTimer = window.setTimeout(() => {
				if (!this.on || this.rotating || this.touched > shownAt) return;
				const keep = this.snap;
				this.snap = late;
				this.tr('late look (450 ms after shown)');
				this.restore();
				this.snap = keep;
			}, 450);
		}
	}

	// The reading view's renderer. It works out the height of the sections after a width change a few at a time, and until it has done
	// that for the ones above the line it cannot say where the line is (getScroll gives null) or put it back (applyScroll does nothing).
	renderer() {
		try {
			const view = this.app.workspace.getActiveViewOfType(MarkdownView);
			return view && view.getMode && view.getMode() === 'preview' && view.currentMode ? view.currentMode.renderer || null : null;
		} catch (e) {
			return null;
		}
	}

	// Obsidian's own copy of the position (what it puts back after a resize and saves with the workspace).
	fixStored() {
		if (this.s.rgfRestore === false || !this.snap) return;
		try {
			const view = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (view && view.file && view.file.path === this.snap.path && view.getMode() === this.snap.mode && 'scroll' in view) {
				if (this.trc && view.scroll !== this.snap.scroll) this.tr("Obsidian's stored place was " + view.scroll + ', set to ' + this.snap.scroll);
				view.scroll = this.snap.scroll;
			}
		} catch (e) {
			/* the view is changing */
		}
	}

	// For a moment after the note is shown, anything that changes its height (a picture or formula above the line loading, the layout
	// being worked out) would carry the line with it. A ResizeObserver on the note's content runs after the layout and before the
	// frame is drawn, so putting the line back there means the shifted frame is never seen. A finger or key on the note ends it.
	startGuard(target, from) {
		this.stopGuard();
		const r = this.renderer();
		const el = r && (r.sizerEl || r.previewEl);
		if (!el || typeof ResizeObserver !== 'function') return;
		const limit = () => from + (this.approx ? RGF_HELD_MS : RGF_GUARD_MS); // as long as the layout is still being worked out
		const fix = (kind) => {
			if (!this.on || this.rotating || this.touched > from || performance.now() > limit()) return this.stopGuard();
			const keep = this.snap;
			this.snap = target;
			try {
				if (this.trc) {
					const view = this.app.workspace.getActiveViewOfType(MarkdownView);
					const cur = view && view.currentMode ? view.currentMode.getScroll() : null;
					if (cur === null || cur === undefined || Math.abs(cur - target.scroll) > 0.25) this.trc.fixes = (this.trc.fixes || 0) + 1;
					if (cur === null || cur === undefined || Math.abs(cur - target.scroll) > 0.25) this.tr('guard (' + kind + '): note at ' + (cur === null || cur === undefined ? 'unknown' : Number(cur).toFixed(2)) + ', should be ' + target.scroll.toFixed(2) + ' -> moved back before drawing');
				}
				this.restore();
			} finally {
				this.snap = keep;
			}
		};
		try {
			this.guardRo = new ResizeObserver(() => fix('height changed'));
			this.guardRo.observe(el);
		} catch (e) {
			this.guardRo = null;
			return;
		}
		// Obsidian puts a reading view back where it last stored (after a resize, once the layout is worked out). If that value is not the
		// one the person left, the note moves without any change of height. Scroll events are handled before the frame is drawn too, so
		// that move is undone before it can be seen.
		const sc = r.previewEl || el.parentElement;
		if (sc) {
			const onSc = () => fix('scrolled');
			sc.addEventListener('scroll', onSc, { passive: true });
			this.guardOff = () => sc.removeEventListener('scroll', onSc);
		}
		const tick = () => {
			if (!this.guardRo) return;
			if (performance.now() > limit() + 50) return this.stopGuard();
			this.guardTimer = window.setTimeout(tick, 250);
		};
		this.guardTimer = window.setTimeout(tick, 250);
	}

	stopGuard() {
		window.clearTimeout(this.guardTimer);
		this.guardTimer = 0;
		if (this.guardRo) this.guardRo.disconnect();
		this.guardRo = null;
		if (this.guardOff) this.guardOff();
		this.guardOff = null;
	}

	// Sets the reading view's scroll position the way Obsidian's own applyScroll does: the scroll event that follows is then not taken
	// for the person scrolling (it would store a position and move the minimap).
	setTop(r, y) {
		const pe = r.previewEl;
		const before = pe.scrollTop;
		pe.scrollTop = y;
		if (pe.scrollTop !== before) r.scrolling = true;
	}

	// A long note takes Obsidian seconds to work out the layout above the line after a turn (it measures the sections one after the other),
	// and until it has, it cannot put the line back (applyScroll says no). Waiting for that kept the screen blank for seconds, and
	// showing the note anyway showed the wrong place. The section that holds the line is already on the screen, though, and where it
	// is on the screen is known: this puts the line where that section is, the way Obsidian does once it can (the section, then the
	// list item inside it, then the share of the way down), and it is repeated whenever the height above changes, so the same text
	// stays in view while the rest is worked out. Returns false when that section is not on the screen.
	domPlace(line) {
		try {
			const r = this.renderer();
			if (!r || !Array.isArray(r.sections) || !r.previewEl || !Number.isFinite(line)) {
				this.tr('cannot hold the line by the screen: renderer ' + (r ? 'has no sections list' : 'missing'));
				return false;
			}
			const pe = r.previewEl;
			const n = Math.floor(line);
			const a = line - n;
			let d = 0;
			let p = null;
			for (const s of r.sections) {
				if (d + s.lines <= n) {
					d += s.lines;
					continue;
				}
				p = s;
				break;
			}
			if (!p || !p.shown || !p.el || !(p.lines > 0)) {
				this.tr('cannot hold the line by the screen: its section ' + (!p ? 'was not found' : !p.shown ? 'is folded away' : 'has no element'));
				return false;
			}
			if (!p.el.isConnected) {
				// Obsidian keeps only the sections near the screen on the page. After a turn the one that holds the line can be far from
				// where the screen is (the heights above it are being worked out), so it is not on the page. Obsidian is asked to scroll to
				// the section (its own way of putting a section on the screen) and to attach the sections around that place; the line is
				// then placed inside it, in this same call when that worked.
				if (typeof r.getSectionTop !== 'function') {
					this.tr('cannot hold the line by the screen: its section is not on the page and Obsidian cannot place a section');
					return false;
				}
				const y0 = r.getSectionTop(p);
				if (!(y0 >= 0)) return false;
				if (Math.abs(pe.scrollTop - y0) > 0.5) this.setTop(r, y0);
				if (typeof r.updateVirtualDisplay === 'function') r.updateVirtualDisplay();
				if (!p.el.isConnected) {
					this.tr('cannot hold the line by the screen: its section is still not on the page after scrolling to it');
					return false;
				}
			}
			const base = pe.getBoundingClientRect().top - pe.scrollTop;
			const top = (el) => el.getBoundingClientRect().top - base;
			const h = p.el.offsetHeight;
			if (!(h > 0)) {
				this.tr('cannot hold the line by the screen: its section has no height');
				return false;
			}
			const g = n - d;
			const t0 = top(p.el);
			let per = h / p.lines;
			let y = null;
			let E = 0;
			for (const li of Array.from(p.el.querySelectorAll('li'))) {
				const M = parseInt(li.getAttribute('data-line'));
				if (!(M >= 0) || li.offsetParent === null) continue;
				if (M <= g) {
					E = M;
					y = li;
					per = 0;
				} else {
					const dl = M - E;
					if (dl > 0) per = (top(li) - (y ? top(y) : t0)) / dl;
					break;
				}
			}
			let pos;
			if (y) {
				if (per === 0) per = (t0 + h - top(y)) / (p.lines - E);
				pos = top(y) + per * (g - E + a);
			} else pos = t0 + per * (g + a);
			pos = Math.max(0, pos);
			if (Math.abs(pe.scrollTop - pos) > 0.5) this.setTop(r, pos);
			return true;
		} catch (e) {
			this.tr('cannot hold the line by the screen: ' + (e && e.message));
			return false;
		}
	}

	// ----- trace -----
	// Settings, Rotation fix, "Rotation trace". While it is on, each turn is recorded for about four seconds after the note is shown:
	// what arrived and when, where the note was, what put it there, and what moved it afterwards (Obsidian or this plugin). The report
	// has no note text and no file names, only sizes and positions.

	tr(msg) {
		const T = this.trc;
		if (!T) return;
		// the same message again and again (a call that keeps failing for a few frames) is one line with a count
		if (msg === T.prevMsg && T.lines.length) {
			T.prevN = (T.prevN || 1) + 1;
			T.lines[T.lines.length - 1] = T.prevLine + '  (x' + T.prevN + ', last at +' + Math.round(performance.now() - T.t0) + ' ms)';
			return;
		}
		if (T.lines.length >= 500) return;
		T.prevMsg = msg;
		T.prevN = 1;
		T.prevLine = '+' + String(Math.round(performance.now() - T.t0)).padStart(5, ' ') + ' ms  ' + msg;
		T.lines.push(T.prevLine);
	}

	traceState(label) {
		if (!this.trc) return;
		try {
			const view = this.app.workspace.getActiveViewOfType(MarkdownView);
			const r = this.renderer();
			const el = (r && r.previewEl) || this.noteBox();
			const gs = view && view.currentMode ? view.currentMode.getScroll() : null;
			this.tr(
				label +
					' | scrollTop ' +
					(el ? Math.round(el.scrollTop) : '-') +
					', content ' +
					(el ? el.scrollHeight : '-') +
					' x ' +
					(el ? el.clientHeight : '-') +
					', line ' +
					(gs === null || gs === undefined ? 'unknown' : Number(gs).toFixed(2)) +
					', Obsidian stored ' +
					(view ? String(view.scroll) : '-')
			);
		} catch (e) {
			/* nothing to report */
		}
	}

	traceBegin() {
		if (this.s.rgfTrace !== true) return;
		if (this.trc) this.traceEnd('another turn began');
		window.clearTimeout(this.trcEndTimer);
		const T = (this.trc = { t0: performance.now(), at: new Date(), lines: [], last: '', busy: null, lastRestore: '', raf: 0 });
		try {
			const view = this.app.workspace.getActiveViewOfType(MarkdownView);
			const r = this.renderer();
			const so = window.screen && window.screen.orientation;
			T.head = [
				'My Note Minimap ' + PLUGIN_VERSION + ' - rotation trace',
				'taken ' + T.at.toString(),
				'view: ' + (view && view.getMode ? view.getMode() : 'none') + (r && r.sections ? ', ' + r.sections.length + ' sections' : ''),
				'screen: ' + (so ? so.type : '?') + ', ' + window.innerWidth + ' x ' + window.innerHeight + ' css px, pixel ratio ' + window.devicePixelRatio,
				'settings: settle ' + this.settleMs() + ' ms, hide ' + (this.s.rgfHide !== false) + ', restore ' + (this.s.rgfRestore !== false),
				'agent: ' + String(navigator.userAgent).slice(0, 120),
				'note: a "frame" line is read at the start of a frame; a "guard" line right after it means the note was moved back before that frame was drawn',
			];
		} catch (e) {
			T.head = ['My Note Minimap ' + PLUGIN_VERSION + ' - rotation trace'];
		}
		this.traceWrap();
		this.traceFrame();
	}

	// Calls the reading view's renderer makes are noted with who made them: Obsidian or this plugin.
	traceWrap() {
		const r = this.renderer();
		if (!r) return;
		const self = this;
		const names = [];
		for (const name of ['applyScroll', 'applyScrollDelayed', 'onResize']) {
			if (typeof r[name] !== 'function' || Object.prototype.hasOwnProperty.call(r, name)) continue;
			const orig = r[name];
			r[name] = function (...a) {
				const who = self.ours ? 'plugin' : 'Obsidian';
				const ret = orig.apply(this, a);
				const nums = a.filter((x) => typeof x === 'number').map((x) => x.toFixed(2));
				self.tr('renderer.' + name + '(' + nums.join(', ') + ') by ' + who + (name === 'applyScroll' ? ' -> ' + String(ret) : ''));
				return ret;
			};
			names.push(name);
		}
		this.trcWrapped = { r, names };
	}

	traceUnwrap() {
		const w = this.trcWrapped;
		this.trcWrapped = null;
		if (!w) return;
		for (const n of w.names) delete w.r[n];
	}

	// One line each time something about the note changes between frames (what is about to be drawn).
	traceFrame() {
		const T = this.trc;
		if (!T) return;
		try {
			const view = this.app.workspace.getActiveViewOfType(MarkdownView);
			const r = this.renderer();
			const el = (r && r.previewEl) || this.noteBox();
			const gs = view && view.currentMode ? view.currentMode.getScroll() : null;
			const b = document.body;
			const shown = b.classList.contains('nm-rgf-freeze') ? 'hidden' : b.classList.contains('nm-rgf-reveal') ? 'fading in' : 'shown';
			const key = [el ? Math.round(el.scrollTop) : '-', el ? el.scrollHeight : '-', el ? el.clientHeight : '-', gs === null || gs === undefined ? 'unknown' : Number(gs).toFixed(2), view ? String(view.scroll) : '-', shown].join('|');
			if (key !== T.last) {
				T.last = key;
				const q = key.split('|');
				this.tr('frame: note ' + q[5] + ' | scrollTop ' + q[0] + ', content ' + q[1] + ' x ' + q[2] + ', line ' + q[3] + ', Obsidian stored ' + q[4]);
			}
		} catch (e) {
			/* keep going */
		}
		T.raf = window.requestAnimationFrame(() => this.traceFrame());
	}

	traceEnd(why) {
		const T = this.trc;
		if (!T) return;
		this.trc = null;
		window.clearTimeout(this.trcEndTimer);
		if (T.raf) window.cancelAnimationFrame(T.raf);
		this.traceUnwrap();
		const cut = T.lines.length >= 500 ? '\n(cut at 500 lines)' : '';
		// the last five turns are kept, newest first, so a turn that glitched can still be copied after others
		const text = (T.head || []).join('\n') + '\nended: ' + why + '\ncorrections made after the note was shown: ' + (T.fixes || 0) + '\n\n' + T.lines.join('\n') + cut + '\n';
		this.reports.unshift(text);
		if (this.reports.length > 5) this.reports.pop();
		this.lastReport = this.reports.map((t, i) => '===== turn ' + (i + 1) + ' of ' + this.reports.length + ' (1 = the latest) =====\n' + t).join('\n');
		this.lastReportAt = Date.now();
	}

	nudgeEditor() {
		this.app.workspace.iterateRootLeaves((leaf) => {
			const v = leaf.view;
			if (v instanceof MarkdownView) {
				try {
					if (v.editor && v.editor.cm) v.editor.cm.requestMeasure();
				} catch (e) {
					/* not an editor view */
				}
			}
		});
	}

	// ----- scroll snapshots -----

	onScroll() {
		if (this.rotating || this.snap || this.plugin.pinching()) return; // ignore scrolls the glitch (or a pinch) causes
		const t = Date.now();
		if (t - this.lastRec < 80) return;
		this.lastRec = t;
		this.record();
	}

	record(force) {
		if (this.rotating || (this.snap && !force)) return;
		const snap = this.liveSnapshot();
		if (!snap) return;
		this.history.push(snap);
		if (this.history.length > 12) this.history.shift();
	}

	liveSnapshot() {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view || !view.file) return null;
		try {
			const scroll = view.currentMode.getScroll();
			if (!Number.isFinite(scroll)) return null; // a reading view that is still working out its layout gives null: that is no position
			return { t: Date.now(), path: view.file.path, mode: view.getMode(), scroll };
		} catch (e) {
			return null;
		}
	}

	// The newest snapshot taken at least 150 ms before the turn began: anything later may already be disturbed.
	pickSnapshot(t0) {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view || !view.file) return null;
		let mode = '';
		try {
			mode = view.getMode();
		} catch (e) {
			return null;
		}
		// What Obsidian itself last stored for this note (it is written on every scroll, with no pause between them, and when a note is
		// opened at a saved place). Nothing has moved yet when a turn is first noticed, so this is the place the person left; the
		// recorded positions below are only as new as their last 80 ms pause.
		if (Number.isFinite(view.scroll)) return { t: Date.now(), path: view.file.path, mode, scroll: view.scroll };
		const h = this.history.filter((x) => x.path === view.file.path && x.mode === mode);
		for (let i = h.length - 1; i >= 0; i--) if (h[i].t <= t0 - 150) return h[i];
		if (h.length) return h[0];
		return this.liveSnapshot();
	}

	// Puts the line back. Returns false while that is not possible yet (a reading view still working out its layout), true otherwise.
	restore() {
		if (this.s.rgfRestore === false || !this.snap) return true;
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view || !view.file || view.file.path !== this.snap.path || view.getMode() !== this.snap.mode) return true;
		try {
			const cur = view.currentMode.getScroll();
			if (cur !== null && cur !== undefined && Math.abs(cur - this.snap.scroll) <= 0.25) {
				this.fixStored();
				return true;
			}
			const r = this.renderer();
			let ok = true;
			this.ours = true;
			try {
				if (r && typeof r.applyScroll === 'function') ok = r.applyScroll(this.snap.scroll) !== false; // it says whether it could
				else view.currentMode.applyScroll(this.snap.scroll);
			} finally {
				this.ours = false;
			}
			this.approx = false;
			if (!ok && r && this.domPlace(this.snap.scroll)) {
				ok = true; // held in place by the section that is on the screen; Obsidian's exact placing follows once its layout is done
				this.approx = true;
			}
			if (this.trc) {
				const sig = String(cur) + '>' + this.snap.scroll + ':' + ok + (this.approx ? ':held' : '');
				if (this.trc.lastRestore !== sig) {
					this.trc.lastRestore = sig;
					this.tr('putting the line back: now ' + (cur === null || cur === undefined ? 'unknown' : Number(cur).toFixed(2)) + ', target ' + this.snap.scroll.toFixed(2) + ', ' + (ok ? 'done' : 'could not yet'));
				}
			}
			this.fixStored();
			return ok;
		} catch (e) {
			return true; // the view is changing
		}
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Attachments (hidden until it is switched on)
//
// A sidebar view that lists every non-Markdown file in the vault as a collapsible folder tree, and (optionally) keeps
// those files out of the Files explorer. This part of the plugin is invisible by default: it has no settings, no
// command, no ribbon icon and no view. It is switched on and off by typing a command into the settings search:
//     / attachment(s) enable      then press the keyboard's search key
//     / attachment(s) disable
// While it is on, an "Attachments" section appears in the settings and the "Open Attachments" command works.
// While it is off, nothing of it can be found, the explorer shows every file again and open Attachments views close.
// ---------------------------------------------------------------------------------------------------------------

const ATT_VIEW_TYPE = 'my-note-minimap-attachments';
const ATT_BRIDGE_ID = 'nm-att-explorer-bridge'; // the style that keeps attachments out of sight until the explorer's own filter is on (see syncBridge)
const ATT_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// "/ attachment(s) enable", "/attachments disable", "/attachment enable": returns 'enable', 'disable' or null.
function parseAttachmentsCommand(raw) {
	const m = /^\s*\/\s*attachments?(?:\(s\))?\s+(enable|disable)\s*$/i.exec(String(raw || ''));
	return m ? m[1].toLowerCase() : null;
}

class AttachmentsFeature {
	constructor(plugin) {
		this.plugin = plugin;
		this.app = plugin.app;
		this.on = false;
		this.isReady = false;
		this.expanded = new Set();
		this.ignoredSet = new Set();
		this.hooked = new Map(); // Files explorer tree -> function that puts its filter back
		this.ribbon = null;
		this.cmdAdded = false;
	}

	get s() {
		return this.plugin.settings;
	}

	// The switch itself (the setting), as opposed to `on`, which is whether the parts are running.
	get enabled() {
		return !this.plugin._unloaded && this.s.attOn === true;
	}

	// Called once from onload: the view type and the command have to exist from the start (a view type cannot be
	// registered twice, and a saved layout may still hold a leaf of it). Both do nothing while the feature is off.
	register() {
		const p = this.plugin;
		try {
			p.registerView(ATT_VIEW_TYPE, (leaf) => new AttachmentsView(leaf, this));
			this.viewError = '';
		} catch (e) {
			this.viewError = e && e.message ? e.message : String(e);
			console.error('My Note Minimap: attachments view', e);
		}
		this.syncCommand();
		const refresh = debounce(() => {
			if (this.on) this.updateExplorerHiding();
		}, 300, true);
		// The refresh above waits 300 ms after the LAST layout change (and a phone sends many while a side bar opens or a tab changes), so a
		// Files explorer that had just come into being showed its attachments until then, and they were taken away when it came. An
		// explorer that is new is now hooked in the same moment it appears; the refresh stays as the safety net.
		const now = () => {
			if (this.on) this.hookNew();
		};
		p.registerEvent(this.app.vault.on('create', refresh));
		p.registerEvent(this.app.vault.on('rename', refresh));
		p.registerEvent(
			this.app.workspace.on('layout-change', () => {
				now();
				refresh();
			})
		);
		p.registerEvent(this.app.workspace.on('active-leaf-change', now));
	}

	ready() {
		this.isReady = true;
		this.sync();
	}

	// The command exists only while the feature is on. Obsidian's own lists of commands (the + menu on a phone, the toolbar)
	// show every command that exists without asking whether it is available, so a command that stays registered while the
	// feature is off still sits in them and only says "switched off" when it is tapped. A command pinned there is remembered by
	// Obsidian, and it comes back by itself when the feature is switched on again.
	syncCommand() {
		const p = this.plugin;
		const id = (p.manifest && p.manifest.id ? p.manifest.id : 'my-note-minimap') + ':open-attachments';
		if (this.enabled && !this.cmdAdded) {
			p.addCommand({
				id: 'open-attachments',
				name: 'Open Attachments',
				checkCallback: (checking) => {
					if (!this.enabled) return false;
					if (!checking) void this.activate();
					return true;
				},
			});
			this.cmdAdded = true;
		} else if (!this.enabled && this.cmdAdded) {
			try {
				const cmds = this.app.commands;
				if (cmds && typeof cmds.removeCommand === 'function') cmds.removeCommand(id);
				else if (cmds && cmds.commands) delete cmds.commands[id];
			} catch (e) {
				/* it stays, and only says that Attachments is off when tapped */
			}
			this.cmdAdded = false;
		}
	}

	// Starts or stops the parts to match the setting. Safe to call at any time.
	sync() {
		this.syncCommand();
		const want = this.isReady && this.enabled;
		if (want && !this.on) this.start();
		else if (!want && this.on) this.stop(true);
	}

	start() {
		this.on = true;
		this.expanded = new Set(Array.isArray(this.s.attExpanded) ? this.s.attExpanded : []);
		if (!this.ribbon) {
			try {
				this.ribbon = this.plugin.addRibbonIcon('paperclip', 'Open Attachments', () => void this.activate());
			} catch (e) {
				this.ribbon = null;
			}
		}
		this.updateExplorerHiding();
		void this.ensureLeaf();
	}

	// Once Attachments is on, its list is simply there: a tab in the left sidebar beside Files, with nothing to open. It is
	// only added if the layout does not hold one already (a saved layout keeps it), and without showing it or taking focus.
	async ensureLeaf() {
		if (this._ensuring || !this.on || this.viewError) return;
		this._ensuring = true;
		try {
			const ws = this.app.workspace;
			if (ws.getLeavesOfType(ATT_VIEW_TYPE).length) return;
			const leaf = ws.getLeftLeaf(false) || ws.getLeftLeaf(true);
			if (leaf) await leaf.setViewState({ type: ATT_VIEW_TYPE, active: false });
		} catch (e) {
			console.error('My Note Minimap: attachments tab', e);
		} finally {
			this._ensuring = false;
		}
	}

	// `close`: also close open Attachments views (switching off). On unload they are left in the layout.
	stop(close) {
		this.on = false;
		for (const undo of this.hooked.values()) {
			try {
				undo();
			} catch (e) {
				/* the explorer is gone */
			}
		}
		this.hooked.clear();
		this.removeBridge();
		if (this.hookFrame) {
			window.cancelAnimationFrame(this.hookFrame);
			this.hookFrame = 0;
		}
		if (this.ribbon) {
			try {
				this.ribbon.remove();
			} catch (e) {
				/* already gone */
			}
			this.ribbon = null;
		}
		if (close) {
			try {
				this.app.workspace.detachLeavesOfType(ATT_VIEW_TYPE);
			} catch (e) {
				/* nothing open */
			}
		}
	}

	save() {
		this.s.attExpanded = Array.from(this.expanded);
		this.plugin.saveDirty = true;
		this.plugin.saveSoon();
	}

	ignored() {
		return new Set(
			String(this.s.attIgnored || '')
				.split(/[\s,]+/)
				.map((x) => x.replace(/^\./, '').toLowerCase())
				.filter(Boolean)
		);
	}

	refreshViews() {
		for (const leaf of this.app.workspace.getLeavesOfType(ATT_VIEW_TYPE)) {
			if (leaf.view instanceof AttachmentsView) leaf.view.render();
		}
	}

	isAttachmentRow(item) {
		if (!this.on || !this.s.attHideInExplorer || !item || !(item.file instanceof TFile)) return false;
		const ext = item.file.extension.toLowerCase();
		return !!ext && ext !== 'md' && !this.ignoredSet.has(ext);
	}

	// Hooks every open Files explorer (once each) and re-applies its filter. The explorer's own filter is used so its
	// virtual scroller re-measures the rows (hiding them with plain CSS leaves it with stale heights and blank gaps).
	updateExplorerHiding() {
		this.ignoredSet = this.ignored();
		this.syncBridge();
		const alive = new Set();
		for (const leaf of this.app.workspace.getLeavesOfType('file-explorer')) {
			const tree = leaf.view && leaf.view.tree;
			if (!tree) continue; // a tab that has not been shown yet: there is nothing to hook until it is
			if (typeof tree.setSearchFilter !== 'function' || typeof tree.applySearchFilter !== 'function') {
				this.apiOk = false; // this Obsidian's explorer cannot be filtered: the style below would only leave gaps
				continue;
			}
			alive.add(tree);
			if (!this.hooked.has(tree)) this.hook(tree);
			tree.applySearchFilter();
		}
		// An explorer that was made again leaves its old tree behind: forget it (there is nothing left to put back).
		for (const tree of Array.from(this.hooked.keys())) if (!alive.has(tree)) this.hooked.delete(tree);
		if (this.apiOk === false) this.syncBridge();
	}

	// Hooks an explorer that has just come into being, now. Its view may be a moment behind its tab (the tree is made a little
	// after the view is put in place), so it is looked for again in the next few frames. Cheap: only trees not hooked yet are touched.
	hookNew(frame) {
		if (!this.on) return;
		let waiting = false;
		for (const leaf of this.app.workspace.getLeavesOfType('file-explorer')) {
			const tree = leaf.view && leaf.view.tree;
			if (!tree) {
				waiting = true;
				continue;
			}
			if (typeof tree.setSearchFilter !== 'function' || typeof tree.applySearchFilter !== 'function') continue;
			if (!this.hooked.has(tree)) this.hook(tree);
		}
		// Something is not there yet: look again in the next frame, five times at most (a tab that is never shown never gets a tree).
		if (waiting && !this.hookFrame && (frame || 0) < 5) {
			this.hookFrame = window.requestAnimationFrame(() => {
				this.hookFrame = 0;
				this.hookNew((frame || 0) + 1);
			});
		}
	}

	// The explorer's filter only comes into force when it is hooked, and a new explorer draws its rows before that. Until then (and
	// from then on, because it changes nothing) the rows of attachments are kept out of sight by a style: every row of a file that is
	// not a note carries the tag with its extension, which is what the style looks for, apart from the types left visible in Files.
	// The filter still does the real work (the scroller measures the rows again when it takes them out); the style only covers the
	// moment before it, so nothing is seen coming and going.
	bridgeCss() {
		const skip = Array.from(this.ignoredSet)
			.filter((e) => /^[a-z0-9_-]+$/.test(e))
			.map((e) => ':not([data-path$=".' + e + '" i])')
			.join('');
		return '.workspace-leaf-content[data-type="file-explorer"] .nav-file:has(> .nav-file-title' + skip + ' > .nav-file-tag:not(:empty)) { display: none !important; }';
	}

	syncBridge() {
		const want = this.on && !!this.s.attHideInExplorer && this.apiOk !== false;
		let el = document.getElementById(ATT_BRIDGE_ID);
		if (!want) {
			if (el) el.remove();
			return;
		}
		if (!el) {
			el = document.createElement('style');
			el.id = ATT_BRIDGE_ID;
			document.head.appendChild(el);
		}
		const css = this.bridgeCss();
		if (el.textContent !== css) el.textContent = css;
	}

	removeBridge() {
		const el = document.getElementById(ATT_BRIDGE_ID);
		if (el) el.remove();
	}

	hook(tree) {
		const original = tree.setSearchFilter; // the prototype's method
		let native = tree.filter || null; // e.g. the explorer's own search
		const wrap = (fn) => (item) => !this.isAttachmentRow(item) && (!fn || fn(item));
		tree.setSearchFilter = (fn) => {
			native = fn;
			original.call(tree, wrap(native));
		};
		original.call(tree, wrap(native));
		this.hooked.set(tree, () => {
			delete tree.setSearchFilter; // back to the prototype's method
			original.call(tree, native);
			if (typeof tree.applySearchFilter === 'function') tree.applySearchFilter();
		});
	}

	// Opens the Attachments view (in the left sidebar), or brings it forward if it is already open. Every step that can
	// fail says so in a notice, so a tap never does nothing without a word.
	async activate() {
		if (!this.enabled) {
			new Notice('Attachments are switched off.');
			return;
		}
		if (this.viewError) {
			new Notice('Attachments could not start: ' + this.viewError);
			return;
		}
		const ws = this.app.workspace;
		try {
			let leaf = ws.getLeavesOfType(ATT_VIEW_TYPE)[0] || null;
			if (leaf && typeof leaf.loadIfDeferred === 'function') await leaf.loadIfDeferred(); // tabs load lazily
			if (leaf && !(leaf.view instanceof AttachmentsView)) {
				leaf.detach(); // a stale tab that never became the view: start again
				leaf = null;
			}
			if (!leaf) {
				leaf = ws.getLeftLeaf(false) || ws.getLeftLeaf(true) || null;
				if (leaf) {
					await leaf.setViewState({ type: ATT_VIEW_TYPE, active: true });
				} else {
					leaf = ws.getLeaf('tab'); // no sidebar tab to be had: an ordinary tab
					await leaf.setViewState({ type: ATT_VIEW_TYPE, active: true });
				}
			}
			if (!(leaf.view instanceof AttachmentsView)) throw new Error('the view did not load');
			await ws.revealLeaf(leaf);
			ws.setActiveLeaf(leaf, { focus: false });
			if (Platform.isMobile && ws.leftSplit && ws.leftSplit.collapsed && typeof ws.leftSplit.expand === 'function') ws.leftSplit.expand();
		} catch (e) {
			console.error('My Note Minimap: open attachments', e);
			new Notice('Attachments could not open: ' + (e && e.message ? e.message : e));
		}
	}

	// Opens in Obsidian when it has a viewer for the type (images, SVG, PDF...), otherwise hands it to the system.
	async openAttachment(file) {
		const registry = this.app.viewRegistry;
		if (registry && registry.typeByExtension && registry.typeByExtension[file.extension.toLowerCase()]) {
			await this.app.workspace.getLeaf(false).openFile(file);
			if (Platform.isMobile && this.app.workspace.leftSplit) this.app.workspace.leftSplit.collapse();
		} else {
			this.openExternal(file);
		}
	}

	openExternal(file) {
		if (typeof this.app.openWithDefaultApp === 'function') this.app.openWithDefaultApp(file.path);
		else new Notice("Obsidian can't open ." + file.extension + ' files here.');
	}
}

class AttachmentsView extends ItemView {
	constructor(leaf, feature) {
		super(leaf);
		this.feature = feature;
		this.tree = null;
		this.query = '';
		this.words = [];
		this.sr = null;
		this.rows = new Map();
	}

	getViewType() {
		return ATT_VIEW_TYPE;
	}
	getDisplayText() {
		return 'Attachments';
	}
	getIcon() {
		return 'paperclip';
	}

	async onOpen() {
		// A leaf left in a saved layout while the feature is off closes itself.
		if (this.feature.s.attOn !== true) {
			window.setTimeout(() => this.leaf.detach(), 0);
			return;
		}
		const f = this.feature;
		const root = this.contentEl;
		root.empty();
		root.addClass('nm-att-view');

		// The same search bar as the settings page and the bookmarks list: a pill with a search icon, a result count and a
		// clear button, the accent outline with a faint glow on focus, matches marked, and the rows rising into place.
		const header = root.createDiv({ cls: 'nm-att-header' });
		const bar = header.createDiv({ cls: 'nm-sr nm-att-sr' });
		srNoSwipe(bar); // a sideways swipe here moves the cursor, it does not slide the sidebar
		const field = bar.createDiv({ cls: 'nm-sr-field' });
		setIcon(field.createSpan({ cls: 'nm-sr-icon' }), 'search');
		const input = field.createEl('input', {
			cls: 'nm-sr-input',
			type: 'text',
			attr: { placeholder: 'Filter attachments', 'aria-label': 'Filter attachments', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search' },
		});
		const count = field.createSpan({ cls: 'nm-sr-count', attr: { 'aria-live': 'polite' } });
		const clear = field.createEl('button', { cls: 'nm-sr-clear', attr: { type: 'button', 'aria-label': 'Clear filter' } });
		setIcon(clear, 'x');
		this.sr = { bar, input, count };
		const apply = () => {
			this.query = input.value.trim().toLowerCase();
			bar.toggleClass('has-value', input.value.length > 0);
			this.render(true);
			if (this.tree) this.tree.scrollTop = 0;
		};
		input.addEventListener('input', apply);
		clear.addEventListener('click', () => {
			srPulse(field);
			input.value = '';
			apply();
			input.focus();
		});
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Escape' && input.value) {
				e.preventDefault();
				e.stopPropagation(); // clears the filter first
				srPulse(field);
				input.value = '';
				apply();
			} else if (e.key === 'Enter') {
				e.preventDefault();
				input.blur(); // puts the keyboard away so the list can be scrolled
			}
		});
		if (!prefersReducedMotion() && bar.animate) {
			bar.animate([{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 320, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' });
		}
		// While the box has focus, touching anything outside it (the view switcher at the bottom, the list, a button) lets go
		// of the focus first. Otherwise the box stays focused behind the scenes, and whatever opens and closes next (the
		// switcher's menu, the sidebar) hands the focus back to it and the keyboard comes up again.
		const away = (e) => {
			if (document.activeElement !== input) return;
			const t = e && e.target;
			if (t && bar.contains(t)) return; // inside the bar (typing, clear button): keep the focus
			input.blur();
		};
		this.registerDomEvent(document, 'pointerdown', away, true);
		// The keyboard put away with the back gesture: the box lets go of the focus (see srLetGoWithKeyboard).
		const offKb = srLetGoWithKeyboard((el) => el === input);
		this.register(offKb);
		// Another tab coming forward, or the sidebar closing, also puts the keyboard away.
		this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => {
			if (leaf !== this.leaf && document.activeElement === input) input.blur();
		}));
		this.button(header, 'chevrons-up-down', 'Expand all', () => {
			const all = [];
			this.collect(this.build(this.app.vault.getRoot()), all);
			f.expanded = new Set(all);
			f.save();
			this.render();
		});
		this.button(header, 'chevrons-down-up', 'Collapse all', () => {
			f.expanded.clear();
			f.save();
			this.render();
		});

		this.tree = root.createDiv({ cls: 'nm-att-tree' });

		const refresh = debounce(() => this.render(), 300, true);
		this.registerEvent(this.app.vault.on('create', refresh));
		this.registerEvent(this.app.vault.on('delete', refresh));
		this.registerEvent(this.app.vault.on('rename', refresh));
		this.registerEvent(this.app.workspace.on('file-open', () => this.highlight()));

		this.render();
	}

	render(animate) {
		if (!this.tree) return;
		this.tree.empty();
		this.rows.clear();
		this.words = this.query.split(/\s+/).filter(Boolean);
		const root = this.build(this.app.vault.getRoot());
		if (this.sr) this.sr.count.setText(this.words.length ? (root.count === 1 ? '1 result' : root.count + ' results') : '');
		if (root.count === 0) {
			if (!this.query) {
				this.tree.createDiv({ cls: 'nm-att-empty', text: 'No attachments in this vault.' });
				return;
			}
			const empty = this.tree.createDiv({ cls: 'nm-sr-empty' });
			const art = empty.createDiv({ cls: 'nm-sr-empty-art' });
			const gi = typeof obsidian.getIcon === 'function' ? obsidian.getIcon('search-x') : null;
			setIcon(art, gi ? 'search-x' : 'search');
			empty.createDiv({ cls: 'nm-sr-empty-title', text: 'No attachments match \u201c' + this.query + '\u201d' });
			empty.createDiv({ cls: 'nm-sr-empty-hint', text: 'Try a shorter or different word.' });
			if (animate) srEmptyIn(empty);
			return;
		}
		this.renderChildren(this.tree, root);
		this.highlight();
		// Rows rise into place one after another after a change (a short, single motion, never a loop).
		if (animate) srRise(Array.from(this.tree.children));
	}

	// Folder tree of non-Markdown files, pruned by the filter and the settings.
	build(folder) {
		const ignored = this.feature.ignored();
		const q = this.query;
		const words = this.words || [];
		const b = { folder, branches: [], files: [], count: 0 };
		for (const c of folder.children) {
			if (c.name.startsWith('.')) continue;
			if (c instanceof TFolder) {
				const sub = this.build(c);
				if (sub.count > 0 || (!q && this.feature.s.attHideEmpty === false)) b.branches.push(sub);
			} else if (c instanceof TFile) {
				const ext = c.extension.toLowerCase();
				if (ext === 'md' || ignored.has(ext)) continue;
				if (words.length) {
					const low = c.name.toLowerCase();
					if (!words.every((w) => low.includes(w))) continue;
				}
				b.files.push(c);
			}
		}
		b.branches.sort((x, y) => ATT_COLLATOR.compare(x.folder.name, y.folder.name));
		b.files.sort((x, y) => ATT_COLLATOR.compare(x.name, y.name));
		b.count = b.files.length + b.branches.reduce((n, s) => n + s.count, 0);
		return b;
	}

	collect(b, out) {
		for (const s of b.branches) {
			out.push(s.folder.path);
			this.collect(s, out);
		}
	}

	renderChildren(parent, b) {
		for (const sub of b.branches) this.renderFolder(parent, sub);
		for (const f of b.files) this.renderFile(parent, f);
	}

	renderFolder(parent, b) {
		const f = this.feature;
		const path = b.folder.path;
		const open = !!this.query || f.expanded.has(path); // filtering opens everything
		const wrap = parent.createDiv({ cls: 'nm-att-folder' + (open ? ' is-expanded' : '') });
		const row = wrap.createDiv({ cls: 'nm-att-row nm-att-folder-row is-clickable' });
		setIcon(row.createSpan({ cls: 'nm-att-chevron' }), 'chevron-right');
		row.createSpan({ cls: 'nm-att-name', text: b.folder.name });
		row.createSpan({ cls: 'nm-att-count', text: String(b.count) });
		const kids = wrap.createDiv({ cls: 'nm-att-children' });

		let built = false;
		const draw = () => {
			if (built) return;
			built = true;
			this.renderChildren(kids, b); // children are only drawn once the folder is opened
			this.highlight();
		};
		if (open) draw();

		row.addEventListener('click', () => {
			if (this.query) return;
			const expand = !wrap.hasClass('is-expanded');
			wrap.toggleClass('is-expanded', expand);
			if (expand) {
				draw();
				f.expanded.add(path);
			} else {
				f.expanded.delete(path);
			}
			f.save();
		});
		row.addEventListener('contextmenu', (e) => this.menu(e, b.folder));
	}

	renderFile(parent, file) {
		const row = parent.createDiv({ cls: 'nm-att-row nm-att-file-row is-clickable' });
		row.createSpan({ cls: 'nm-att-chevron' }); // spacer so names line up with folder names
		const nameEl = row.createSpan({ cls: 'nm-att-name', text: file.basename });
		markWords(nameEl, this.words);
		if (file.extension) row.createSpan({ cls: 'nm-att-badge', text: file.extension });
		row.addEventListener('click', () => void this.feature.openAttachment(file));
		row.addEventListener('contextmenu', (e) => this.menu(e, file));
		this.rows.set(file.path, row);
	}

	highlight() {
		const af = this.app.workspace.getActiveFile();
		const active = af ? af.path : undefined;
		this.rows.forEach((row, path) => row.toggleClass('is-active', path === active));
	}

	menu(e, file) {
		e.preventDefault();
		const menu = new Menu();
		if (file instanceof TFile) {
			menu.addItem((i) => i.setTitle('Open in default app').setIcon('external-link').onClick(() => this.feature.openExternal(file)));
		}
		// Lets Obsidian (and other plugins) add the usual rename / delete / move items.
		this.app.workspace.trigger('file-menu', menu, file, 'file-explorer-context-menu');
		menu.showAtMouseEvent(e);
	}

	button(parent, icon, label, fn) {
		const b = parent.createDiv({ cls: 'clickable-icon', attr: { 'aria-label': label } });
		setIcon(b, icon);
		b.addEventListener('click', fn);
	}
}

class NoteMinimapPlugin extends Plugin {
	// Adds or removes the style tag that hides Obsidian's native scrollbar, following the setting.
	applyNativeScrollbar() {
		const on = !this._unloaded && this.settings.hideNativeScrollbar !== false;
		let el = document.getElementById(NATIVE_SCROLLBAR_STYLE_ID);
		if (!on) {
			if (el) el.remove();
			return;
		}
		if (!el) {
			el = document.createElement('style');
			el.id = NATIVE_SCROLLBAR_STYLE_ID;
			document.head.appendChild(el);
		}
		if (el.textContent !== NATIVE_SCROLLBAR_CSS) el.textContent = NATIVE_SCROLLBAR_CSS;
	}

	async onload() {
		if (obsidianTooOld()) {
			// Nothing is started: no listeners, no styles. Only the settings page, which says what to do.
			this.tooOld = true;
			this.addSettingTab(new TooOldSettingTab(this.app, this));
			new Notice('My Note Minimap ' + PLUGIN_VERSION + ' needs Obsidian ' + MIN_OBSIDIAN + ' or newer (this is ' + obsidian.apiVersion + '). Update Obsidian, or install an older version of the plugin. It is switched off until then.', 12000);
			return;
		}
		const saved = (await this.loadData()) || {};
		this.settings = Object.assign({}, DEFAULTS, saved);
		// Own copy: the default array is shared, and adding an exclusion would otherwise change the default itself.
		this.settings.exclusions = Array.isArray(saved.exclusions) ? saved.exclusions.slice() : [];
		// Page bookmarks: an own list (the default array is shared), keeping only entries that are complete.
		this.settings.bookmarks = (Array.isArray(saved.bookmarks) ? saved.bookmarks : []).filter((b) => b && typeof b.path === 'string' && typeof b.name === 'string' && typeof b.line === 'number').map((b) => {
			if (typeof b.del !== 'number') delete b.del;
			return b;
		});
		this.settings.bookmarksOn = this.settings.bookmarksOn !== false;
		// Attachments: off unless it was switched on; an own list of open folders (the default array is shared).
		this.settings.attOn = this.settings.attOn === true;
		this.settings.attExpanded = Array.isArray(saved.attExpanded) ? saved.attExpanded.filter((x) => typeof x === 'string') : [];
		this.settings.attIgnored = typeof this.settings.attIgnored === 'string' ? this.settings.attIgnored : DEFAULTS.attIgnored;
		this.settings.attHideEmpty = this.settings.attHideEmpty !== false;
		this.settings.attHideInExplorer = this.settings.attHideInExplorer !== false;
		if (!Number.isFinite(Number(this.settings.bookmarkKeepDays)) || Number(this.settings.bookmarkKeepDays) < 0) this.settings.bookmarkKeepDays = DEFAULTS.bookmarkKeepDays;
		// v2 raised the default touch sizes; upgrade anyone still on the old defaults.
		if ((saved.ver || 1) < 2) {
			if (saved.hitWidth === 44) this.settings.hitWidth = DEFAULTS.hitWidth;
			if (saved.arrowSize === 24) this.settings.arrowSize = DEFAULTS.arrowSize;
		}
		// v3: a slightly longer, softer default glide.
		if ((saved.ver || 1) < 3 && saved.smoothMs === 280) this.settings.smoothMs = DEFAULTS.smoothMs;
		// v4: margins default to "automatic" (sized for each device). Untouched zeros become automatic;
		// anything you set yourself is kept.
		if ((saved.ver || 1) < 4) {
			for (const k of ['insetTop', 'insetBottom', 'insetEdge']) if (saved[k] === 0) this.settings[k] = null;
		}
		// v5: bar width defaults to "automatic" (14, scaled gently per device). The old fixed
		// defaults (18, or 14 saved as a number) become automatic; any other value you chose is kept.
		if ((saved.ver || 1) < 5 && (saved.thumbWidth === 18 || saved.thumbWidth === 14)) this.settings.thumbWidth = null;
		// v6: a gentler default hold speed. Every dropped frame (heavy maths, callouts) shows as a skip as
		// big as one frame of travel, so a slower hold hides them. The old default becomes the new one;
		// any other value you chose is kept.
		if ((saved.ver || 1) < 6 && saved.holdSpeed === 1200) this.settings.holdSpeed = DEFAULTS.holdSpeed;
		// v9: the hold speed is now one the eye can follow (about 8 degrees of view per second on a phone held at
		// reading distance). The old default of 800 px/s crossed a whole screen in a second, which blurs.
		if ((saved.ver || 1) < 9 && saved.holdSpeed === 800) this.settings.holdSpeed = DEFAULTS.holdSpeed;
		// v10: the two older hold helpers (draw ahead, lighter screen) are one setting (holdLite). It stays on if
		// either was on; the old key is dropped.
		if ((saved.ver || 1) < 10) this.settings.holdLite = saved.holdLite !== false || saved.predraw === true;
		// v11: the default hold speed is 200 px/s, a calmer pace still. The old default of 320 becomes the new one;
		// any other value you chose is kept.
		if ((saved.ver || 1) < 11 && saved.holdSpeed === 320) this.settings.holdSpeed = DEFAULTS.holdSpeed;
		delete this.settings.predraw;
		delete this.settings.pageIndicator; // removed feature: clear the leftover key
		delete this.settings.fullscreen; // removed feature: clear the leftover key
		delete this.settings.doubleTapHeading; // removed feature: clear the leftover key
		// The bubble's 'words', 'heading' and 'percent' styles were removed: the bubble always shows the page number, and the buzz counts pages.
		delete this.settings.pageShows; // removed setting: clear the leftover key
		delete this.settings.pageHapticsBy; // removed setting: clear the leftover key
		if (this.settings.trackIdle !== 'stay') this.settings.trackIdle = 'fade';
		if (this.settings.arrowTap !== 'heading') this.settings.arrowTap = 'step';
		// v12: the arrow buttons are taller (36 -> 52 px), so a single tap lands easily. The old default becomes the
		// new one; any other size you chose is kept.
		if ((saved.ver || 1) < 12 && saved.arrowSize === 36) this.settings.arrowSize = DEFAULTS.arrowSize;
		// v13: the minimap fills the space between the header and the bottom bar, like the scrollbar. The old
		// defaults (5 % down, 60 % tall) become the new ones; anything you set yourself is kept.
		if ((saved.ver || 1) < 13) {
			if (saved.top === 5) this.settings.top = DEFAULTS.top;
			if (saved.height === 60) this.settings.height = DEFAULTS.height;
		}
		// Full Screen Guard (experimental): off unless it was switched on, and every value kept inside its range.
		this.settings.zoomOn = this.settings.zoomOn === true;
		this.settings.zoomPerNote = this.settings.zoomPerNote === true;
		this.settings.zoomShow = this.settings.zoomShow !== false;
		this.settings.zoomSvg = this.settings.zoomSvg !== false;
		this.settings.zoomMin = Math.max(25, Math.min(100, Math.round(Number(this.settings.zoomMin)) || DEFAULTS.zoomMin));
		this.settings.zoomMax = Math.max(100, Math.min(500, Math.round(Number(this.settings.zoomMax)) || DEFAULTS.zoomMax));
		this.settings.zoomPct = Math.max(this.settings.zoomMin, Math.min(this.settings.zoomMax, Math.round(Number(this.settings.zoomPct)) || 100));
		const zn = this.settings.zoomNotes;
		this.settings.zoomNotes = {};
		if (zn && typeof zn === 'object') {
			for (const k of Object.keys(zn).slice(-500)) {
				const v = Math.round(Number(zn[k]));
				if (typeof k === 'string' && v >= 25 && v <= 500 && v !== 100) this.settings.zoomNotes[k] = v;
			}
		}
		this.settings.searchFind = this.settings.searchFind === true;
		delete this.settings.findStyle; // an old switch for the Find bar look: the look is always on now
		delete this.settings.hideOnMobile; // an old switch that turned the minimap off on phones and tablets: removed, so a saved "on" cannot hide it
		this.settings.taOn = this.settings.taOn === true;
		this.settings.taWrap = this.settings.taWrap !== false;
		this.settings.taPill = this.settings.taPill !== false;
		if (this.settings.taTabButton !== 'fraction') this.settings.taTabButton = 'current';
		this.settings.taBuzz = this.settings.taBuzz === true;
		this.settings.taDebug = this.settings.taDebug === true;
		this.settings.fsgEnabled = this.settings.fsgEnabled === true;
		this.settings.fsgForce = this.settings.fsgForce !== false;
		this.settings.fsgKeepAuto = this.settings.fsgKeepAuto !== false;
		if (!FSG_CAMERA_EDGES.includes(this.settings.fsgCameraEdge)) this.settings.fsgCameraEdge = DEFAULTS.fsgCameraEdge;
		this.settings.fsgAuto = this.settings.fsgAuto !== false;
		{
			const fl = this.settings.fsgLearned;
			const num = (v) => Math.max(0, Math.min(160, Math.round((Number(v) || 0) * 10) / 10));
			this.settings.fsgLearned = { top: num(fl && fl.top), side: num(fl && fl.side), tried: !!(fl && fl.tried), fails: Math.max(0, Math.min(3, Math.round(Number(fl && fl.fails) || 0))) };
		}
		this.settings.fsgPadding = Math.min(120, Math.max(0, Math.round(Number(this.settings.fsgPadding) || 0)));
		// Rotation fix: on unless it was switched off, and the delay kept inside its range.
		this.settings.rgfEnabled = this.settings.rgfEnabled !== false;
		this.settings.rgfHide = this.settings.rgfHide !== false;
		this.settings.rgfRestore = this.settings.rgfRestore !== false;
		this.settings.rgfSettleMs = Math.min(400, Math.max(80, Math.round(Number(this.settings.rgfSettleMs)) || DEFAULTS.rgfSettleMs));
		this.settings.ver = 13;
		this.states = new Map();
		this._unloaded = false;
		this.applyNativeScrollbar();
		this._refreshQueued = false;
		this.saveDirty = false;
		this.saveSoon = debounce(() => this.flushSave(), 400, true);
		this.barsHidden = false;
		this.barsTimer = null;
		this.buttons = new Map(); // view -> header button

		this.addSettingTab(new MinimapSettingTab(this.app, this));

		// Full Screen Guard (experimental, off by default): does nothing at all until it is switched on in the settings.
		this.guard = new FullScreenGuard(this);
		this.app.workspace.onLayoutReady(() => this.guard.ready());

		// Page bookmarks: long-press the search button. Nothing is listening while the setting is off.
		this.bookmarks = new PageBookmarks(this);
		this.app.workspace.onLayoutReady(() => this.bookmarks.ready());

		// Attachments: invisible until it is switched on from the settings search. Nothing runs while it is off.
		this.attachments = new AttachmentsFeature(this);
		this.attachments.register();
		this.app.workspace.onLayoutReady(() => this.attachments.ready());

		// The window's height with no keyboard in it, for the pop-ups that move up out of the keyboard's way (KeyboardLift).
		if (Platform.isMobile) {
			kbRememberView();
			this.registerDomEvent(window, 'resize', kbRememberView);
			this.registerDomEvent(window, 'orientationchange', () => {
				KB_VIEW.full = 0; // forget it; it is read again once the turn has settled
				window.setTimeout(kbRememberView, 450);
			});
		}

		// Rotation fix: one clean relayout when the phone turns. On by default; nothing listens on desktop or while it is off.
		this.rotationFix = new RotationFix(this);
		this.app.workspace.onLayoutReady(() => this.rotationFix.ready());

		// Note zoom: pinch a note to change its text size. Nothing is listening while the setting is off (it is off by default).
		this.noteZoom = new NoteZoom(this);
		this.app.workspace.onLayoutReady(() => this.noteZoom.ready());
		this.addCommand({ id: 'note-zoom-in', name: 'Zoom note in', callback: () => this.noteZoom.step(ZOOM_STEP) });
		this.addCommand({ id: 'note-zoom-out', name: 'Zoom note out', callback: () => this.noteZoom.step(-ZOOM_STEP) });
		this.addCommand({ id: 'note-zoom-reset', name: 'Reset note zoom', callback: () => this.noteZoom.step(0, 100) });

		// Search button opens Find: a tap on the bottom bar's search button searches the note. Off by default.
		this.searchFind = new SearchFind(this);
		this.app.workspace.onLayoutReady(() => this.searchFind.ready());
		this.nativeNav = new NativeNav(this);
		this.menuFit = new MenuFit(this);
		this.nativeHeader = new NativeHeader(this);
		this.app.workspace.onLayoutReady(() => this.nativeHeader.start());
		this.applyHeaderSync();
		this.app.workspace.onLayoutReady(() => this.menuFit.start());
		this.app.workspace.onLayoutReady(() => this.nativeNav.ready());

		// The Find bar's look (the search bars' animations on Obsidian's own bar).
		this.findStyle = new FindStyle(this);
		this.app.workspace.onLayoutReady(() => this.findStyle.ready());
		// The Outline's search box: the same animations and look, without the pill.
		this.outlineSearch = new OutlineSearch(this);
		this.app.workspace.onLayoutReady(() => this.outlineSearch.ready());
		// The Files explorer's highlighted rows inside a folder leave room for the folder's line (the rules are in the style sheet).
		document.body.classList.add('nm-explorer-line');

		// Tab arrows: the bottom bar's arrows switch tabs. Nothing is listening while the setting is off (it is off by default).
		this.tabArrows = new TabArrows(this);
		this.app.workspace.onLayoutReady(() => this.tabArrows.ready());
		// With Tab arrows off, a pop-up still says which tab you are on (see TabIndicator).
		this.tabIndicator = new TabIndicator(this);
		this.app.workspace.onLayoutReady(() => this.tabIndicator.ready());
		this.addCommand({
			id: 'bookmark-this-page',
			name: 'Bookmark this page',
			callback: () => {
				if (this.settings.bookmarksOn === false) {
					new Notice('Page bookmarks are off. Turn them on in Settings > My Note Minimap.');
					return;
				}
				const here = this.bookmarks.here();
				if (!here) {
					new Notice('Open a note first.');
					return;
				}
				this.bookmarks.save(here, this.bookmarks.findSame(here));
			},
		});
		this.addCommand({
			id: 'show-page-bookmarks',
			name: 'Show page bookmarks',
			callback: () => {
				if (this.settings.bookmarksOn === false) {
					new Notice('Page bookmarks are off. Turn them on in Settings > My Note Minimap.');
					return;
				}
				this.bookmarks.open();
			},
		});
		this.addCommand({
			id: 'toggle-forced-full-screen',
			name: 'Toggle forced full screen (experimental)',
			callback: async () => {
				if (this.settings.fsgEnabled !== true) {
					new Notice('Full Screen Guard is off. Turn it on under Settings > My Note Minimap > Experimental first.');
					return;
				}
				this.settings.fsgForce = !this.settings.fsgForce;
				await this.saveSettings();
				new Notice(this.settings.fsgForce ? 'Full screen is forced on.' : 'Full screen is no longer forced.');
			},
		});

		// Several workspace events usually fire together for one action (opening a note, switching
		// pane). Run one refresh after they have all fired instead of one per event.
		const refresh = () => this.queueRefresh();
		// Typing only needs the minimap lines (or the thumb size) refreshed, not every setting re-applied.
		// Fast rendering waits a little longer after you stop typing, so a burst of edits costs one rebuild.
		const refreshSoonNormal = debounce(() => this.refreshContent(), 300, true);
		// Fast rendering: the minimap follows the note almost at once. The first change schedules one rebuild a few
		// milliseconds later, and every change that arrives before it runs is picked up by that same rebuild, so typing
		// never queues more than one. How long it waits depends on what the last rebuild cost (see contentDelay), so a
		// short note is redrawn within a frame or two while a very long one still backs off, as the old 0.8 s wait did.
		const refreshSoonFast = () => {
			if (this._contentT) return;
			this._contentT = window.setTimeout(() => {
				this._contentT = null;
				if (!this._unloaded) this.refreshContent();
			}, this.contentDelay());
		};
		const refreshSoon = () => (this.settings.fastRender ? refreshSoonFast() : refreshSoonNormal());

		this.registerEvent(this.app.workspace.on('layout-change', refresh));
		this.registerEvent(this.app.workspace.on('active-leaf-change', () => {
			this.setBars(false);
			refresh();
		}));
		this.registerEvent(this.app.workspace.on('file-open', () => {
			this.setBars(false);
			refresh();
			this.warmSoon();
		}));
		this.installLoadBoost();
		this.installStartPrep();
		// Only the note that was edited needs its minimap text re-read. The vault event covers changes
		// that do not come from typing (sync, another app, the same note open in a second pane).
		this.registerEvent(this.app.workspace.on('editor-change', (editor, info) => {
			if (!this.needsEditRefresh()) return;
			this.markDirty(info);
			refreshSoon();
		}));
		this.registerEvent(this.app.vault.on('modify', (file) => {
			if (!this.needsEditRefresh()) return;
			if (this.markDirtyFile(file && file.path)) refreshSoon();
		}));
		// A theme or colour-scheme change: the canvas minimap has to pick up the new text colour.
		this.registerEvent(this.app.workspace.on('css-change', () => {
			this._mapText = null;
			this._pal = null;
			this._coCache = null;
			this._mmAuto = null;
			for (const st of this.states.values()) {
				st.mapDirty = true;
				st.renderKey = null; // re-apply the colours the strip hands to its bars
			}
			this.queueRefresh();
		}));
		this.app.workspace.onLayoutReady(() => {
			refresh();
			this.warmSoon();
		});

		// Ask for the screen's refresh rate once, on a phone or tablet, as soon as the workspace is up.
		// Keep the pull-down Quick Action off, quietly, so the "configure" pop-up does not come back on a swipe down.
		this.addCommand({
			id: 'check-update',
			name: 'Check for updates',
			callback: async () => {
				const r = await this.checkForUpdate();
				if (r === 'available') new Notice('My Note Minimap ' + this._update.version + ' is available. Install it from the plugin settings.');
				else if (r === 'current') new Notice('My Note Minimap is up to date (' + this.installedVersion() + ').');
				else if (r === 'error') new Notice('My Note Minimap: ' + (this._updMsg || 'could not check for updates.'));
			},
		});
		// Automatic check: a few seconds after start-up, at most once a day, and only a notice, never an install.
		this.app.workspace.onLayoutReady(() => {
			if (!this.settings.autoUpdate) return;
			if (Date.now() - (this.settings.lastUpdateCheck || 0) < UPDATE_EVERY_MS) return;
			this._updTimer = window.setTimeout(async () => {
				this._updTimer = null;
				if (this._unloaded || !this.settings.autoUpdate) return;
				if ((await this.checkForUpdate()) === 'available' && !this._unloaded) {
					new Notice('My Note Minimap ' + this._update.version + ' is available. Install it from the plugin settings.', 8000);
				}
			}, 8000);
		});
		this.addCommand({ id: 'pull-nothing', name: 'Do nothing (pull-down action)', callback: () => {} });
		this.addCommand({
			id: 'open-setup',
			name: 'Open setup (refresh rate and full screen)',
			callback: () => new RefreshRateModal(this.app, this, null, false, Platform.isMobileApp).open(),
		});
		this.app.workspace.onLayoutReady(() => this.keepQuickActionOff());
		this.blockPullDown();
		this.app.workspace.onLayoutReady(() => {
			this.prepBars();
			if (!Platform.isMobile || this.settings.refreshAsked) return;
			this._askTimer = window.setTimeout(() => {
				this._askTimer = null;
				if (!this._unloaded && !this.settings.refreshAsked) new RefreshRateModal(this.app, this, null, true, true).open();
			}, 250);
		});

		// Settings are written to disk shortly after the last change; make sure none is lost.
		this.registerDomEvent(document, 'visibilitychange', () => {
			if (document.visibilityState === 'hidden') this.flushSave();
			else this.keepQuickActionOff();
		});
		// Only a rotation (or a fold / unfold) changes the safe areas, so only that re-measures. Other
		// resizes, like dragging the window or the on-screen keyboard opening, are followed by each
		// strip's own ResizeObserver; re-measuring and re-styling everything for them just made typing
		// on a phone stutter.
		this._screenKey = this.screenKey();
		// When the keyboard last moved: a change in the note's height just after it is the keyboard (see kbGlide).
		for (const ev of ['keyboardWillShow', 'keyboardDidShow', 'keyboardWillHide', 'keyboardDidHide']) {
			this.registerDomEvent(window, ev, () => {
				this.kbT = performance.now();
			});
		}
		// A rotation makes Obsidian redraw the whole reading view at once; nothing may be held back from it.
		this.registerDomEvent(window, 'resize', () => {
			for (const st of this.states.values()) if (st.rgOn) this.ungateRender(st);
			this._pageQuiet = performance.now() + 700; // the note being laid out again is not a scroll
		});
		this.registerDomEvent(window, 'resize', debounce(() => {
			const key = this.screenKey();
			if (key === this._screenKey) return;
			this._screenKey = key;
			this._safe = null;
			this.refreshAll();
		}, 250, true));
	}

	// Whether an edit needs any work at all. The scrollbar style never reads the note's text, and its thumb
	// follows the note's height through a ResizeObserver, so typing costs it nothing here. (Switching style
	// clears the stored text, so a minimap built later always starts from the current note.) Only a note
	// where the observed content element could not be found still needs the light refresh.
	needsEditRefresh() {
		if (this.settings.style !== 'scrollbar') return true;
		for (const st of this.states.values()) if (!st.roContent) return true;
		return false;
	}

	screenKey() {
		const type = screen.orientation && screen.orientation.type;
		return (type || '') + '|' + (screen.width || 0) + 'x' + (screen.height || 0);
	}

	// The text of this note changed: its minimap has to be rebuilt. With no way to tell which note it
	// was (an embedded editor, say) every strip is marked.
	markDirty(info) {
		const st = info ? this.states.get(info) : null;
		if (st) return this.flagText(st);
		for (const s of this.states.values()) this.flagText(s);
	}

	flagText(st) {
		st.textDirty = true;
		st.pending = true;
	}

	markDirtyFile(path) {
		let hit = false;
		if (!path) return hit;
		for (const s of this.states.values()) {
			if (s.file && s.file.path === path) {
				this.flagText(s);
				hit = true;
			}
		}
		return hit;
	}

	// Workspace events, setting changes and resizes all land here: one refresh runs per tick,
	// however many of them fire together (a slider drag used to refresh on every pixel).
	queueRefresh() {
		this._recheckN = 0; // something happened (a tab switch, a layout change, a file opening): the checks after it start afresh
		if (this._refreshQueued) return;
		this._refreshQueued = true;
		queueMicrotask(() => {
			this._refreshQueued = false;
			if (!this._unloaded) this.refreshAll();
		});
	}

	// Setting changes wait for the next frame instead, so a slider dragged faster than the screen
	// refreshes still costs one restyle per frame, not one per input event.
	queueFrameRefresh() {
		if (this._refreshQueued || this._frameQueued) return;
		if (document.hidden) return this.queueRefresh(); // no frames are drawn while hidden
		this._frameQueued = true;
		requestAnimationFrame(() => {
			this._frameQueued = false;
			if (!this._unloaded) this.refreshAll();
		});
	}

	// ---- Per-device defaults -------------------------------------------------
	// Sized from the screen, tuned so a 411 x 868 phone gets top 88, bottom 60, edge 2:
	// room for the floating header above and the bottom bar below. Phones with notches or
	// rounded corners get at least their safe-area insets on top of that.

	// Called by the Full Screen Guard when the space it holds clear changed: measure the margins again, as after a rotation.
	guardInsetsChanged() {
		this._safe = null;
		this._mmAuto = null;
		if (this._guardT) return;
		this._guardT = window.setTimeout(() => {
			this._guardT = null;
			if (!this._unloaded) this.refreshAll();
		}, 120);
	}

	readSafeInsets() {
		const out = { top: 0, bottom: 0, left: 0, right: 0 };
		try {
			const el = document.body.createDiv();
			el.style.cssText =
				'position:fixed;visibility:hidden;pointer-events:none;padding:var(--safe-area-inset-top,env(safe-area-inset-top,0px)) var(--safe-area-inset-right,env(safe-area-inset-right,0px)) var(--safe-area-inset-bottom,env(safe-area-inset-bottom,0px)) var(--safe-area-inset-left,env(safe-area-inset-left,0px))';
			const cs = getComputedStyle(el);
			out.top = parseFloat(cs.paddingTop) || 0;
			out.right = parseFloat(cs.paddingRight) || 0;
			out.bottom = parseFloat(cs.paddingBottom) || 0;
			out.left = parseFloat(cs.paddingLeft) || 0;
			el.remove();
			// Full Screen Guard (experimental) holds extra space clear on the camera's edge; env() cannot see it, so add it here.
			const held = this.guard && this.guard.reserved();
			if (held && held.side in out) out[held.side] = Math.max(out[held.side], held.value);
		} catch (e) {
			/* keep zeros */
		}
		return out;
	}

	device() {
		if (!Platform.isMobile) return DESKTOP_INSETS;
		if (!this._safe) {
			this._safe = this.readSafeInsets();
			this._dev = null;
		}
		if (this._dev && this._devSide === this.settings.side) return this._dev;
		const even = (n) => Math.round(n / 2) * 2;
		const safe = this._safe;
		// The long side of the screen in CSS px, so it is the same in portrait and landscape.
		const long = Math.max(screen.width || 0, screen.height || 0);
		const H = long >= 480 ? long : 868;
		let top = even(Math.max(64, H * 0.1014));
		let bottom = even(Math.max(40, H * 0.0691));
		top = Math.max(top, even(safe.top + 60));
		bottom = Math.max(bottom, even(safe.bottom + 36));
		const sideInset = this.settings.side === 'left' ? safe.left : safe.right;
		this._devSide = this.settings.side;
		this._dev = { insetTop: top, insetBottom: bottom, insetEdge: Math.max(2, Math.ceil(sideInset)) };
		return this._dev;
	}

	// Visible bar width: your own value, or the automatic one. Automatic is 14 px, scaled by the
	// screen's long side relative to a 868 px phone and held to 0.85x - 1.2x (about 12 - 17 px),
	// so it adapts per device without ever getting thin or chunky. Desktop stays at 14.
	barWidth() {
		const v = this.settings.thumbWidth;
		if (typeof v === 'number') return v;
		if (!Platform.isMobile) return 14;
		const long = Math.max(screen.width || 0, screen.height || 0);
		const scale = long >= 480 ? Math.min(1.2, Math.max(0.85, long / 868)) : 1;
		return Math.round(14 * scale);
	}

	// Width of the touch column: your setting, but never narrower than the bar needs.
	touchWidth() {
		return Math.max(this.settings.hitWidth, this.barWidth() + 6);
	}

	// The margin actually in use: your own value, or this device's automatic one.
	inset(key) {
		const v = this.settings[key];
		if (typeof v === 'number') return v;
		if (key === 'mapEdge') return Platform.isMobile ? Math.max(this.device().insetEdge, MAP_EDGE) : 6;
		if (key === 'mapTop') return this.minimapAuto().top;
		if (key === 'mapBottom') return this.minimapAuto().bottom;
		// The scrollbar and its arrows keep clear of the header and the bottom bar the same way the minimap does: never less than
		// the device's own margin, and more where the bars (floating over the note in Obsidian 1.16) are measured to need it.
		if ((key === 'insetTop' || key === 'insetBottom') && Platform.isMobile) {
			const m = this.minimapAuto();
			return Math.max(this.device()[key], key === 'insetTop' ? m.top : m.bottom);
		}
		return this.device()[key];
	}

	// The minimap's own top and bottom margins when you have not set them: measured on this device and never less than
	// the device's set margins, so they scale with it. The top clears the header where it floats over the note, the bottom clears the bottom bar (its
	// height plus the gap it floats above the screen edge), and each gets a little air that grows with the screen's
	// height. The bars slide away while you scroll, so the largest reading seen for this window size is kept.
	minimapAuto() {
		const key = window.innerWidth + 'x' + window.innerHeight;
		let c = this._mmAuto;
		if (!c || c.key !== key) c = this._mmAuto = { key, head: 0, nav: 0, seen: false, at: -1e9 };
		const now = performance.now();
		// Reading where things are forces the page to lay itself out, and this is asked on every refresh, so it is
		// measured at most a few times a second (the bars only change when they slide, which takes longer than that).
		if (now - c.at > 250) {
			c.at = now;
			this.measureBars(c);
		}
		const air = Math.max(8, Math.min(18, Math.round(window.innerHeight * 0.013)));
		const dev = this.device();
		const phone = Platform.isMobile;
		const top = c.head > 0 ? c.head + air : c.seen || !phone ? air : dev.insetTop;
		const bottom = c.nav > 0 ? c.nav + air : phone ? dev.insetBottom : air;
		// On a phone the measuring can come up short (the bars slide away while you scroll, or a theme floats them
		// differently), which let the strip run under the header and the bottom bar. So the device's own set margins
		// (see device(): they scale with the screen) are the least it ever keeps; a larger measured one still wins.
		return { top: phone ? Math.max(top, dev.insetTop) : top, bottom: phone ? Math.max(bottom, dev.insetBottom) : bottom };
	}

	// What a CSS length (made of Obsidian's variables) comes to in px: a hidden element is given it as its height.
	probeBarSpace(len) {
		try {
			let el = this._probeEl;
			if (!el || !el.isConnected) {
				el = this._probeEl = document.body.createDiv();
				el.setAttribute('aria-hidden', 'true');
				el.style.cssText = 'position:fixed;left:0;top:0;width:0;visibility:hidden;pointer-events:none;';
			}
			el.style.height = len;
			return el.offsetHeight || 0;
		} catch (e) {
			return 0;
		}
	}

	measureBars(c) {
		try {
			const view = this.app.workspace.getActiveViewOfType(MarkdownView);
			const root = view && view.containerEl;
			const hd = root && root.querySelector('.view-header');
			const ct = root && root.querySelector('.view-content');
			if (hd && ct && hd.offsetHeight) {
				const ov = hd.getBoundingClientRect().bottom - ct.getBoundingClientRect().top;
				if (ov > c.head) c.head = Math.ceil(ov);
				c.seen = true;
			}
			// Obsidian's own numbers for the bars (they hold while the bars are slid away, and before they are drawn): the header
			// with the gap above it, and the bottom bar with the gap below it. Only on phones for the header (on a tablet it sits
			// in the page's flow), and not when the bottom bar is a rail at the side.
			const b = document.body;
			if (Platform.isPhone && b.classList.contains('is-floating-nav')) {
				const h = this.probeBarSpace('calc(var(--view-header-top-offset, var(--safe-area-inset-top, 0px)) + var(--view-header-height, 0px))');
				if (h > c.head && h < window.innerHeight / 3) c.head = Math.ceil(h);
			}
			if (!b.classList.contains('has-native-bar') && document.querySelector('.mobile-navbar')) {
				const n = this.probeBarSpace('calc(var(--navbar-bottom-offset, 0px) + var(--navbar-height, 0px))');
				if (n > c.nav && n < window.innerHeight / 3) c.nav = Math.ceil(n);
			}
			const nav = document.querySelector('.mobile-navbar');
			if (nav && nav.offsetHeight) {
				const cl = window.innerHeight - nav.getBoundingClientRect().top;
				if (cl > 0 && cl < window.innerHeight / 2 && cl > c.nav) c.nav = Math.ceil(cl);
			}
		} catch (e) {
			/* keep what was measured */
		}
	}

	// ---- Updates ----
	// Looks at the latest GitHub release. Returns 'available', 'current' or 'error' and leaves the details in
	// this._updState / this._update / this._updMsg for the settings page to show.
	// The version of the code that is running right now. It is a constant inside main.js, so nothing is read from disk.
	installedVersion() {
		return PLUGIN_VERSION;
	}

	// One GET to the GitHub API. The time in the address stops a phone from handing back an old, cached answer.
	async apiGet(path) {
		const res = await requestUrl({
			url: 'https://api.github.com/repos/' + UPDATE_REPO + path + (path.includes('?') ? '&' : '?') + '_=' + Date.now(),
			headers: { Accept: 'application/vnd.github+json', 'Cache-Control': 'no-cache' },
		});
		return res.json;
	}

	// Finds the newest version on GitHub. It looks at every release (not only the one GitHub marks "latest", which can
	// lag behind) and at the tags, so a version still shows up when it was tagged but never published as a release.
	async checkForUpdate() {
		if (this._updBusy) return this._updState;
		this._updBusy = true;
		this._updState = 'checking';
		this._updMsg = '';
		try {
			const [rels, tags] = await Promise.allSettled([this.apiGet('/releases?per_page=30'), this.apiGet('/tags?per_page=50')]);
			if (rels.status === 'rejected' && tags.status === 'rejected') throw rels.reason;
			let best = null;
			const consider = (tag, release) => {
				const m = /^v?(\d+\.\d+\.\d+)/.exec(String(tag || ''));
				if (!m) return;
				const newer = !best || cmpVer(m[1], best.version) > 0;
				const sameButRelease = best && cmpVer(m[1], best.version) === 0 && release && !best.release;
				if (newer || sameButRelease) best = { version: m[1], tag: String(tag), release: release || null };
			};
			if (rels.status === 'fulfilled' && Array.isArray(rels.value)) for (const r of rels.value) if (r && !r.draft) consider(r.tag_name, r);
			if (tags.status === 'fulfilled' && Array.isArray(tags.value)) for (const t of tags.value) if (t) consider(t.name, null);
			if (!best) throw new Error('No version was found on GitHub.');
			this.settings.lastUpdateCheck = Date.now();
			this.saveDirty = true;
			this.saveSoon();
			if (cmpVer(best.version, this.installedVersion()) > 0) {
				this._update = { version: best.version, tag: best.tag, assets: best.release && Array.isArray(best.release.assets) ? best.release.assets : [] };
				this._updState = 'available';
			} else {
				this._update = null;
				this._updState = 'current';
			}
		} catch (e) {
			this._updState = 'error';
			this._updMsg =
				e && e.message && e.message.startsWith('No version') ? e.message
				: e && e.status === 404 ? 'No release was found on GitHub.'
				: e && e.status === 403 ? 'GitHub is limiting requests right now. Try again in a few minutes.'
				: 'Could not reach GitHub. Check your connection and try again.';
		}
		this._updBusy = false;
		return this._updState;
	}

	// Downloads the three release files, checks them, writes them over the installed ones and reloads the plugin.
	// Nothing is written unless all three downloaded and look right, so a failed download leaves the old version alone.
	async installUpdate() {
		const u = this._update;
		if (!u || this._updBusy) return;
		this._updBusy = true;
		this._updState = 'installing';
		this._updMsg = '';
		try {
			const get = async (name) => {
				const a = u.assets.find((x) => x.name === name);
				const urls = [];
				if (a && a.browser_download_url) urls.push(a.browser_download_url);
				urls.push('https://raw.githubusercontent.com/' + UPDATE_REPO + '/' + encodeURIComponent(u.tag || u.version) + '/' + name);
				for (const url of urls) {
					try {
						const r = await requestUrl({ url });
						if (r.text) return r.text;
					} catch (e) {
						/* try the next place */
					}
				}
				throw new Error('Could not download ' + name + '.');
			};
			const [js, manifestTxt, css] = await Promise.all([get('main.js'), get('manifest.json'), get('styles.css')]);
			let man;
			try {
				man = JSON.parse(manifestTxt);
			} catch (e) {
				throw new Error('The downloaded manifest is not valid.');
			}
			if (man.id !== this.manifest.id || man.version !== u.version) throw new Error('The release files do not match its version.');
			if (js.length < 1000 || !js.includes('NoteMinimapPlugin')) throw new Error('The downloaded main.js looks incomplete.');
			if (!js.includes("const PLUGIN_VERSION = '" + u.version + "'")) throw new Error('The downloaded main.js is not version ' + u.version + '.');
			if (css.length < 200 || !css.includes('.note-minimap')) throw new Error('The downloaded styles.css looks incomplete.');
			const ad = this.app.vault.adapter;
			const dir = this.manifest.dir;
			await ad.write(dir + '/styles.css', css);
			await ad.write(dir + '/manifest.json', manifestTxt);
			await ad.write(dir + '/main.js', js); // last, so the code only changes once everything else is in place
		} catch (e) {
			this._updBusy = false;
			this._updState = 'error';
			this._updMsg = (e && e.message) || 'The update failed.';
			return;
		}
		this._updBusy = false;
		this.flushSave();
		new Notice('My Note Minimap updated to ' + u.version + '. Reloading the plugin…');
		const plugins = this.app.plugins;
		const id = this.manifest.id;
		window.setTimeout(async () => {
			try {
				await plugins.disablePlugin(id);
				await plugins.enablePlugin(id);
			} catch (e) {
				new Notice('Updated. Restart Obsidian to finish.');
			}
		}, 400);
	}

	onunload() {
		if (this.tooOld) return;
		this._unloaded = true;
		if (this._guardT) clearTimeout(this._guardT);
		this._guardT = null;
		if (this.guard) this.guard.stop();
		if (this.bookmarks) this.bookmarks.stop();
		if (this.attachments) this.attachments.stop(false);
		if (this.tabArrows) this.tabArrows.stop();
		if (this.tabIndicator) this.tabIndicator.stop();
		if (this.nativeNav) this.nativeNav.stop();
		if (this.menuFit) this.menuFit.stop();
		if (this.nativeHeader) this.nativeHeader.stop();
		if (this.searchFind) this.searchFind.stop();
		if (this.findStyle) this.findStyle.stop();
		if (this.outlineSearch) this.outlineSearch.stop();
		document.body.classList.remove('nm-explorer-line');
		if (this.noteZoom) this.noteZoom.stop();
		if (this.rotationFix) this.rotationFix.stop();
		this.applyHeaderSync(); // _unloaded is set: takes the class off
		this.applyNativeScrollbar();
		this.removeStartHook();
		for (const st of this.states.values()) this.ungateRender(st, true);
		this.untimePlans();
		this._unloaded = true;
		this.uninstallLoadBoost();
		if (this._askTimer) clearTimeout(this._askTimer);
		if (this._updTimer) clearTimeout(this._updTimer);
		if (this._contentT) clearTimeout(this._contentT);
		this._contentT = null;
		this.flushSave();
		this.clearToast();
		for (const view of Array.from(this.states.keys())) this.detach(view);
		this.clearButtons();
		this.applyButtonColor();
		this.releaseBars();
		if (this._probeEl) this._probeEl.remove();
		this._probeEl = null;
	}

	// ---- Top header / bottom bar: slide away going down, glide back going up ----
	// Obsidian hides these bars while you scroll. When the strip scrolls the note, we drive
	// the same thing ourselves and give it a proper transition, so it eases instead of popping.

	// True while two fingers are zooming a note. The scrollbar, the page bubble and their helpers sit still meanwhile (the note is
	// being re-laid-out and scrolled by the zoom itself, which is not a scroll to follow or to buzz for), and catch up once, together,
	// when the fingers lift (afterPinch).
	pinching() {
		return !!(this.noteZoom && this.noteZoom.g);
	}

	afterPinch() {
		this._pageQuiet = performance.now() + 900; // the reflow is not a scroll: no bubble, no buzz
		for (const st of this.states.values()) {
			if (st.dead) continue;
			st.mx = null;
			st.rect = null;
			st.pageGeo = null;
			st.pageVDirty = true;
			st.cvDirty = true;
			if (!st.running) this.updateViewport(st);
		}
	}

	setBars(hidden) {
		if (this.barsTimer) {
			clearTimeout(this.barsTimer);
			this.barsTimer = null;
		}
		if (this.barsHidden === hidden) return;
		this.barsHidden = hidden;
		// The slide is a CSS transition (barsMs long, 0.45 s by default). Draw ahead can block the page for a long frame,
		// so it stays out of the way until the slide is over (see cruiseTick); a stalled frame in the middle of the
		// slide reads as a snap.
		this._barsMoveUntil = performance.now() + this.barsMs() + 70;
		document.body.toggleClass('nm-bars-hidden', hidden);
		if (this.settings.diagnostics) this.probeBars(hidden);
	}

	// Length of the bars' slide, kept inside sane limits.
	barsMs() {
		const v = Number(this.settings.barsMs);
		return Math.min(900, Math.max(120, isFinite(v) && v > 0 ? v : 450));
	}

	// Puts the chosen speed and style of the bars' slide on the body, where the stylesheet reads them.
	// With Obsidian 1.16's Native interface, Android slides the header's buttons and the page slides the note's title, and
	// the two run on separate clocks. Obsidian's own timing for the page's part (0.2 s fade, 0.3 s slide) is not Android's,
	// so the title could land before the buttons. This sets one length and one delay for the title, adjustable in settings
	// until the two move as one. Nothing here touches the bar itself.
	applyHeaderSync() {
		const b = document.body;
		if (this._unloaded || !Platform.isMobile) {
			b.classList.remove('nm-hdr-sync');
			b.style.removeProperty('--nm-hdr-ms');
			b.style.removeProperty('--nm-hdr-delay');
			return;
		}
		const num = (v, d, lo, hi) => {
			const n = Number(v);
			return Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : d));
		};
		b.classList.add('nm-hdr-sync');
		b.style.setProperty('--nm-hdr-ms', num(this.settings.nativeHdrMs, 380, 100, 900) + 'ms');
		b.style.setProperty('--nm-hdr-delay', num(this.settings.nativeHdrDelay, 0, 0, 400) + 'ms');
	}

	applyBarsLook() {
		const b = document.body;
		b.style.setProperty('--nm-bars-ms', this.barsMs() + 'ms');
		b.toggleClass('nm-bars-slide-only', this.settings.barsStyle === 'slide');
		b.toggleClass('nm-bars-fade-only', this.settings.barsStyle === 'fade');
	}

	// True while the bars are away or still moving.
	barsBusy() {
		return !!this.barsHidden || performance.now() < (this._barsMoveUntil || 0);
	}

	// Scroll diagnostics only: what the header really does in the moments after a slide starts. If something other than
	// this plugin hides or moves it (a theme, Obsidian itself), the numbers show it: a transform that is already at
	// its end after two frames, or an inline style / extra class on the header, means the slide never got to play.
	probeBars(hidden) {
		const hdr = document.querySelector('.workspace-leaf.mod-active .view-header') || document.querySelector('.view-header');
		if (!hdr) return;
		const probe = { hidden, t0: performance.now(), s: [], cls: hdr.className.replace(/\s+/g, ' ').trim(), style: hdr.getAttribute('style') || '' };
		this._barsProbe = probe;
		const read = () => {
			const c = getComputedStyle(hdr);
			const m = c.transform.match(/matrix\(([^)]+)\)/);
			probe.s.push(Math.round(performance.now() - probe.t0) + 'ms ' + (m ? Math.round(parseFloat(m[1].split(',')[5])) : 0) + 'px/' + c.opacity);
		};
		requestAnimationFrame(() => requestAnimationFrame(read));
		setTimeout(read, 120);
		setTimeout(read, 300);
	}

	// ---- Faster loading (the loading half of Settings > Faster loading and smoother holding) ----
	// How Obsidian opens a note (read from its app.js): the note view asks the vault to READ the file on every open,
	// which always goes out through the native bridge to the phone's storage, even when Obsidian already holds that
	// exact text in memory (the cachedRead copy it keeps for notes up to 64 KB, dropped the moment the file changes).
	// It then hands the text to BOTH the editor and the reading view, so a note opened in the editor also has its whole
	// reading view parsed and drawn, hidden, and again when you switch to it. Three changes here, all undone on unload:
	//   1. A note whose text is already in memory is opened from memory. Bigger notes (up to 1.5 MB) get a small copy
	//      of their own, checked against the file's time and size, and dropped on any change.
	//   2. While the editor is showing, the hidden reading view is not filled in. Obsidian fills it in itself when you
	//      switch to it (setMode always sets the text again), so nothing is lost.
	//   3. Soon after a note opens and the phone is idle, the notes it links to and your recent notes are read ahead into
	//      memory, and the editor draws the stretch just below the screen, so the first scroll does not stall.
	// If anything here misbehaves, it switches itself off for the session and Obsidian carries on as usual.
	installLoadBoost() {
		if (this._boost || !this.settings.holdLite || this._boostBad) return;
		const plugin = this;
		const vault = this.app.vault;
		const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
		const boost = {};
		this._bstat = this._bstat || { memory: 0, disk: 0, big: 0, deferred: 0, warmed: 0, drew: 0 };
		this._big = new Map(); // path -> { text, key } where key is the file's time and size when it was read
		this._guard = false;
		this._lastTouch = 0;
		this._warmId = 0;
		try {
			// 1. Open from memory.
			if (typeof vault.read === 'function' && typeof vault.cachedRead === 'function') {
				const origRead = vault.read;
				const origCached = vault.cachedRead;
				boost.ownRead = hasOwn(vault, 'read');
				boost.origRead = origRead;
				vault.read = function (file) {
					if (plugin._guard) {
						plugin._bstat.disk++; // cachedRead found nothing: a real read
						return origRead.call(this, file);
					}
					if (!plugin.boostFile(file)) return origRead.call(this, file);
					const kept = plugin.bigGet(file);
					if (kept !== null) {
						plugin._bstat.big++;
						return Promise.resolve(kept);
					}
					let p;
					plugin._guard = true; // cachedRead calls read() when it has nothing; let that one through
					const before = plugin._bstat.disk;
					try {
						p = origCached.call(this, file);
					} finally {
						plugin._guard = false;
					}
					if (plugin._bstat.disk === before) plugin._bstat.memory++;
					const size = file.stat.size;
					const small = plugin.app.vault.cacheLimit || 65536; // Obsidian keeps notes up to this size itself
					const key = plugin.statKey(file);
					return p.then((text) => {
						if (typeof text !== 'string') return text;
						if (size > small && size <= 1572864 && plugin.statKey(file) === key && !file.saving) plugin.bigPut(file, text, key);
						return text;
					});
				};
			}
			// 2. Leave the hidden reading view for later.
			const proto = MarkdownView && MarkdownView.prototype;
			if (proto && typeof proto.setViewData === 'function') {
				const origSet = proto.setViewData;
				boost.ownSet = hasOwn(proto, 'setViewData');
				boost.origSet = origSet;
				proto.setViewData = function (data, clear) {
					let undo = null;
					try {
						if (clear && plugin._boost && !plugin._boostBad && plugin.settings.holdLite) {
							const pm = this.modes && this.modes.preview;
							if (pm && this.currentMode && this.currentMode !== pm && typeof pm.clear === 'function') {
								const own = hasOwn(pm, 'set');
								const prev = pm.set;
								pm.set = function (text, fresh) {
									if (fresh) this.clear(); // what the reading view does first; the text itself waits
									plugin._bstat.deferred++;
								};
								undo = () => {
									if (own) pm.set = prev;
									else delete pm.set;
								};
							}
						}
					} catch (e) {
						plugin._boostBad = true;
						undo = null;
					}
					try {
						return origSet.call(this, data, clear);
					} finally {
						if (undo) {
							try {
								undo();
							} catch (e) {
								plugin._boostBad = true;
							}
						}
					}
				};
			}
			this._boost = boost;
			boost.wrapRead = boost.origRead ? vault.read : null;
			boost.wrapSet = boost.origSet ? MarkdownView.prototype.setViewData : null;
			// Any change to a note drops our own copy of it.
			const drop = (f, old) => {
				if (f && f.path) this._big.delete(f.path);
				if (typeof old === 'string') this._big.delete(old);
			};
			this._boostEvents = [
				vault.on('modify', drop),
				vault.on('delete', drop),
				vault.on('rename', drop),
			];
			for (const ref of this._boostEvents) this.registerEvent(ref);
			this._touchOn = () => {
				this._lastTouch = performance.now();
			};
			document.addEventListener('touchstart', this._touchOn, { passive: true, capture: true });
			document.addEventListener('wheel', this._touchOn, { passive: true, capture: true });
		} catch (err) {
			console.error('My Note Minimap: faster loading could not start', err);
			this._boost = boost;
			this._boostBad = true;
			this.uninstallLoadBoost();
		}
	}

	uninstallLoadBoost() {
		const boost = this._boost;
		this._boost = null;
		this._warmId = (this._warmId || 0) + 1;
		if (this._warmTimer) clearTimeout(this._warmTimer);
		if (this._warmEdTimer) clearTimeout(this._warmEdTimer);
		this._warmTimer = this._warmEdTimer = null;
		if (this._touchOn) {
			document.removeEventListener('touchstart', this._touchOn, { capture: true });
			document.removeEventListener('wheel', this._touchOn, { capture: true });
			this._touchOn = null;
		}
		if (this._boostEvents) {
			for (const ref of this._boostEvents) {
				try {
					this.app.vault.offref(ref);
				} catch (e) {}
			}
			this._boostEvents = null;
		}
		if (this._big) this._big.clear();
		if (!boost) return;
		try {
			// (wrapRead / wrapSet are unset only when starting up failed half way: then both are put back as before.)
			if (boost.origRead && (boost.wrapRead === undefined || this.app.vault.read === boost.wrapRead)) {
				if (boost.ownRead) this.app.vault.read = boost.origRead;
				else delete this.app.vault.read;
			}
			if (boost.origSet && (boost.wrapSet === undefined || MarkdownView.prototype.setViewData === boost.wrapSet)) {
				if (boost.ownSet) MarkdownView.prototype.setViewData = boost.origSet;
				else delete MarkdownView.prototype.setViewData;
			}
		} catch (e) {
			console.error('My Note Minimap: could not put loading back', e);
		}
	}

	// Which notes the faster loading may touch: ordinary notes that are not being written right now.
	boostFile(file) {
		return !!this._boost && !this._boostBad && this.settings.holdLite && !!file && file.extension === 'md' && !file.saving && !!file.stat;
	}

	statKey(file) {
		const s = file.stat;
		return s ? s.mtime + ':' + s.ctime + ':' + s.size : '';
	}

	bigGet(file) {
		const e = this._big && this._big.get(file.path);
		if (!e) return null;
		if (e.key !== this.statKey(file) || file.saving) {
			this._big.delete(file.path);
			return null;
		}
		this._big.delete(file.path); // most recently used goes to the back
		this._big.set(file.path, e);
		return e.text;
	}

	bigPut(file, text, key) {
		if (!this._big) return;
		this._big.delete(file.path);
		this._big.set(file.path, { text, key });
		while (this._big.size > 3) this._big.delete(this._big.keys().next().value);
	}

	// A note just opened. Once the phone has been quiet for a moment: read ahead the notes it links to and your recent
	// ones, then let the editor draw the stretch just below the screen.
	warmSoon() {
		if (!this._boost || this._boostBad || this._unloaded) return;
		this._warmId++;
		if (this._warmTimer) clearTimeout(this._warmTimer);
		if (this._warmEdTimer) clearTimeout(this._warmEdTimer);
		const id = this._warmId;
		this._warmTimer = window.setTimeout(() => this.warmReads(id), 700);
		this._warmEdTimer = window.setTimeout(() => this.warmEditor(id, 0), 450);
	}

	warmQuiet(id) {
		return (
			id === this._warmId &&
			this._boost &&
			!this._boostBad &&
			!this._unloaded &&
			this.settings.holdLite &&
			!this._lite &&
			document.visibilityState !== 'hidden' &&
			performance.now() - this._lastTouch > 700
		);
	}

	warmReads(id) {
		this._warmTimer = null;
		if (!this.warmQuiet(id)) return;
		try {
			const app = this.app;
			const active = app.workspace.getActiveFile();
			if (!active) return;
			const paths = [];
			const links = app.metadataCache.resolvedLinks && app.metadataCache.resolvedLinks[active.path];
			if (links) paths.push(...Object.keys(links).sort((a, b) => links[b] - links[a]).slice(0, 6));
			const recent = app.workspace.getLastOpenFiles ? app.workspace.getLastOpenFiles() : [];
			for (const p of recent.slice(0, 5)) if (!paths.includes(p)) paths.push(p);
			const files = [];
			for (const p of paths) {
				const f = app.vault.getAbstractFileByPath(p);
				if (f && f !== active && f.extension === 'md' && f.stat && f.stat.size <= 1572864) files.push(f);
				if (files.length >= 8) break;
			}
			const next = () => {
				if (!this.warmQuiet(id)) return;
				const f = files.shift();
				if (!f) return;
				const again = () => {
					this._bstat.warmed++;
					this._warmTimer = window.setTimeout(next, 150);
				};
				try {
					app.vault.read(f).then(again, again); // goes through our read: kept in memory for the next open
				} catch (e) {
					again();
				}
			};
			next();
		} catch (err) {
			this._boostBad = true;
			console.error('My Note Minimap: read-ahead switched off', err);
		}
	}

	warmEditor(id, pass) {
		this._warmEdTimer = null;
		if (!this.warmQuiet(id)) return;
		try {
			const view = this.app.workspace.getActiveViewOfType(MarkdownView);
			const st = view && this.states.get(view);
			const sc = st && st.scroller;
			if (st && st.boundMode === 'preview' && view) {
				this.prepPreview(view, 600);
				return;
			}
			if (!sc || !sc.isConnected || st.cmBad || st.boundMode === 'preview' || performance.now() < (this._barsMoveUntil || 0)) return;
			st.peekWait = 0;
			const y = sc.scrollTop;
			if (this.drawAhead(st, y, 1, sc.clientHeight)) {
				sc.scrollTop = y; // straight back, before anything is painted
				this._bstat.drew++;
				if (!st.cmBad && st.peekWait < 30 && pass < 2) {
					this._warmEdTimer = window.setTimeout(() => this.warmEditor(id, pass + 1), 220);
				}
			}
		} catch (err) {
			this._boostBad = true;
			console.error('My Note Minimap: editor draw-ahead switched off', err);
		}
	}

	// ---- Getting ready while Obsidian starts (Settings > Get ready while Obsidian starts) ----
	// How Obsidian starts (read from its app.js): it shows the last note you had open in a stand-in view on top of
	// everything (the loading screen), then loads the plugins, the vault, the cache and the workspace underneath, and
	// only when workspace.loadLayout() has finished does it take the stand-in away. The plugin's usual warm-ups
	// (onLayoutReady, a note opening) only start after that, so the first scroll or the first slide of the bars paid
	// for work that could have been done behind the loading screen. So: while loading, loadLayout is wrapped, and when
	// it finishes (the real notes are built, still hidden) we do that work first, with a hard time limit, and only then
	// let Obsidian take the loading screen away. Nothing here changes what is shown; it only moves work earlier.
	installStartPrep() {
		if (!this.settings.startPrep || this._prepHook || this._prepDone) return;
		const ws = this.app.workspace;
		if (ws.layoutReady === true) {
			// Switched on later: nothing is hidden behind a loading screen now, so prepare quietly in the background.
			this._prepTimer = window.setTimeout(() => {
				this._prepTimer = null;
				this.startPrep();
			}, 400);
			return;
		}
		if (typeof ws.loadLayout !== 'function') return;
		const plugin = this;
		const orig = ws.loadLayout;
		this._prepHook = { orig, own: Object.prototype.hasOwnProperty.call(ws, 'loadLayout') };
		ws.loadLayout = async function (...args) {
			let out;
			try {
				out = await orig.apply(this, args);
			} finally {
				plugin.removeStartHook();
			}
			try {
				if (Platform.isMobile) {
					// The loading screen is still up; wait (at most the time limit, plus a little) for the work.
					await Promise.race([plugin.startPrep(), new Promise((r) => window.setTimeout(r, 1200))]);
				} else {
					plugin.startPrep();
				}
			} catch (err) {
				console.error('My Note Minimap: start-up preparation failed', err);
			}
			return out;
		};
		this._prepHook.wrap = ws.loadLayout;
	}

	removeStartHook() {
		if (this._prepTimer) clearTimeout(this._prepTimer);
		this._prepTimer = null;
		const h = this._prepHook;
		if (!h) return;
		this._prepHook = null;
		try {
			if (this.app.workspace.loadLayout !== h.wrap) return; // wrapped again since: ours passes through
			if (h.own) this.app.workspace.loadLayout = h.orig;
			else delete this.app.workspace.loadLayout;
		} catch (e) {}
	}

	async startPrep() {
		if (this._prepDone || this._unloaded || !this.settings.startPrep) return;
		this._prepDone = true;
		const t0 = performance.now();
		const stat = (this._pstat = { ms: 0, math: false, code: false, reading: 0, editor: 0, frames: false });
		const budget = Platform.isMobile ? 900 : 600;
		const left = () => Math.max(0, budget - (performance.now() - t0));
		const within = (p, ms) =>
			Promise.race([Promise.resolve(p).catch(() => {}), new Promise((r) => window.setTimeout(r, Math.max(0, ms)))]);
		try {
			// The header and bottom bar get their own graphics layers now, not on the first slide.
			this.prepBars();

			// Things Obsidian loads the first time a note needs them: maths and code colouring. Only if an open note
			// has some (a note's text is not known yet: assume it does), so a vault without them pays nothing.
			const open = this.app.workspace.getLeavesOfType('markdown').map((l) => l.view).filter((v) => v instanceof MarkdownView && v.file);
			const texts = open.map((v) => (typeof v.data === 'string' ? v.data : null));
			const anyMath = texts.some((t) => t === null || t.includes('$'));
			const anyCode = texts.some((t) => t === null || t.includes('```'));
			const libs = [];
			if (anyMath && typeof obsidian.loadMathJax === 'function' && typeof obsidian.renderMath === 'function') {
				libs.push(
					obsidian
						.loadMathJax()
						.then(() => {
							obsidian.renderMath('f(x)=\\frac{a+b}{c}', true); // builds the typesetter's tables
							return obsidian.finishRenderMath ? obsidian.finishRenderMath() : null;
						})
						.then(() => {
							stat.math = true;
						})
				);
			}
			if (anyCode && typeof obsidian.loadPrism === 'function') {
				libs.push(
					obsidian.loadPrism().then(() => {
						stat.code = true;
					})
				);
			}

			// The notes on screen: a reading view is rendered to the end and laid out; an editor draws the stretch below.
			const jobs = [];
			let seen = 0;
			for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
				const view = leaf.view;
				if (!(view instanceof MarkdownView) || !view.file || seen >= 2) continue;
				seen++;
				const mode = view.getMode ? view.getMode() : 'source';
				if (mode === 'preview') {
					jobs.push(this.prepPreview(view, Math.min(350, left())).then((ok) => (stat.reading += ok ? 1 : 0)));
				} else {
					stat.editor += this.prepEditor(view);
				}
			}
			await within(Promise.all(libs.concat(jobs)), left());

			// Let the page lay out and paint once with everything in place before the loading screen goes.
			const frame = () =>
				new Promise((r) => {
					window.requestAnimationFrame(() => r());
				});
			await within(frame().then(frame), Math.min(120, left()));
			stat.frames = true;
		} catch (err) {
			console.error('My Note Minimap: start-up preparation stopped', err);
		}
		stat.ms = Math.round(performance.now() - t0);
	}

	// Waits until the reading view has rendered every section (Obsidian does this in slices, which is what later
	// lands in the middle of a hold), then lays out the part around the screen once.
	prepPreview(view, ms) {
		const r = view && view.previewMode && view.previewMode.renderer;
		if (!r || typeof r.onRendered !== 'function') return Promise.resolve(false);
		// Obsidian only renders a reading view that is on screen; a hidden one never finishes, so do not wait for it.
		const pe = r.previewEl;
		if (!pe || !pe.offsetParent || !(pe.offsetWidth > 0)) return Promise.resolve(false);
		return new Promise((resolve) => {
			let done = false;
			const fin = (ok) => {
				if (done) return;
				done = true;
				try {
					if (ok && typeof r.updateVirtualDisplay === 'function') r.updateVirtualDisplay();
				} catch (e) {}
				resolve(ok);
			};
			const timer = window.setTimeout(() => fin(false), Math.max(50, ms));
			try {
				r.onRendered(() => {
					clearTimeout(timer);
					fin(true);
				});
			} catch (e) {
				clearTimeout(timer);
				fin(false);
			}
		});
	}

	// The editor draws the stretch just below the screen now (the same thing draw ahead does during a hold).
	prepEditor(view) {
		try {
			const sc = view.contentEl && view.contentEl.querySelector('.cm-scroller');
			if (!sc || !sc.isConnected || !(sc.clientHeight > 0)) return 0;
			const st = this.states.get(view) || { view, scroller: sc, peekWait: 0, boundMode: 'source' };
			if (st.cmBad) return 0;
			let n = 0;
			for (let pass = 0; pass < 3; pass++) {
				st.peekWait = 0;
				const y = sc.scrollTop;
				if (!this.drawAhead(st, y, 1, sc.clientHeight)) break;
				sc.scrollTop = y;
				n++;
				if (st.cmBad || st.peekWait >= 30) break;
			}
			return n;
		} catch (err) {
			return 0;
		}
	}

	// Reading view, while an arrow is held. Obsidian draws a reading view in slices: every pass renders at least ten
	// sections that are not drawn yet (always from the top of the note, whatever is on screen), measures them and
	// re-plans which sections are attached, and the next pass is queued for the very next frame. During a hold those
	// passes share every frame with the scroll; on a note with equations a pass can take 100 ms or more, which is the
	// late frame every 0.2 s seen in the diagnostics (213 passes in one 18 s hold). The passes are held back while
	// everything from one screen behind to three screens ahead is already drawn, and carried on when the hold ends
	// (or as soon as the hold reaches a part that is not drawn yet).
	gateRender(st) {
		if (st.rgOn || st.rgBad) return;
		const r = st.view && st.view.previewMode && st.view.previewMode.renderer;
		if (!r || typeof r.queueRender !== 'function' || !Array.isArray(r.sections)) {
			st.rgBad = true;
			return;
		}
		const orig = r.queueRender;
		const own = Object.prototype.hasOwnProperty.call(r, 'queueRender');
		const plugin = this;
		const secs = r.sections;
		r.queueRender = function (...args) {
			try {
				const g = st.rgOn;
				// Anything that is not the same hold on the same drawn note (a different note in this view, a rebuilt
				// section list after a rotation, the hold being over) is Obsidian's own business: lift the gate and let
				// the request through, so a note can never be left undrawn.
				if (!g || g.r !== r || g.secs !== r.sections || !st.hold || st.dead) {
					plugin.ungateRender(st, true);
				} else if (!plugin.renderNeeded(r)) {
					st.rgPending = true;
					if (st.diag) st.diag.rgN++;
					return;
				}
			} catch (err) {
				st.rgBad = true;
			}
			return orig.apply(this, args);
		};
		st.rgOn = { r, orig, own, secs, wrap: r.queueRender };
	}

	ungateRender(st, quick) {
		const g = st.rgOn;
		if (g) {
			st.rgOn = null;
			st.rgR = g.r; // kept so the drawing that was held back can still be carried on afterwards
			try {
				if (g.r.queueRender === g.wrap) {
					if (g.own) g.r.queueRender = g.orig;
					else delete g.r.queueRender;
				}
			} catch (e) {}
		}
		if (!st.rgPending) return;
		if (quick || this._unloaded) {
			st.rgPending = false;
			return;
		}
		if (st.rgFlush) return; // one carry-on is already waiting
		// Carry on drawing the rest of the note once the hold is over and the bars have had their moment.
		st.rgFlush = window.setTimeout(() => {
			st.rgFlush = 0;
			if (this._unloaded || st.dead) return;
			// Another hold began: the next time the gate is lifted it carries on (the flag stays set).
			if (st.rgOn || st.running || st.hold) return;
			st.rgPending = false;
			try {
				const r = st.rgR;
				if (r && typeof r.queueRender === 'function') r.queueRender();
			} catch (e) {}
		}, 300);
	}

	// True if any section from one screen behind to three screens ahead of the screen is not drawn yet.
	renderNeeded(r) {
		const pe = r.previewEl;
		if (!pe) return true;
		const secs = r.sections;
		const top = pe.scrollTop;
		const vh = pe.clientHeight || 800;
		const lo = top - vh;
		const hi = top + vh * 3;
		let sum = 0;
		let cnt = 0;
		for (let i = 0; i < secs.length; i++) {
			if (secs[i].height > 0) {
				sum += secs[i].height;
				cnt++;
			}
		}
		const avg = cnt ? sum / cnt : 100;
		let y = r.topSpace || 0;
		let seen = false; // at least one section is laid out
		for (let i = 0; i < secs.length; i++) {
			const sec = secs[i];
			if (!sec.shown) continue;
			seen = true;
			if (y > hi) break;
			const bottom = y + (sec.height > 0 ? sec.height : avg);
			if (bottom >= lo && !sec.rendered) return true;
			y = bottom;
		}
		// A note with no section laid out yet (just opened, or just rebuilt) has to be drawn: never hold that back.
		return !seen;
	}

	// Scroll diagnostics, reading view: times Obsidian's own re-plans and render passes during a hold, so the report
	// shows what the late frames are made of. The timers are taken off again on unload.
	timePlans(st) {
		const r = st.view && st.view.previewMode && st.view.previewMode.renderer;
		if (!r || st.vdWrap || typeof r.updateVirtualDisplay !== 'function' || typeof r.onRender !== 'function') return;
		const wrap = (name, n, ms, worst) => {
			const orig = r[name];
			const own = Object.prototype.hasOwnProperty.call(r, name);
			r[name] = function (...args) {
				const t = performance.now();
				try {
					return orig.apply(this, args);
				} finally {
					const d = st.diag;
					if (d) {
						const c = performance.now() - t;
						d[n]++;
						d[ms] += c;
						if (c > d[worst]) d[worst] = c;
					}
				}
			};
			return { name, orig, own, mine: r[name] };
		};
		st.vdWrap = {
			r,
			list: [wrap('updateVirtualDisplay', 'vdN', 'vdMs', 'vdWorst'), wrap('onRender', 'rnN', 'rnMs', 'rnWorst')],
		};
	}

	untimePlans() {
		for (const st of this.states.values()) {
			const w = st.vdWrap;
			if (!w) continue;
			st.vdWrap = null;
			for (const x of w.list) {
				try {
					if (w.r[x.name] === x.mine) {
						if (x.own) w.r[x.name] = x.orig;
						else delete w.r[x.name];
					}
				} catch (e) {}
			}
		}
	}

	loadLine() {
		const b = this._bstat;
		if (!this.settings.holdLite || !this._boost || !b) return '';
		const p = this._pstat;
		const start = p ? 'Start-up: ready in ' + p.ms + ' ms (maths ' + (p.math ? 'yes' : 'no') + ', code ' + (p.code ? 'yes' : 'no') + ', ' + p.reading + ' reading view, editor drew ' + p.editor + 'x)\n' : '';
		return start + 'Loading: ' + b.memory + ' from memory' + (b.big ? ', ' + b.big + ' long' : '') + ', ' + b.deferred + ' reading views left for later, ' + b.warmed + ' read ahead, editor drew ahead ' + b.drew + 'x' + (this._boostBad ? ' (switched off)' : '') + '\n';
	}

	// The "lighter screen" half of the hold setting (the other half is drawAhead). While an arrow is held, the whole
	// screen scrolls under the header and bottom bar. If a theme blurs what is behind them, the phone's graphics chip
	// has to redo that blur on every single frame. A class on the body switches the blur off until the note has
	// stopped moving.
	liteOn() {
		if (this._lite || !this.settings.holdLite) return;
		this._lite = true;
		document.body.addClass('nm-hold-lite');
	}

	// The blur comes back as soon as the note has stopped.
	liteOff() {
		if (!this._lite) return;
		if (!force && this.settings.animateBars && this.barsBusy()) {
			if (!this._liteT) {
				this._liteT = setTimeout(() => {
					this._liteT = null;
					for (const st of this.states.values()) if (st.running || st.hold) return; // a new hold has the screen lightened again
					this.liteOff();
				}, 120);
			}
			return;
		}
		this._lite = false;
		document.body.removeClass('nm-hold-lite');
	}

	releaseBars() {
		if (this._liteT) clearTimeout(this._liteT);
		this._liteT = null;
		if (this._barsOffT) clearTimeout(this._barsOffT);
		this._barsOffT = null;
		this.liteOff(true);
		this.setBars(false);
		this._barsCls = false;
		const b = document.body;
		b.removeClass('nm-animate-bars');
		b.removeClass('nm-bars-slide-only');
		b.removeClass('nm-bars-fade-only');
		b.style.removeProperty('--nm-bars-ms');
	}

	// Puts the header and bottom bar on their own layers ahead of time. Doing it on the first frame of the
	// first scroll made that frame slow; doing it when the finger lands (before anything moves) does not.
	prepBars() {
		if (!this.settings.animateBars || this._barsCls) return;
		this._barsCls = true;
		this.applyBarsLook();
		document.body.addClass('nm-animate-bars');
	}

	// The setting was switched on or off, or its speed / style changed.
	refreshBarsSetting() {
		if (this.settings.animateBars) {
			if (this._barsCls) this.applyBarsLook();
			else this.prepBars();
			return;
		}
		// Off: let the bars slide back first, then drop the classes (dropping them mid-slide would make the bars jump).
		this.setBars(false);
		if (this._barsOffT) clearTimeout(this._barsOffT);
		this._barsOffT = setTimeout(() => {
			this._barsOffT = null;
			if (!this.settings.animateBars && !this._unloaded) this.releaseBars();
		}, this.barsMs() + 150);
	}

	// Called every frame the engine moves the note. Down hides, up (or the very top) shows.
		trackBars(st, pos) {
		if (!this.settings.animateBars) return;
		this.prepBars();
		const d = pos - st.barLast;
		st.barLast = pos;
		// The press restyles the strip, starts the arrow's animations (0.45 s) and ramps the speed up. Starting the
		// bars' slide in those same frames piles everything onto the start of the hold and shows as jitter, so the
		// bars wait until the hold is under way. This only changes WHEN the slide starts, not how it looks.
		if (st.hold && st.holdT < 0.5) {
			st.barAcc = 0;
			return;
		}
		if (d === 0) return;
		if ((d > 0) !== (st.barAcc > 0)) st.barAcc = 0; // direction changed
		st.barAcc += d;
		// Never reverse a slide that has only just begun: a small wobble in direction would start and cancel
		// transitions back to back, and every restart is a visible hitch. Reaching the top is exempt.
		const want = pos < 12 || st.barAcc < -14 ? false : st.barAcc > 36 ? true : null;
		if (want !== null && want !== this.barsHidden) {
			const t = performance.now();
			if (pos < 12 || !this._barsT || t - this._barsT > 280) {
				this._barsT = t;
				this.setBars(want);
			}
		}
		// Safety net: whatever stops the note, the bars always come back once movement ceases.
		if (this.barsHidden) {
			const t = performance.now();
			if (!this.barsArmedAt || t - this.barsArmedAt > 200) {
				this.barsArmedAt = t;
				this.armBars(1100);
			}
		}
	}

	armBars(ms) {
		if (!this.barsHidden) return;
		if (this.barsTimer) clearTimeout(this.barsTimer);
		this.barsTimer = setTimeout(() => {
			this.barsTimer = null;
			this.setBars(false);
		}, ms);
	}

	// When the note stops, bars that are still away come back after a short pause.
	settleBars() {
		if (!this.settings.animateBars) return;
		this.armBars(1100);
	}

	// ---- Header button: scrollbar touch on / off ----------------------------

	// A tiny message of our own instead of Obsidian's Notice: it always goes away by itself after a
	// moment (no swiping), and a new one replaces the old so quick toggles never pile up.
	toast(msg, ms) {
		this.clearToast();
		const el = document.body.createDiv({ cls: 'nm-toast', text: msg });
		this._toastEl = el;
		this._toastT = setTimeout(() => {
			this._toastT = null;
			el.addClass('nm-toast-out');
			this._toastT = setTimeout(() => {
				this._toastT = null;
				el.remove();
				if (this._toastEl === el) this._toastEl = null;
			}, 200);
		}, ms || 600);
	}

	clearToast() {
		if (this._toastT) clearTimeout(this._toastT);
		this._toastT = null;
		if (this._toastEl) this._toastEl.remove();
		this._toastEl = null;
	}

	// What the strip is called right now, for messages: the scrollbar or the minimap.
	barName() {
		return this.settings.style === 'minimap' ? 'Minimap' : 'Scrollbar';
	}

	// Whether the arrow buttons are shown: scrollbar style with arrows on. Turning touch off or hiding the bar
	// does not remove them; they stay and keep working, and only the bar itself stops taking touches or goes.
	arrowsOn(s) {
		const st = s || this.settings;
		return st.style === 'scrollbar' && !!st.showArrows;
	}

	// How far (px) a held pointer has to travel before the drag follows it. Smaller moves are micro movement and are
	// ignored. 0 turns the dead zone off.
	slopPx() {
		const v = Number(this.settings.dragSlop);
		return Number.isFinite(v) && v >= 0 ? Math.min(24, v) : DEFAULTS.dragSlop;
	}

	// With Obsidian 1.16's Native interface Android draws the header's buttons itself, as plain pictures, so the hand's own
	// notch/eye animation cannot play on it. What can change is the picture it is drawn from: the button's own icon steps
	// through a few frames (hand, eye, eye with a slash, or the reverse), so it is the button you tapped that animates.
	// `hidden` true = the strip is now hidden. `kind` 'hide' plays hand > eye > eye-off (or back), 'touch' plays a pointer blink.
	flashHand(hidden, active, kind) {
		if (!document.body.classList.contains('has-native-chrome')) return;
		this.stopFlash();
		const frames =
			kind === 'touch'
				? [active ? 'lucide-pointer' : 'lucide-pointer-off']
				: hidden
					? ['lucide-eye', 'lucide-eye-off']
					: ['lucide-eye', 'lucide-hand'];
		let i = 0;
		const final = () => (this.settings.hideScrollbar ? 'lucide-eye-off' : 'lucide-hand');
		const step = () => {
			const last = i >= frames.length;
			const name = last ? final() : frames[i++];
			for (const btn of this.buttons.values()) this.setNativeIcon(btn, name);
			try {
				const nc = this.app.nativeChrome;
				if (nc && typeof nc.requestPost === 'function') nc.requestPost();
			} catch (e) {
				/* no native bar */
			}
			if (!last) this._flashT = window.setTimeout(step, kind === 'touch' ? 260 : 170);
			else this.resendNativeIcon();
		};
		// start from the icon the button had before the change
		step();
	}

	// Android is told about the bar's buttons in messages that are skipped when they look the same as the last one, and it
	// loads each button's picture on its own time. After the frames, the final icon is therefore sent again (twice, a moment
	// apart) with that "same as last" memory cleared, so Android cannot be left showing a frame from the animation.
	resendNativeIcon() {
		this._resendT = [];
		for (const ms of [250, 900]) {
			this._resendT.push(window.setTimeout(() => {
				if (this._unloaded) return;
				const want = this.settings.hideScrollbar ? 'lucide-eye-off' : 'lucide-hand';
				for (const btn of this.buttons.values()) this.setNativeIcon(btn, want);
				try {
					const nc = this.app.nativeChrome;
					if (nc) {
						nc.lastMessage = null;
						if (typeof nc.requestPost === 'function') nc.requestPost();
					}
				} catch (e) {
					/* no native bar */
				}
			}, ms));
		}
	}

	// A new animation, or leaving, ends the one that is running (its frames and the two re-sends after it).
	stopFlash() {
		window.clearTimeout(this._flashT);
		for (const t of this._resendT || []) window.clearTimeout(t);
		this._resendT = [];
	}

	async toggleTouch() {
		this.settings.touchEnabled = !this.settings.touchEnabled;
		await this.saveSettings();
		this.flashHand(!!this.settings.hideScrollbar, this.settings.touchEnabled, 'touch');
		const off = !this.settings.touchEnabled;
		this.toast(this.barName() + ' touch: ' + (off ? 'off' : 'on') + (off && this.arrowsOn() ? ' (arrows still work)' : ''), off && this.arrowsOn() ? 1100 : 600);
	}

	async toggleHide() {
		this.settings.hideScrollbar = !this.settings.hideScrollbar;
		await this.saveSettings();
		const hid = this.settings.hideScrollbar;
		this.flashHand(hid, this.settings.touchEnabled, 'hide');
		this.toast(this.barName() + (hid ? ' hidden' : ' shown'), 600);
	}

	// Tap = touch on / off (the button's own click). Long press = hide / show the whole scrollbar or minimap.
	bindLongPress(btn) {
		let timer = null;
		let fired = false;
		const clear = () => {
			if (timer) clearTimeout(timer);
			timer = null;
		};
		btn.addEventListener('pointerdown', () => {
			fired = false;
			clear();
			timer = setTimeout(() => {
				timer = null;
				fired = true;
				this.toggleHide();
			}, 500);
		});
		for (const t of ['pointerup', 'pointerleave', 'pointercancel']) btn.addEventListener(t, clear);
		// The release after a long press must not also count as a tap.
		btn.addEventListener(
			'click',
			(e) => {
				if (!fired) return;
				fired = false;
				e.preventDefault();
				e.stopImmediatePropagation();
			},
			true
		);
		btn.addEventListener('contextmenu', (e) => e.preventDefault());
	}

	// Adds the small "eye with a slash" that pops into a round notch cut from the hand icon while
	// the scrollbar is hidden. Both parts are drawn and animated by CSS (see styles.css).
	decorateButton(btn) {
		btn.addClass('nm-hand-btn');
		const eye = document.createElement('span');
		eye.className = 'nm-eye';
		const svg = svgEl('svg', {
			viewBox: '0 0 24 24',
			fill: 'none',
			stroke: 'currentColor',
			'stroke-width': '2.6',
			'stroke-linecap': 'round',
			'stroke-linejoin': 'round',
		});
		const shape = svgEl('g', { class: 'nm-eye-shape' }, [
			svgEl('path', { d: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z' }),
			svgEl('circle', { cx: '12', cy: '12', r: '3' }),
		]);
		const slash = svgEl('line', { class: 'nm-eye-slash', x1: '3.5', y1: '3.5', x2: '20.5', y2: '20.5', pathLength: '1' });
		svg.append(shape, slash);
		eye.appendChild(svg);
		btn.appendChild(eye);
		this.addNotch(btn);
	}

	// Cuts a round notch from the hand icon with an SVG <mask>; CSS only animates its radius.
	addNotch(btn) {
		const icon = btn.querySelector('svg.svg-icon');
		if (!icon) return;
		const id = 'nm-notch-' + Math.random().toString(36).slice(2, 9);
		const mask = svgEl('mask', { id, maskUnits: 'userSpaceOnUse', x: '0', y: '0', width: '24', height: '24' }, [
			svgEl('rect', { width: '24', height: '24', fill: '#fff' }),
			svgEl('circle', { class: 'nm-notch', cx: '19.2', cy: '19.2', fill: '#000' }),
		]);
		const defs = svgEl('defs', {}, [mask]);
		const g = svgEl('g', { mask: 'url(#' + id + ')' });
		while (icon.firstChild) g.appendChild(icon.firstChild);
		icon.appendChild(defs);
		icon.appendChild(g);
	}

	syncButtons(live) {
		if (!this.settings.touchButton) {
			this.clearButtons();
			return;
		}
		for (const view of live) {
			const old = this.buttons.get(view);
			if (old && !this.buttonOk(view, old)) {
				// Obsidian rebuilt the header after the button was added: ours is gone from it
				try {
					old.remove();
				} catch (e) {
					/* already gone */
				}
				this.buttons.delete(view);
			}
			if (!this.buttons.has(view)) {
				const btn = view.addAction('hand', 'Scrollbar touch', () => this.toggleTouch());
				this.bindLongPress(btn);
				this.decorateButton(btn);
				this.bindNativeHold(view, btn);
				this.buttons.set(view, btn);
			}
		}
		for (const [view, btn] of this.buttons) {
			if (!live.has(view)) {
				btn.remove();
				this.buttons.delete(view);
			}
		}
		this.refreshButtons();
	}

	// Is the button still in the header (and, with the Native interface, in the group Android draws the header from)?
	buttonOk(view, btn) {
		if (!btn.isConnected) return false;
		const ut = btn._nmUt;
		if (!ut) return true;
		try {
			const group = view.headerButtons;
			return !!group && Array.isArray(group.buttons) ? group.buttons.includes(ut) : true;
		} catch (e) {
			return true;
		}
	}

	// Obsidian 1.16's Native interface: Android draws the header's buttons itself, as copies of ours, and hands a long
	// press on a copy back only if the button's own object (in view.headerButtons) has a menu "on hold". That menu is the
	// long-press action (hide / show the strip). The native copy also takes its picture from the icon's class name, so
	// while the strip is hidden the class says eye-off (see refreshButtons). The DOM button is hidden in that mode.
	bindNativeHold(view, btn) {
		try {
			const group = view.headerButtons;
			const ut = group && Array.isArray(group.buttons) ? group.buttons.find((b) => b.el === btn) : null;
			if (!ut || typeof ut.setMenu !== 'function') return;
			btn._nmUt = ut;
			ut.setMenu({ on: 'hold', show: () => this.toggleHide() });
		} catch (e) {
			/* no native bar here: the DOM long press does it */
		}
	}

	// The icon the native copy of the button is drawn from: a hand, or an eye with a slash while the strip is hidden.
	nativeIcon(btn) {
		this.setNativeIcon(btn, this.settings.hideScrollbar ? 'lucide-eye-off' : 'lucide-hand');
	}

	setNativeIcon(btn, want) {
		const svg = btn.querySelector('svg.svg-icon');
		if (!svg) return;
		if (svg.dataset.nmIcon === want) return;
		svg.dataset.nmIcon = want;
		const cl = Array.from(svg.classList).filter((c) => !c.startsWith('lucide-'));
		svg.setAttribute('class', cl.join(' ') + ' ' + want);
	}

	// The button is highlighted while the touch area is on.
	refreshButtons() {
		this.applyButtonColor();
		const on = this.settings.touchEnabled;
		const nm = this.barName();
		const low = nm.toLowerCase();
		const k = on + '|' + this.settings.hideScrollbar + '|' + nm;
		for (const btn of this.buttons.values()) {
			if (btn._nmOn === k) continue;
			btn._nmOn = k;
			this.nativeIcon(btn);
			btn.toggleClass('is-active', on);
			btn.toggleClass('nm-strip-off', !!this.settings.hideScrollbar);
			btn.setAttribute(
				'aria-label',
				(on ? nm + ' touch: on (tap to turn off)' : nm + ' touch: off (tap to turn on)') +
					(this.settings.hideScrollbar ? ', ' + low + ' hidden (long-press to show)' : ', long-press to hide the ' + low)
			);
		}
	}

	clearButtons() {
		this.stopFlash();
		for (const btn of this.buttons.values()) btn.remove();
		this.buttons.clear();
	}

	// First run only, once the refresh-rate pop-up has closed: open Obsidian's own settings on the Mobile page and
	// turn the pull-down Quick Action off, so a pull from the top of the screen no longer opens a menu while the
	// strip and the bars are being used. Obsidian has no public call for this, so every step is guarded: if one is
	// missing in some version, that step is skipped and the plugin carries on.
	async quietQuickAction() {
		if (!Platform.isMobile || this._unloaded) return;
		const app = this.app;
		const setting = app.setting;
		try {
			if (setting && typeof setting.open === 'function') {
				setting.open();
				// Obsidian 1.15 moved the Quick Action to the Interface page; older versions had a Mobile page.
				if (typeof setting.openTabById === 'function' && !setting.openTabById('interface')) setting.openTabById('mobile');
			}
		} catch (e) {
			// the settings page could not be opened; the value below is still set
		}
		// Give the page a moment to draw, so the change is seen being made.
		await new Promise((resolve) => window.setTimeout(resolve, 450));
		if (this._unloaded) return;
		try {
			if (app.vault && typeof app.vault.setConfig === 'function') app.vault.setConfig(QUICK_ACTION_KEY, quickActionOff());
			// Draw the page again so it shows the new value (1.15 pages are rebuilt by update(); older ones by display()).
			const tab = setting && setting.activeTab;
			if (tab && typeof tab.update === 'function' && typeof tab.getSettingDefinitions === 'function') tab.update();
			else if (tab && typeof tab.display === 'function') tab.display();
			new Notice('Pull-down Quick Action turned off.');
		} catch (e) {
			// leave it as it was
		}
	}

	// Obsidian shows a label at the top of the screen while you pull down ("Configure pull action", or the name of the
	// assigned command) and, on letting go, an "Action not configured" bar. Nothing here can turn those off, so they
	// are hidden the moment they exist. To stay cheap, the page is only watched while a finger is down (plus a
	// moment after), and only small pieces of text are looked at.
	blockPullDown() {
		if (!Platform.isMobile) return;
		const RE = /Action not configured|Configure pull action|Do nothing \(pull-down action\)/;
		const hideIfPrompt = (n) => {
			if (n && n.nodeType === 3) n = n.parentElement; // text set on an existing label arrives as a text node
			if (!(n instanceof HTMLElement) || n.hasAttribute('data-nm-nopull') || n.closest('.note-minimap, .modal, .vertical-tab-content')) return false;
			if (n.childElementCount > 8) return false;
			const t = n.textContent;
			if (!t || t.length > 140 || !RE.test(t)) return false;
			// Hide the whole piece, not just the text node's parent: climb while the parent holds nothing more.
			let el = n;
			while (el.parentElement && el.parentElement !== document.body && el.parentElement.textContent.length <= t.length + 2) el = el.parentElement;
			el.setAttribute('data-nm-nopull', '');
			// Actually hide it (the attribute alone changes nothing). Inline and important, so Obsidian's own inline styles on the label can't win.
			el.style.setProperty('visibility', 'hidden', 'important');
			el.style.setProperty('opacity', '0', 'important');
			return true;
		};
		const scan = () => {
			const kids = document.body.children;
			for (let i = 0; i < kids.length; i++) {
				hideIfPrompt(kids[i]);
				const sub = kids[i].children;
				for (let j = 0; j < sub.length && j < 40; j++) hideIfPrompt(sub[j]);
			}
		};
		const mo = new MutationObserver((list) => {
			for (const r of list) {
				if (r.type === 'childList') r.addedNodes.forEach(hideIfPrompt);
				else if (r.type === 'characterData') hideIfPrompt(r.target.parentElement);
				else hideIfPrompt(r.target);
			}
		});
		let timer = null;
		const watch = () => {
			// Obsidian 1.15+ with the Quick Action really off shows no label and no prompt: nothing to hide, nothing to watch.
			try {
				if (quickActionOff() === '' && !this.app.vault.getConfig(QUICK_ACTION_KEY)) return;
			} catch (e) {
				/* watch as before */
			}
			if (timer) clearTimeout(timer);
			timer = null;
			if (!this._pullWatching) {
				this._pullWatching = true;
				scan();
				mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style'] });
			}
		};
		const unwatch = () => {
			if (timer) clearTimeout(timer);
			timer = window.setTimeout(() => {
				timer = null;
				mo.disconnect();
				this._pullWatching = false;
			}, 1500);
		};
		this.registerDomEvent(window, 'touchstart', watch, { capture: true, passive: true });
		this.registerDomEvent(window, 'touchend', unwatch, { capture: true, passive: true });
		this.registerDomEvent(window, 'touchcancel', unwatch, { capture: true, passive: true });
		this.register(() => {
			mo.disconnect();
			if (timer) clearTimeout(timer);
		});
	}

	// After the first run, make sure Obsidian's pull-down Quick Action is still None (it can be reset by an update or a
	// sync). No settings page, no notice: just the value, and only when it differs.
	keepQuickActionOff() {
		if (!Platform.isMobile || this._unloaded || !this.settings.refreshAsked) return;
		try {
			const v = this.app.vault;
			if (v && typeof v.getConfig === 'function' && typeof v.setConfig === 'function' && v.getConfig(QUICK_ACTION_KEY) !== quickActionOff()) {
				v.setConfig(QUICK_ACTION_KEY, quickActionOff());
			}
		} catch (e) {
			// leave it as it was
		}
	}

	// The header button follows the scrollbar's colour: a custom colour is shared with the button through a
	// variable on <body>; Auto (empty) removes it, so the button falls back to the theme accent.
	applyButtonColor() {
		const c = !this._unloaded && this.settings.thumbColor;
		if (c) document.body.style.setProperty('--nm-btn-color', c);
		else document.body.style.removeProperty('--nm-btn-color');
	}

	async saveSettings() {
		this.applyButtonColor();
		if (this.bookmarks) this.bookmarks.sync();
		if (this.tabArrows) this.tabArrows.sync();
		if (this.tabIndicator) this.tabIndicator.sync();
		if (this.searchFind) this.searchFind.sync();
		if (this.nativeNav) this.nativeNav.sync();
		if (this.findStyle) this.findStyle.sync();
		if (this.outlineSearch) this.outlineSearch.sync();
		if (this.noteZoom) this.noteZoom.sync();
		if (this.rotationFix) this.rotationFix.sync();
		this.applyHeaderSync();
		if (this.guard) this.guard.syncSoon(); // Full Screen Guard: start or stop at once, apply a changed value after a pause (nothing while it is off)
		if (this.settings.animateBars && this._barsCls) this.applyBarsLook(); // speed / style of the bars' slide (also after a reset)
		this.queueFrameRefresh();
		this.saveDirty = true;
		this.saveSoon();
	}

	flushSave() {
		if (!this.saveDirty) return;
		this.saveDirty = false;
		return this.saveData(this.settings);
	}

	// Light refresh used while typing: only what depends on the note's text or height.
	// How long to wait before rebuilding the minimap after the note changed: five times what the last rebuild took,
	// never less than 40 ms (about two frames) and never more than 800 ms. A rebuild that costs 8 ms or less is
	// therefore done in 40 ms; one that costs 160 ms or more waits the full 0.8 s, so heavy notes stay light to type in.
	contentDelay() {
		const ms = Number(this._buildMs) || 0;
		return Math.round(Math.min(800, Math.max(40, ms * 5)));
	}

	refreshContent() {
		for (const [view, st] of this.states) {
			// Only notes that actually changed. The rest keep their strip as it is.
			if (!st.pending) continue;
			if (this.settings.style === 'scrollbar') {
				// The thumb follows the note's height through the ResizeObserver on its content; this is
				// only a fallback for a note where that element could not be found.
				if (!st.roContent) this.updateViewport(st);
				st.pending = false;
			}
			// Fast rendering: a note in a background tab is rebuilt when it is shown again, not while
			// you type in another one. It stays marked, so it is rebuilt then.
			else if (this.settings.fastRender && view.containerEl.offsetParent === null) continue;
			else {
				st.pending = false;
				const t0 = performance.now();
				this.update(view);
				this._buildMs = performance.now() - t0; // what contentDelay() goes by
			}
		}
	}

	isExcluded(path) {
		if (!this.settings.exclusions.length) return false;
		return this.settings.exclusions.some((ex) => {
			const e = ex.replace(/\/+$/, '');
			return path === e || path.startsWith(e + '/');
		});
	}

	refreshAll() {
		this._key = this.styleKey();
		const live = new Set();
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView)) continue;
			live.add(view);
			this.update(view);
		}
		for (const view of this.states.keys()) {
			if (!live.has(view)) this.detach(view);
		}
		this.syncButtons(live);
		if (this.unfinished(live)) this.scheduleRecheck();
	}

	// A note that has just been switched to is not always ready when the event arrives: Obsidian can hand over the view before the note
	// is loaded (no file yet), before its text is drawn (no scroller yet), or rebuild the header after the button was added. Nothing
	// tells the plugin when that is done, so a note on the screen that is missing its strip or its button is looked at again a few
	// times, at growing intervals, until it is complete.
	unfinished(live) {
		try {
			const s = this.settings;
			for (const view of live) {
				const el = view.containerEl;
				if (!el || el.offsetParent === null) continue; // not on the screen: nothing to see
				if (!view.file) return true; // still loading
				if (this.isExcluded(view.file.path)) continue;
				const st = this.states.get(view);
				if (!st) return true;
				if (!st.scroller || !st.scroller.isConnected) return true;
				if (!s.hideScrollbar && s.style === 'scrollbar' && st.vpEl.style.display === 'none') return true;
				if (s.touchButton) {
					const btn = this.buttons.get(view);
					if (!btn || !this.buttonOk(view, btn)) return true;
				}
			}
		} catch (e) {
			/* nothing to wait for */
		}
		return false;
	}

	scheduleRecheck() {
		if (this._recheckT || this._unloaded) return;
		const n = (this._recheckN = (this._recheckN || 0) + 1);
		const delay = NM_RECHECK_MS[n - 1];
		if (delay === undefined) return; // gave up: the next event starts it again
		this._recheckT = window.setTimeout(() => {
			this._recheckT = 0;
			if (!this._unloaded) this.refreshAll();
		}, delay);
	}

	update(view) {
		const file = view.file;
		const hidden =
			!file ||
			this.isExcluded(file.path);

		let st = this.states.get(view);
		if (hidden) {
			if (st) this.detach(view);
			return;
		}
		if (!st) st = this.attach(view);
		this.render(view, st);
	}

	attach(view) {
		const host = view.contentEl;
		host.addClass('note-minimap-host');

		const el = host.createDiv({ cls: 'note-minimap' });
		el.style.touchAction = 'none';
		// The picture and its dimming live in their own clipping layer, so the rounded corners hold even while the
		// strip lets its page bubble stick out during a drag.
		const clipEl = el.createDiv({ cls: 'nm-clip' });
		// The scrollbar's groove: a body and two round end caps, so that folding it never squashes the ends.
		const grooveEl = el.createDiv({ cls: 'nm-groove' });
		const grooveIn = grooveEl.createDiv({ cls: 'nm-groove-in' });
		const groove = {
			root: grooveEl,
			top: grooveIn.createDiv({ cls: 'nm-g-top' }),
			body: grooveIn.createDiv({ cls: 'nm-g-body' }),
			bot: grooveIn.createDiv({ cls: 'nm-g-bot' }),
			anims: null,
		};
		const linesEl = clipEl.createDiv({ cls: 'note-minimap-lines' });
		const vpEl = el.createDiv({ cls: 'note-minimap-viewport' });
		el.createDiv({ cls: 'nm-arrow nm-arrow-up' });
		el.createDiv({ cls: 'nm-arrow nm-arrow-down' });

		const st = {
			view, // the note this strip belongs to (its editor is asked to draw ahead during a hold)
			host,
			el,
			clipEl,
			groove,
			linesEl,
			vpEl,
			scroller: null,
			onScroll: null,
			onUser: null,
			text: null,
			file: null, // the note this strip was last built for
			textDirty: true, // the note's text may have changed since the minimap was built
			pending: false, // an edit is waiting for the next light refresh
			lastVpTop: null,
			stripH: 0,
			stripTop: 0,
			vpH: 0,
			vpTop: 0,
			grab: 0,
			arrow: 0,
			trackH: 0,
			style: null,
			dragging: false,
			// scroll engine
			running: false,
			raf: 0,
			pos: 0,
			vel: 0,
			target: 0,
			omega: 16,
			lastT: 0,
			hold: 0, // -1 / 0 / 1 while an arrow is held down
			holdT: 0, // seconds since the arrow was pressed
			holdGoal: 0, // where a plain tap should end up
			cruise: false, // an arrow is held and the hold engine (not the spring) is moving the note
			cv: 0, // cruise speed, px per second, always >= 0 (the direction is st.hold)
			cv0: 0, // speed the cruise started from
			repeatTimer: null,
			repeat: null,
			lead: false, // thumb follows the finger instantly while dragging it
			lastWrite: null,
			roContent: null,
			rows: [],
			items: null, // classified lines, kept for the canvas minimap
			canvas: null,
			ctx: null,
			cvW: 0,
			cvDirty: true, // canvas needs resizing
			mapDirty: true, // canvas needs redrawing
			drawnTop: null,
			drawnH: 0,
			renderKey: null,
			boundMode: null,
			barLast: 0,
			barAcc: 0,
			pressT: 0,
			pressTimer: null,
			holdOn: false,
			vpQueued: false,
			dead: false,
			noScroll: null,
			rect: null, // the strip's box, cached while it is pressed
			rectT: 0,
			atTop: null,
			atBottom: null,
			ro: null,
		};

		st.onScroll = () => this.queueViewport(st);
		// If the finger or wheel scrolls the note itself, stop gliding and let it.
		// This fires for every wheel notch and every touch on the note, so when the engine is already idle it does
		// nothing but the (cheap) bars check, instead of cancelling timers and stripping classes each time.
		st.onUser = () => {
			if (st.running || st.hold || st.lead || st.holdOn || st.repeat || st.repeatTimer || st.pressTimer) this.engineStop(st);
			this.settleBars();
		};
		st.tick = (now) => this.tick(st, now);

		const sbMode = () => this.settings.style === 'scrollbar';

		// The scrollTop the note should have for a pointer position on the strip.
		// The strip's box is read once per press and then reused: a pointer event can arrive several times
		// per frame, and each fresh read right after the engine wrote scrollTop could force a layout. It is
		// dropped when the strip resizes, and re-read at most every 250 ms during a drag as a safety net.
		const rectOf = (fresh) => {
			const now = performance.now();
			if (fresh || !st.rect || now - st.rectT > 250) {
				st.rect = el.getBoundingClientRect();
				st.rectT = now;
			}
			return st.rect;
		};

		const targetFor = (e) => {
			const sc = st.scroller;
			const rect = rectOf(false);
			if (sbMode()) {
				const track = Math.max(1, st.trackH - st.vpH);
				const frac = clamp01((e.clientY - rect.top - st.arrow - st.grab) / track);
				return frac * Math.max(0, sc.scrollHeight - sc.clientHeight);
			}
			// A touch on a row goes to where that line really is in the note.
			const sh = Math.max(1, sc.scrollHeight);
			const row = clamp01((e.clientY - rect.top - st.stripTop) / st.stripH) * (st.stripH / ROW);
			if (st.items && st.items.length && this.ensureTops(st, sh)) return this.yAtRow(st, row, sh) - sc.clientHeight / 2;
			return (row / Math.max(1, st.stripH / ROW)) * sh - sc.clientHeight / 2;
		};

		// A long press on Android opens a context menu / text selection and cancels the
		// touch, which used to cut arrow-holding short. Block it on the strip.
		el.addEventListener('contextmenu', (e) => e.preventDefault());
		el.addEventListener('selectstart', (e) => e.preventDefault());

		el.addEventListener('pointerdown', (e) => {
			// Touch off: only the two arrow buttons answer; the rest of the column is the note's.
			if (st.el.hasClass('nm-touch-off')) {
				const r0 = rectOf(true);
				const y0 = e.clientY - r0.top;
				if (!(y0 < st.arrow || y0 > r0.height - st.arrow)) return;
			}
			e.preventDefault();
			this.ensureScroller(view, st);
			if (!st.scroller || !st.stripH) return;
			st.downId = e.pointerId;
			try {
				el.setPointerCapture(e.pointerId);
			} catch (err) {
				/* ignore */
			}

			const rect = rectOf(true);
			const y = e.clientY - rect.top;

			// Arrow buttons: tap to glide one step, hold to keep scrolling.
			if (sbMode() && this.settings.showArrows) {
				const dir = y < st.arrow ? -1 : y > rect.height - st.arrow ? 1 : 0;
				if (dir) {
					st.pressDir = dir;
					return this.startHold(st, dir);
				}
			}

			this.endHold(st);
			st.dragging = true;
			st.lastY = e.clientY;
			// Micro movement while held: a resting finger drifts a pixel or two. Until the pointer has travelled slopPx() from
			// where it came down, those moves are ignored; once it has, the drag follows it normally.
			st.dzY = e.clientY;
			st.dzOn = this.slopPx() > 0;
			el.addClass('note-minimap-dragging');
			// Grabbing the thumb keeps it under the finger; tapping the track glides there.
			// The thumb can be thin on a long note, so a touch near it counts as a grab (at least 56 px tall in all),
			// and the thumb stays under the finger instead of the note jumping to that spot.
			const slop = sbMode() ? Math.max(8, (56 - st.vpH) / 2) : 0;
			const onThumb = y >= st.vpTop - slop && y <= st.vpTop + st.vpH + slop;
			st.grab = sbMode() ? (onThumb ? Math.max(0, Math.min(st.vpH, y - st.vpTop)) : st.vpH / 2) : 0;
			st.lead = sbMode() && onThumb;
			this.prepBars();
			this.glide(st, targetFor(e), onThumb ? this.dragOmega() : this.glideOmega());
			this.updateViewport(st);
		});

		el.addEventListener('pointermove', (e) => {
			if (st.dragging && st.scroller) {
				if (st.dzOn) {
					if (Math.abs(e.clientY - st.dzY) < this.slopPx()) return;
					st.dzOn = false;
				}
				if (e.clientY === st.lastY) return;
				st.lastY = e.clientY;
				// glide() either moves the note and the thumb itself (smooth scrolling off) or starts the
				// engine, whose next frame redraws the thumb before the screen is painted, so redrawing it
				// here as well would only repeat the same style writes for every extra pointer event.
				this.glide(st, targetFor(e), this.dragOmega());
			}
		});

		const stop = (e) => {
			st.rect = null;
			st.pressDir = 0;
			st.dragging = false;
			st.dzOn = false;
			el.removeClass('note-minimap-dragging');
			this.endHold(st, e && e.type);
			if (!st.running) st.lead = false; // otherwise cleared once the note settles
		};
		el.addEventListener('pointerup', stop);
		el.addEventListener('pointercancel', stop);
		// The browser can drop the capture while the finger is still down (the strip being restyled or re-attached,
		// say). That used to end the hold on the spot, so the note stopped dead under a finger that had not moved.
		// Take the capture back; if the pointer really is gone this throws and the hold ends as before.
		el.addEventListener('lostpointercapture', (e) => {
			if ((st.hold || st.dragging) && e.pointerId === st.downId) {
				try {
					el.setPointerCapture(e.pointerId);
					if (st.diag) st.diag.recaptured++;
					return;
				} catch (err) {
					/* the pointer is gone */
				}
			}
			stop(e);
		});

		el.addEventListener(
			'wheel',
			(e) => {
				this.ensureScroller(view, st);
				if (!st.scroller) return;
				e.preventDefault();
				// Lines / pages -> pixels, and cap a huge notch so one flick cannot teleport.
				const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? st.scroller.clientHeight : 1;
				this.nudge(st, Math.max(-600, Math.min(600, e.deltaY * unit)));
			},
			{ passive: false }
		);

		st.ro = new ResizeObserver((entries) => {
			st.mx = null;
			st.rect = null;
			st.pageGeo = null;
			st.pageVDirty = true;
			if (this.pinching()) {
				st.cvDirty = true; // the pinch's own re-layout: one catch-up when the fingers lift (afterPinch)
				return;
			}
			// The keyboard opening or closing changes the note's height in one step; the strip's bottom end is walked to its new place
			// instead of jumping there (the glide starts from the old size, in this same frame, before anything is drawn).
			const hh = st.host.clientHeight;
			const ww = st.host.clientWidth;
			if (st.lastHostH && hh !== st.lastHostH && ww === st.lastHostW) {
				const delta = st.lastHostH - hh;
				if (performance.now() - (this.kbT || 0) < 800 || (this.kbT === undefined && Math.abs(delta) >= 140)) this.kbGlide(st, delta);
			}
			st.lastHostH = hh;
			st.lastHostW = ww;
			// The canvas depends on the strip's size, not on how tall the note's text is. The note's content
			// changes height on almost every edit, so that alone must not trigger a redraw of the canvas.
			for (const en of entries) {
				if (en.target !== st.roContent) {
					st.cvDirty = true;
					// The note or its area changed size: the Find bar may have opened, closed or grown. Placed right here, in the same
					// frame as the resize: the strip's top is a share of the note's height, so one frame late it showed the wrong place and
					// was corrected on the next, which is what made the strip and its arrows shake while the keyboard slid.
					this.syncFind(st);
					break;
				}
			}
			if (!st.running) this.updateViewport(st); // while running, the next frame re-reads and redraws
		});
		st.ro.observe(host);
		this.watchFind(st);

		this.states.set(view, st);
		return st;
	}

	detach(view) {
		const st = this.states.get(view);
		if (!st) return;
		st.dead = true;
		this.engineStop(st);
		if (st.pressTimer) clearTimeout(st.pressTimer);
		window.clearTimeout(st.sleepT);
		this.dropGroove(st);
		this.settleBars();
		this.unbind(st);
		if (st.ro) st.ro.disconnect();
		if (st.mo) st.mo.disconnect();
		if (st.findRaf) cancelAnimationFrame(st.findRaf);
		if (st.findRaf2) cancelAnimationFrame(st.findRaf2);
		if (st.kbRaf) cancelAnimationFrame(st.kbRaf);
		if (st.twRaf) cancelAnimationFrame(st.twRaf);
		if (st.findRetry) clearTimeout(st.findRetry);
		st.findRaf = st.findRaf2 = st.kbRaf = st.twRaf = st.findRetry = 0;
		if (st.pageTimer) clearTimeout(st.pageTimer);
		if (st.pageClearTimer) clearTimeout(st.pageClearTimer);
		if (st.tlRetryT) clearTimeout(st.tlRetryT);
		st.tlRetryT = 0;
		this.tlDrop(st);
		this.pageDropAnim(st);
		if (st.pwTimer) {
			if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(st.pwTimer);
			clearTimeout(st.pwTimer);
			st.pwTimer = null;
		}
		if (st.pageEl) st.pageEl.remove();
		st.el.remove();
		st.host.removeClass('note-minimap-host', 'note-minimap-pad-left', 'note-minimap-pad-right');
		st.host.style.removeProperty('--nm-width');
		st.host.style.removeProperty('--nm-gutter');
		this.states.delete(view);
	}

	// ---- Scroll engine -------------------------------------------------------
	// One critically damped spring drives every movement (taps, arrows, wheel,
	// dragging). Retargeting keeps the current velocity, so quick repeated
	// inputs blend together instead of restarting and stuttering.

	// Layout reads (scrollHeight etc.) right after writing scrollTop force a synchronous layout.
	// While the engine runs we read them at most every ~150 ms and reuse them between frames.
	readMetrics(st, force) {
		const sc = st.scroller;
		const now = performance.now();
		if (force || !st.mx || now - st.mx.t > 120) {
			st.mx = {
				sh: Math.max(1, sc.scrollHeight),
				ch: sc.clientHeight,
				mapH: st.el.clientHeight,
				t: now,
			};
		}
		return st.mx;
	}

	glideOmega() {
		const ms = Math.max(80, this.settings.smoothMs);
		return Math.min(40, Math.max(5, 4.5 / (ms / 1000)));
	}

	dragOmega() {
		return Math.min(40, Math.max(24, this.glideOmega() * 2));
	}

	glide(st, target, omega) {
		const sc = st.scroller;
		if (!sc) return;
		if (st.cruise) this.cruiseToSpring(st); // something else wants the note: the hold gives way to the spring
		const mx0 = this.readMetrics(st, !st.running);
		const max = Math.max(0, mx0.sh - mx0.ch);
		st.target = Math.min(max, Math.max(0, target));
		st.omega = omega;

		if (!this.settings.smooth) {
			this.engineStop(st);
			sc.scrollTop = st.target;
			this.updateViewport(st);
			return;
		}
		if (!st.running) this.engineStart(st);
	}

	engineStart(st) {
		const sc = st.scroller;
		st.pos = sc.scrollTop;
		st.vel = 0;
		st.barLast = st.pos;
		st.barAcc = 0;
		st.dtN = 0;
		st.dtI = 0;
		st.running = true;
		st.lastWrite = st.pos;
		st.lastT = performance.now();
		st.raf = requestAnimationFrame(st.tick);
	}

	tick(st, now) {
		const sc = st.scroller;
		if (!sc) {
			st.running = false;
			this.ungateRender(st);
			return;
		}
		const rawDt = (now - st.lastT) / 1000;
		st.lastT = now;
		const dt = this.frameDt(st, rawDt);
		st.dtLast = dt;
		const t0 = st.diag ? performance.now() : 0;
		if (st.diag) {
			const ms = rawDt * 1000;
			st.diag.frames++;
			st.diag.sum += ms;
			if (st.period && ms > st.period * 1500) {
				st.diag.late++;
				// If the plugin's own last frame took more than half a refresh period, the delay is partly ours;
				// otherwise the time went to the note (editor drawing, maths) or to the screen itself.
				if (st.diag.prevWork > st.period * 500) st.diag.lateOurs++;
				else st.diag.lateOther++;
			}
			if (ms > st.diag.worst) st.diag.worst = ms;
		}

		if (st.cruise) return this.cruiseTick(st, rawDt, dt, t0);

		// CodeMirror re-measures line heights as new lines scroll into view and nudges scrollTop
		// to keep the text steady. If we then write our own stale position, the note visibly
		// jumps back. Notice any outside change and carry the spring along with it.
		//
		// Every one of these nudges has to be followed, however small. The ResizeObserver clears the
		// cached metrics right after each re-measure, which is exactly when a nudge happens, so the
		// metrics are read first (cheap: nothing has been written yet this frame) instead of trusting
		// a cache that is empty at the moment it matters. A nudge that was ignored because the cache
		// was empty and the nudge was under 1.5 px made the note jump back by that much, over and
		// over, while an arrow was held. That was the jitter.
		// Our own writes land on whole device pixels (below), so the browser hands back what we wrote
		// to within a thousandth of a pixel and anything beyond a fraction of a device pixel is
		// somebody else's move. Only right at the ends of the note, where the browser clamps to the
		// real end and a rounding difference could keep the engine awake, is the looser 1.5 px kept.
		let mx = this.readMetrics(st);
		if (st.lastWrite !== undefined && st.lastWrite !== null) {
			const drift = sc.scrollTop - st.lastWrite;
			const endMax = Math.max(0, mx.sh - mx.ch);
			const midNote = st.pos > 2 && st.pos < endMax - 2;
			const limit = midNote ? Math.max(0.1, 0.35 / (window.devicePixelRatio || 1)) : 1.5;
			if (Math.abs(drift) > limit) {
				st.pos += drift;
				st.target += drift;
				st.holdGoal += drift;
				st.barLast += drift;
				mx = this.readMetrics(st, true); // the note's height changed with it
				if (st.diag) {
					st.diag.nudges++;
					st.diag.nudgePx += Math.abs(drift);
				}
			}
		}
		const max = Math.max(0, mx.sh - mx.ch);

		// Arrow held down: after a short delay the target starts moving, easing up to
		// full speed. The spring is already moving from the first tap, so there is no
		// stop-and-start between the tap and the hold.
		if (st.hold) {
			st.holdT += dt;
			if (st.holdT > 0.35 && !st.holdOn) {
				st.holdOn = true;
				st.el.addClass('nm-holding');
			}
			const u = clamp01(st.holdT / 0.3);
			const ramp = u * u * (3 - 2 * u); // smoothstep: no sudden jolt as the hold ramps to full speed
			// The target starts moving at once, at a third of full speed, and the spring follows it. There is no
			// separate first push any more: that push followed by a slow ramp made two bumps in the speed right
			// after the press, which showed as a small stutter before the hold settled.
			const ease = 0.35 + 0.65 * ramp;
			// When every frame lasts exactly one refresh period, make each frame's travel a whole number of screen
			// pixels. A step like 35.4 px gets written as 35, 36, 35, 35, 36 and shows as a faint shimmer in the text;
			// 35 px every frame is perfectly even. The speed changes by less than half a pixel per frame (about 1%).
			const unit = st.unit || 1 / (window.devicePixelRatio || 1);
			let stepPx = this.settings.holdSpeed * dt;
			if (st.dtSteady) stepPx = Math.max(1, Math.round(stepPx / unit)) * unit;
			st.target = Math.min(max, Math.max(0, st.target + st.hold * stepPx * ease));
			const g = this.glideOmega();
			st.omega = g + (Math.min(40, Math.max(22, g * 1.4)) - g) * ramp;
		}

		// Exact step of a critically damped spring (stable at any frame time).
		const w = st.omega;
		const x0 = st.pos - st.target;
		const k = st.vel + w * x0;
		const e = Math.exp(-w * dt);
		st.pos = st.target + (x0 + k * dt) * e;
		st.vel = (st.vel - w * k * dt) * e;

		// Never run past the ends of the note.
		if (st.pos < 0) {
			st.pos = 0;
			st.vel = Math.max(0, st.vel);
		} else if (st.pos > max) {
			st.pos = max;
			st.vel = Math.min(0, st.vel);
		}

		const settled = Math.abs(st.pos - st.target) < 0.3 && Math.abs(st.vel) < 6;
		if (settled && !st.hold) {
			st.pos = st.target;
			st.vel = 0;
			st.running = false;
			st.raf = 0;
			st.lead = false;
			sc.scrollTop = st.pos;
			st.lastWrite = null;
			this.ungateRender(st);
			this.liteOff();
			this.updateViewport(st);
			this.trackBars(st, st.pos);
			this.settleBars();
			return;
		}

		// Write a whole number of device pixels. A fractional position gets rounded by the browser
		// anyway (and not always the same way), which makes the text shimmer and hides how far the
		// browser really moved. The thumb below still uses the exact position. The small +0.001 keeps
		// a browser that rounds down from landing one pixel short on a value like 1234.99999.
		const dpr = window.devicePixelRatio || 1;
		const unit = st.unit || 1 / dpr;
		const snapped = Math.round(st.pos / unit) * unit + 0.001 * unit;
		sc.scrollTop = snapped;
		// Remember what the browser actually kept, not what we asked for. Webviews differ in how they round
		// a scroll position (device pixels, whole pixels, down), and a different rounding must never look like
		// somebody else moving the note. Nothing has changed layout yet, so this read is cheap.
		st.lastWrite = sc.scrollTop;
		// Some webviews keep only whole CSS pixels of a scroll position. Then steps of a third of a pixel would
		// be rounded again by the browser, unevenly. Watch what comes back for a few frames and, if it is always
		// a whole number while what we asked for was not, use whole pixels as the grid from then on.
		if (!st.unitKnown && Math.abs(snapped - Math.round(snapped)) > 0.01) {
			st.uSeen = (st.uSeen || 0) + 1;
			if (Math.abs(st.lastWrite - Math.round(st.lastWrite)) < 0.01) st.uInt = (st.uInt || 0) + 1;
			if (st.uSeen >= 12) {
				st.unitKnown = true;
				if (dpr !== 1 && st.uInt / st.uSeen > 0.9) st.unit = 1;
			}
		}
		this.updateViewport(st, st.pos);
		this.trackBars(st, st.pos);
		if (st.diag) {
			const c = performance.now() - t0;
			st.diag.work += c;
			st.diag.prevWork = c;
			if (c > st.diag.workWorst) st.diag.workWorst = c;
		}
		st.raf = requestAnimationFrame(st.tick);
	}

	// ---- Holding an arrow: the cruise engine ---------------------------------
	// While an arrow is down the note is NOT chased by a spring any more. The old design moved a target and let
	// a spring follow it, and it re-read scrollTop after every write; any nudge from the editor (line heights
	// being re-measured) or any rounding by the webview was then folded back into the target, which showed as
	// jitter, and at worst cancelled a whole frame's travel so the note seemed to refuse to move.
	//
	// Now the engine owns one number, the position, and moves it by speed x real elapsed time:
	//  - the speed climbs from where it was to the hold speed along a smoothstep, so there is no jolt;
	//  - every frame reads first (scrollTop, heights) and writes once at the end, and never reads back what it
	//    just wrote, so the frame has no forced layout in the middle of it;
	//  - the editor is only "moving the note itself" if scrollTop is more than a full CSS pixel away from what
	//    we wrote (rounding by a webview is never that big); a clamp at the end of the note counts the same way,
	//    so a note whose height estimate grows as you scroll just keeps going;
	//  - on release the spring takes over with the speed we had, so the note coasts to a soft stop, and a tap
	//    still ends one full step further on.

	// Hold speed, nudged so one frame's travel is a whole number of device pixels: 35.4 px a frame written as
	// 35, 36, 35, 35, 36 shows as a faint shimmer; 35 every frame does not. At most about 3% off.
	cruiseSpeed(st) {
		const v = Math.max(50, this.settings.holdSpeed);
		if (!st.periodKnown || !st.period) return v;
		const unit = st.unit || 1 / (window.devicePixelRatio || 1);
		return (Math.max(1, Math.round((v * st.period) / unit)) * unit) / st.period;
	}

	// A "ruler" for the hold: where a line near the top of the screen sits in the note (its distance from the top of
	// the scrolled content, which only changes when the layout above it changes). It is the same line the editor
	// itself keeps steady when it re-measures (the one 8 px below the top), picked again as it scrolls off the top.
	// Reads only, no writes. readAnchor gives the ruler's place now (NaN when there is none: reading view, nothing
	// drawn near the top, an editor that does not offer what is needed) and how far below the top it is (st.ancRel);
	// pickAnchor chooses a fresh ruler line.
	readAnchor(st, obs) {
		st.ancRel = -1e9;
		const el = st.anc;
		if (!(this.settings.holdGuard || this.settings.holdLite)) return NaN;
		if (st.ancBad || st.cmBad || st.boundMode === 'preview' || !el || !el.isConnected) return NaN;
		try {
			const rel = el.getBoundingClientRect().top - st.scroller.getBoundingClientRect().top;
			st.ancRel = rel;
			return rel + obs;
		} catch (err) {
			st.ancBad = true;
			st.anc = null;
			return NaN;
		}
	}

	pickAnchor(st, obs, ch) {
		if (!(this.settings.holdGuard || this.settings.holdLite)) return NaN;
		if (st.ancBad || st.cmBad || st.boundMode === 'preview') return NaN;
		try {
			const cm = st.view && st.view.editor && st.view.editor.cm;
			if (!cm || typeof cm.lineBlockAtHeight !== 'function' || typeof cm.domAtPos !== 'function') {
				st.ancBad = true;
				return NaN;
			}
			const pad = cm.documentPadding ? cm.documentPadding.top : 0;
			const blk = cm.lineBlockAtHeight(Math.max(0, obs - pad) + 8);
			const at = cm.domAtPos(blk.from);
			let n = at && at.node;
			if (n && n.nodeType !== 1) n = n.parentElement;
			const line = n && n.closest ? n.closest('.cm-line') : null;
			if (!line) return NaN; // a block drawn by a widget (a table, say): the old ruler stays until there is a line
			const rel = line.getBoundingClientRect().top - st.scroller.getBoundingClientRect().top;
			if (!(rel > -3000 && rel < ch)) return NaN;
			st.anc = line;
			st.ancRel = rel;
			return rel + obs;
		} catch (err) {
			st.ancBad = true;
			st.anc = null;
			return NaN;
		}
	}

	cruiseTick(st, rawDt, steadyDt, t0) {
		const sc = st.scroller;
		const dpr = window.devicePixelRatio || 1;
		const unit = st.unit || 1 / dpr;

		// ---- reads, all before the write ----
		const obs = sc.scrollTop;
		const sh = Math.max(1, sc.scrollHeight);
		const ch = sc.clientHeight;
		// The metrics object is updated in place: a new one every frame is garbage the phone has to collect mid-hold.
		const mxNow = performance.now();
		let m = st.mx;
		if (m) {
			m.sh = sh;
			m.ch = ch;
			m.t = mxNow;
		} else {
			m = st.mx = { sh, ch, mapH: st.el.clientHeight, t: mxNow };
		}
		const max = Math.max(0, sh - ch);
		// Where a line near the top of the screen sits in the note, to tell a real layout shift from a stray nudge.
		const ya = this.readAnchor(st, obs);
		if (st.diag) {
			// How long the reads took: if the page's layout was out of date, the first read pays for all of it.
			const r = performance.now() - t0;
			if (r > st.diag.readWorst) {
				st.diag.readWorst = r;
				st.diag.readAt = st.holdT;
			}
		}

		// Did the webview keep what we asked for to the whole CSS pixel? If so, step on whole pixels from here on.
		if (st.lastWrite !== null && !st.unitKnown && Math.abs(st.lastWrite - Math.round(st.lastWrite)) > 0.01) {
			st.uSeen = (st.uSeen || 0) + 1;
			if (Math.abs(obs - Math.round(obs)) < 0.01) st.uInt = (st.uInt || 0) + 1;
			if (st.uSeen >= 12) {
				st.unitKnown = true;
				if (dpr !== 1 && st.uInt / st.uSeen > 0.9) st.unit = 1;
			}
		}

		// ---- somebody else moved the note (or the end clamped our write): follow what is real, never fight it ----
		// The editor re-measures lines as they are drawn and moves the scroll position to keep the text steady, and
		// that is a move to follow. But a move that the text did not make with it (the scroll position went back
		// while the lines above stayed where they were) is a visible jump, and following it keeps the jump. With a
		// line near the top of the screen as a ruler we can tell the two apart: how far that line moved in the note
		// (l) is how far the note really shifted. If the scroll position moved by the same, follow it as before. If
		// not, go by the ruler: a stray nudge is dropped (our own write puts the note back where it was going), and
		// a shift the editor did not make up for is made up for here. Without a ruler (reading view, nothing drawn
		// near the top) it is the old behaviour.
		let l = NaN;
		if (ya === ya && st.ancY !== null) {
			l = ya - st.ancY;
			if (Math.abs(l) < 0.6) l = 0;
			else if (Math.abs(l) > 600) l = NaN; // not a shift of the lines: the ruler itself changed
		}
		// A fresh ruler line once the old one has scrolled off the top (or is gone). Picked now, before anything is
		// written, so what is read here is the layout the frame starts from.
		if (!(st.ancRel > -20)) {
			const yn = this.pickAnchor(st, obs, ch);
			st.ancY = yn === yn ? yn : ya === ya ? ya : null;
		} else {
			st.ancY = ya;
		}
		if (st.lastWrite !== null) {
			const d = obs - st.lastWrite;
			let move = d;
			if (l === l && Math.abs(d - l) > 1.5) {
				// The note moved by something other than what the lines did. Counted even when "Hold back jumps" is off.
				if (this.settings.holdGuard) move = l;
				if (st.diag) {
					st.diag.jumps++;
					st.diag.jumpPx += Math.abs(d - l);
				}
			}
			if (Math.abs(move) > 1) {
				st.pos += move;
				st.holdGoal += move;
				st.barLast += move;
				if (st.diag) {
					st.diag.nudges++;
					st.diag.nudgePx += Math.abs(move);
				}
			}
		}

		// ---- time: the frame length when frames are even, otherwise what really elapsed ----
		// A hitch (the editor drawing new lines, say) must not turn into a leap: the frame after it would move the note
		// two or three frames' worth at once. At most 1.6 frames' worth is taken at a time, and the rest is paid back
		// over the next frames at up to 30% extra speed, so the hitch reads as a short slow-down that catches up.
		if (st.diag && st.periodKnown && rawDt > st.period * 1.4) {
			// Remember when (and where in the note) late frames happen, to see whether they repeat.
			const L = st.diag.lateAt;
			if (L.length < 300 && (!L.length || st.holdT - L[L.length - 1][0] > 0.1)) L.push([st.holdT, st.pos]);
		}
		const base = st.dtSteady ? steadyDt : Math.min(0.1, Math.max(0.001, rawDt));
		const per = st.periodKnown && st.period ? st.period : 1 / 60;
		let dt = Math.min(base, per * 1.6);
		st.debt = Math.min(0.2, (st.debt || 0) + base - dt);
		if (st.debt > 0 && base <= per * 1.05) {
			const pay = Math.min(st.debt, dt * 0.3);
			dt += pay;
			st.debt -= pay;
		}
		st.dtLast = dt;
		st.holdT += dt;
		if (st.holdT > 0.35 && !st.holdOn) {
			st.holdOn = true;
			st.el.addClass('nm-holding');
		}

		// ---- speed: smoothstep from the starting speed up to the hold speed ----
		const vmax = this.cruiseSpeed(st);
		const u = clamp01(st.holdT / 0.4);
		const ramp = u * u * (3 - 2 * u);
		const v0 = Math.min(st.cv0, vmax);
		const vPrev = st.cv;
		st.cv = v0 + (vmax - v0) * ramp;

		// ---- position: distance = average speed over the frame x time ----
		const dir = st.hold;
		let pos = st.pos + dir * 0.5 * (vPrev + st.cv) * dt;
		pos = Math.min(max, Math.max(0, pos));
		st.pos = pos;

		// ---- the one write ----
		let snapped = Math.round(pos / unit) * unit + 0.001 * unit;
		st.peekComp = 0;
		// Draw ahead stays out of the way of the header / bottom bar. It waits for the press-in animations (0.5 s), and
		// while the bars are animating it does nothing: not before the slide (going down, the bars have not left yet, so
		// the peek would land on the very frame the slide starts), not during it, and not just after it.
		const barsQuiet = !this.settings.animateBars || (this.barsHidden === dir > 0 && mxNow >= (this._barsMoveUntil || 0) + 150);
		const peeked = this.settings.holdLite && st.holdT > 0.5 && barsQuiet && this.drawAhead(st, snapped, dir, ch);
		if (peeked && Math.abs(st.peekComp) > 1) {
			// While the editor drew ahead it shifted the note to keep what is on screen steady (line heights changed).
			// Carry that over, so putting the position back does not undo it.
			pos += st.peekComp;
			st.pos = pos;
			st.holdGoal += st.peekComp;
			st.barLast += st.peekComp;
			snapped = Math.round(pos / unit) * unit + 0.001 * unit;
		}
		if (peeked || snapped !== st.lastWrite) sc.scrollTop = snapped;
		st.lastWrite = snapped;

		if (st.boundMode === 'preview') {
			if (st.diag) this.timePlans(st);
			// Held back only while a finger is on an arrow. A tap, or the glide to rest after letting go, draws normally.
			if (this.settings.holdLite && !this._boostBad && st.hold) this.gateRender(st);
			else this.ungateRender(st);
		}
		this.updateViewport(st, pos);
		this.trackBars(st, pos);
		if (st.diag) {
			const c = performance.now() - t0;
			st.diag.work += c;
			st.diag.prevWork = c;
			if (c > st.diag.workWorst) {
				st.diag.workWorst = c;
				st.diag.workAt = st.holdT;
			}
		}
		st.raf = requestAnimationFrame(st.tick);
	}

	// The "draw ahead" half of the hold setting (Settings > Faster loading and smoother holding; the other
	// half is liteOn). It switches itself off for the note if the editor misbehaves. The editor only draws the part of the note near the
	// screen, and when the screen gets close to the edge of what it has drawn it draws the next stretch in one go.
	// With heavy blocks (maths, callouts) that is a freeze of 100 ms or more every ~500 px. Here, shortly before
	// that would happen, the scroll position is moved just past the drawn edge for an instant and the editor is
	// told to measure, so it draws the next stretch now, in a frame we choose, and the position is put straight back
	// (before anything is painted). Whether this makes freezes shorter depends on the editor; the diagnostics
	// report what it did. Any surprise from the editor switches it off for the rest of the session.
	drawAhead(st, snapped, dir, ch) {
		if (st.cmBad || st.boundMode === 'preview') return false;
		if (st.peekWait > 0) {
			st.peekWait--;
			return false;
		}
		const sc = st.scroller;
		try {
			const cm = st.view && st.view.editor && st.view.editor.cm;
			if (!cm || typeof cm.measure !== 'function' || !cm.viewport || typeof cm.lineBlockAt !== 'function') {
				st.cmBad = true;
				return false;
			}
			const pad = cm.documentPadding ? cm.documentPadding.top : 0;
			const vp = cm.viewport;
			const blk = cm.lineBlockAt(dir > 0 ? vp.to : vp.from);
			const edge = (dir > 0 ? blk.bottom : blk.top) + pad;
			const seen = dir > 0 ? snapped + ch : snapped;
			const ahead = dir > 0 ? edge - seen : seen - edge;
			st.peekWait = 5; // looking is cheap, but not every frame
			if (!(ahead < 700)) return false;
			const t = performance.now();
			const from = dir > 0 ? vp.to : vp.from;
			sc.scrollTop = snapped + dir * Math.max(40, Math.min(420, ahead + 30));
			const set = sc.scrollTop;
			cm.measure();
			// How far the note shifted under us while the editor drew. The editor keeps the line at the top of the
			// PEEKED position steady, and that line is not the one at the top of the real screen: a block on screen
			// that changed height counted in full and moved the real screen by that much when the position was put
			// back. So measure the shift of the ruler line at the top of the real screen instead (and fall back to
			// the editor's own correction if there is no ruler).
			let comp = sc.scrollTop - set;
			const el = st.anc;
			if (el && el.isConnected && st.ancY !== null) {
				const y2 = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
				if (y2 === y2) {
					comp = Math.abs(y2 - st.ancY) < 0.6 ? 0 : y2 - st.ancY;
					st.ancY = y2;
				}
			} else {
				st.ancY = null; // the ruler went with the redraw: pick another next frame
			}
			st.peekComp = comp;
			const redrew = (dir > 0 ? cm.viewport.to : cm.viewport.from) !== from;
			if (!redrew) st.peekWait = 30; // the editor had nothing to draw; do not keep asking
			if (st.diag) {
				const c = performance.now() - t;
				st.diag.peeks++;
				if (redrew) st.diag.redrew++;
				st.diag.peekMs += c;
				if (c > st.diag.peekWorst) st.diag.peekWorst = c;
			}
			return true;
		} catch (err) {
			st.cmBad = true;
			return true; // the scroll position may have been moved: the caller writes the real one back
		}
	}

	// Hands the note from the hold engine to the spring, keeping its speed. The spring lands one full step from
	// where the press began (a tap), or a short coast further on if the hold was already faster than that.
	cruiseToSpring(st) {
		if (!st.cruise) return;
		const dir = st.hold;
		const v = st.cv * dir;
		const w = Math.min(12, Math.max(9, this.glideOmega()));
		const mx = st.mx || this.readMetrics(st, true);
		const max = Math.max(0, mx.sh - mx.ch);
		// A press that lasted half a second is a hold, not a tap: it stops where it carried the note, not at the heading.
		// (A slower tap used to count as a hold and moved the note only a few pixels.)
		const held = performance.now() - st.pressT > 500;
		const goal = st.headTap && held ? st.pos : Math.min(max, Math.max(0, st.holdGoal));
		const coast = st.pos + v / w; // exactly the distance an exponential stop from speed v takes
		let target = dir > 0 ? Math.max(goal, coast) : Math.min(goal, coast);
		// A tap to a heading ends exactly on it, not past it.
		if (st.headTap && !held) target = dir > 0 ? Math.max(goal, st.pos) : Math.min(goal, st.pos);
		st.target = Math.min(max, Math.max(0, target));
		st.vel = v;
		st.omega = w;
		st.cruise = false;
		st.cv = 0;
		st.lastWrite = null; // the spring takes a fresh reading on its first frame
	}

	// Frame time for the physics, steadied. A screen shows frames at a fixed rate, but the timestamps we are
	// handed wobble by a millisecond or so; at 1200 px/s that is a pixel of wobble in the note. So a frame
	// that is (nearly) a whole number of refresh periods long counts as exactly that many. A frame that came
	// late is capped at a little over one period: moving two frames' worth in one go reads as a leap, while
	// moving one frame's worth reads as a brief slow-down.
	frameDt(st, raw) {
		// The last 15 frame times live in a fixed ring and are sorted in a scratch array with an insertion
		// sort, so a frame allocates nothing (this runs at the screen's refresh rate, up to 120+ times a second).
		let ring = st.dtRing;
		if (!ring) {
			ring = st.dtRing = new Float64Array(15);
			st.dtTmp = new Float64Array(15);
			st.dtN = 0;
			st.dtI = 0;
		}
		if (raw > 0) {
			ring[st.dtI] = raw;
			st.dtI = (st.dtI + 1) % 15;
			if (st.dtN < 15) st.dtN++;
		}
		let period = st.period || 1 / 60;
		let known = false;
		// The refresh rate you chose (0 = automatic). It is only trusted while the frames really arrive at that
		// rate, so a wrong choice can never make the scrolling run too fast or too slow.
		const rate = this.settings.refreshRate;
		const manual = rate > 0 ? 1 / rate : 0;
		if (st.dtN >= 6) {
			const n = st.dtN;
			const tmp = st.dtTmp;
			for (let i = 0; i < n; i++) {
				const v = ring[i];
				let j = i - 1;
				while (j >= 0 && tmp[j] > v) {
					tmp[j + 1] = tmp[j];
					j--;
				}
				tmp[j + 1] = v;
			}
			const med = tmp[n >> 1];
			if (med > 0.003 && med < 0.05) {
				if (manual && Math.abs(med / manual - 1) < 0.12) {
					st.period = manual;
				} else {
					// A frame time within 5% of a real refresh rate counts as exactly that rate. Once the period is
					// known it only moves when the screen has really changed rate (adaptive refresh switching between
					// 60 and 120 Hz), not for every millisecond of wobble in the median.
					const hz = nearestHz(1 / med);
					const want = hz ? 1 / hz : med;
					if (!st.periodKnown) st.period = want;
					else if (Math.abs(want - st.period) > st.period * 0.04) st.period += (want - st.period) * 0.35;
				}
				st.periodKnown = true;
				period = st.period;
				known = true;
			}
		} else if (st.periodKnown) {
			// A new press clears the ring, but the screen's refresh period has not changed. Keep using it, so the
			// first frames are steadied too instead of running on raw timestamps.
			period = st.period;
			known = true;
		} else if (manual && raw > 0 && Math.abs(raw / manual - 1) < 0.3) {
			// Very first frames of a view: start from the chosen rate rather than from raw timestamps.
			period = manual;
			known = true;
		}
		st.dtSteady = false;
		if (!(raw > 0)) return 0.001;
		if (!known) return Math.min(0.034, Math.max(0.001, raw));
		const ratio = raw / period;
		const n = Math.max(1, Math.round(ratio));
		const snap = Math.abs(ratio - n) < 0.3;
		let dt = snap ? n * period : raw;
		dt = Math.min(dt, period * 1.3, 0.05);
		st.dtSteady = snap;
		return Math.max(0.001, dt);
	}

	reportDiag(st) {
		const d = st.diag;
		st.diag = null;
		// A short tap says nothing, but a press that ended any other way than lifting the finger is exactly what to see.
		if (!d || (d.frames < 12 && (!d.why || d.why === 'pointerup' || d.why === 'restart'))) return;
		const ms = (n) => (Math.round(n * 10) / 10).toString();
		const msg =
			this.repeatLine(d.lateAt, ms) +
			(d.rnN || d.rgN ? 'Reading view render passes: ' + d.rnN + ', avg ' + ms(d.rnN ? d.rnMs / d.rnN : 0) + ' ms, worst ' + ms(d.rnWorst) + ' ms; held back: ' + d.rgN + '\n' : '') +
			(d.vdN ? 'Reading view re-plans: ' + d.vdN + ', avg ' + ms(d.vdMs / d.vdN) + ' ms, worst ' + ms(d.vdWorst) + ' ms\n' : '') +
			(this.settings.holdLite ? 'Draw ahead: ' + d.peeks + ' tries, editor drew on ' + d.redrew + ' (worst ' + ms(d.peekWorst) + ' ms)' + (st.cmBad ? ', then switched off' : '') + '\n' : '') +
			(this._barsProbe ? 'Bars ' + (this._barsProbe.hidden ? 'away' : 'back') + ' (header transform/opacity): ' + (this._barsProbe.s.join(', ') || 'no samples') + '\nHeader classes: ' + (this._barsProbe.cls || '-').slice(0, 80) + (this._barsProbe.style ? ' | inline: ' + this._barsProbe.style.slice(0, 80) : '') + '\n' : '') +
			this.loadLine() +
			'Ended by: ' + (d.why || '?') + ' after ' + ms(d.ms / 1000) + ' s' + (d.recaptured ? ' (touch re-grabbed ' + d.recaptured + 'x)' : '') + '\n' +
			'Hold: ' + d.frames + ' frames, avg ' + ms(d.sum / d.frames) + ' ms, worst ' + ms(d.worst) + ' ms\n' +
			'Late frames: ' + d.late + ' of ' + d.frames + (d.late ? ' (plugin ' + d.lateOurs + ', note or screen ' + d.lateOther + ')' : '') + '\n' +
			'Our work: ' + ms(d.work / d.frames) + ' ms per frame, worst ' + ms(d.workWorst) + ' ms at ' + ms(d.workAt) + ' s into the hold (reads ' + ms(d.readWorst) + ' ms at ' + ms(d.readAt) + ' s)\n' +
			'Nudges from the note: ' + d.nudges + (d.nudges ? ' (avg ' + ms(d.nudgePx / d.nudges) + ' px)' : '') + '\n' +
			(this.settings.holdGuard ? 'Jumps held back: ' : 'Jumps seen (not held back): ') + d.jumps + (d.jumps ? ' (avg ' + ms(d.jumpPx / d.jumps) + ' px)' : '') + (st.ancBad ? ' (no ruler line in this note)' : '') + '\n' +
			'Frame rate: ' + (st.period ? Math.round(1 / st.period) + ' Hz' : '?') + (this.settings.refreshRate ? ' (set to ' + this.settings.refreshRate + ' Hz)' : ' (automatic)') +
			', step grid: ' + (st.unit === 1 ? 'whole pixels' : 'device pixels');
		new Notice(msg, 9000);
	}

	// Do the late frames come at regular times (something running in the background) or at regular distances
	// (the editor drawing a new chunk of the note)? The steadier of the two is the likelier culprit.
	repeatLine(L, ms) {
		if (!L || L.length < 4) return '';
		const gt = [];
		const gp = [];
		for (let i = 1; i < L.length; i++) {
			gt.push(L[i][0] - L[i - 1][0]);
			gp.push(Math.abs(L[i][1] - L[i - 1][1]));
		}
		const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
		const spread = (a) => {
			const m = med(a);
			return m ? Math.round((med(a.map((x) => Math.abs(x - m))) / m) * 100) : 100;
		};
		return 'Late frames come every ' + ms(med(gt)) + ' s (+-' + spread(gt) + '%) or ' + Math.round(med(gp)) + ' px (+-' + spread(gp) + '%)\n';
	}

	engineStop(st) {
		this.liteOff();
		this.ungateRender(st);
		if (st.raf) cancelAnimationFrame(st.raf);
		st.raf = 0;
		st.running = false;
		st.lastWrite = null;
		st.vel = 0;
		st.hold = 0;
		st.cruise = false;
		st.cv = 0;
		st.lead = false;
		if (st.repeatTimer) clearTimeout(st.repeatTimer);
		if (st.repeat) clearInterval(st.repeat);
		st.repeatTimer = null;
		st.repeat = null;
		if (st.pressTimer) clearTimeout(st.pressTimer);
		st.pressTimer = null;
		st.holdOn = false;
		if (st.el) st.el.removeClass('nm-press-up', 'nm-press-down', 'nm-holding');
	}

	// Lets the pressed look finish: even a very quick tap shows the full press-and-release.
	releasePress(st) {
		if (!st.el) return;
		if (st.pressTimer) clearTimeout(st.pressTimer);
		const wait = Math.max(0, 260 - (performance.now() - st.pressT));
		const done = () => {
			st.pressTimer = null;
			st.holdOn = false;
			st.el.removeClass('nm-press-up', 'nm-press-down', 'nm-holding');
		};
		if (wait > 0) st.pressTimer = setTimeout(done, wait);
		else done();
	}

	// Where the next (dir 1) or previous (dir -1) heading sits, as a scroll position; null if there is none that way.
	// The headings come from Obsidian's own list for the note. In the reading view the section that holds the heading
	// says where it is; in the editor the line's block does.
	arrowHeading(st, dir) {
		try {
			const view = st.view;
			const sc = st.scroller;
			if (!view || !view.file || !sc) return null;
			const cache = this.app.metadataCache.getFileCache(view.file);
			const heads = cache && cache.headings;
			if (!heads || !heads.length) return null;
			const mode = st.boundMode === 'preview' ? 'preview' : 'source';
			const top = this.pageTopLine(st, view, mode, sc);
			const mx = st.mx || this.readMetrics(st, true);
			const max = Math.max(0, mx.sh - mx.ch);
			const here = st.running ? st.target : sc.scrollTop;
			// Walk the headings in the direction of the tap, starting just past the top of the screen (half a line of room,
			// so the heading you have just landed on is not picked again). The first one that is a real move away wins;
			// one that is too close, or that the note cannot be scrolled to, is skipped so a tap never does nothing.
			const list = dir > 0 ? heads.filter((h) => h.position.start.line > top + 0.5) : heads.filter((h) => h.position.start.line < top - 0.5).reverse();
			for (const h of list) {
				const y = this.headingY(view, mode, h.position.start.line);
				if (y === null) continue;
				const to = Math.min(max, Math.max(0, y - 6));
				if ((to - here) * dir >= 24) return to;
			}
			return null;
		} catch (err) {
			return null;
		}
	}

	// Scroll position of a heading's line: the reading view's section that holds it, or the editor's block for the line.
	headingY(view, mode, line) {
		if (mode === 'preview') {
			const r = view.previewMode && view.previewMode.renderer;
			const secs = r && r.sections;
			if (!Array.isArray(secs) || typeof r.getSectionTop !== 'function') return null;
			const sec = secs.find((x) => x.start && x.end && x.shown !== false && x.start.line <= line && x.end.line >= line);
			const y = sec ? r.getSectionTop(sec) : -1;
			return y >= 0 ? y : null;
		}
		const cm = view.editor && view.editor.cm;
		if (!cm || !cm.state || line + 1 > cm.state.doc.lines) return null;
		const pad = cm.documentPadding ? cm.documentPadding.top : 0;
		return cm.lineBlockAt(cm.state.doc.line(line + 1).from).top + pad;
	}

	// Scroll by a relative amount; repeated calls add up while a glide is running.
	nudge(st, delta) {
		const sc = st.scroller;
		if (!sc) return;
		const base = st.running ? st.target : sc.scrollTop;
		this.glide(st, base + delta, this.glideOmega());
	}

	startHold(st, dir) {
		this.endHold(st);
		const sc = st.scroller;
		if (!sc) return;
		const step = this.settings.stepSize * dir;
		// With Arrow tap set to a heading, a tap goes to the next or previous heading. A note with none that way
		// falls back to a plain step. Holding still scrolls (see cruiseToSpring).
		const headY = this.settings.arrowTap === 'heading' ? this.arrowHeading(st, dir) : null;
		st.headTap = headY !== null;
		st.diag = this.settings.diagnostics
			? { frames: 0, sum: 0, late: 0, lateOurs: 0, lateOther: 0, prevWork: 0, worst: 0, work: 0, workWorst: 0, nudges: 0, nudgePx: 0, jumps: 0, jumpPx: 0, recaptured: 0, why: '', ms: 0, readWorst: 0, readAt: 0, workAt: 0, lateAt: [], peeks: 0, redrew: 0, peekMs: 0, peekWorst: 0, vdN: 0, vdMs: 0, vdWorst: 0, rnN: 0, rnMs: 0, rnWorst: 0, rgN: 0 }
			: null;
		this._barsProbe = null; // the diagnostics line about the bars is per hold
		if (st.pressTimer) clearTimeout(st.pressTimer);
		st.pressTimer = null;
		st.pressT = performance.now();
		st.holdOn = false;
		st.peekWait = 0; // draw ahead may look from the first frame of every hold
		st.anc = null; // the ruler line is picked again at the first frame
		st.ancY = null;
		st.ancBad = false;
		st.ancRel = -1e9;
		if (st.el) {
			st.el.removeClass('nm-press-up', 'nm-press-down', 'nm-holding');
			st.el.addClass(dir < 0 ? 'nm-press-up' : 'nm-press-down');
		}

		if (!this.settings.smooth) {
			// No animation: step now, then repeat while the finger stays down.
			this.nudge(st, headY !== null ? headY - sc.scrollTop : step);
			st.repeatTimer = setTimeout(() => {
				st.repeat = setInterval(() => this.nudge(st, step * 0.4), 90);
			}, 350);
			return;
		}

		// The press starts moving at once (a small push, then a ramp up to cruise
		// speed). Releasing early finishes the full step, so a tap always moves
		// one step and a hold never stalls between the two.
		this.liteOn();
		this.prepBars();
		// Pick up from whatever the note is doing (a glide that is still settling, say) so nothing jerks.
		const moving = st.running;
		const base = moving ? st.pos : sc.scrollTop;
		const v0 = moving ? Math.max(0, st.vel * dir) : 0;
		const mx = this.readMetrics(st, true);
		if (!moving) this.engineStart(st);
		st.pos = base;
		st.holdGoal = headY !== null ? headY : (moving ? st.target : base) + step;
		st.hold = dir;
		st.holdT = 0;
		st.cv0 = v0;
		st.cv = v0;
		st.debt = 0;
		st.vel = 0;
		st.lastWrite = null;
		st.target = Math.min(Math.max(0, mx.sh - mx.ch), Math.max(0, base));
		st.cruise = true;
	}

	endHold(st, why) {
		if (st.diag) {
			st.diag.why = why || 'restart';
			st.diag.ms = performance.now() - st.pressT;
		}
		if (st.repeatTimer) clearTimeout(st.repeatTimer);
		if (st.repeat) clearInterval(st.repeat);
		st.repeatTimer = null;
		st.repeat = null;

		if (st.cruise) this.cruiseToSpring(st); // the spring then eases the note to a soft stop
		st.headTap = false;
		st.hold = 0;
		if (st.diag) this.reportDiag(st);
		this.releasePress(st);
	}

	unbind(st) {
		if (!st.scroller) return;
		if (st.ro) {
			st.ro.unobserve(st.scroller);
			if (st.roContent) st.ro.unobserve(st.roContent);
		}
		st.roContent = null;
		this.tlDrop(st); // the animation is tied to this scroller
		st.scroller.removeEventListener('scroll', st.onScroll);
		st.scroller.removeEventListener('touchstart', st.onUser);
		if (st.onTouchOn) {
			st.scroller.removeEventListener('touchstart', st.onTouchOn);
			st.scroller.removeEventListener('touchend', st.onTouchOff);
			st.scroller.removeEventListener('touchcancel', st.onTouchOff);
		}
		st.touching = false;
		st.scroller.removeEventListener('wheel', st.onUser);
		st.scroller.style.scrollBehavior = st.prevBehavior || '';
		st.scroller = null;
	}

	findScroller(view) {
		const root = view.contentEl;
		if (view.getMode && view.getMode() === 'preview') {
			return root.querySelector('.markdown-preview-view');
		}
		return root.querySelector('.cm-scroller');
	}

	// Cheap check for hot paths (wheel): only look the scroller up again if the view changed mode
	// or the element went away.
	ensureScroller(view, st) {
		const mode = view.getMode ? view.getMode() : '';
		if (st.scroller && st.scroller.isConnected && st.boundMode === mode) return;
		this.bindScroller(view, st);
	}

	bindScroller(view, st) {
		st.boundMode = view.getMode ? view.getMode() : '';
		const sc = this.findScroller(view);
		if (sc === st.scroller) {
			if (sc && st.ro && !st.roContent) this.observeContent(st, sc);
			return;
		}
		this.engineStop(st);
		this.unbind(st);
		st.scroller = sc;
		if (sc) {
			// A theme with scroll-behavior: smooth would restart its own animation on every
			// frame we set scrollTop, which looks like stutter. Our spring does the easing.
			st.prevBehavior = sc.style.scrollBehavior;
			sc.style.scrollBehavior = 'auto';
			if (st.ro) {
				st.ro.observe(sc);
				this.observeContent(st, sc);
			}
			sc.addEventListener('scroll', st.onScroll, { passive: true });
			st.onTouchOn = () => {
				st.touching = true;
			};
			st.onTouchOff = () => {
				st.touching = false;
				st.pageLastMove = Math.max(st.pageLastMove || 0, performance.now() - NM_QUIET / 2); // a short grace, then it goes
			};
			sc.addEventListener('touchstart', st.onTouchOn, { passive: true });
			sc.addEventListener('touchend', st.onTouchOff, { passive: true });
			sc.addEventListener('touchcancel', st.onTouchOff, { passive: true });
			sc.addEventListener('touchstart', st.onUser, { passive: true });
			sc.addEventListener('wheel', st.onUser, { passive: true });
		}
	}

	// The note's own height changes as lines are measured or rendered; the scroller's box does not, so the
	// content element is watched too. It may not exist yet when the note is first bound; render() retries.
	observeContent(st, sc) {
		st.roContent = sc.querySelector('.cm-content, .markdown-preview-sizer');
		if (st.roContent) st.ro.observe(st.roContent);
	}

	// Everything that depends only on settings and device margins. Re-run only when one changes.
	styleKey() {
		const s = this.settings;
		return [
			s.style, s.side, s.touchEnabled, s.showArrows, s.hitWidth, this.barWidth(), s.arrowSize,
			s.thumbColor, s.thumbOpacity, s.shape, s.glow, s.glowColor, s.glowBlur, s.glowSpread,
			s.glowOpacity, s.showTrack, s.width, s.top, s.height, s.hideScrollbar, s.holdSpeed,
			this.inset('insetTop'), this.inset('insetBottom'), this.inset('insetEdge'), this.inset('mapEdge'),
			s.style === 'scrollbar' ? 0 : this.inset('mapTop') + '/' + this.inset('mapBottom'),
		].join('|');
	}

	applyStyle(view, st) {
		const s = this.settings;
		const sb = s.style === 'scrollbar';
		const left = s.side === 'left';
		st.pageGeo = null;
		st.pageVDirty = true;

		st.el.toggleClass('nm-scrollbar', sb);
		st.el.toggleClass('nm-has-arrows', sb && s.showArrows);
		st.el.toggleClass('nm-touch-off', !s.touchEnabled);
		st.el.toggleClass('nm-hidden', !!s.hideScrollbar);
		if (!s.touchEnabled) st.dragging = false;
		if ((!s.touchEnabled && !this.arrowsOn(s)) || s.hideScrollbar) {
			this.engineStop(st);
			st.dragging = false;
			this.settleBars();
		}
		// The strip owns its own column: the note is padded away from it, so on a normal open
		// nothing overlaps the scrollbar area (zooming is the only case that may).
		// Hidden: give the note its full width back.
		st.host.toggleClass('note-minimap-pad-left', left && !s.hideScrollbar);
		st.host.toggleClass('note-minimap-pad-right', !left && !s.hideScrollbar);
		st.el.toggleClass('note-minimap-left', left);
		st.el.toggleClass('note-minimap-right', !left);

		if (sb) {
			// Bar width and touch area are independent settings that co-exist: the touch
			// column is never narrower than the bar (plus its edge gap and a little air).
			const hitW = this.touchWidth();
			const edgeGap = this.inset('insetEdge');
			st.host.style.removeProperty('--nm-width');
			st.host.style.setProperty('--nm-gutter', hitW + edgeGap + 'px');
			st.el.style.setProperty('--nm-width', hitW + 'px');
			st.el.style.setProperty('--nm-thumb', this.barWidth() + 'px');
			st.el.style.setProperty('--nm-glyph', Math.min(20, Math.max(10, this.barWidth())) + 'px');
			st.el.style.setProperty('--nm-arrow', s.arrowSize + 'px');
			st.el.style.setProperty('--nm-flow', Math.round(Math.min(800, Math.max(300, 480000 / Math.max(1, s.holdSpeed)))) + 'ms');
			st.el.style.setProperty('--nm-arrow-gap', (s.showArrows ? s.arrowSize : 0) + 'px');
			const color = s.thumbColor || 'var(--interactive-accent)';
			const radius = { pill: '999px', rounded: '6px', square: '0px' }[s.shape] || '999px';
			st.el.style.setProperty('--nm-thumb-color', color);
			st.el.style.setProperty('--nm-thumb-opacity', String(s.thumbOpacity));
			st.el.style.setProperty('--nm-thumb-radius', radius);
			const glowBase = s.glowColor || s.thumbColor;
			const glowCss = glowBase
				? hexToRgba(glowBase, s.glowOpacity)
				: 'color-mix(in srgb, var(--interactive-accent) ' + Math.round(s.glowOpacity * 100) + '%, transparent)';
			st.el.style.setProperty(
				'--nm-thumb-shadow',
				s.glow ? '0 0 ' + s.glowBlur + 'px ' + s.glowSpread + 'px ' + glowCss : 'none'
			);
			st.el.style.setProperty(
				'--nm-thumb-shadow-active',
				s.glow ? '0 0 ' + s.glowBlur * 1.5 + 'px ' + (s.glowSpread + 1) + 'px ' + glowCss : 'none'
			);
			st.el.style.setProperty('--nm-track-opacity', s.showTrack ? '0.5' : '0');
			const iTop = this.inset('insetTop');
			const iBottom = this.inset('insetBottom');
			st.el.style.setProperty('--nm-top', iTop + 'px');
			st.el.style.setProperty('--nm-height', 'calc(100% - ' + (iTop + iBottom) + 'px)');
			st.el.style.setProperty('--nm-edge', this.inset('insetEdge') + 'px');
			// Left over from a minimap drag; the scrollbar never uses the dimming overlays.
			st.el.style.removeProperty('--nm-fade-top');
			st.el.style.removeProperty('--nm-fade-bot');
			st.el.style.removeProperty('--nm-band'); // only the minimap's window uses it
		} else {
			st.vpEl.style.removeProperty('transform');
			st.vpEl.style.removeProperty('top');
			st.vpEl.style.removeProperty('height');
			st.lastVpH = null;
			st.lastVpTop = null;
			// Its own margins (measured per device unless you set them): below the header, above the bottom bar, off the edge.
			// Top offset and Height are shares of that free space (0 and 100 fill all of it).
			const mTop = this.inset('mapTop');
			const mBottom = this.inset('mapBottom');
			const mEdge = this.inset('mapEdge');
			const w = s.width + '%';
			st.host.style.setProperty('--nm-gutter', 'calc(' + w + ' + ' + mEdge + 'px)');
			st.host.style.setProperty('--nm-width', w);
			st.el.style.setProperty('--nm-width', w);
			st.el.style.setProperty('--nm-edge', mEdge + 'px');
			const free = '(100% - ' + (mTop + mBottom) + 'px)';
			const topCss = 'calc(' + mTop + 'px + ' + free + ' * ' + s.top / 100 + ')';
			st.el.style.setProperty('--nm-top', topCss);
			st.el.style.setProperty('--nm-bottom', mBottom + 'px');
			st.el.style.setProperty(
				'--nm-height',
				s.top <= 0 && s.height >= 100
					? 'auto'
					: 'min(calc(' + free + ' * ' + s.height / 100 + '), calc(100% - ' + topCss + ' - ' + mBottom + 'px))'
			);
			this.applyPaletteVars(st);
			// The window over the part of the note you see (its fill, rim and glow) is the colour of the page bubble, not the theme's text
			// accent, which is a different colour in many themes.
			st.el.style.setProperty('--nm-band', this.accentOf(st));
		}

		st.el.toggleClass('nm-sized', !sb && !(s.top <= 0 && s.height >= 100));
		st.findEl = null;
		this.syncFind(st); // the margins may have changed: keep clear of the Find bar if it is open

		if (st.style !== s.style) {
			this.dropGroove(st); // a fold left over from the other style must not carry across
			if (st.groove) st.groove.folded = false;
			st.style = s.style;
			st.text = null;
			st.stripH = 0;
			st.lastVpH = null;
			st.lastVpTop = null;
			st.linesEl.style.removeProperty('transform');
			this.clearLines(st);
		}
	}

	render(view, st) {
		const s = this.settings;
		const sb = s.style === 'scrollbar';
		const key = this._key;
		const padCls = s.side === 'left' ? 'note-minimap-pad-left' : 'note-minimap-pad-right';
		// Re-apply only if a setting changed, or something outside the plugin stripped our markup.
		if (st.renderKey !== key || !st.el.isConnected || (!s.hideScrollbar && !st.host.classList.contains(padCls))) {
			this.applyStyle(view, st);
			st.renderKey = key;
		}

		// Fast rendering draws the minimap on one canvas; otherwise it is a div per bar.
		const wantCanvas = !!s.fastRender && !sb;
		if (!!st.canvas !== wantCanvas) {
			this.clearLines(st);
			if (wantCanvas) this.makeCanvas(st);
			else this.dropCanvas(st);
			st.text = null;
			st.linesEl.style.removeProperty('transform');
		}

		if (s.hideScrollbar) {
			// Hidden: nothing to draw. The bars are rebuilt on show if the note changed meanwhile.
		} else if (sb) {
			if (st.linesEl.firstChild) this.clearLines(st);
		} else {
			// Reading the whole note out of the editor is not free, and a refresh also runs for layout
			// changes, pane switches and the like, so only do it when the text may have changed.
			if (st.file !== view.file) {
				st.file = view.file;
				st.textDirty = true;
			}
			if (st.textDirty || st.text === null) {
				st.textDirty = false;
				const text = view.getViewData();
				if (text !== st.text) {
					st.text = text;
					const res = classify(text, MAX_ROWS);
					// Blank lines take no row of their own, so the picture is one unbroken column of bars with no gaps.
					res.items = res.items.filter((it) => it.cls !== 'nm-blank');
					if (wantCanvas) this.buildMap(st, res);
					else this.buildLines(st, res);
				}
			}
		}

		this.ensureScroller(view, st);
		if (st.scroller && st.ro && !st.roContent) this.observeContent(st, st.scroller);
		this.updateViewport(st);
	}

	clearLines(st) {
		st.linesEl.empty();
		st.rows = [];
		st.items = null;
		st.tops = null;
		st.mapDirty = true;
		if (st.canvas) this.drawMap(st, st.el.clientHeight);
	}

	// ---- Fast rendering: the minimap on a single canvas ----------------------
	// The normal minimap is one <div> per bar (up to 3000), and the browser has to style and lay out
	// every one. Here the classified lines are kept in an array and only the bars that are in view
	// are painted, so the cost no longer grows with the length of the note.

	makeCanvas(st) {
		if (st.canvas) return;
		const cv = document.createElement('canvas');
		cv.className = 'note-minimap-canvas';
		st.clipEl.appendChild(cv);
		st.canvas = cv;
		st.ctx = cv.getContext('2d');
		st.cvDirty = true;
		st.mapDirty = true;
		st.drawnTop = null;
	}

	dropCanvas(st) {
		if (!st.canvas) return;
		st.canvas.remove();
		st.canvas = null;
		st.ctx = null;
		st.items = null;
	}

	// Keeps the classified lines and works out the strip height; drawMap paints from them.
	buildMap(st, res) {
		st.items = res.items;
		st.tops = null; // where each line really sits in the note is read again on the next update
		st.stripH = res.items.length * ROW;
		st.mapDirty = true;
	}

	mapTextColor() {
		if (!this._mapText) this._mapText = getComputedStyle(document.body).color || '#888888';
		return this._mapText;
	}

	// The colours the note really uses, read from the live theme by styling throw-away elements the way the note
	// styles its own (heading levels, bold, italic, links, tags, code, highlight ...). Cached until the theme changes.
	mapPalette() {
		if (this._pal) return this._pal;
		const pal = {};
		const cs = (el) => getComputedStyle(el);
		const clear = (c) => !c || c === 'transparent' || /(,\s*0|\/\s*0%?)\s*\)$/.test(c);
		const solid = (c) => {
			const mt = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(c || '');
			return mt ? 'rgb(' + mt[1] + ',' + mt[2] + ',' + mt[3] + ')' : c;
		};
		let root = null;
		try {
			root = document.body.createDiv({ cls: 'markdown-rendered markdown-preview-view nm-probe' });
			root.style.cssText = 'position:fixed;left:-9999px;top:0;width:240px;visibility:hidden;pointer-events:none;';
			const mk = (tag, cls) => root.createEl(tag, cls ? { cls } : {});
			const col = (el) => cs(el).color;
			const bodyCs = cs(document.body);
			const sp = mk('span');
			// A theme variable as a real colour, or the fallback when the theme does not define it.
			const v = (name, fb) => {
				if (!bodyCs.getPropertyValue(name).trim()) return fb;
				sp.style.color = 'var(' + name + ')';
				return col(sp);
			};
			pal.text = col(mk('p'));
			for (let n = 1; n <= 6; n++) pal['h' + n] = col(mk('h' + n));
			pal.b = col(mk('strong'));
			pal.i = col(mk('em'));
			const mark = mk('mark');
			pal.hl = clear(cs(mark).backgroundColor) ? col(mark) : solid(cs(mark).backgroundColor);
			pal.ic = col(mk('code'));
			pal.wl = col(mk('a', 'internal-link'));
			pal.ml = col(mk('a', 'external-link'));
			pal.tag = col(mk('a', 'tag'));
			pal.s = col(mk('del'));
			pal.mt = pal.text;
			pal.faint = v('--text-faint', pal.text);
			pal.lm = v('--list-marker-color', v('--text-muted', pal.text));
			pal.quote = col(mk('blockquote'));
			pal.qb = v('--blockquote-border-color', v('--interactive-accent', pal.faint));
			pal.hr = v('--hr-color', pal.faint);
			pal.code = pal.ic;
			const cb = v('--code-background', null);
			pal.codeBg = cb && !clear(cb) ? cb : pal.faint;
		} catch (e) {
			// Anything the probe could not read falls back to the theme's text colour below.
		} finally {
			if (root) root.remove();
		}
		const base = pal.text || this.mapTextColor();
		for (const k of ['text', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'b', 'i', 'hl', 'ic', 'wl', 'ml', 'tag', 's', 'mt', 'faint', 'lm', 'quote', 'qb', 'hr', 'code', 'codeBg']) {
			if (!pal[k]) pal[k] = base;
		}
		this._pal = pal;
		return pal;
	}

	// The colour of one callout type (info, tip, warning ...), as the theme sets it for that type.
	calloutColor(type) {
		if (!this._coCache) this._coCache = new Map();
		let c = this._coCache.get(type);
		if (c) return c;
		let root = null;
		try {
			root = document.body.createDiv({ cls: 'markdown-rendered markdown-preview-view nm-probe' });
			root.style.cssText = 'position:fixed;left:-9999px;top:0;width:240px;visibility:hidden;pointer-events:none;';
			const el = root.createDiv({ cls: 'callout' });
			el.setAttribute('data-callout', type);
			const raw = getComputedStyle(el).getPropertyValue('--callout-color').trim();
			c = raw ? (/^[\d.\s,]+$/.test(raw) ? 'rgb(' + raw + ')' : raw) : this.mapPalette().tag;
		} catch (e) {
			c = this.mapPalette().tag;
		} finally {
			if (root) root.remove();
		}
		this._coCache.set(type, c);
		return c;
	}

	// The same colours for the one-div-per-bar minimap (Fast rendering off): the bars take them from variables on the strip.
	applyPaletteVars(st) {
		const pal = this.mapPalette();
		for (const k of ['text', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'b', 'tag', 'faint', 'quote', 'hr', 'code']) st.el.style.setProperty('--nm-c-' + k, pal[k]);
	}

	// Where each line of the note really is. The strip used to give every line the same 3 px, so a callout, a block of
	// maths or a wrapped paragraph threw the picture off the thumb; now every line is put at its true place in the note
	// (the same scroll positions the thumb uses). tops[i] is in px of the note; lines that share a block (display maths,
	// a collapsed properties block) share its top.
	computeTops(st, sh) {
		const t0 = performance.now();
		const items = st.items;
		const n = items.length;
		const tops = new Float32Array(n);
		let ok = false;
		try {
			const view = st.view;
			if (view && st.boundMode === 'preview') {
				const r = view.previewMode && view.previewMode.renderer;
				const secs = r && r.sections;
				if (Array.isArray(secs) && secs.length) {
					// The same walk Obsidian uses to stack its sections: heights not measured yet are guessed.
					const sTop = new Array(secs.length);
					const sH = new Array(secs.length);
					let acc = 0;
					for (let i = 0; i < secs.length; i++) {
						const sec = secs[i];
						let h = sec.height;
						if (!sec.computed && h === 0 && i > 0) h = acc / i;
						if (!sec.shown) h = 0;
						sTop[i] = acc;
						sH[i] = h;
						acc += h;
					}
					let p = 0;
					for (let i = 0; i < n; i++) {
						const ln = items[i].ln;
						while (p < secs.length - 1 && secs[p].end && secs[p].end.line < ln) p++;
						const sec = secs[p];
						if (!sec || !sec.start || !(sH[p] > 0)) {
							tops[i] = sTop[p] || 0;
							continue;
						}
						const lines = Math.max(1, (sec.end ? sec.end.line : sec.start.line) - sec.start.line + 1);
						const f = Math.min(1, Math.max(0, (ln - sec.start.line) / lines));
						tops[i] = sTop[p] + f * sH[p];
					}
					ok = true;
				}
			} else if (view) {
				const cm = view.editor && view.editor.cm;
				if (cm && cm.state && typeof cm.lineBlockAt === 'function') {
					const doc = cm.state.doc;
					const pad = cm.documentPadding ? cm.documentPadding.top : 0;
					let prevFrom = -1;
					let prevTop = 0;
					for (let i = 0; i < n; i++) {
						const ln = items[i].ln;
						if (ln + 1 > doc.lines) {
							tops[i] = prevTop;
							continue;
						}
						const blk = cm.lineBlockAt(doc.line(ln + 1).from);
						if (blk.from === prevFrom) {
							tops[i] = prevTop;
							continue;
						}
						prevFrom = blk.from;
						prevTop = blk.top + pad;
						tops[i] = prevTop;
					}
					ok = true;
				}
			}
		} catch (e) {
			ok = false;
		}
		if (!ok) {
			// No layout to read (or it failed): every line gets an equal share of the note, as before.
			const each = Math.max(1, sh) / Math.max(1, n);
			for (let i = 0; i < n; i++) tops[i] = i * each;
		}
		st.tops = tops;
		st.topsSh = sh;
		st.topsAt = performance.now();
		st.topsMs = st.topsAt - t0; // what the next re-read is spaced by (see ensureTops)
	}

	// Brings the table of real line positions up to date. The editor corrects its guess of the note's height as it
	// draws, so it is read again when the height has moved; how soon it may be read again depends on what the last read
	// cost (eight times that, between 33 and 200 ms), so a cheap read keeps up and a costly one is spaced out.
	ensureTops(st, sh) {
		const items = st.items;
		if (!items || !items.length) return false;
		if (!st.tops || st.tops.length !== items.length || (Math.abs(sh - st.topsSh) > 2 && performance.now() - st.topsAt > Math.min(200, Math.max(33, (st.topsMs || 0) * 8)))) this.computeTops(st, sh);
		return true;
	}

	// Where a height in the note falls among the rows of the minimap, as a fractional row. The rows are an even column
	// (no gaps), the note is not, so between two lines the position is shared out in proportion: the thumb always sits
	// over exactly the rows that are on screen, and a touch on a row goes to exactly where that line is.
	rowAtY(st, y, sh) {
		const n = st.items ? st.items.length : 0;
		if (!n) return 0;
		const tops = st.tops;
		if (!tops || tops.length !== n) return Math.max(0, Math.min(n, (y / Math.max(1, sh)) * n));
		if (y <= tops[0]) return 0;
		if (y >= sh) return n;
		let lo = 0;
		let hi = n - 1; // last row whose top is at or above y
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (tops[mid] <= y) lo = mid;
			else hi = mid - 1;
		}
		const next = lo + 1 < n ? tops[lo + 1] : sh;
		const span = next - tops[lo];
		return span > 0 ? lo + Math.min(1, (y - tops[lo]) / span) : lo;
	}

	yAtRow(st, row, sh) {
		const n = st.items ? st.items.length : 0;
		if (!n) return 0;
		const tops = st.tops;
		if (!tops || tops.length !== n) return (Math.max(0, Math.min(n, row)) / n) * sh;
		if (row <= 0) return tops[0];
		if (row >= n) return sh;
		const i = Math.floor(row);
		const next = i + 1 < n ? tops[i + 1] : sh;
		return tops[i] + (row - i) * (next - tops[i]);
	}

	// Paints the bars that fall inside the strip, laid out exactly as in 4.6.2: one bar per source line, each ROW px
	// below the one before, so the picture is an even column with no gaps from the note's own spacing (heading margins,
	// wrapped paragraphs, tall blocks). The thumb uses the same rows (stripH = lines * ROW), so they stay in step.
	// Skipped when nothing moved since the last paint.
	drawMap(st, mapH) {
		const cv = st.canvas;
		if (!cv || !st.ctx) return;
		const top = Math.round(st.stripTop || 0);
		if (!st.mapDirty && !st.cvDirty && st.drawnTop === top && st.drawnH === mapH) return;

		if (st.cvDirty || st.drawnH !== mapH) {
			st.cvW = st.el.clientWidth;
			const dpr = window.devicePixelRatio || 1;
			const pw = Math.max(1, Math.round(st.cvW * dpr));
			const ph = Math.max(1, Math.round(mapH * dpr));
			if (cv.width !== pw) cv.width = pw;
			if (cv.height !== ph) cv.height = ph;
			st.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			st.cvDirty = false;
		}
		st.mapDirty = false;
		st.drawnTop = top;
		st.drawnH = mapH;

		const ctx = st.ctx;
		const w = st.cvW;
		ctx.clearRect(0, 0, w, mapH);
		const items = st.items;
		if (!items || !items.length) return;

		const pal = this.mapPalette();
		// Only rows whose bar overlaps the visible strip (same range as 4.6.2).
		const first = Math.max(0, Math.floor((-top - LINE_H) / ROW) + 1);
		const last = Math.min(items.length - 1, Math.ceil((mapH - top) / ROW) - 1);
		// The picture keeps a little air from the panel's sides and fades out toward its top and bottom ends, so the
		// rounded corners are never covered by square bars.
		const PAD = 5;
		const wi = Math.max(4, w - 2 * PAD);
		const EDGE = 14;
		const fade = (yy) => {
			const e = Math.min(yy, mapH - yy - LINE_H) / EDGE;
			return e >= 1 ? 1 : e <= 0 ? 0 : e * e * (3 - 2 * e);
		};
		// Fill colour and alpha are only written when they differ from the last write (a write is a parse or state change).
		let curA = -1;
		let curF = null;
		const setA = (v) => {
			if (v !== curA) {
				curA = v;
				ctx.globalAlpha = v;
			}
		};
		const setF = (v) => {
			if (v !== curF) {
				curF = v;
				ctx.fillStyle = v;
			}
		};
		for (let r = first; r <= last; r++) {
			const it = items[r];
			if (!it || it.cls === 'nm-blank') continue;
			const cls = it.cls;
			const y = top + r * ROW;
			const fy = fade(y);
			if (fy <= 0) continue;
			const ind = it.indent ? Math.min(it.indent * 2, 16) : 0;
			const left = PAD + ind;
			const pct = cls === 'nm-hr' ? 100 : Math.min(100, Math.max(8, (it.len / 80) * 100));
			const full = (wi * pct) / 100;
			let base = pal.text;
			let alpha = 0.7; // plain words are a little softer, so headings and coloured words stand out
			const c3 = cls.charCodeAt(3);
			const c4 = cls.charCodeAt(4);
			if (c3 === 104 && c4 >= 49 && c4 <= 54) {
				base = pal[H_KEYS[c4 - 48]];
				alpha = 1;
			} else if (cls === 'nm-code') {
				setA(0.55 * fy);
				setF(pal.codeBg);
				ctx.fillRect(2, y - GAP / 2, w - 4, ROW);
				base = pal.code;
				alpha = 0.9;
			} else if (cls === 'nm-callout-title' || cls === 'nm-callout') {
				const cc = this.calloutColor(it.co || 'note');
				setF(cc);
				setA(0.18 * fy);
				ctx.fillRect(2, y - GAP / 2, w - 4, ROW);
				setA(fy);
				ctx.fillRect(2, y - GAP / 2, 2, ROW);
				if (cls === 'nm-callout-title') {
					base = cc;
					alpha = 1;
				}
			} else if (cls === 'nm-quote') {
				setA(fy);
				setF(pal.qb);
				ctx.fillRect(2, y - GAP / 2, 2, ROW);
				base = pal.quote;
				alpha = 0.85;
			} else if (cls === 'nm-hr') {
				base = pal.hr;
				alpha = 1;
			} else if (cls === 'nm-frontmatter') {
				base = pal.faint;
				alpha = 0.85;
			}
			setA(alpha * fy);
			setF(base);
			ctx.fillRect(left, y, full, LINE_H);
			const runs = it.runs;
			if (!runs) continue;
			const cpr = Math.max(1, it.len);
			setA(fy);
			for (let q = 0; q < runs.length; q += 3) {
				const a = runs[q];
				const b = Math.min(runs[q + 1], cpr);
				if (b <= a) continue;
				const x = left + full * (a / cpr);
				const rw = Math.max(1, full * ((b - a) / cpr));
				ctx.clearRect(x, y, rw, LINE_H);
				setF(pal[runs[q + 2]] || pal.text);
				ctx.fillRect(x, y, rw, LINE_H);
			}
		}
		ctx.globalAlpha = 1;
	}

	// Rows are kept between edits and only the ones whose look changed are touched, so typing in a
	// long note updates a handful of nodes instead of tearing down and recreating thousands.
	buildLines(st, res) {
		const items = res.items;
		st.items = items; // kept so the thumb and touches can use the lines' real places
		st.tops = null;
		const rows = st.rows;
		const frag = document.createDocumentFragment();
		let row = 0;

		for (; row < items.length; row++) {
			const it = items[row];
			const cur = rows[row];
			if (it.cls === 'nm-blank') {
				if (cur) {
					cur.el.remove();
					rows[row] = null;
				}
				continue;
			}
			const pct = Math.min(100, Math.max(8, (it.len / 80) * 100));
			const left = it.indent ? Math.min(it.indent * 2, 16) : 0;
			const sig = it.cls + '|' + pct + '|' + left;
			if (cur) {
				if (cur.sig === sig) continue;
				cur.el.className = 'note-minimap-line ' + it.cls;
				cur.el.style.setProperty('--nm-line-width', pct + '%');
				cur.el.style.left = left ? left + 'px' : '';
				cur.sig = sig;
				continue;
			}
			const d = document.createElement('div');
			d.className = 'note-minimap-line ' + it.cls;
			d.style.cssText =
				'--nm-line-top:' + row * ROW + 'px;--nm-line-width:' + pct + '%' + (left ? ';left:' + left + 'px' : '');
			frag.appendChild(d);
			rows[row] = { el: d, sig };
		}

		// The note got shorter: drop the rows past the end.
		for (let r = row; r < rows.length; r++) if (rows[r]) rows[r].el.remove();
		rows.length = row;

		st.linesEl.appendChild(frag);
		st.stripH = items.length * ROW;
		st.linesEl.style.setProperty('--nm-strip-height', st.stripH + 'px');
		// Every bar has the same height, so it is set once on the container and inherited.
		st.linesEl.style.setProperty('--nm-line-height', LINE_H + 'px');
	}

	// Native scrolling (finger on the note, wheel, keyboard) can fire faster than the screen
	// refreshes. Redraw the thumb once per frame; the engine already redraws every frame itself.
	queueViewport(st) {
		if (st.vpQueued || st.running || this.settings.hideScrollbar || this.pinching()) return;
		st.vpQueued = true;
		requestAnimationFrame(() => {
			st.vpQueued = false;
			if (!st.dead && !st.running) this.updateViewport(st);
		});
	}

	// Writes the thumb's size and position, skipping whatever has not changed since the last write.
	// ---- Page bubble ----
	// A small circle pops out beside the thumb while the note scrolls and says which page you are on. Pages are
	// counted in the note's own text, never in screen heights, so turning the phone or unfolding it cannot change
	// them: every source line counts as its length (at least PAGE_MIN, so blank and short lines still take their
	// place), and one page is `pageLen` of that. The page you are on is the one holding the line at the top of the
	// screen; the editor and the reading view are each asked for that line in their own way (Obsidian's reading view
	// keeps the first and last line of every section, the editor can say which line sits at a given height).
	// What the cached line-weight table belongs to: the note's text itself (a string in the reading view, the editor's
	// immutable document in the editor). Null when there is nothing to count yet.
	pageKey(view, mode) {
		if (mode === 'preview') return typeof view.data === 'string' ? view.data : '';
		const cm = view.editor && view.editor.cm;
		if (!cm || !cm.state) return null;
		return cm.state.doc;
	}

	// Same numbers as always (cum[i] = the weight of every line before line i); they are just written into a table of
	// the right size from the start instead of a list that grows line by line.
	pageModel(st, view, mode) {
		const key = this.pageKey(view, mode);
		if (key === null) return null;
		const m = st.pm;
		if (m && m.key === key && m.mode === mode) return m.cum;
		let cum;
		if (mode === 'preview') {
			const n = key.length;
			// One entry per line: a note with k line breaks has k + 1 lines (the empty one after a last break counts).
			let breaks = 0;
			for (let b = key.indexOf('\n'); b >= 0; b = key.indexOf('\n', b + 1)) breaks++;
			cum = new Float64Array(breaks + 2);
			let k = 0;
			let i = 0;
			while (i <= n) {
				let j = key.indexOf('\n', i);
				if (j < 0) j = n;
				const w = j - i + 1;
				cum[k + 1] = cum[k] + (w > PAGE_MIN ? w : PAGE_MIN);
				k++;
				i = j + 1;
			}
		} else {
			const doc = key;
			cum = new Float64Array(doc.lines + 1);
			let k = 0;
			if (typeof doc.iterLines === 'function') {
				for (const ln of doc.iterLines()) {
					const w = ln.length + 1;
					cum[k + 1] = cum[k] + (w > PAGE_MIN ? w : PAGE_MIN);
					k++;
				}
			} else {
				for (let i = 1; i <= doc.lines; i++) {
					const w = doc.line(i).length + 1;
					cum[k + 1] = cum[k] + (w > PAGE_MIN ? w : PAGE_MIN);
					k++;
				}
			}
			if (k !== doc.lines) cum = cum.slice(0, k + 1);
		}
		st.pm = { key, mode, cum };
		return cum;
	}

	// Builds the table while the app is idle, so the first scroll after opening or editing a note does not have to.
	// It only fills the same cache pageModel fills; if it has not run yet, pageModel builds it on the spot as before.
	pageWarm(st) {
		if (st.pwTimer || st.dead) return;
		const run = () => {
			st.pwTimer = null;
			if (st.dead || !st.view || !st.scroller) return;
			try {
				this.pageModel(st, st.view, st.boundMode === 'preview' ? 'preview' : 'source');
			} catch (err) {
				/* it will be built when it is first needed */
			}
		};
		st.pwTimer = typeof window.requestIdleCallback === 'function' ? window.requestIdleCallback(run, { timeout: 1500 }) : window.setTimeout(run, 250);
	}

	// Is the cached table out of date for the note as it is now? (Cheap: compares the cache key only.)
	pageStale(st) {
		const view = st.view;
		if (!view || !st.scroller) return false;
		const mode = st.boundMode === 'preview' ? 'preview' : 'source';
		const key = this.pageKey(view, mode);
		if (key === null) return false;
		const m = st.pm;
		return !(m && m.key === key && m.mode === mode);
	}

	// The source line (a fraction, in the reading view) at the top of the screen.
	pageTopLine(st, view, mode, sc, scrollTop) {
		const y = scrollTop === undefined ? sc.scrollTop : scrollTop; // read once by the caller when it already has it
		if (mode === 'preview') {
			const r = view.previewMode && view.previewMode.renderer;
			const secs = r && r.sections;
			if (!Array.isArray(secs) || !secs.length) return 0;
			// Same walk Obsidian uses to place its sections (getSectionTop): heights not measured yet are guessed.
			let acc = 0;
			let best = null;
			let bestTop = 0;
			for (let i = 0; i < secs.length; i++) {
				const sec = secs[i];
				if (acc > y) break;
				best = sec;
				bestTop = acc;
				let h = sec.height;
				if (!sec.computed && h === 0 && i > 0) h = acc / i;
				if (!sec.shown) h = 0;
				acc += h;
			}
			if (!best || !best.start) return 0;
			const f = best.height > 0 ? Math.min(1, Math.max(0, (y - bestTop) / best.height)) : 0;
			return best.start.line + f * Math.max(0, (best.lines || 0) - 1);
		}
		const cm = view.editor && view.editor.cm;
		const pad = cm.documentPadding ? cm.documentPadding.top : 0;
		const blk = cm.lineBlockAtHeight(Math.max(0, y - pad));
		return cm.state.doc.lineAt(blk.from).number - 1;
	}

	pageInfo(st) {
		// The page bubble, the buzz and the first show all ask in the same tick, about the same scroll position:
		// work it out once (pageTick clears this at the start of every tick).
		if (st.piM) return st.piM.info;
		const info = this.pageInfoCalc(st);
		st.piM = { info };
		return info;
	}

	pageInfoCalc(st) {
		try {
			const view = st.view;
			const sc = st.scroller;
			if (!view || !sc) return null;
			const mode = st.boundMode === 'preview' ? 'preview' : 'source';
			const cum = this.pageModel(st, view, mode);
			if (!cum || cum.length < 2) return null;
			const lines = cum.length - 1;
			// The three layout reads together, once (they were read separately, the scroll position twice over).
			const top = sc.scrollTop;
			const atEnd = top + sc.clientHeight >= sc.scrollHeight - 2;
			const line = Math.max(0, Math.min(lines - 1, Math.floor(this.pageTopLine(st, view, mode, sc, top))));
			const total0 = cum[lines];
			const per = Math.max(300, this.settings.pageLen || 1800);
			const total = Math.max(1, Math.ceil(total0 / per));
			let page = Math.floor(cum[line] / per) + 1;
			if (atEnd) page = total; // the very end is the last page
			const info = { page: Math.max(1, Math.min(total, page)), total };
			return info;
		} catch (err) {
			return null;
		}
	}

	// Called every time the thumb is placed. A change of position of more than a pixel or two is a scroll.
	pageTick(st, vpTop, vpH) {
		const bub = this.settings.pageBubble;
		const hap = this.settings.pageHaptics && CAN_BUZZ && Platform.isMobile;
		if ((!bub && !hap) || st.dead || this.settings.hideScrollbar) return;
		const y = st.pageY;
		if (y === undefined) return;
		const now = performance.now();
		st.piM = null;
		const file = st.view && st.view.file;
		if (st.pageFile !== file) {
			// Another note: no bubble for the jump back to where it was left.
			st.pageFile = file;
			st.pageSeen = y;
			st.pageQuiet = now + 900;
			this.pageWarm(st);
			return;
		}
		if (st.pageSeen === undefined) {
			st.pageSeen = y;
			return;
		}
		if (Math.abs(y - st.pageSeen) >= 2) {
			st.pageSeen = y;
			if (!st.noScroll && now > (st.pageQuiet || 0) && now > (this._pageQuiet || 0)) {
				const rested = now - (st.pageLastMove || 0) > 600;
				st.pageLastMove = now;
				if (bub) {
					if (st.pageFading) this.pageKeep(st);
					else if (!st.pageOn) this.pageShow(st, vpTop, vpH);
				}
				if (hap) this.pageBuzz(st, now, rested);
			}
		} else if (now - (st.pwCheck || 0) > 250) {
			// Not scrolling: if the note's text changed since the table was built, rebuild it in idle time.
			st.pwCheck = now;
			if (this.pageStale(st)) this.pageWarm(st);
		}
		if (bub && st.pageOn) this.pageMove(st, vpTop, vpH, now, false);
	}

	// A short buzz each time the scroll crosses into another page. After a pause the first move only notes where you are,
	// so starting to scroll never buzzes by itself.
	pageBuzz(st, now, rested) {
		if (rested) st.hapPage = null;
		if (now - (st.hapT || 0) < 70) return;
		st.hapT = now;
		const info = this.pageInfo(st);
		if (!info) return;
		const key = 'n' + info.page;
		const prev = st.hapPage;
		if (typeof prev === 'string' && prev !== key) {
			try {
				navigator.vibrate(12);
			} catch (e) {
				/* not supported here */
			}
		}
		st.hapPage = key;
	}

	pageShow(st, vpTop, vpH) {
		const info = this.pageInfo(st);
		if (!info) return;
		if (st.pageClearTimer) clearTimeout(st.pageClearTimer);
		st.pageClearTimer = null;
		this.pageDropAnim(st);
		if (!st.pageEl) {
			const el = st.host.createDiv({ cls: 'nm-page' });
			const b = el.createDiv({ cls: 'nm-page-b' });
			st.pageB = b;
			st.pageNum = b.createSpan({ cls: 'nm-page-n' });
			st.pageOf = b.createSpan({ cls: 'nm-page-of' });
			st.pageEl = el;
		}
		// Where it sits: beside the thumb, on the side the bar is on. Three layout reads on the very frame the note starts
		// to move were a visible hitch, so they are kept until the strip or its host changes size or style.
		let geo = st.pageGeo;
		if (!geo) {
			const hr0 = st.host.getBoundingClientRect();
			const tr0 = st.vpEl.getBoundingClientRect();
			const sr0 = st.el.getBoundingClientRect();
			geo = st.pageGeo = {
				hr: { top: hr0.top, left: hr0.left, right: hr0.right, height: hr0.height },
				tr: { left: tr0.left, right: tr0.right },
				sr: { top: sr0.top },
			};
		}
		const hr = geo.hr;
		const tr = geo.tr;
		const sr = geo.sr;
		const right = !st.el.hasClass('note-minimap-left');
		const size = 38; // height of the bubble
		const mini = !st.el.hasClass('nm-scrollbar');
		st.pageEl.toggleClass('nm-page-rect', mini); // minimap: a rounded rectangle; scrollbar: stays a pill
		const e = st.pageEl.style;
		if (mini) {
			// The minimap's band lifts toward the note and swells while you drag it (see the dragging rules in the
			// styles), and its rim and glow sit outside that. The bubble is put clear of all of it from the start,
			// measured from the strip's layout place (which the lift does not move), so it never touches the band
			// whether you drag or just scroll. 8 px of air is left beyond the rim.
			const reserve = 8 + 4 + 3 + 8;
			if (right) {
				e.left = 'auto';
				e.right = Math.round(st.host.clientWidth - st.el.offsetLeft + reserve) + 'px';
			} else {
				e.right = 'auto';
				e.left = Math.round(st.el.offsetLeft + st.el.offsetWidth + reserve) + 'px';
			}
		} else {
			const gap = 10;
			if (right) {
				e.left = 'auto';
				e.right = Math.round(hr.right - tr.left + gap) + 'px';
			} else {
				e.right = 'auto';
				e.left = Math.round(tr.right - hr.left + gap) + 'px';
			}
		}
		e.setProperty('--nm-page-from', (right ? 1 : -1) * 30 + 'px'); // it starts at the bar and grows out of it
		e.setProperty('--nm-page-origin', right ? 'right center' : 'left center');
		e.setProperty('--nm-page-idle-op', st.el.style.getPropertyValue('--nm-thumb-opacity') || '0.75');
		const bg = this.accentOf(st);
		let fg = 'var(--text-on-accent)';
		if (/^#[0-9a-f]{6}$/i.test(bg)) {
			const n = parseInt(bg.slice(1), 16);
			fg = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 150 ? '#000' : '#fff';
		}
		e.setProperty('--nm-page-bg', bg);
		e.setProperty('--nm-page-fg', fg);
		st.pageOff = sr.top - hr.top;
		st.pageHostH = hr.height;
		st.pageSize = size;
		st.pageTxt = null;
		st.pageSub = null;
		st.pageY0 = null;
		st.pageYT = null;
		st.pageCush = 0;
		st.pageMoveT = 0;
		this.pageSet(st, info, false);
		this.pageMove(st, vpTop, vpH, performance.now(), true);
		void st.pageEl.offsetWidth; // so the pop starts from its resting place
		st.pageEl.addClass('nm-page-on');
		st.pageOn = true;
		this.unfoldGroove(st);
		this.pageArm(st, NM_QUIET);
	}

	// The colour of the page bubble: the thumb colour when there is one, otherwise the theme's interactive accent. The minimap's window
	// (its fill, rim and glow) is set to the same colour from here (see applyStyle), so the two always agree.
	accentOf(st) {
		return st.el.style.getPropertyValue('--nm-thumb-color') || 'var(--interactive-accent)';
	}

	// Checks that the note has stopped, then hides the circle. Stays while a finger is on the bar or an arrow is held.
	pageArm(st, ms) {
		if (st.pageTimer) clearTimeout(st.pageTimer);
		st.pageTimer = window.setTimeout(() => {
			st.pageTimer = null;
			if (!st.pageOn || st.dead || st.pageFading) return;
			const idle = performance.now() - st.pageLastMove;
			if (st.dragging || st.hold || st.cruise || st.touching || idle < NM_QUIET) this.pageArm(st, Math.max(30, NM_QUIET - idle));
			else this.pageHide(st);
		}, ms);
	}

	pageDropAnim(st) {
		if (st.pageAnim) {
			st.pageAnim.onfinish = null;
			st.pageAnim.cancel();
			st.pageAnim = null;
		}
	}

	// How much of the circle is there right now (it may be part-way through coming or going).
	pageNow(st) {
		try {
			const cs = getComputedStyle(st.pageB);
			const o = parseFloat(cs.opacity);
			const sc = parseFloat(cs.scale);
			return { o: isFinite(o) ? o : 1, sc: isFinite(sc) ? sc : 1 };
		} catch (e) {
			return { o: 1, sc: 1 };
		}
	}

	// Going is one continuous motion: it begins the moment the note has been still for NM_QUIET, and the circle
	// shrinks into the bar's edge while it fades, on a single curve. The bar's track fades on exactly the same clock.
	pageHide(st) {
		if (!st.pageOn || st.pageFading || !st.pageEl) return;
		st.pageFading = true;
		this.foldGroove(st);
		const b = st.pageB;
		const end = () => {
			st.pageFading = false;
			st.pageOn = false;
			this.pageDropAnim(st);
			if (st.pageEl) st.pageEl.removeClass('nm-page-on');
		};
		if (!b || !b.animate) return end();
		const from = this.pageNow(st);
		this.pageDropAnim(st);
		const a = b.animate([{ opacity: from.o, scale: from.sc }, { opacity: 0, scale: 0 }], {
			duration: this.reducedMotion() ? 1 : NM_HIDE_MS,
			easing: NM_EASE,
			fill: 'forwards',
		});
		st.pageAnim = a;
		a.onfinish = () => {
			if (st.pageAnim === a) end();
		};
	}

	// The note moved again while the circle was going: it turns around from wherever it has got to (no jump back to
	// full), and the countdown starts over.
	pageKeep(st) {
		if (!st.pageFading) return;
		st.pageFading = false;
		this.unfoldGroove(st);
		const b = st.pageB;
		if (b && b.animate) {
			const from = this.pageNow(st);
			this.pageDropAnim(st);
			const a = b.animate([{ opacity: from.o, scale: from.sc }, { opacity: 1, scale: 1 }], {
				duration: this.reducedMotion() ? 1 : NM_SHOW_MS,
				easing: NM_EASE_OUT,
			});
			st.pageAnim = a;
			a.onfinish = () => {
				if (st.pageAnim === a) this.pageDropAnim(st);
			};
		} else this.pageDropAnim(st);
		this.pageArm(st, NM_QUIET);
	}

	pageMove(st, vpTop, vpH, now, fresh) {
		// Where the strip is and how tall the note's area is were measured when the circle came; if the strip has been resized or has
		// moved since (the keyboard sliding, the strip following the Find bar), they are read again on every move, so the circle
		// stays level with the thumb instead of where the strip used to be.
		// (Only when marked as changed: reading these on every move forced the page to be laid out in the middle of each scroll frame,
		// which made the thumb and the circle stutter, most in notes that are still being measured as they scroll.)
		if (st.pageVDirty) {
			st.pageVDirty = false;
			st.pageOff = st.el.offsetTop;
			st.pageHostH = st.host.clientHeight;
		}
		if (!fresh && now - (st.pageCalcT || 0) > 70) {
			st.pageCalcT = now;
			const info = this.pageInfo(st);
			if (info) this.pageSet(st, info, true);
		}
		const room = Math.max(0, (st.pageHostH || 0) - st.pageSize - 4);
		const target = Math.max(0, Math.min(room, st.pageOff + vpTop + vpH / 2 - st.pageSize / 2));
		// A cushion for sudden jumps. When the phone is busy (the note re-measured, the Find bar moving the strip) the thumb can sit
		// still for several frames and then leap tens of pixels; the circle used to copy that leap. A jump of more than a few
		// frames' worth of ordinary scrolling is not shown at once: the circle stays where it was and eases across the gap in about
		// a fifth of a second. Ordinary scrolling and a thumb under the finger are never delayed: they move by small steps (or are
		// the finger itself), so nothing here touches them.
		// A real stall is told by time: the move after a long gap (the phone was busy) that leaps. Fast scrolling in a short note moves
		// the thumb far each frame too, but every frame comes on time, so it is never mistaken for one.
		const prev = st.pageYT;
		const gap = now - (st.pageMoveT || now);
		st.pageMoveT = now;
		st.pageYT = target;
		if (prev != null && !fresh && !st.dragging && !st.touching && gap > 45 && Math.abs(target - prev) > 40 && !this.reducedMotion()) {
			st.pageCush = (st.pageCush || 0) + (prev - target);
			this.pageCushRun(st);
		}
		this.pageDraw(st);
	}

	// Puts the circle at its target plus whatever is left of the cushion. Rounded to a whole device pixel, not a whole CSS pixel:
	// on a 2.75x screen a CSS-pixel step is nearly 3 pixels and the circle visibly stair-steps while the thumb (which is not
	// rounded) glides.
	pageDraw(st) {
		if (!st.pageEl || st.pageYT == null) return;
		const dpr = window.devicePixelRatio || 1;
		const y = Math.round((st.pageYT + (st.pageCush || 0)) * dpr) / dpr;
		if (st.pageY0 !== y) {
			st.pageY0 = y;
			st.pageEl.style.transform = 'translate3d(0,' + y + 'px,0)';
		}
	}

	// Lets the cushion drain on its own clock (about 70 ms to shrink by a factor of e), whether or not the thumb moves meanwhile.
	pageCushRun(st) {
		if (st.pageCushOn) return;
		st.pageCushOn = true;
		let last = performance.now();
		const tick = (t) => {
			const dt = Math.min(0.05, Math.max(0, (t - last) / 1000));
			last = t;
			st.pageCush = (st.pageCush || 0) * Math.exp(-dt / 0.07);
			if (st.dead || !st.pageOn || Math.abs(st.pageCush) < 0.4) {
				st.pageCush = 0;
				st.pageCushOn = false;
				if (!st.dead) this.pageDraw(st);
				return;
			}
			this.pageDraw(st);
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	}

	// One reused media query (its .matches is always live) instead of a new one on every call.
	reducedMotion() {
		if (this._rmq === undefined) this._rmq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
		return !!(this._rmq && this._rmq.matches);
	}

	pageSet(st, info, animate) {
		const t = String(info.page);
		const sub = 'of ' + info.total;
		const changed = st.pageTxt !== t;
		if (changed) {
			st.pageTxt = t;
			st.pageNum.textContent = t;
		}
		if (st.pageSub !== sub) {
			st.pageSub = sub;
			st.pageOf.textContent = sub;
			st.pageOf.style.display = sub ? '' : 'none';
		}
		if (animate && changed && st.pageNum.animate && !this.reducedMotion()) {
			st.pageNum.animate([{ transform: 'scale(1.22)' }, { transform: 'scale(1)' }], { duration: 130, easing: 'ease-out' });
		}
	}

	placeThumb(st, vpTop, vpH) {
		const v = st.vpEl.style;
		if (st.lastVpH !== vpH) {
			st.lastVpH = vpH;
			v.top = '0px';
			v.height = vpH + 'px';
		}
		if (st.lastVpTop !== vpTop) {
			st.lastVpTop = vpTop;
			v.transform = 'translate3d(0,' + vpTop + 'px,0)';
		}
		this.pageTick(st, vpTop, vpH);
	}

	// ---- Thumb and bubble locked to a finger scroll ---------------------------------------------------------------
	// A finger (or a fling) scrolls the note on the browser's own compositor thread. The page's script hears about it a
	// frame or two later, so a thumb and a bubble that are placed from a scroll event always trail the note, and move in
	// uneven steps when a frame is late: the note moves in one frame, the thumb catches up in the next. In a short note the
	// thumb travels several times further per scrolled pixel than in a long one, so that is where it shows most.
	// For exactly that kind of scroll the thumb and the bubble are therefore also given a scroll-linked animation (a
	// ScrollTimeline on the note's scroller): the browser then moves them, on that same thread and in that same frame, by
	// the very amount the note moved. Nothing else is replaced: the script keeps placing both exactly as before underneath
	// (that is what shows the moment the animation is taken away), and the animation is only there while
	//   - the note is moving on its own (the plugin's glides, a held arrow and a dragged thumb all place the thumb
	//     themselves, so they are left alone),
	//   - the scrollbar style is on, and the browser can do it at all (anything unexpected switches it off for good).
	// Since 9.3.0 it stays while the note is at rest; since 9.3.1 a change of the note's height does not remove it.
	tlCan() {
		if (this._tlCan === undefined) {
			this._tlCan = typeof ScrollTimeline === 'function' && typeof Element.prototype.animate === 'function';
		}
		return this._tlCan;
	}

	// The thumb runs from its place with the note at the top to its place with the note at the bottom, in a straight line:
	// the same two ends and the same line the script's own maths gives.
	tlThumbFrames(a, travel) {
		return [
			{ offset: 0, transform: 'translate3d(0,' + a + 'px,0)' },
			{ offset: 1, transform: 'translate3d(0,' + (a + travel) + 'px,0)' },
		];
	}

	// The bubble sits level with the thumb's middle and is held inside the note's area, so it is the thumb's line cut off at both
	// ends. Where the cut-offs begin are the extra points of the animation, so it clamps exactly where pageMove clamps.
	tlPageFrames(c0, travel, room) {
		const at = (p) => Math.max(0, Math.min(room, c0 + p * travel));
		const cuts = [0, 1];
		for (const edge of [0, room]) {
			const p = (edge - c0) / travel;
			if (p > 1e-6 && p < 1 - 1e-6) cuts.push(p);
		}
		cuts.sort((x, y) => x - y);
		return cuts.map((p) => ({ offset: p, transform: 'translate3d(0,' + at(p) + 'px,0)' }));
	}

	tlDrop(st) {
		const tl = st.tl;
		if (!tl) return;
		st.tl = null;
		for (const an of [tl.thumb, tl.page]) {
			if (!an) continue;
			try {
				an.cancel();
			} catch (e) {
				/* already gone */
			}
		}
	}

	// Called after the thumb has been placed by script, for a note that is not being moved by the plugin. `sh` and `ch` are the
	// note's scroll height and visible height as updateViewport read them.
	tlSync(st, sh, ch) {
		const sc = st.scroller;
		// A change of the note's height no longer takes the link away. While a long note is scrolled quickly its height is
		// corrected again and again as sections are drawn, and that is exactly when the script is busiest and falls behind: the
		// thumb stood still for several frames and then jumped. The browser's own scrollbar follows the same changing height
		// without stopping, so the link does too.
		const steady = true;
		const own = st.running || st.hold || st.lead || st.dragging || st.holdOn || st.repeat || st.repeatTimer || st.pressTimer;
		const travel = st.trackH - st.vpH;
		if (st.tlOff || !sc || !steady || own || st.noScroll || sh <= ch + 1 || !(travel > 0) || !this.tlCan()) {
			this.tlDrop(st);
			// Held back only for now (the plugin is moving the note, or its height has just changed): look again shortly, so the
			// link is already in place when the next swipe starts.
			if (!st.tlOff && sc && !st.noScroll && this.tlCan() && (!steady || own)) this.tlRetry(st);
			return;
		}
		try {
			let tl = st.tl;
			if (tl && tl.sc !== sc) {
				this.tlDrop(st);
				tl = null;
			}
			const a = st.arrow;
			const key = a + '|' + travel;
			if (!tl) {
				const timeline = new ScrollTimeline({ source: sc, axis: 'block' });
				const thumb = st.vpEl.animate(this.tlThumbFrames(a, travel), { timeline, fill: 'both', easing: 'linear' });
				tl = st.tl = { sc, timeline, thumb, page: null, key, pKey: '' };
			} else if (tl.key !== key) {
				tl.thumb.effect.setKeyframes(this.tlThumbFrames(a, travel));
				tl.key = key;
			}
			// The bubble follows the thumb while it is showing; it joins once it exists and is not still easing out of a jump.
			if (st.pageEl && st.pageOn && st.pageSize) {
				const size = st.pageSize;
				const room = Math.max(0, (st.pageHostH || 0) - size - 4);
				const c0 = (st.pageOff || 0) + a + st.vpH / 2 - size / 2;
				const pKey = c0 + '|' + travel + '|' + room;
				if (!tl.page && !st.pageCush) {
					tl.page = st.pageEl.animate(this.tlPageFrames(c0, travel, room), { timeline: tl.timeline, fill: 'both', easing: 'linear' });
					tl.pKey = pKey;
				} else if (tl.page && tl.pKey !== pKey) {
					tl.page.effect.setKeyframes(this.tlPageFrames(c0, travel, room));
					tl.pKey = pKey;
				}
			} else if (tl.page) {
				try {
					tl.page.cancel();
				} catch (e) {
					/* already gone */
				}
				tl.page = null;
			}
		} catch (err) {
			st.tlOff = true; // this browser cannot do it: the script placement alone carries on, as before
			this.tlDrop(st);
			return;
		}
	}

	// The link stays in place while the note is at rest, so the first frame of the next swipe is already driven by the
	// browser (before, it was set up after the first scroll event, which left the first frames to the script). It is only
	// taken away when the plugin moves the note itself or the note's height has changed for real, and put back by this check.
	tlRetry(st) {
		if (st.tlRetryT || st.dead) return;
		st.tlRetryT = window.setTimeout(() => {
			st.tlRetryT = 0;
			if (st.dead || st.tl) return;
			const own = st.running || st.hold || st.lead || st.dragging || st.holdOn || st.repeat || st.repeatTimer || st.pressTimer;
			if (own) {
				this.tlRetry(st);
				return;
			}
			this.updateViewport(st);
		}, 300);
	}

	wakeMap(st) {
		if (!st.awake) {
			st.awake = true;
			st.el.addClass('nm-awake');
			this.unfoldGroove(st);
		} else this.unfoldGroove(st); // the bubble may have started the fade; any movement turns it back
		// This runs on every frame the note moves. Instead of cancelling and creating a timer each time, one timer is
		// kept and the moment to settle is remembered; when the timer fires early (the note moved since), it waits
		// again for what is left. The note settles 1.8 s after the last movement, as before.
		// The scrollbar's track settles on the page bubble's clock (NM_QUIET of stillness, no longer wait). The minimap
		// panel keeps its slower 1.8 s.
		const quiet = this.settings.style === 'scrollbar' ? NM_QUIET : 1800;
		st.sleepAt = performance.now() + quiet;
		if (st.sleepT) return;
		const arm = (ms) => {
			st.sleepT = window.setTimeout(() => {
				st.sleepT = 0;
				if (st.dead) return;
				const left = st.sleepAt - performance.now();
				if (left > 4) return arm(left);
				// Like the bubble, it stays while a finger is on the bar or an arrow is held.
				if (st.dragging || st.hold || st.cruise) return arm(250);
				st.awake = false;
				st.el.removeClass('nm-awake');
				this.foldGroove(st);
			}, ms);
		};
		arm(quiet);
	}

	dropGroove(st) {
		const g = st.groove;
		if (!g || !g.anims) return;
		for (const a of g.anims) a.cancel();
		g.anims = null;
	}

	// Quiet: the groove (the track behind the thumb) simply fades out where it stands; it no longer shrinks onto the
	// thumb. The thumb and the arrows stay.
	foldGroove(st) {
		const g = st.groove;
		if (!g || g.folded || !g.root.animate || !st.el.hasClass('nm-scrollbar')) return;
		if (this.settings.trackIdle === 'stay') return; // the track is meant to stay when the bar is idle
		g.folded = true;
		const from = this.grooveOpacity(g);
		this.dropGroove(st);
		g.anims = [g.root.animate([{ opacity: from }, { opacity: 0 }], { duration: this.reducedMotion() ? 1 : NM_HIDE_MS, easing: NM_EASE, fill: 'forwards' })];
	}

	// Waking: it fades back in on the bubble's coming time, starting from however visible it still is (so a fade
	// that is part-way turns around smoothly instead of jumping).
	unfoldGroove(st) {
		const g = st.groove;
		if (!g || !g.folded || !g.root.animate) return;
		g.folded = false;
		const from = this.grooveOpacity(g);
		this.dropGroove(st);
		const a = g.root.animate([{ opacity: from }, { opacity: 1 }], { duration: this.reducedMotion() ? 1 : NM_SHOW_MS, easing: NM_EASE_OUT });
		const list = [a];
		g.anims = list;
		a.onfinish = () => {
			if (g.anims === list) this.dropGroove(st);
		};
	}

	grooveOpacity(g) {
		try {
			const v = parseFloat(getComputedStyle(g.root).opacity);
			return isFinite(v) ? v : 1;
		} catch (e) {
			return 1;
		}
	}

	// ----- keeping the strip level with the keyboard --------------------------------------------------------------
	// The keyboard moved: whatever else changes, the strip's bottom end glides from where it was to where it goes, over about the
	// time the keyboard takes, so the bottom arrow rides up (or down) with the keyboard's edge instead of appearing above it.
	// `delta`: how much shorter the note became (positive when the keyboard opened, negative when it closed). The strip is kept at
	// its old size by adding that back (--nm-kb) and the extra is walked to 0; a second change while it runs carries on from
	// where it is. Scrollbar style only (the minimap would redraw its whole picture every frame).
	kbGlide(st, delta) {
		if (!st.el.classList.contains('nm-scrollbar') || this.reducedMotion()) return;
		const fn = this.kbEase || (this.kbEase = cubicBezier(0.2, 0.8, 0.2, 1));
		st.pageGeo = null; // the page circle reads the strip's place afresh while it moves
		st.kbTw = { from: (st.kbHold || 0) + delta, t0: performance.now(), ms: 280, fn };
		this.runTweens(st);
	}

	// The strip's two walks (the keyboard's, see kbGlide, and the Find bar's, see findTween) share one step per frame. Closing Find with
	// the keyboard up starts both at once, and each used to measure the strip and draw it on its own, twice every frame.
	runTweens(st) {
		if (st.twRaf) cancelAnimationFrame(st.twRaf);
		st.twRaf = 0;
		const step = () => {
			st.twRaf = 0;
			if (st.dead) return;
			const now = performance.now();
			let more = false;
			const k = st.kbTw;
			if (k) {
				const u = Math.min(1, (now - k.t0) / k.ms);
				st.kbHold = u >= 1 ? 0 : k.from * (1 - k.fn(u));
				if (st.kbHold) st.el.style.setProperty('--nm-kb', st.kbHold + 'px');
				else st.el.style.removeProperty('--nm-kb');
				if (u >= 1) st.kbTw = null;
				else more = true;
			}
			const f = st.fdTw;
			if (f) {
				const u = Math.min(1, (now - f.t0) / f.ms);
				this.applyFind(st, u >= 1 ? f.to : f.from + (f.to - f.from) * f.fn(u));
				if (u >= 1) st.fdTw = null;
				else more = true;
			}
			st.pageVDirty = true;
			st.mx = null;
			st.rect = null;
			st.cvDirty = true;
			this.updateViewport(st);
			if (more) st.twRaf = requestAnimationFrame(step);
		};
		step();
	}

	// ----- clearing Obsidian's Find bar --------------------------------------------------------------------------
	// Find (Menu > Find..., or the search button when Search button opens Find is on) opens a bar at the top of the note, in
	// the same area the strip floats over, and pushes the text down. The strip is placed from the top of that area, so
	// it ended up on top of the Find bar, with its arrow beside the close button. While Find is open the strip (arrows, thumb
	// and page bubble with it) now starts just below the bar and is that much shorter; when Find closes it goes back.
	// The bar is measured, not assumed, so it follows the bar's real height (the Replace row makes it taller) and works the
	// same on any phone, tablet or desktop.
	// Puts the strip's offset below the Find bar in place. When the Find bar is sliding with the top bar the offset is walked from
	// where it was to where it goes, frame by frame, along the bar's own curve: the strip's top edge follows the Find bar and its
	// bottom end stays where it is, so nothing in the strip jumps (sliding the whole strip instead threw its bottom arrow down or up
	// by the bar's travel and drew it back). The thumb, the arrows and the page circle are placed from the strip's real size each
	// frame, so they stay level with it.
	applyFind(st, v) {
		st.findApplied = v;
		st.el.style.setProperty('--nm-find', v + 'px');
		st.el.toggleClass('nm-find', v > 0);
	}

	findTween(st, to, flip) {
		st.fdTw = null;
		const from = st.findApplied != null ? st.findApplied : 0;
		if (!flip || !flip.fn || from === to || this.reducedMotion()) {
			this.applyFind(st, to);
			st.pageGeo = null;
			st.pageVDirty = true;
			return;
		}
		st.pageGeo = null; // the page circle reads the strip's place afresh while it moves
		st.fdTw = { from, to, t0: performance.now(), ms: flip.ms, fn: flip.fn };
		this.runTweens(st);
	}

	// Resizes arrive in bursts (the keyboard sliding up, the Find bar opening). Measuring layout inside each one made every step
	// of that slide force a layout; now it is measured once per frame.
	queueSyncFind(st) {
		if (!st || st.dead || st.findRaf) return;
		st.findRaf = requestAnimationFrame(() => {
			st.findRaf = 0;
			if (st.dead) return;
			if (this.syncFind(st) && !st.running) this.updateViewport(st);
		});
	}

	// Measures the Find bar and puts the strip below it. Returns true when the offset changed.
	syncFind(st) {
		if (!st || st.dead || !st.el) return false;
		const now = performance.now();
		if (st.findLockUntil && now < st.findLockUntil) return false; // it kept changing: left alone for a moment
		let f = st.findEl;
		if (!f || !f.isConnected) f = st.findEl = st.host.querySelector('.document-search-container');
		let px = 0;
		if (f && f.offsetHeight) {
			const cur = st.findApplied != null ? st.findApplied : st.findPx || 0; // the offset the style sheet is using right now
			const top = parseFloat(getComputedStyle(st.el).top); // where the strip sits now, with the offset already in it
			if (Number.isFinite(top)) {
				// Where the bar sits by layout: while it slides up or down (see FindStyle.syncBarsUp) it carries a transform, which
				// must not be measured, or the strip is placed from where the bar happens to be at that moment.
				let slide = 0;
				try {
					const tf = getComputedStyle(f).transform;
					if (tf && tf !== 'none') slide = new DOMMatrixReadOnly(tf).m42 || 0;
				} catch (e) {
					slide = 0;
				}
				const bottom = f.getBoundingClientRect().bottom - slide - st.host.getBoundingClientRect().top;
				px = Math.max(0, Math.ceil(bottom + 8 - (top - cur)));
				px = Math.min(px, Math.round(st.host.clientHeight * 0.4)); // never more than a sane share of the note
			}
		}
		if (px === (st.findPx || 0)) {
			st.findHostH = st.host.clientHeight;
			return false;
		}
		// The offset moves the strip, which can change what is measured. If it changes again and again in a second, something is
		// feeding back (a theme, another plugin): stop adjusting for two seconds instead of looping.
		// A change that comes with the note changing height (the keyboard sliding, a rotation) is expected, however many there are.
		// Only changes with no such reason are counted.
		const hostH = st.host.clientHeight;
		const explained = st.findHostH !== hostH;
		st.findHostH = hostH;
		if (explained) st.findLog = [];
		else {
			st.findLog = (st.findLog || []).filter((t) => now - t < 1000);
			st.findLog.push(now);
			if (st.findLog.length > 6) {
				st.findLockUntil = now + 2000;
				st.findLog = [];
				// When the pause ends the strip is placed again, so it is never left where it was when the pause began.
				if (st.findRetry) clearTimeout(st.findRetry);
				st.findRetry = window.setTimeout(() => {
					st.findRetry = 0;
					if (!st.dead && this.syncFind(st) && !st.running) this.updateViewport(st);
				}, 2050);
				return false;
			}
		}
		const flip = this.findFlip && now < this.findFlip.until ? this.findFlip : null;
		st.findPx = px;
		this.findTween(st, px, flip);
		// The strip's size changed: whatever was measured from it is read again, as after any resize.
		st.mx = null;
		st.rect = null;
		st.cvDirty = true;
		return true;
	}

	// Watches for the Find bar being added to or removed from the note (its direct parent is the note's editing or reading
	// view, so only direct children are watched: typing in the note never wakes this up).
	watchFind(st) {
		if (!st.mo) {
			st.mo = new MutationObserver(() => {
				st.findEl = null;
				this.watchFind(st);
				this.queueSyncFind(st);
			});
		}
		for (const el of [st.host, ...Array.from(st.host.children)]) {
			if (el !== st.el) st.mo.observe(el, { childList: true });
		}
	}

	updateViewport(st, livePos) {
		if (livePos === undefined && this.pinching()) return;
		const sc = st.scroller;
		const s = this.settings;
		const sb = s.style === 'scrollbar';
		if (!sc) {
			st.vpEl.style.display = 'none';
			return;
		}
		// A hidden strip is display:none; showing it again re-styles and redraws it (the style key
		// includes hideScrollbar), so there is nothing to keep up to date meanwhile.
		if (s.hideScrollbar) return;

		const live = livePos !== undefined;
		const mx = live ? this.readMetrics(st) : null;
		const mapH = live ? mx.mapH : st.el.clientHeight;
		if (sb) st.stripH = mapH;
		if (!st.stripH) {
			st.vpEl.style.display = 'none';
			return;
		}
		st.vpEl.style.display = '';

		const sh = live ? mx.sh : Math.max(1, sc.scrollHeight);
		const ch = live ? mx.ch : sc.clientHeight;
		const maxScroll = Math.max(1, sh - ch);
		// The editor only knows the real height of lines it has drawn, so while a long note scrolls its total
		// height is corrected again and again. Read straight, that makes the thumb's size and position twitch.
		// While the engine runs, the height the thumb uses eases toward the real one over a few frames instead
		// (about a tenth of a second); the note itself always uses the real numbers.
		let shV = sh;
		if (sb) {
			const tNow = performance.now();
			// Finger and fling scrolls (no engine running) have the same creeping height, so they get the same easing;
			// before, only the plugin's own glides did, and a long note's thumb twitched under a thumb swipe.
			const dtv = live ? st.dtLast || 1 / 60 : Math.min(0.1, (tNow - (st.shViewT || tNow)) / 1000) || 1 / 60;
			st.shViewT = tNow;
			if (st.shView && Math.abs(sh - st.shView) < Math.max(400, sh * 0.15)) {
				// 0.2 per frame at 60 Hz is a time constant of about 75 ms; keep that at any refresh rate.
				const k = 1 - Math.exp(-Math.min(0.05, dtv) / 0.075);
				shV = st.shView + (sh - st.shView) * k;
				if (Math.abs(sh - shV) < 0.5) shV = sh;
			}
			st.shView = shV;
			// Not driven by the engine: keep asking for frames until the eased height has arrived.
			if (!live && shV !== sh && !st.dead) this.queueViewport(st);
		}
		const maxView = Math.max(1, shV - ch);
		// While you drag the thumb it stays glued to your finger; the note catches up.
		const shown = sb && st.lead ? st.target : live ? livePos : sc.scrollTop;
		st.pageY = shown;
		// The minimap wakes while the note moves (fuller, brighter) and settles back to a calm resting look after.
		{
			const ry = Math.round(shown);
			if (st.awakeY !== ry) {
				st.awakeY = ry;
				this.wakeMap(st);
			}
		}
		const frac = Math.min(1, Math.max(0, shown / maxView));
		const e = st.el.style;

		if (sb) {
			// Same maths as a native scrollbar thumb.
			const a = s.showArrows ? s.arrowSize : 0;
			const trackH = Math.max(1, mapH - 2 * a);
			let vpH = Math.min(trackH, Math.max(44, (ch / shV) * trackH));
			// Resizing the thumb means laying it out and redrawing it. While a long note scrolls, its height
			// estimate creeps by fractions of a pixel on almost every frame; only follow changes you could see.
			if (st.vpHq !== undefined && Math.abs(vpH - st.vpHq) < 1 / (window.devicePixelRatio || 1)) vpH = st.vpHq;
			else st.vpHq = vpH;
			const vpTop = a + frac * (trackH - vpH);
			st.arrow = a;
			st.trackH = trackH;
			st.stripTop = 0;
			st.vpH = vpH;
			st.vpTop = vpTop;
			const atTop = shown <= 1;
			const atBottom = shown >= maxScroll - 1; // real height: this is about the note, not the thumb
			if (atTop !== st.atTop) {
				st.atTop = atTop;
				st.el.toggleClass('nm-at-top', atTop);
			}
			if (atBottom !== st.atBottom) {
				st.atBottom = atBottom;
				st.el.toggleClass('nm-at-bottom', atBottom);
			}
			const noScroll = sh <= ch + 1;
			if (noScroll !== st.noScroll) {
				st.noScroll = noScroll;
				st.el.toggleClass('nm-no-scroll', noScroll);
			}
			// Move the thumb with a GPU transform; it stays perfectly in step with the note.
			this.placeThumb(st, vpTop, vpH);
			// A note that the browser itself is scrolling (finger, fling, wheel) gets the thumb and bubble tied to it on the
			// compositor; one that the plugin moves (a glide, a dragged thumb) is placed by the script alone.
			if (live) {
				this.tlDrop(st);
				this.tlRetry(st);
			} else this.tlSync(st, sh, ch);
			return;
		}
		this.tlDrop(st); // the minimap's band is not a straight line of the scroll position: script placement only

		// The thumb covers the rows whose lines are on screen: the note's top and bottom edge of the screen are turned
		// into rows through the lines' real places, so it is as accurate as the editor's own layout.
		const nrows = st.items ? st.items.length : 0;
		const yTop = live ? livePos : sc.scrollTop;
		let r0;
		let r1;
		if (nrows && this.ensureTops(st, sh)) {
			r0 = this.rowAtY(st, yTop, sh);
			r1 = this.rowAtY(st, yTop + ch, sh);
		} else {
			r0 = (yTop / sh) * (st.stripH / ROW);
			r1 = ((yTop + ch) / sh) * (st.stripH / ROW);
		}
		const overflow = Math.max(0, st.stripH - mapH);
		const rowsAll = st.stripH / ROW;
		// The strip slides so that the thumb is at the top when the note is, at the bottom when the note is, and
		// stays in view in between.
		const roomRows = Math.max(1e-6, rowsAll - (r1 - r0));
		const fracRow = clamp01(r0 / roomRows);
		st.stripTop = -fracRow * overflow;

		// The band keeps one fixed height (the note's view only decides where its middle is), kept inside the strip.
		const vpH = Math.max(4, Math.min(MAP_BAND_H, mapH, st.stripH));
		const vpTop = Math.max(0, Math.min(mapH - vpH, ((r0 + r1) / 2) * ROW + st.stripTop - vpH / 2));
		st.vpH = vpH;

		// Custom properties set on the strip are inherited by every bar (up to 3000), so changing
		// them each frame would restyle all of them. Transforms on the two moving parts do not.
		if (st.canvas) this.drawMap(st, mapH);
		else st.linesEl.style.transform = 'translate3d(0,' + st.stripTop + 'px,0)';
		this.placeThumb(st, vpTop, vpH);
		// The dimming overlays follow the band while the strip is dragged (they are slid by these two values, and fade
		// out holding the last ones when the drag ends).
		if (st.dragging) {
			e.setProperty('--nm-fade-top', vpTop + 'px');
			e.setProperty('--nm-fade-bot', vpTop + vpH + 'px');
		}
	}
}

// The pop-up that appears by itself the first time the plugin is used (and again from Settings > Screen refresh rate > Open setup):
// step 1 asks for or measures the screen's refresh rate; step 2, below it in the same scrolling pop-up, asks whether to use the
// full screen experience (Full Screen Guard) and lets the plugin find the space for the camera, with the slider to adjust it.
// Opened from Settings > Measure it holds step 1 only.
class RefreshRateModal extends Modal {
	constructor(app, plugin, onDone, firstRun, full) {
		super(app);
		this.plugin = plugin;
		this.onDone = onDone;
		this.firstRun = !!firstRun; // true only for the pop-up that appears by itself the first time
		this.full = !!full && Platform.isMobileApp; // both steps (the status bar belongs to the phone app, not to desktop)
		this.stop = null;
		this.timers = new Set();
		this.step2 = null;
	}

	later(fn, ms) {
		const t = window.setTimeout(() => {
			this.timers.delete(t);
			fn();
		}, ms);
		this.timers.add(t);
		return t;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('nm-hz-modal');
		// Our own entrance and exit for the whole pop-up (see styles.css); the built-in one is switched off for it.
		this.closing = false;
		if (this.containerEl) this.containerEl.addClass('nm-hz-container');
		if (this.modalEl) this.modalEl.addClass('nm-hz-box');
		// With two steps the pop-up scrolls: step 1 is the first screen, step 2 is below it.
		const s1 = this.full ? contentEl.createDiv({ cls: 'nm-setup-step nm-setup-step1' }) : contentEl;
		contentEl.toggleClass('nm-setup', this.full);
		if (this.full) {
			s1.createEl('h2', { text: 'Set up My Note Minimap', cls: 'nm-setup-title' });
			s1.createEl('p', { cls: 'nm-hz-note', text: 'Two quick steps. You can change everything later in the plugin settings.' });
		}
		s1.createEl('h3', { text: this.full ? 'Step 1 of 2: your screen refresh rate' : 'What is your screen refresh rate?' });
		s1.createEl('p', {
			text: 'Arrow scrolling is timed to your screen so every redraw moves the note by the same, whole number of pixels. Most phones are 60 Hz; many newer ones are 90 or 120 Hz. Pick yours, or let the plugin measure it.',
		});
		this.status = s1.createDiv({ cls: 'nm-hz-status' });
		this.showCurrent();
		this.pad = s1.createDiv({ cls: 'nm-hz-pad' });
		this.pad.createDiv({ cls: 'nm-hz-hint', text: 'Measure: tap the button, then keep a finger moving on this box' });
		this.dot = this.pad.createDiv({ cls: 'nm-hz-dot' });
		this.result = this.pad.createDiv({ cls: 'nm-hz-result' });
		this.progress = this.pad.createDiv({ cls: 'nm-hz-progress' });

		const row = s1.createDiv({ cls: 'nm-hz-row' });
		const measure = row.createEl('button', { text: 'Measure', cls: 'mod-cta' });
		measure.addEventListener('click', () => this.measure(measure));
		this.choices = new Map(); // refresh rate -> its button, so the current one can be marked
		for (const hz of [60, 90, 120, 144]) {
			const b = row.createEl('button', { text: hz + ' Hz' });
			b.addEventListener('click', () => this.choose(hz));
			this.choices.set(hz, b);
		}
		const auto = row.createEl('button', { text: 'Automatic' });
		auto.addEventListener('click', () => this.choose(0));
		this.choices.set(0, auto);
		this.showCurrent();
		s1.createEl('p', {
			cls: 'nm-hz-note',
			text: 'Not sure? Leave it on Automatic. You can change this any time under Settings → My Note Minimap → Screen refresh rate.',
		});
		if (this.full) {
			const next = s1.createEl('button', { text: 'Next: full screen  ↓', cls: 'nm-setup-next' });
			next.addEventListener('click', () => this.next());
			this.step2 = contentEl.createDiv({ cls: 'nm-setup-step nm-setup-step2' });
			this.buildFullScreen(this.step2);
		}
	}

	// ----- step 2: the full screen experience ----------------------------------------------------------------------

	// Scrolls the pop-up down to step 2.
	next() {
		if (!this.step2 || !this.step2.isConnected) return;
		const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		this.step2.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
	}

	buildFullScreen(box) {
		const p = this.plugin;
		box.createEl('h3', { text: 'Step 2 of 2: full screen experience' });
		box.createEl('p', {
			text: 'Do you want a full screen experience? Android\'s status bar is hidden, so notes use the whole screen, and the plugin keeps notes and Obsidian\'s bars clear of the camera cutout.',
		});
		new Setting(box)
			.setName('Full screen experience')
			.setDesc('Experimental. Turn it off any time under Experimental → Full Screen Guard.')
			.addToggle((t) =>
				t.setValue(p.settings.fsgEnabled === true).onChange(async (v) => {
					p.settings.fsgEnabled = v;
					await p.saveSettings();
					if (p.guard) p.guard.sync(); // started (or stopped) at once, not after the pause of the settings save
					this.fullOpen(v);
					this.showUsed();
					if (v) this.detect(); // the space for the camera is found right away; the button below does it again
				})
			);
		this.fsFold = box.createDiv({ cls: 'nm-setup-fold' });
		this.fsFold.toggleClass('nm-setup-open', p.settings.fsgEnabled === true);
		const inner = this.fsFold.createDiv({ cls: 'nm-setup-fold-inner' });
		this.fsStatus = inner.createDiv({ cls: 'nm-hz-status' });
		const row = inner.createDiv({ cls: 'nm-hz-row' });
		this.detectBtn = row.createEl('button', { text: 'Detect automatically', cls: 'mod-cta' });
		this.detectBtn.addEventListener('click', () => this.detect());
		inner.createEl('p', {
			cls: 'nm-hz-note',
			text: 'Finds the space the status bar and camera take, on any phone. The status bar flashes for a moment while it measures.',
		});
		// The same slider as in the settings: − and + buttons, a number, a glide and a reset button.
		const tab = Object.create(MinimapSettingTab.prototype);
		tab.plugin = p;
		const comps = {};
		this.sliderRow = tab.withReset(
			new Setting(inner)
				.setName('Keep at least this much space clear (px)')
				.setDesc('Raise this if notes or bars still touch the camera cutout. 0 = no minimum of your own.')
				.addSlider((sl) => {
					comps.fsgPadding = sl;
					const apply = async (v) => {
						const on = Math.round(Number(v));
						p.settings.fsgPadding = Math.min(120, Math.max(0, on));
						await p.saveSettings();
						this.later(() => this.showUsed(), 450); // the guard applies the new space a moment after the save
					};
					sl.setLimits(0, 120, 1).setValue(p.settings.fsgPadding || 0).onChange(apply);
					tab.addFineControls(sl, 0, 120, 1, apply);
				}),
			['fsgPadding'],
			comps
		);
		this.fsUsed = inner.createDiv({ cls: 'nm-hz-status' });
		inner.createEl('p', {
			cls: 'nm-hz-note',
			text: 'Your notes stay where they are while you adjust: the space is applied as you move the slider.',
		});
		const done = box.createDiv({ cls: 'nm-hz-row nm-setup-done' });
		const btn = done.createEl('button', { text: 'Done', cls: 'mod-cta' });
		btn.addEventListener('click', () => this.close());
		this.showUsed();
	}

	fullOpen(on) {
		if (this.fsFold) this.fsFold.toggleClass('nm-setup-open', !!on);
		if (on) this.later(() => this.fsFold && this.fsFold.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 280);
	}

	// What is known right now: the space found, and the space in use on the camera's edge.
	showUsed() {
		const p = this.plugin;
		const g = p.guard;
		if (!this.fsUsed) return;
		if (!p.settings.fsgEnabled || !g || !g.running) {
			this.fsUsed.setText(p.settings.fsgEnabled ? 'Starting…' : 'Full screen is off.');
			return;
		}
		const fmt = (n) => Math.round(n * 10) / 10 + ' px';
		const used = g.spaceFor(g.cameraSide(), g.measure());
		const L = p.settings.fsgLearned || {};
		const found = Math.max(L.top || 0, L.side || 0);
		this.fsUsed.setText(
			'Space kept clear on the camera edge: ' + fmt(used) + (found > 0 ? ' (found for this phone: ' + fmt(found) + ').' : p.settings.fsgAuto && L.tried ? ' (an estimate: nothing could be measured).' : '.')
		);
	}

	// Measures the space for the camera (see FullScreenGuard.probe) and says what it found.
	detect() {
		const g = this.plugin.guard;
		if (!g || !g.running) {
			if (this.fsStatus) this.fsStatus.setText('Turn the full screen experience on first.');
			return;
		}
		if (this.detecting) return;
		this.detecting = true;
		if (this.detectBtn) this.detectBtn.disabled = true;
		this.fsStatus.setText('Measuring: the status bar will flash for a moment…');
		g.redetect((found) => {
			this.detecting = false;
			if (!this.detectBtn || !this.detectBtn.isConnected) return;
			this.detectBtn.disabled = false;
			this.fsStatus.setText(
				found > 0
					? 'Found ' + Math.round(found * 10) / 10 + ' px for the camera and status bar.'
					: 'Nothing could be measured, so the standard ' + FSG_ESTIMATE + ' px status bar height is used. Raise the slider below if the bars still touch the camera.'
			);
			this.later(() => this.showUsed(), 500);
		});
	}

	// Plays the exit animation, then really closes.
	close() {
		const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (this.closing || reduced || !this.containerEl || !this.containerEl.isConnected) {
			super.close();
			return;
		}
		this.closing = true;
		this.containerEl.addClass('nm-hz-closing');
		window.setTimeout(() => super.close(), 190);
	}

	showCurrent() {
		const r = this.plugin.settings.refreshRate;
		this.status.setText('Current: ' + (r ? r + ' Hz' : 'automatic'));
		if (this.choices) for (const [hz, b] of this.choices) b.toggleClass('nm-hz-current', hz === (r || 0));
	}

	async choose(hz) {
		this.plugin.settings.refreshRate = hz;
		this.plugin.settings.refreshAsked = true;
		await this.plugin.saveSettings();
		if (this.full) {
			this.showCurrent();
			this.next(); // on to step 2
		} else {
			this.close();
		}
	}

	// Counts how long frames really take while a finger is on the pad. Phones with adaptive refresh drop to a
	// lower rate when nothing is touching the screen, so the frames only count while the finger is down.
	measure(btn) {
		if (this.stop) return;
		const pad = this.pad;
		const dot = this.dot;
		const gaps = [];
		let touching = false;
		let last = 0;
		let raf = 0;
		const t0 = performance.now();
		// Read once: asking for the width on every frame forced a re-layout each time and made the dot stutter.
		const travel = Math.max(0, pad.clientWidth - 24);
		const progress = this.progress;
		progress.style.transform = 'scaleX(0)';
		pad.removeClass('nm-hz-done');
		const down = () => {
			touching = true;
			last = 0;
		};
		const up = () => {
			touching = false;
			last = 0;
		};
		pad.addEventListener('pointerdown', down);
		pad.addEventListener('pointerup', up);
		pad.addEventListener('pointercancel', up);
		pad.addEventListener('pointerleave', up);
		pad.addClass('nm-hz-live');
		btn.disabled = true;
		this.status.setText('Measuring: keep your finger moving on the box…');

		const end = (done) => {
			cancelAnimationFrame(raf);
			pad.removeEventListener('pointerdown', down);
			pad.removeEventListener('pointerup', up);
			pad.removeEventListener('pointercancel', up);
			pad.removeEventListener('pointerleave', up);
			pad.removeClass('nm-hz-live');
			btn.disabled = false;
			this.stop = null;
			if (!done) {
				this.showCurrent();
				return;
			}
			const g = gaps.slice(4).sort((a, b) => a - b);
			if (g.length < 20) {
				this.status.setText('Not enough frames. Tap Measure again and keep a finger moving on the box.');
				return;
			}
			const med = g[g.length >> 1];
			const hz = nearestHz(1000 / med) || Math.round(1000 / med);
			this.plugin.settings.refreshRate = hz;
			this.plugin.settings.refreshAsked = true;
			this.plugin.saveSettings();
			this.status.setText('Measured ' + hz + ' Hz and saved it.');
			this.result.setText(hz + ' Hz');
			pad.addClass('nm-hz-done');
			if (this.choices) for (const [k, b] of this.choices) b.toggleClass('nm-hz-current', k === hz);
			if (this.full) this.later(() => this.next(), 1300); // the result is seen first, then on to step 2
		};
		this.stop = () => end(false);

		const frame = (t) => {
			// Something has to change on every frame, or the screen has no reason to redraw at full rate.
			dot.style.transform = 'translate3d(' + (Math.sin(t / 170) * 0.5 + 0.5) * travel + 'px,0,0)';
			if (touching) {
				if (last) gaps.push(t - last);
				last = t;
				progress.style.transform = 'scaleX(' + Math.min(1, gaps.length / 70) + ')';
			}
			if (gaps.length >= 70) return end(true);
			if (performance.now() - t0 > 15000) return end(true);
			raf = requestAnimationFrame(frame);
		};
		raf = requestAnimationFrame(frame);
	}

	async onClose() {
		if (this.stop) this.stop();
		for (const t of this.timers) window.clearTimeout(t);
		this.timers.clear();
		this.contentEl.empty();
		if (!this.plugin.settings.refreshAsked) {
			this.plugin.settings.refreshAsked = true;
			await this.plugin.saveSettings();
		}
		if (this.onDone) this.onDone();
		// The first-run pop-up also takes the person to Obsidian's Mobile settings and turns the Quick Action off.
		if (this.firstRun) {
			this.firstRun = false;
			this.plugin.quietQuickAction();
		}
	}
}

// Shown instead of the settings when Obsidian is older than MIN_OBSIDIAN.
class TooOldSettingTab extends PluginSettingTab {
	display() {
		const { containerEl } = this;
		containerEl.empty();
		new Setting(containerEl).setName('My Note Minimap').setHeading();
		containerEl.createEl('p', {
			text: 'Version ' + PLUGIN_VERSION + ' needs Obsidian ' + MIN_OBSIDIAN + ' or newer. This Obsidian is ' + obsidian.apiVersion + ', so the plugin is switched off. Update Obsidian (Settings > General > Check for updates, or the Play Store) and restart it.',
		});
	}
}

class MinimapSettingTab extends PluginSettingTab {
	constructor(app, plugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	// Every toggle here that shows or hides other rows rebuilds the whole tab, and an emptied tab lost its scroll
	// position, so the list jumped back to the top. Rebuilding now keeps the place: the scroll position is read first
	// and put back as soon as the rows are drawn again (and once more a frame later, after layout settles).
	display() {
		const box = this.scrollBox();
		const top = box ? box.scrollTop : 0;
		this.build();
		if (box && top > 0) {
			box.scrollTop = top;
			requestAnimationFrame(() => {
				box.scrollTop = top;
			});
		}
	}

	// Opens or closes a group of rows with the same motion as the colour panel. Opening: the layout changes once and the
	// rows fade and slide down into place. Closing: the group shrinks away over a longer, softer curve while the rows
	// below glide up on their own graphics layers. Not rebuilding the tab keeps the scroll position and everything else.
	setFold(wrap, open) {
		if (!wrap) return;
		if (!open) wrap.removeClass('nm-sr-open'); // switched off while searching: the group closes like any other
		const was = !wrap.hasClass('nm-collapsed');
		if (was === open && !wrap._foldEnd) return;
		const inner = wrap.firstElementChild;
		if (wrap._foldEnd) wrap._foldEnd(false);
		if (wrap._foldOpen) {
			wrap._foldOpen.cancel();
			wrap._foldOpen = null;
		}
		const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (reduced || !wrap.animate || !inner || !inner.animate) {
			wrap.toggleClass('nm-collapsed', !open);
			return;
		}
		if (open) {
			wrap.removeClass('nm-collapsed');
			const a = inner.animate(
				[
					{ opacity: 0, transform: 'translateY(-14px)' },
					{ opacity: 1, transform: 'translateY(0)' },
				],
				{ duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
			);
			wrap._foldOpen = a;
			a.onfinish = () => {
				wrap._foldOpen = null;
			};
			return;
		}
		const full = wrap.offsetHeight;
		// Everything that sits after the group, at its own level and at every level above it (a group can be nested in
		// another one), is what moves up while the group shrinks.
		const below = [];
		const root = this.containerEl;
		for (let el = wrap; el && el !== root; el = el.parentElement) {
			for (let n = el.nextElementSibling; n; n = n.nextElementSibling) below.push(n);
		}
		// The shrinking group is not the only thing that moves the rows below: the gaps between neighbouring rows change
		// once the group is clipped (margins stop merging through it), and change again when it is finally removed. Left
		// alone, the rows glide up and then jump the last few pixels at the very end. So the layout is measured at the four
		// moments that matter (before, folding at full height, folding at zero height, removed) and the rows below are
		// moved by the difference with a transform that runs on the same curve as the height, so the whole motion is one
		// continuous glide from where the rows are now to where they end up.
		let shiftFrom = 0;
		let shiftTo = 0;
		// The first one that is actually drawn: a closed group next to it is display:none and has no position to measure.
		const ref = below.find((n) => n.getClientRects().length > 0);
		if (ref) {
			const box = this.scrollBox();
			const keep = box ? box.scrollTop : 0;
			const yA = ref.getBoundingClientRect().top;
			wrap.addClass('nm-folding');
			wrap.style.height = full + 'px';
			const yB = ref.getBoundingClientRect().top;
			wrap.style.height = '0px';
			const yC = ref.getBoundingClientRect().top;
			wrap.style.height = '';
			wrap.removeClass('nm-folding');
			wrap.addClass('nm-collapsed');
			const yD = ref.getBoundingClientRect().top;
			wrap.removeClass('nm-collapsed');
			if (box) box.scrollTop = keep;
			shiftFrom = yA - yB;
			shiftTo = yD - yC;
		}
		for (const n of below) n.style.willChange = 'transform';
		wrap.addClass('nm-folding');
		const hAnim = wrap.animate([{ height: full + 'px' }, { height: '0px' }], {
			duration: 460,
			easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
			fill: 'forwards',
		});
		const sAnims = [];
		if (Math.abs(shiftFrom) > 0.5 || Math.abs(shiftTo) > 0.5) {
			for (const n of below) {
				if (!n.animate) continue;
				sAnims.push(
					n.animate(
						[{ transform: 'translateY(' + shiftFrom + 'px)' }, { transform: 'translateY(' + shiftTo + 'px)' }],
						{ duration: 460, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' }
					)
				);
			}
		}
		const fAnim = inner.animate(
			[
				{ opacity: 1, transform: 'translateY(0)' },
				{ opacity: 0, transform: 'translateY(-18px)' },
			],
			{ duration: 300, easing: 'ease-in', fill: 'forwards' }
		);
		wrap._foldEnd = (finished) => {
			wrap._foldEnd = null;
			hAnim.onfinish = null;
			wrap.toggleClass('nm-collapsed', finished);
			hAnim.cancel();
			fAnim.cancel();
			for (const a of sAnims) a.cancel();
			wrap.removeClass('nm-folding');
			for (const n of below) n.style.willChange = '';
		};
		hAnim.onfinish = () => wrap._foldEnd && wrap._foldEnd(true);
		// Safety net: some phones never fire onfinish (animations paused while the settings sheet is busy), which left the group
		// open under a toggle that was already off. Whatever happens, the group is closed shortly after the animation's time.
		const end = wrap._foldEnd;
		window.setTimeout(() => {
			if (wrap._foldEnd === end) end(true);
		}, 700);
	}

	// The element that scrolls the settings page.
	scrollBox() {
		let el = this.containerEl;
		while (el && el !== document.body) {
			if (el.classList && el.classList.contains('vertical-tab-content')) return el;
			const oy = getComputedStyle(el).overflowY;
			if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) return el;
			el = el.parentElement;
		}
		return this.containerEl.closest('.vertical-tab-content') || null;
	}

	// Leaving the settings forgets the search, so the next visit starts with the full list.
	hide() {
		this.unwatchSearch();
		if (this._srBox) {
			this._srBox.classList.remove('nm-sr-clip');
			this._srBox.style.removeProperty('--nm-sr-clip');
			this._srBox = null;
		}
		this._query = '';
		this._sr = null;
		this._srShown = false;
	}

	// ----- search ---------------------------------------------------------------------------------------------------
	// A search bar at the top of the page (it stays in view while the list scrolls). Typing narrows the rows to those whose
	// name, description or section title holds every word typed; matching words are marked; a row inside a switched-off group
	// is shown with the group opened so it can be found; sections with no match go away. Nothing is rebuilt: rows are only
	// hidden and shown, so every control keeps its state and the page keeps working while a search is on.

	mountSearch() {
		const root = this.containerEl;
		const bar = root.createDiv({ cls: 'nm-sr' });
		const field = bar.createDiv({ cls: 'nm-sr-field' });
		const lead = field.createSpan({ cls: 'nm-sr-icon' });
		setIcon(lead, 'search');
		const input = field.createEl('input', {
			cls: 'nm-sr-input',
			type: 'text',
			attr: { placeholder: 'Search settings', 'aria-label': 'Search settings', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search' },
		});
		input.value = this._query || '';
		const count = field.createSpan({ cls: 'nm-sr-count', attr: { 'aria-live': 'polite' } });
		const clear = field.createEl('button', { cls: 'nm-sr-clear', attr: { type: 'button', 'aria-label': 'Clear search' } });
		setIcon(clear, 'x');
		const empty = root.createDiv({ cls: 'nm-sr-empty nm-hidden' });
		const art = empty.createDiv({ cls: 'nm-sr-empty-art' });
		const gi = typeof obsidian.getIcon === 'function' ? obsidian.getIcon('search-x') : null;
		const defIcon = gi ? 'search-x' : 'search';
		const defHint = 'Try a shorter or different word, like \u201cbookmark\u201d or \u201ccolour\u201d.';
		setIcon(art, defIcon);
		const emptyTitle = empty.createDiv({ cls: 'nm-sr-empty-title' });
		const emptyHint = empty.createDiv({ cls: 'nm-sr-empty-hint', text: defHint });
		this._sr = { bar, field, input, count, clear, empty, emptyTitle, emptyHint, art, defIcon, defHint };
		this.paintSearchBg();
		requestAnimationFrame(() => this.paintSearchBg());
		window.setTimeout(() => this.paintSearchBg(), 450);
		window.setTimeout(() => this.paintSearchBg(), 1200);
		this.watchSearch();

		input.addEventListener('input', () => {
			this._query = input.value;
			this.runSearch(input.value, false);
		});
		clear.addEventListener('click', () => {
			srPulse(field);
			input.value = '';
			this._query = '';
			this.runSearch('', false);
			input.focus();
		});
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Escape' && input.value) {
				e.preventDefault();
				e.stopPropagation(); // clears the search first, instead of closing the settings
				srPulse(field);
				input.value = '';
				this._query = '';
				this.runSearch('', false);
			} else if (e.key === 'Enter') {
				e.preventDefault();
				const cmd = parseAttachmentsCommand(input.value);
				if (cmd) this.runSrCommand(cmd);
				input.blur(); // puts the keyboard away so the results can be scrolled
			}
		});
		// The bar glides in once when the settings open (not on a rebuild).
		if (!this._srShown) {
			this._srShown = true;
			const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
			if (!reduced && bar.animate) {
				bar.animate([{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 320, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' });
			}
		}
	}

	// The panel behind the pinned bar is solid so rows scroll under it, so it must be exactly the colour of what is seen behind
	// it. Reading the nearest element that has a colour is not enough: themes and the settings window often use a see-through
	// colour (a glass look, a tinted layer), which then showed as a lighter rectangle. So every layer from the settings page up to
	// the window is read, with its transparency, and laid over each other the way they are drawn (including the dimmed backdrop
	// behind the window). The result is the colour the eye sees, and it is read again when the search is typed in and shortly
	// after the window opened (its colours can still be moving then).
	paintSearchBg() {
		const sr = this._sr;
		if (!sr || !sr.bar.isConnected) return;
		const parse = (str) => {
			if (!str) return null;
			let m = str.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+)(%?))?\s*\)/);
			if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : m[5] ? +m[4] / 100 : +m[4] };
			m = str.match(/color\(\s*srgb\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)(?:\s*\/\s*([\d.]+)(%?))?\s*\)/);
			if (m) return { r: +m[1] * 255, g: +m[2] * 255, b: +m[3] * 255, a: m[4] === undefined ? 1 : m[5] ? +m[4] / 100 : +m[4] };
			return null;
		};
		const layers = []; // from the top (nearest) down
		let opaque = false;
		const take = (el) => {
			const c = parse(getComputedStyle(el).backgroundColor);
			if (c && c.a > 0) {
				layers.push(c);
				if (c.a >= 0.999) opaque = true;
			}
		};
		for (let el = this.containerEl; el && el.nodeType === 1 && !opaque; el = el.parentElement) {
			take(el);
			if (opaque) break;
			if (el.classList.contains('modal-container')) {
				const dim = el.querySelector(':scope > .modal-bg');
				if (dim) take(dim); // the dimmed backdrop lies under the window and over the container
			}
		}
		let r0 = 0;
		let g0 = 0;
		let b0 = 0;
		if (!opaque) {
			// Nothing opaque on the way up: the base is the app's own page colour.
			const base = parse(getComputedStyle(document.body).backgroundColor);
			if (base && base.a > 0.999) {
				r0 = base.r;
				g0 = base.g;
				b0 = base.b;
			} else if (!document.body.classList.contains('theme-dark')) {
				r0 = g0 = b0 = 255;
			}
		}
		let r1 = r0;
		let g1 = g0;
		let b1 = b0;
		for (let k = layers.length - 1; k >= 0; k--) {
			const c = layers[k];
			if (c.a >= 0.999) {
				r1 = c.r;
				g1 = c.g;
				b1 = c.b;
			} else {
				r1 = c.r * c.a + r1 * (1 - c.a);
				g1 = c.g * c.a + g1 * (1 - c.a);
				b1 = c.b * c.a + b1 * (1 - c.a);
			}
		}
		sr.bar.style.setProperty('--nm-sr-bg', 'rgb(' + Math.round(r1) + ', ' + Math.round(g1) + ', ' + Math.round(b1) + ')');
	}

	// The line the page is clipped at depends on the size of the screen (a turned phone, a folded or unfolded foldable, a
	// resized window). So it is measured again whenever the page or the window changes size, and once more shortly after
	// (a fold finishes after the first event).
	watchSearch() {
		this.unwatchSearch();
		let raf = 0;
		let late = 0;
		const run = () => {
			raf = 0;
			this.remeasureSearch();
		};
		const kick = () => {
			if (!raf) raf = requestAnimationFrame(run);
			window.clearTimeout(late);
			late = window.setTimeout(run, 200);
		};
		const offs = [];
		if (typeof window.addEventListener === 'function') {
			window.addEventListener('resize', kick);
			window.addEventListener('orientationchange', kick);
			offs.push(() => {
				window.removeEventListener('resize', kick);
				window.removeEventListener('orientationchange', kick);
			});
		}
		const box = this.scrollBox();
		if (box && typeof ResizeObserver === 'function') {
			const ro = new ResizeObserver(kick);
			ro.observe(box);
			offs.push(() => ro.disconnect());
		}
		offs.push(() => {
			if (raf) cancelAnimationFrame(raf);
			window.clearTimeout(late);
		});
		this._srOff = () => offs.forEach((f) => f());
	}

	unwatchSearch() {
		if (this._srOff) this._srOff();
		this._srOff = null;
	}

	// While pinned the bar sits on the clip line (it is stuck there, or at its natural place at the top), so its distance from
	// the top of the page is the line itself; as an ordinary row it is that distance plus how far the page is scrolled.
	remeasureSearch() {
		const sr = this._sr;
		if (!sr || !sr.bar.isConnected) return;
		const bx = this.scrollBox();
		if (!bx) return;
		const pinned = sr.bar.classList.contains('has-value');
		const pad = sr.bar.getBoundingClientRect().top - bx.getBoundingClientRect().top + (pinned ? 0 : bx.scrollTop);
		if (!(pad > 0 && pad < 600)) return;
		this._srPad = pad;
		if (pinned) this.pinSearch(true);
	}

	// While the bar is pinned (something is typed), everything above it on the page is clipped away.
	pinSearch(on) {
		const box = this.scrollBox() || this._srBox;
		if (!box) return;
		this._srBox = box;
		if (on && this._srPad > 0) {
			box.style.setProperty('--nm-sr-clip', Math.round(this._srPad) + 'px');
			box.classList.add('nm-sr-clip');
		} else {
			box.classList.remove('nm-sr-clip');
		}
	}

	// Lower case, with the British spelling folded so \u201ccolor\u201d finds \u201ccolour\u201d.
	srNorm(t) {
		return String(t || '').toLowerCase().replace(/colour/g, 'color');
	}

	// The space under the bar changes by `shift` px at once when the bar pins or unpins, which moves everything below it. Each
	// of those elements is slid from where it was to where it is now. Only transform is animated (the compositor does it, the
	// page is not laid out again on every frame, which is what made it flicker), with 'add' so it combines with the rise-in
	// the rows already have instead of replacing it.
	glideBelowBar(bar, shift) {
		const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (reduced || !bar || !bar.animate) return;
		// The separate `translate` property is used where the web view has it: it runs on the graphics chip without being added to the
		// rows' own transform (an animation "added" onto another one is worked out by the page's script on every frame in most web
		// views), and it needs no `composite` at all. Older web views fall back to the added transform.
		const own = !!(window.CSS && CSS.supports && CSS.supports('translate', '0 0'));
		const vh = window.innerHeight || 800;
		let n = 0;
		for (let el = bar.nextElementSibling; el; el = el.nextElementSibling) {
			if (!el.animate) continue;
			// Only what is on screen: a row that is hidden, or far below the fold, has nothing to slide (every animated row is a graphics
			// layer of its own, and the page has a hundred of them).
			const r = el.getBoundingClientRect();
			if (!r.width && !r.height) continue;
			if (r.top > vh + 60) break; // the rows are in order down the page: nothing further down is seen either
			if (r.bottom < -60) continue;
			try {
				if (own) el.animate([{ translate: '0 ' + shift + 'px' }, { translate: '0 0' }], { duration: 420, easing: SR_EASE });
				else el.animate([{ transform: 'translateY(' + shift + 'px)' }, { transform: 'translateY(0)' }], { duration: 420, easing: SR_EASE, composite: 'add' });
				if (++n >= 40) break;
			} catch (err) {
				/* an older web view without this option: the list simply does not glide */
			}
		}
	}

	runSearch(raw, instant) {
		const root = this.containerEl;
		const sr = this._sr;
		if (!sr || !root) return;
		// How far the page's own top padding pushes the bar down (measured while the bar is still an ordinary row). While pinned,
		// the page is clipped above that line, so no row can show between the settings header and the bar: the header and the
		// bar read as one piece, with a fade under the bar.
		if (!sr.bar.classList.contains('has-value')) {
			const bx = this.scrollBox();
			if (bx && sr.bar.isConnected) {
				const pad = sr.bar.getBoundingClientRect().top - bx.getBoundingClientRect().top + bx.scrollTop;
				if (pad > 0 && pad < 600) this._srPad = pad;
			}
		}
		this.endSrStatus();
		const typed = String(raw || '').trim();
		const tokens = typed ? this.srNorm(typed).split(/\s+/).filter(Boolean) : [];
		const searching = tokens.length > 0;
		root.toggleClass('nm-searching', searching);
		this.paintSearchBg(); // read the colours again now, so the panel matches what is behind it at this moment
		const wasPinned = sr.bar.classList.contains('has-value');
		sr.bar.toggleClass('has-value', String(raw || '').length > 0);
		if (!instant && wasPinned !== sr.bar.classList.contains('has-value')) this.glideBelowBar(sr.bar, wasPinned ? 28 : -28);
		this.pinSearch(String(raw || '').length > 0);

		const items = Array.from(root.querySelectorAll('.setting-item'));
		const before = new Set(items.filter((el) => !el.classList.contains('nm-sr-hide')));
		root.querySelectorAll('.nm-sr-open').forEach((el) => el.classList.remove('nm-sr-open'));
		this.clearMarks(root);

		if (!searching) {
			for (const el of items) el.classList.remove('nm-sr-hide');
			sr.empty.addClass('nm-hidden');
			sr.count.setText('');
			// Clearing the box brings the rows back the way the bookmark and attachment lists do: from the top, rising into place
			// one after another (a short, single motion). Rows that stayed on screen are not moved again.
			if (!instant) {
				const bx = this.scrollBox();
				if (bx) bx.scrollTop = 0;
				srRise(items.filter((el) => !before.has(el) && el.getClientRects().length));
			}
			return;
		}

		const textOf = (el, sel) => {
			const n = el.querySelector(sel);
			return n ? n.textContent || '' : '';
		};
		const groups = [];
		let group = null;
		const hits = [];
		for (const el of items) {
			if (el.classList.contains('setting-item-heading')) {
				group = { el, title: this.srNorm(textOf(el, '.setting-item-name')), hits: 0 };
				groups.push(group);
				continue;
			}
			const hay = (group ? group.title + ' ' : '') + this.srNorm(textOf(el, '.setting-item-name') + ' ' + textOf(el, '.setting-item-description'));
			const ok = tokens.every((t) => hay.includes(t));
			el.classList.toggle('nm-sr-hide', !ok);
			if (ok) {
				hits.push(el);
				if (group) group.hits++;
			}
		}
		for (const g of groups) g.el.classList.toggle('nm-sr-hide', g.hits === 0);

		// A hit inside a folded group: the group is opened for the search, and the row just above it (the switch that
		// controls the group) is shown with it so it is clear what the setting belongs to.
		const shown = new Set(hits);
		for (const el of hits) {
			for (let w = el.parentElement; w && w !== root; w = w.parentElement) {
				if (!w.classList.contains('nm-collapse')) continue;
				w.classList.add('nm-sr-open');
				const prev = w.previousElementSibling;
				if (prev && prev.classList.contains('setting-item') && !prev.classList.contains('setting-item-heading')) {
					prev.classList.remove('nm-sr-hide');
					shown.add(prev);
				}
			}
		}
		for (const g of groups) if (g.hits > 0) shown.add(g.el);

		// Mark the words found (in names and in plain-text descriptions).
		const marks = [];
		for (const t of tokens) {
			marks.push(t);
			if (t.includes('color')) marks.push(t.replace(/color/g, 'colour'));
		}
		for (const el of hits) {
			this.markText(el.querySelector('.setting-item-name'), marks);
			this.markText(el.querySelector('.setting-item-description'), marks);
		}

		const n = hits.length;
		sr.count.setText(n === 1 ? '1 result' : n + ' results');
		const wasEmpty = !sr.empty.hasClass('nm-hidden');
		sr.empty.toggleClass('nm-hidden', n > 0);
		if (n === 0) sr.emptyTitle.setText('No settings match \u201c' + typed + '\u201d');

		const box = this.scrollBox();
		if (!instant && box) box.scrollTop = 0;

		// Rows that were hidden a moment ago rise into place one after another (a short, single motion, never a loop).
		if (instant) return;
		srRise(items.filter((el) => shown.has(el) && !before.has(el)));
		if (n === 0 && !wasEmpty) srEmptyIn(sr.empty);
	}

	// ----- hidden commands in the search box ------------------------------------------------------------------------
	// "/ attachment(s) enable" or "/ attachment(s) disable", then the keyboard's search key. The result is shown in the
	// place where "No settings match" would be, and goes away with the next change to the text.

	runSrCommand(cmd) {
		const p = this.plugin;
		const sr = this._sr;
		if (!sr) return;
		const want = cmd === 'enable';
		const was = p.settings.attOn === true;
		p.settings.attOn = want;
		p.saveDirty = true;
		p.saveSoon();
		if (p.attachments) p.attachments.sync();
		if (want) this.mountAttachmentSettings();
		else this.unmountAttachmentSettings();
		// The text is a command, not a search: it matches nothing, so the page stays empty under the result.
		this.runSearch(sr.input.value, true);
		if (want) {
			this.showSrStatus('Attachment Settings Enabled', was ? 'They were already on.' : 'Clear the search to find them under \u201cAttachments\u201d.', 'paperclip');
		} else {
			this.showSrStatus('Attachment Settings Disabled', was ? 'They are hidden again.' : 'They were already off.', 'paperclip-off');
		}
	}

	showSrStatus(title, hint, icon) {
		const sr = this._sr;
		if (!sr) return;
		sr.empty.removeClass('nm-hidden');
		sr.empty.addClass('nm-sr-status');
		sr.count.setText('');
		sr.emptyTitle.setText(title);
		sr.emptyHint.setText(hint);
		sr.art.empty();
		if (icon === 'paperclip-off') this.paperclipOff(sr.art);
		else setIcon(sr.art, icon);
		srEmptyIn(sr.empty);
	}

	// A paperclip with a line cutting through it (Obsidian has no such icon). The line has a gap of the circle's colour on
	// both sides, so it reads as cutting through the clip.
	paperclipOff(host) {
		const NS = 'http://www.w3.org/2000/svg';
		const svg = document.createElementNS(NS, 'svg');
		for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '24', height: '24', fill: 'none', stroke: 'currentColor', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) svg.setAttribute(k, v);
		svg.setAttribute('class', 'svg-icon nm-paperclip-off');
		const clip = document.createElementNS(NS, 'path');
		clip.setAttribute('d', 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48');
		const gap = document.createElementNS(NS, 'path');
		gap.setAttribute('d', 'm3 3 18 18');
		gap.style.stroke = 'var(--background-secondary)';
		gap.style.strokeWidth = '5';
		const line = document.createElementNS(NS, 'path');
		line.setAttribute('d', 'm3 3 18 18');
		svg.append(clip, gap, line);
		host.appendChild(svg);
	}

	endSrStatus() {
		const sr = this._sr;
		if (!sr || !sr.empty.hasClass('nm-sr-status')) return;
		sr.empty.removeClass('nm-sr-status');
		sr.emptyHint.setText(sr.defHint);
		sr.art.empty();
		setIcon(sr.art, sr.defIcon);
	}

	// The Attachments section. It is only drawn while the feature is on, so while it is off there is nothing in the page
	// for the search to find.
	mountAttachmentSettings() {
		const p = this.plugin;
		const f = p.attachments;
		if (!f || p.settings.attOn !== true) return;
		if (this._attBox && this._attBox.isConnected) return;
		const box = this.containerEl.createDiv({ cls: 'nm-att-settings' });
		this._attBox = box;
		const s = p.settings;

		new Setting(box).setName('Attachments').setHeading();

		new Setting(box)
			.setName('Open Attachments')
			.setDesc('Shows the list of attachments in the left sidebar.')
			.addButton((b) =>
				b.setButtonText('Open').onClick(() => {
					void f.activate();
					try {
						this.app.setting.close(); // so the sidebar can be seen
					} catch (e) {
						/* stays open */
					}
				})
			);

		new Setting(box)
			.setName('Hide folders with no attachments')
			.setDesc('Folders that only contain notes are left out of the tree.')
			.addToggle((t) =>
				t.setValue(s.attHideEmpty !== false).onChange((v) => {
					s.attHideEmpty = v;
					f.save();
					f.refreshViews();
				})
			);

		new Setting(box)
			.setName('Ignored extensions')
			.setDesc('File types to leave out, separated by commas. Example: canvas, base')
			.addText((t) =>
				t.setValue(s.attIgnored || '').onChange((v) => {
					s.attIgnored = v;
					f.save();
					f.refreshViews();
					f.updateExplorerHiding();
				})
			);

		new Setting(box)
			.setName('Hide attachments in the Files explorer')
			.setDesc('Attachments appear only in the Attachments view. Types under \u201cIgnored extensions\u201d stay in Files.')
			.addToggle((t) =>
				t.setValue(s.attHideInExplorer !== false).onChange((v) => {
					s.attHideInExplorer = v;
					f.save();
					f.updateExplorerHiding();
				})
			);
	}

	unmountAttachmentSettings() {
		if (this._attBox) this._attBox.remove();
		this._attBox = null;
	}

	markText(el, words) {
		markWords(el, words);
	}

	clearMarks(root) {
		root.querySelectorAll('mark.nm-sr-mark').forEach((m) => {
			const par = m.parentNode;
			if (!par) return;
			par.replaceChild(document.createTextNode(m.textContent || ''), m);
			par.normalize();
		});
	}

	build() {
		const { containerEl } = this;
		const p = this.plugin;
		containerEl.empty();
		containerEl.addClass('nm-settings');
		this.mountSearch();

		new Setting(containerEl).setName('Updates').setHeading();

		new Setting(containerEl)
			.setName('Check for updates automatically')
			.setDesc('Checks GitHub about once a day and shows a notice.')
			.addToggle((t) =>
				t.setValue(p.settings.autoUpdate).onChange(async (v) => {
					p.settings.autoUpdate = v;
					p.saveDirty = true;
					p.saveSoon();
				})
			);

		const updRow = new Setting(containerEl).setName('Version ' + p.installedVersion());
		let updBtn = null;
		let spinEl = null;
		let spinTimer = null;
		const stopSpin = () => {
			if (spinTimer) window.clearInterval(spinTimer);
			spinTimer = null;
			spinEl = null;
		};
		const paintUpdate = () => {
			const st = p._updState;
			const u = p._update;
			let desc = 'Checks GitHub for a newer version.';
			if (p.settings.lastUpdateCheck) desc = 'Last checked ' + new Date(p.settings.lastUpdateCheck).toLocaleString() + '.';
			if (st === 'checking') desc = 'Checking…';
			else if (st === 'installing') desc = 'Downloading and installing ' + (u ? u.version : '') + '…';
			else if (st === 'current') desc = 'You have the latest version.';
			else if (st === 'available' && u) desc = 'Version ' + u.version + ' is available.';
			else if (st === 'error') desc = p._updMsg || 'The update failed.';
			updRow.setDesc(desc);
			if (!updBtn) return;
			const busy = st === 'checking' || st === 'installing';
			// Not setDisabled(): a disabled button gets a spinning loader from Obsidian, and that animated layer made the
			// black area behind the modal's rounded corners flash while checking. The button stays enabled but inert
			// (onClick ignores taps while busy), and a plain class dims it instead.
			updBtn.buttonEl.toggleClass('nm-upd-busy', busy);
			updBtn.setButtonText(u ? 'Update to ' + u.version : 'Check for updates');
			// While it runs, show a small rolling ring in place of the label. It is drawn as text frames swapped from
			// script, NOT a CSS animation: any continuously animated layer inside the modal made the area behind its
			// rounded corners flash black on Android, and Obsidian's own disabled-button loader did the same.
			if (busy) {
				if (!spinEl || !spinEl.isConnected) {
					updBtn.buttonEl.empty();
					spinEl = updBtn.buttonEl.createSpan({ cls: 'nm-upd-spin' });
				}
				if (!spinTimer) {
					let i = 0;
					const frames = ['\u280B', '\u2819', '\u2839', '\u2838', '\u283C', '\u2834', '\u2826', '\u2827', '\u2807', '\u280F'];
					const tick = () => {
						if (!spinEl || !spinEl.isConnected) return stopSpin();
						spinEl.setText(frames[i++ % frames.length]);
					};
					tick();
					spinTimer = window.setInterval(tick, 90);
				}
			} else {
				stopSpin();
			}
			if (u) updBtn.setCta();
			else updBtn.removeCta();
		};
		updRow.addButton((b) => {
			updBtn = b;
			b.buttonEl.addClass('nm-upd-btn');
			b.onClick(async () => {
				if (p._updBusy) return;
				const run = p._update ? p.installUpdate() : p.checkForUpdate();
				paintUpdate(); // shows "Checking…" / "Installing…" while it runs
				await run;
				paintUpdate();
			});
		});
		paintUpdate();

		new Setting(containerEl).setName('Controls').setHeading();

		const touchSet = new Setting(containerEl)
			.setName('Touch controls')
			.setDesc('Off: touches pass through to the note.')
			.addToggle((t) =>
				t.setValue(p.settings.touchEnabled).onChange(async (v) => {
					p.settings.touchEnabled = v;
					await p.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName('Hide Obsidian scrollbar')
			.setDesc('Hides Obsidian\'s own scrollbar.')
			.addToggle((t) =>
				t.setValue(p.settings.hideNativeScrollbar !== false).onChange(async (v) => {
					p.settings.hideNativeScrollbar = v;
					p.applyNativeScrollbar();
					await p.saveSettings();
				})
			);

		const hideSet = new Setting(containerEl)
			.setName('Hide scrollbar')
			.setDesc('Hides the bar.')
			.addToggle((t) =>
				t.setValue(p.settings.hideScrollbar).onChange(async (v) => {
					p.settings.hideScrollbar = v;
					await p.saveSettings();
				})
			);

		const btnSet = new Setting(containerEl)
			.setName('Header button')
			.setDesc('Adds a hand button to the note header.')
			.addToggle((t) =>
				t.setValue(p.settings.touchButton).onChange(async (v) => {
					p.settings.touchButton = v;
					await p.saveSettings();
				})
			);

		// These three read differently for the scrollbar and the minimap, so they follow the style.
		const syncNames = (style) => {
			const mini = style === 'minimap';
			const nm = mini ? 'minimap' : 'scrollbar';
			touchSet.setDesc('Off: touches pass through to the note.');
			hideSet.setName('Hide ' + nm);
			hideSet.setDesc(mini ? 'Hides the minimap.' : 'Hides the bar.');
			btnSet.setDesc('Adds a hand button to the note header.');
		};
		syncNames(p.settings.style);

		new Setting(containerEl).setName('Look').setHeading();

		const styleFolds = {};
		new Setting(containerEl)
			.setName('Style')
			.setDesc('Scrollbar: a thin bar. Minimap: a small preview.')
			.addDropdown((d) =>
				d
					.addOption('scrollbar', 'Scrollbar')
					.addOption('minimap', 'Minimap')
					.setValue(p.settings.style)
					.onChange(async (v) => {
						p.settings.style = v;
						syncNames(v);
						this.setFold(styleFolds.sb && styleFolds.sb.wrap, v === 'scrollbar');
						this.setFold(styleFolds.mm && styleFolds.mm.wrap, v !== 'scrollbar');
						await p.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName('Side')
			.setDesc('Which side the bar is on.')
			.addDropdown((d) =>
				d
					.addOption('right', 'Right')
					.addOption('left', 'Left')
					.setValue(p.settings.side)
					.onChange(async (v) => {
						p.settings.side = v;
						await p.saveSettings();
					})
			);

		// Rows that belong to a toggle sit in a wrapper that folds open and shut (see .nm-collapse), so flipping the
		// toggle animates them in place instead of rebuilding the whole tab.
		let host = containerEl; // where the rows being built go (a fold's inner box while one is being filled)
		const fold = (on) => {
			const wrap = host.createDiv({ cls: 'nm-collapse' });
			const inner = wrap.createDiv({ cls: 'nm-collapse-inner' });
			wrap.toggleClass('nm-collapsed', !on);
			return { wrap, inner };
		};
		const comps = {};
		const slider = (name, desc, key, min, max, step, adjust, parent) =>
			this.withReset(new Setting(parent || host)
				.setName(name)
				.setDesc(desc)
				.addSlider((sl) => {
					comps[key] = sl;
					const apply = async (v) => {
						// A slider that is gliding has no step for a moment, and a value caught then (99.99853…) must not be saved:
						// every value is put back on the slider's own steps first.
						const dec = step < 1 ? (String(step).split('.')[1] || '').length : 0;
						const on = Math.round((Number(v) - min) / step) * step + min;
						v = Math.min(max, Math.max(min, Number(on.toFixed(dec))));
						p.settings[key] = v;
						if (adjust) adjust(v);
						await p.saveSettings();
					};
					sl
						.setLimits(min, max, step)
						.setValue(typeof p.settings[key] === 'number' ? p.settings[key] : key === 'thumbWidth' ? p.barWidth() : p.inset(key))
						.onChange(apply);
					this.addFineControls(sl, min, max, step, apply);
				}), [key], comps);

		// Page length folds away under the toggle. Switching it must not rebuild the whole tab (that threw the
		// list back to the top), so the row is always there and only collapses.
		const pageWrap = containerEl.createDiv({ cls: 'nm-collapse' });
		const pageInner = pageWrap.createDiv({ cls: 'nm-collapse-inner' });
		pageWrap.toggleClass('nm-collapsed', p.settings.pageBubble === false);

		new Setting(containerEl)
			.setName('Page bubble')
			.setDesc('Shows the page number while you scroll.')
			.addToggle((t) =>
				t.setValue(p.settings.pageBubble !== false).onChange(async (v) => {
					p.settings.pageBubble = v;
					this.setFold(pageWrap, v);
					await p.saveSettings();
					// Whatever the animation did, the row ends up matching the switch.
					window.setTimeout(() => {
						if (!pageWrap.isConnected || pageWrap._foldEnd || pageWrap._foldOpen) return;
						pageWrap.toggleClass('nm-collapsed', p.settings.pageBubble === false);
					}, 800);
				})
			);
		containerEl.insertBefore(pageWrap, null); // keeps the row right under the toggle

		slider('Page length', 'Characters per page.', 'pageLen', 600, 4000, 100, undefined, pageInner);

		if (Platform.isMobile) {
			new Setting(containerEl)
				.setName('Page vibration')
				.setDesc('A light buzz on each new page.')
				.addToggle((t) =>
					t.setValue(p.settings.pageHaptics !== false).onChange(async (v) => {
						p.settings.pageHaptics = v;
						await p.saveSettings();
					})
				);
		}

		new Setting(containerEl)
			.setName('Page bookmarks')
			.setDesc('Hold the search button to bookmark a page or open bookmarks.')
			.addToggle((t) =>
				t.setValue(p.settings.bookmarksOn !== false).onChange(async (v) => {
					p.settings.bookmarksOn = v;
					await p.saveSettings();
				})
			);
		new Setting(containerEl)
			.setName('Your bookmarks')
			.setDesc('Every bookmarked page.')
			.addButton((b) =>
				b.setButtonText('Show').onClick(() => {
					if (p.settings.bookmarksOn === false) new Notice('Page bookmarks are off.');
					else p.bookmarks.open();
				})
			);
		new Setting(containerEl)
			.setName('Keep bookmarks of deleted notes')
			.setDesc('How long a deleted note\'s bookmarks stay hidden. They return if a note with the same name comes back.')
			.addDropdown((d) => {
				const opts = [[0, 'Remove at once'], [1, '1 day'], [3, '3 days'], [7, '7 days'], [14, '14 days'], [30, '30 days']];
				const cur = Number(p.settings.bookmarkKeepDays);
				if (Number.isFinite(cur) && !opts.some((o) => o[0] === cur)) opts.push([cur, cur + ' days']);
				for (const o of opts) d.addOption(String(o[0]), o[1]);
				d.setValue(String(Number.isFinite(cur) ? cur : 3));
				d.onChange(async (v) => {
					p.settings.bookmarkKeepDays = Number(v);
					if (p.bookmarks) p.bookmarks.purge();
					await p.saveSettings();
				});
			});
		new Setting(containerEl)
			.setName('Search button opens Find')
			.setDesc('Opens Find instead of the quick switcher. Phone and tablet only.')
			.addToggle((t) =>
				t.setValue(p.settings.searchFind === true).onChange(async (v) => {
					p.settings.searchFind = v;
					await p.saveSettings();
				})
			);

		styleFolds.sb = fold(p.settings.style === 'scrollbar');
		host = styleFolds.sb.inner;
		{
			slider('Bar width', 'Width, in pixels.', 'thumbWidth', 6, 40, 1, () => {
				const need = p.barWidth() + 6;
				if (p.settings.hitWidth < need) {
					p.settings.hitWidth = need;
					if (comps.hitWidth) comps.hitWidth.setValue(need);
				}
			});
			new Setting(host)
				.setName('Shape')
				.setDesc('Corner roundness.')
				.addDropdown((d) =>
					d
						.addOption('pill', 'Pill (fully round)')
						.addOption('rounded', 'Rounded')
						.addOption('square', 'Square')
						.setValue(p.settings.shape)
						.onChange(async (v) => {
							p.settings.shape = v;
							await p.saveSettings();
						})
				);

			this.addColorSetting(host, {
				name: 'Colour',
				desc: 'Auto follows your theme.',
				key: 'thumbColor',
				fallback: themeAccentHex(),
			});

			slider('Opacity', 'How solid the bar looks.', 'thumbOpacity', 0.2, 1, 0.05);

			new Setting(host)
				.setName('Show track')
				.setDesc('A faint line behind the bar.')
				.addToggle((t) =>
					t.setValue(p.settings.showTrack).onChange(async (v) => {
						p.settings.showTrack = v;
						await p.saveSettings();
					})
				);

			new Setting(host)
				.setName('Track when idle')
				.setDesc('Fades away or stays visible when idle.')
				.addDropdown((d) =>
					d
						.addOption('fade', 'Fades away')
						.addOption('stay', 'Stays visible')
						.setValue(p.settings.trackIdle === 'stay' ? 'stay' : 'fade')
						.onChange(async (v) => {
							p.settings.trackIdle = v === 'stay' ? 'stay' : 'fade';
							// Staying: bring back any track that was already fading or gone.
							if (p.settings.trackIdle === 'stay') for (const st of p.states.values()) p.unfoldGroove(st);
							await p.saveSettings();
						})
				);

			new Setting(host)
				.setName('Glow')
				.setDesc('A soft glow around the bar.')
				.addToggle((t) =>
					t.setValue(p.settings.glow).onChange(async (v) => {
						p.settings.glow = v;
						this.setFold(glowFold.wrap, v);
						await p.saveSettings();
					})
				);

			const glowFold = fold(p.settings.glow);
			this.addColorSetting(glowFold.inner, {
				name: 'Glow colour',
				desc: 'Auto matches the bar.',
				key: 'glowColor',
				fallback: themeAccentHex(),
			});
			slider('Glow size', 'How far the glow spreads.', 'glowBlur', 0, 40, 1, undefined, glowFold.inner);
			slider('Glow strength', 'How thick the glow is.', 'glowSpread', 0, 10, 1, undefined, glowFold.inner);
			slider('Glow opacity', 'How bright the glow is.', 'glowOpacity', 0.1, 1, 0.05, undefined, glowFold.inner);

			const dev = p.device();
			const auto = ['insetTop', 'insetBottom', 'insetEdge'].every((k) => p.settings[k] === null);
			new Setting(host).setName('Margins and arrows').setHeading();

			const marginText = (isAuto) =>
				(isAuto ? 'Automatic: ' : 'Custom. Default: ') +
				'top ' + dev.insetTop + ', bottom ' + dev.insetBottom + ', side ' + dev.insetEdge + ' px.';
			const marginRow = new Setting(host)
				.setName('Margins for this device')
				.setDesc(marginText(auto))
				.addButton((b) => {
					b
						.setButtonText('Use device defaults')
						.setDisabled(auto)
						.onClick(async () => {
							p.settings.insetTop = null;
							p.settings.insetBottom = null;
							p.settings.insetEdge = null;
							await p.saveSettings();
							// Update the row and the three sliders where they are; nothing is rebuilt.
							marginRow.setDesc(marginText(true));
							b.setDisabled(true);
							for (const k of ['insetTop', 'insetBottom', 'insetEdge']) {
								if (comps[k]) comps[k].setValue(p.inset(k));
							}
						});
				});

			slider('Top margin', 'Space above the bar.', 'insetTop', 0, 240, 2);
			slider('Bottom margin', 'Space below the bar.', 'insetBottom', 0, 240, 2);
			slider('Edge margin', 'Gap to the screen edge.', 'insetEdge', 0, 60, 1);
			slider('Touch area', 'Width of the touch zone.', 'hitWidth', 20, 140, 2, (v) => {
				const need = p.barWidth() + 6;
				if (v < need) {
					p.settings.hitWidth = need;
					if (comps.hitWidth) comps.hitWidth.setValue(need);
				}
			});

			new Setting(host)
				.setName('Arrow buttons')
				.setDesc('Up and down arrow buttons.')
				.addToggle((t) =>
					t.setValue(p.settings.showArrows).onChange(async (v) => {
						p.settings.showArrows = v;
						this.setFold(arrowFold.wrap, v);
						await p.saveSettings();
					})
				);

			const arrowFold = fold(p.settings.showArrows);
			slider('Arrow size', 'Button size, in pixels.', 'arrowSize', 14, 80, 1, undefined, arrowFold.inner);
			new Setting(arrowFold.inner)
				.setName('Arrow tap does')
				.setDesc('Scroll a step, or jump to the next heading.')
				.addDropdown((d) =>
					d
						.addOption('step', 'Scroll a step')
						.addOption('heading', 'Jump to heading')
						.setValue(p.settings.arrowTap === 'heading' ? 'heading' : 'step')
						.onChange(async (v) => {
							p.settings.arrowTap = v;
							this.setFold(stepFold.wrap, v === 'step');
							await p.saveSettings();
						})
				);
			const outer = host;
			host = arrowFold.inner;
			const stepFold = fold(p.settings.arrowTap !== 'heading');
			host = outer;
			slider('Step per tap', 'Distance per tap, in pixels.', 'stepSize', 40, 600, 10, undefined, stepFold.inner);
			slider('Hold speed', 'Scroll speed while holding.', 'holdSpeed', 100, 4000, 20, undefined, arrowFold.inner);
		}
		host = containerEl;
		styleFolds.mm = fold(p.settings.style !== 'scrollbar');
		host = styleFolds.mm.inner;
		{
			new Setting(host)
				.setName('Fast rendering')
				.setDesc('Faster on long notes.')
				.addToggle((t) =>
					t.setValue(p.settings.fastRender).onChange(async (v) => {
						p.settings.fastRender = v;
						await p.saveSettings();
					})
				);

			slider('Width', 'Width, as a % of the note.', 'width', 3, 30, 1);
			slider('Minimap edge margin', 'Gap to the screen edge.', 'mapEdge', 0, 40, 1);
			slider('Minimap top margin', 'Gap below the header.', 'mapTop', 0, 200, 1);
			slider('Minimap bottom margin', 'Gap above the bottom bar.', 'mapBottom', 0, 200, 1);
			slider('Top offset', 'Where it starts, in %.', 'top', 0, 50, 1);
			slider('Height', 'Height, in %.', 'height', 20, 100, 5);
		
		}
		host = containerEl;

		new Setting(containerEl).setName('Scrolling').setHeading();

		new Setting(containerEl)
			.setName('Smooth scrolling')
			.setDesc('A soft glide instead of jumping.')
			.addToggle((t) =>
				t.setValue(p.settings.smooth).onChange(async (v) => {
					p.settings.smooth = v;
					this.setFold(smoothFold.wrap, v);
					await p.saveSettings();
				})
			);

		const smoothFold = fold(p.settings.smooth);
		slider('Glide length', 'Glide time, in milliseconds.', 'smoothMs', 80, 800, 20, undefined, smoothFold.inner);
		slider('Ignore small movements', 'Ignores small finger drift. 0 = off.', 'dragSlop', 0, 24, 1);

		{
			const cur = p.settings.refreshRate || 0;
			const rates = [60, 90, 120, 144];
			if (cur && !rates.includes(cur)) rates.push(cur);
			rates.sort((a, b) => a - b);
			let rateDD = null;
			new Setting(containerEl)
				.setName('Screen refresh rate')
				.setDesc('Leave on Automatic unless it looks jumpy.')
				.addDropdown((d) => {
					rateDD = d;
					d.addOption('0', 'Automatic');
					for (const r of rates) d.addOption(String(r), r + ' Hz');
					d.setValue(String(cur)).onChange(async (v) => {
						p.settings.refreshRate = Number(v) || 0;
						p.settings.refreshAsked = true;
						await p.saveSettings();
					});
				})
				.addButton((b) =>
					b.setButtonText('Measure').onClick(() => {
						new RefreshRateModal(this.app, p, () => {
							// Show the measured rate in the dropdown without rebuilding the page.
							const now = p.settings.refreshRate || 0;
							if (rateDD && !rateDD.selectEl.querySelector('option[value="' + now + '"]')) rateDD.addOption(String(now), now + ' Hz');
							if (rateDD) rateDD.setValue(String(now));
						}).open();
					})
				);
			if (Platform.isMobileApp) {
				new Setting(containerEl)
					.setName('Setup')
					.setDesc('Runs the first-time setup again.')
					.addButton((b) => b.setButtonText('Open setup').onClick(() => new RefreshRateModal(this.app, p, null, false, true).open()));
			}
		}

		new Setting(containerEl)
			.setName('Animate top and bottom bars')
			.setDesc("Slides the header and bottom bar away as you scroll. With Native interface on, Android draws the bar and header buttons and Obsidian moves the header, so speed and style don't apply to them.")
			.addToggle((t) =>
				t.setValue(p.settings.animateBars).onChange(async (v) => {
					p.settings.animateBars = v;
					await p.saveSettings();
					p.refreshBarsSetting();
					this.setFold(barsFold.wrap, v);
				})
			);

		const barsFold = fold(p.settings.animateBars);
		{
			new Setting(barsFold.inner)
				.setName('Bar animation')
				.setDesc('How the bars move.')
				.addDropdown((d) =>
					d
						.addOption('slide-fade', 'Slide and fade')
						.addOption('slide', 'Slide only')
						.addOption('fade', 'Fade only')
						.setValue(p.settings.barsStyle || 'slide-fade')
						.onChange(async (v) => {
							p.settings.barsStyle = v;
							await p.saveSettings();
							p.applyBarsLook();
						})
				);
			slider('Bar animation speed', 'Slide time, in milliseconds.', 'barsMs', 150, 900, 10, () => p.applyBarsLook(), barsFold.inner);
		}

		if (Platform.isMobile) {
			new Setting(containerEl)
				.setName('Classic header buttons (Native interface)')
				.setDesc("Native interface only. Shows header buttons in the old order: plugin buttons, Reading/Editing, three dots. No right-sidebar button.")
				.addToggle((t) =>
					t.setValue(p.settings.nativeHdrClassic === true).onChange(async (v) => {
						p.settings.nativeHdrClassic = v;
						await p.saveSettings();
						if (p.nativeHeader) p.nativeHeader.poke();
					})
				);
			new Setting(containerEl)
				.setName('Keep long menus between the bars (Native interface)')
				.setDesc('A menu too tall to fit between the status bar and the bottom bar opens as Obsidian\'s scrolling pop-up instead of Android\'s, so it never covers either bar.')
				.addToggle((t) =>
					t.setValue(p.settings.menuKeepBars !== false).onChange(async (v) => {
						p.settings.menuKeepBars = v;
						await p.saveSettings();
					})
				);
			slider(
				'Header timing (Native interface)',
				"With Obsidian's Native interface on, Android slides the header's buttons and the page slides the note's title. This is how long the title takes. Raise it if the title lands before the buttons.",
				'nativeHdrMs',
				100,
				900,
				10,
				() => p.applyHeaderSync()
			);
			slider(
				'Header delay (Native interface)',
				'How long the title waits before it starts. Raise it if the title moves before the buttons do.',
				'nativeHdrDelay',
				0,
				400,
				10,
				() => p.applyHeaderSync()
			);
		}

		// ---- Tab arrows (merged from the Tab Arrows plugin) ----
		// Off by default. The rows sit in a fold, so they open and close with the same motion as the other groups.
		host = containerEl;
		new Setting(containerEl).setName('Tab arrows').setHeading();
		const taOn = p.settings.taOn === true;
		new Setting(containerEl)
			.setName('Arrows switch tabs')
			.setDesc('Phone and tablet only. The bottom bar arrows switch tabs. When off, a pop-up still shows which tab you are on.')
			.addToggle((t) =>
				t.setValue(taOn).onChange(async (v) => {
					p.settings.taOn = v;
					this.setFold(taFold.wrap, v);
					await p.saveSettings();
				})
			);
		const taFold = fold(taOn);
		{
			if (!Platform.isMobile) {
				taFold.inner.createEl('p', {
					cls: 'setting-item-description',
					text: 'The bottom bar with these arrows is only in the mobile app, so nothing here does anything on this device.',
				});
			}
			if (p.tabArrows && p.tabArrows.conflict()) {
				taFold.inner.createEl('p', {
					cls: 'setting-item-description',
					text: 'The separate Tab Arrows plugin is turned on. Turn it off first: with both on, every tap would be handled twice.',
				});
			}
			new Setting(taFold.inner)
				.setName('Wrap around')
				.setDesc('Go from the last tab to the first.')
				.addToggle((t) =>
					t.setValue(p.settings.taWrap !== false).onChange(async (v) => {
						p.settings.taWrap = v;
						await p.saveSettings();
					})
				);
			new Setting(taFold.inner)
				.setName('Pop-up pill')
				.setDesc('Shows which tab you moved to.')
				.addToggle((t) =>
					t.setValue(p.settings.taPill !== false).onChange(async (v) => {
						p.settings.taPill = v;
						await p.saveSettings();
					})
				);
			new Setting(taFold.inner)
				.setName('Tab button')
				.setDesc('The tab button\'s number: your tab, or your tab out of the total.')
				.addDropdown((d) =>
					d
						.addOption('current', 'Current tab number')
						.addOption('fraction', 'Current of total (2/5)')
						.setValue(p.settings.taTabButton)
						.onChange(async (v) => {
							p.settings.taTabButton = v;
							await p.saveSettings();
						})
				);
			new Setting(taFold.inner)
				.setName('Buzz when switching')
				.setDesc('A small buzz when the tab changes.')
				.addToggle((t) =>
					t.setValue(p.settings.taBuzz === true).onChange(async (v) => {
						p.settings.taBuzz = v;
						await p.saveSettings();
					})
				);
			new Setting(taFold.inner)
				.setName('Show a notice on every tap')
				.setDesc('For troubleshooting.')
				.addToggle((t) =>
					t.setValue(p.settings.taDebug === true).onChange(async (v) => {
						p.settings.taDebug = v;
						await p.saveSettings();
					})
				);
		}

		// ---- Note zoom ----
		// Off by default. The rows sit in a fold, like the other groups.
		host = containerEl;
		new Setting(containerEl).setName('Note zoom').setHeading();
		const zoomOn = p.settings.zoomOn === true;
		new Setting(containerEl)
			.setName('Pinch to zoom notes')
			.setDesc('Pinch with two fingers to resize text. Phone and tablet only.')
			.addToggle((t) =>
				t.setValue(zoomOn).onChange(async (v) => {
					p.settings.zoomOn = v;
					this.setFold(zoomFold.wrap, v);
					await p.saveSettings();
				})
			);
		const zoomFold = fold(zoomOn);
		{
			new Setting(zoomFold.inner)
				.setName('Zoom each note separately')
				.setDesc('Each note keeps its own zoom.')
				.addToggle((t) =>
					t.setValue(p.settings.zoomPerNote === true).onChange(async (v) => {
						p.settings.zoomPerNote = v;
						await p.saveSettings();
					})
				);
			new Setting(zoomFold.inner)
				.setName('Zoom embedded SVGs')
				.setDesc('SVG drawings zoom with the text.')
				.addToggle((t) =>
					t.setValue(p.settings.zoomSvg !== false).onChange(async (v) => {
						p.settings.zoomSvg = v;
						await p.saveSettings();
					})
				);
			new Setting(zoomFold.inner)
				.setName('Show zoom percent')
				.setDesc('Shows the percent while you zoom.')
				.addToggle((t) =>
					t.setValue(p.settings.zoomShow !== false).onChange(async (v) => {
						p.settings.zoomShow = v;
						await p.saveSettings();
					})
				);
			slider('Smallest zoom', 'Smallest size, in %.', 'zoomMin', 25, 100, 5, undefined, zoomFold.inner);
			slider('Largest zoom', 'Largest size, in %.', 'zoomMax', 100, 500, 10, undefined, zoomFold.inner);
			new Setting(zoomFold.inner)
				.setName('Reset every note to 100%')
				.setDesc('Puts every note back to 100%.')
				.addButton((b) =>
					b.setButtonText('Reset zoom').onClick(async () => {
						p.settings.zoomPct = 100;
						p.settings.zoomNotes = {};
						await p.saveSettings();
						new Notice('Zoom reset to 100%.');
					})
				);
		}

		new Setting(containerEl).setName('Rotation fix').setHeading();
		const rgfOn = p.settings.rgfEnabled !== false;
		new Setting(containerEl)
			.setName('Fix the glitch when the screen rotates')
			.setDesc('Fixes the layout glitch when the phone turns. Phone and tablet only.')
			.addToggle((t) =>
				t.setValue(rgfOn).onChange(async (v) => {
					p.settings.rgfEnabled = v;
					this.setFold(rgfFold.wrap, v);
					await p.saveSettings();
				})
			);
		const rgfFold = fold(rgfOn);
		{
			new Setting(rgfFold.inner)
				.setName('Hide the note while rotating')
				.setDesc('Covers the half-resized frames while turning.')
				.addToggle((t) =>
					t.setValue(p.settings.rgfHide !== false).onChange(async (v) => {
						p.settings.rgfHide = v;
						await p.saveSettings();
					})
				);
			new Setting(rgfFold.inner)
				.setName('Restore scroll position')
				.setDesc('Keeps your place in the note.')
				.addToggle((t) =>
					t.setValue(p.settings.rgfRestore !== false).onChange(async (v) => {
						p.settings.rgfRestore = v;
						await p.saveSettings();
					})
				);
			slider('Settle delay (ms)', 'How long the screen size must stay unchanged before the layout is released, in ms. Raise it if glitches remain.', 'rgfSettleMs', 80, 400, 20, undefined, rgfFold.inner);
			// For troubleshooting: records each turn so a report can be copied and sent (no note text, no file names).
			const rf = p.rotationFix;
			const status = () => {
				if (!rf || !rf.lastReport) return 'No report yet. Turn the trace on, rotate the phone, wait a few seconds, then come back here.';
				const n = rf.lastReport.split('\n').length;
				return rf.reports.length + ' turn(s) kept (the last five), ' + n + ' lines; the latest was taken ' + new Date(rf.lastReportAt).toLocaleTimeString() + '. Copy puts all of them on the clipboard.';
			};
			new Setting(rgfFold.inner)
				.setName('Rotation trace')
				.setDesc('For troubleshooting. Records each turn for a few seconds: sizes, where the note was and what moved it. Has no note text or file names.')
				.addToggle((t) =>
					t.setValue(p.settings.rgfTrace === true).onChange(async (v) => {
						p.settings.rgfTrace = v;
						if (!v && rf) rf.traceEnd('trace turned off');
						await p.saveSettings();
					})
				);
			let box = null;
			const rep = new Setting(rgfFold.inner).setName('Trace report').setDesc(status());
			rep.addButton((b) =>
				b.setButtonText('Copy').onClick(async () => {
					if (rf && rf.trc) rf.traceEnd('copied while recording');
					const text = rf ? rf.lastReport : '';
					if (!text) {
						new Notice('No report yet. Turn the trace on and rotate the phone.');
						return;
					}
					try {
						await navigator.clipboard.writeText(text);
						new Notice('Report copied.');
					} catch (e) {
						// no clipboard here: show the text to select and copy by hand
						if (box) box.remove();
						box = rgfFold.inner.createEl('textarea', { cls: 'nm-trace-box' });
						box.value = text;
						box.readOnly = true;
						box.rows = 10;
						box.style.width = '100%';
						box.select();
						new Notice('Select all in the box below and copy it.');
					}
					rep.setDesc(status());
				})
			);
			rep.addButton((b) =>
				b.setButtonText('Clear').onClick(() => {
					if (rf) {
						rf.lastReport = '';
						rf.lastReportAt = 0;
						rf.reports = [];
					}
					if (box) box.remove();
					box = null;
					rep.setDesc(status());
				})
			);
		}

		new Setting(containerEl).setName('Performance').setHeading();

		new Setting(containerEl)
			.setName('Get ready while Obsidian starts')
			.setDesc('Prepares at start-up for a smoother first scroll.')
			.addToggle((t) =>
				t.setValue(p.settings.startPrep).onChange(async (v) => {
					p.settings.startPrep = v;
					if (!v) p.removeStartHook();
					await p.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName('Faster loading and smoother holding')
			.setDesc('Smoother on long or heavy notes.')
			.addToggle((t) =>
				t.setValue(p.settings.holdLite).onChange(async (v) => {
					p.settings.holdLite = v;
					if (!v) {
						p.liteOff();
						p.uninstallLoadBoost();
					} else {
						p._boostBad = false;
						p.installLoadBoost();
						p.warmSoon();
					}
					for (const st of p.states.values()) {
						st.cmBad = false;
						st.peekWait = 0;
					}
					await p.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName('Hold back jumps')
			.setDesc('Stops the note jumping while you hold an arrow.')
			.addToggle((t) =>
				t.setValue(p.settings.holdGuard !== false).onChange(async (v) => {
					p.settings.holdGuard = v;
					await p.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName('Scroll diagnostics')
			.setDesc('For troubleshooting.')
			.addToggle((t) =>
				t.setValue(p.settings.diagnostics).onChange(async (v) => {
					p.settings.diagnostics = v;
					await p.saveSettings();
				})
			);

		new Setting(containerEl).setName('Other').setHeading();

		this.renderExclusions(containerEl);

		// ---- Experimental ----
		// Everything here is off by default. The Full Screen Guard rows sit in a fold, so they open and close with the
		// same motion as the other groups, and the slider is the same one used everywhere else (minus and plus buttons,
		// a number that always shows the value, a glide, and a reset button).
		host = containerEl;
		new Setting(containerEl).setName('Experimental').setHeading();
		containerEl.createEl('p', {
			cls: 'setting-item-description',
			text: 'Experimental features are new and may misbehave or change. Each one is off by default.',
		});

		const guardOn = p.settings.fsgEnabled === true;
		new Setting(containerEl)
			.setName('Full Screen Guard (experimental)')
			.setDesc('Hides the status bar and keeps notes clear of the camera. Phone only.')
			.addToggle((t) =>
				t.setValue(guardOn).onChange(async (v) => {
					p.settings.fsgEnabled = v;
					this.setFold(guardFold.wrap, v);
					await p.saveSettings();
					guardReadout(true);
				})
			);

		const guardFold = fold(guardOn);
		let readoutRow = null;
		// The line under the settings reads the phone's insets (a forced layout), so while a slider moves it is redrawn
		// once after the last step, not on every one. Refresh and the other controls redraw it at once.
		let readoutT = 0;
		const guardReadoutNow = () => {
			window.clearTimeout(readoutT);
			readoutT = 0;
			if (readoutRow && readoutRow.settingEl.isConnected && p.guard) readoutRow.setDesc(p.guard.describe());
		};
		const guardReadout = (soon) => {
			if (!soon) return guardReadoutNow();
			window.clearTimeout(readoutT);
			readoutT = window.setTimeout(guardReadoutNow, 300);
		};
		{
			if (!Platform.isMobileApp) {
				guardFold.inner.createEl('p', {
					cls: 'setting-item-description',
					text: 'Full Screen Guard only works in the Obsidian phone app. Nothing here does anything on desktop.',
				});
			}

			new Setting(guardFold.inner)
				.setName('Force full screen')
				.setDesc('Keeps the status bar hidden.')
				.addToggle((t) =>
					t.setValue(p.settings.fsgForce !== false).onChange(async (v) => {
						p.settings.fsgForce = v;
						await p.saveSettings();
					})
				);

			new Setting(guardFold.inner)
				.setName("Keep Obsidian's Auto full screen on")
				.setDesc('Turns Obsidian\'s Auto full screen back on if it gets switched off.')
				.addToggle((t) =>
					t.setValue(p.settings.fsgKeepAuto !== false).onChange(async (v) => {
						p.settings.fsgKeepAuto = v;
						await p.saveSettings();
					})
				);

			new Setting(guardFold.inner)
				.setName('Camera position')
				.setDesc('Which screen edge has the camera.')
				.addDropdown((d) =>
					d
						.addOptions({ 'device-top': 'Top of phone (follows rotation)', top: 'Always the top of the screen', left: 'Always the left side', right: 'Always the right side' })
						.setValue(p.settings.fsgCameraEdge)
						.onChange(async (v) => {
							p.settings.fsgCameraEdge = v;
							await p.saveSettings();
							guardReadout(true);
						})
				);

			new Setting(guardFold.inner)
				.setName('Detect the space automatically')
				.setDesc('Measures the space the camera needs.')
				.addToggle((t) =>
					t.setValue(p.settings.fsgAuto !== false).onChange(async (v) => {
						p.settings.fsgAuto = v;
						await p.saveSettings();
						guardReadout(true);
					})
				);

			slider(
				'Keep at least this much space clear (px)',
				'Minimum space to keep clear, in pixels. 0 = none.',
				'fsgPadding',
				0,
				120,
				1,
				() => guardReadout(true),
				guardFold.inner
			);

			readoutRow = new Setting(guardFold.inner)
				.setName('What Android reports right now')
				.addButton((b) => b.setButtonText('Refresh').onClick(() => guardReadoutNow()))
				.addButton((b) =>
					b.setButtonText('Detect again').onClick(() => {
						if (!p.guard) return;
						if (!p.guard.running) {
							new Notice('Turn Full Screen Guard on first.');
							return;
						}
						new Notice('Measuring: the status bar will flash for a moment.', 2500);
						p.guard.redetect((found) => {
							guardReadoutNow();
							new Notice(
								found > 0
									? 'Camera space found: ' + Math.round(found * 10) / 10 + ' px.'
									: 'Nothing could be measured, so the standard ' + FSG_ESTIMATE + ' px estimate is used. Raise the slider if the bars still touch the camera.',
								6000
							);
						});
					})
				);
			guardReadoutNow();
		}
	}

	// Fine control for a slider: a minus and a plus button that move it exactly one step (hold to repeat), and a
	// number that always shows the current value, so you no longer have to land a finger on the exact notch.
	addFineControls(sl, min, max, step, apply) {
		const ctl = sl.sliderEl.parentElement;
		if (!ctl) return;
		const dec = step < 1 ? (String(step).split('.')[1] || '').length : 0;
		const fmt = (v) => (dec ? Number(v).toFixed(dec) : String(Math.round(Number(v))));

		const readout = createEl('span', { cls: 'nm-slider-value' });
		const bubbleHooks = { show: () => {}, hide: () => {}, bubble: null };
		// The filled part of the pill track follows the value (CSS reads --nm-frac, 0 to 1).
		const show = () => {
			readout.setText(fmt(sl.getValue()));
			if (bubbleHooks.bubble) bubbleHooks.bubble.setText(fmt(sl.getValue()));
			(sl.sliderEl.parentElement || sl.sliderEl).style.setProperty('--nm-frac', String(Math.min(1, Math.max(0, (Number(sl.getValue()) - min) / (max - min || 1)))));
		};

		// The thumb glides to its new place instead of jumping. A range input only sits on whole steps, so while it
		// glides the step is lifted (step="any"), then put back and the value snapped to the exact target. The setting
		// itself changes at once; only the picture eases. Pressing again mid-glide carries on from where the thumb is.
		const input = sl.sliderEl;
		const GLIDE_MS = 170;
		let raf = 0;
		let tgt = null; // where the glide is heading
		const reduced = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

		const endGlide = () => {
			if (raf) cancelAnimationFrame(raf);
			raf = 0;
			tgt = null;
			input.step = String(step);
			input.removeClass('nm-slider-gliding');
		};

		const glideTo = (to) => {
			if (raf) cancelAnimationFrame(raf);
			raf = 0;
			const from = Number(input.value);
			if (reduced() || from === to) {
				endGlide();
				sl.setValue(to);
				return;
			}
			tgt = to;
			input.step = 'any';
			input.addClass('nm-slider-gliding');
			const t0 = performance.now();
			const frame = (now) => {
				const t = Math.min(1, (now - t0) / GLIDE_MS);
				if (t < 1) {
					sl.setValue(from + (to - from) * (1 - Math.pow(1 - t, 3)));
					raf = requestAnimationFrame(frame);
				} else {
					endGlide();
					sl.setValue(to);
				}
			};
			raf = requestAnimationFrame(frame);
		};

		// A finger on the slider itself takes over from any glide.
		input.addEventListener('pointerdown', endGlide);

		const stepBy = (dir) => {
			const cur = tgt !== null ? tgt : Number(sl.getValue());
			let nv = Math.round((cur - min) / step) * step + min + dir * step;
			nv = Math.min(max, Math.max(min, Number(nv.toFixed(dec))));
			if (nv === cur) return;
			glideTo(nv);
			apply(nv);
		};

		const makeBtn = (label, dir, aria) => {
			const btn = createEl('button', { cls: ['nm-step-btn', dir < 0 ? 'nm-step-minus' : 'nm-step-plus'], attr: { 'aria-label': aria, type: 'button' } });
			let delay = null;
			let rep = null;
			const stop = () => {
				if (delay) window.clearTimeout(delay);
				if (rep) window.clearInterval(rep);
				delay = rep = null;
			};
			btn.addEventListener('pointerdown', (e) => {
				e.preventDefault();
				stop();
				bubbleHooks.show();
				stepBy(dir);
				// Holding repeats, after a short pause so a single tap is always exactly one step.
				delay = window.setTimeout(() => {
					delay = null;
					rep = window.setInterval(() => stepBy(dir), 90);
				}, 400);
			});
			for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) btn.addEventListener(ev, () => { stop(); bubbleHooks.hide(450); });
			btn.addEventListener('contextmenu', (e) => e.preventDefault());
			return btn;
		};

		// One row of its own holds [minus] [slider] [plus] [number]. Obsidian's phone layout stretches loose buttons and
		// wraps controls, which pushed the slider off the screen; inside this row nothing can grow past the width.
		const row = createDiv({ cls: 'nm-slider-row' });
		ctl.insertBefore(row, sl.sliderEl);
		row.appendChild(makeBtn('\u2212', -1, 'Decrease by one step'));
		// The groove is drawn by two plain elements behind the input, so the thumb sits dead centre on it.
		const wrap = createDiv({ cls: 'nm-slider-wrap' });
		const groove = wrap.createDiv({ cls: 'nm-slider-groove' });
		groove.createDiv({ cls: 'nm-slider-fill' });
		wrap.appendChild(sl.sliderEl);
		wrap.createDiv({ cls: 'nm-slider-thumb' });
		// The pop-up that grows out of the pill while the slider is in use and shows the number.
		const bubble = wrap.createDiv({ cls: 'nm-slider-bubble' });
		let hideT = 0;
		const showBubble = () => {
			window.clearTimeout(hideT);
			row.addClass('nm-active');
		};
		const hideBubble = (delay) => {
			window.clearTimeout(hideT);
			hideT = window.setTimeout(() => row.removeClass('nm-active'), delay);
		};
		sl.sliderEl.addEventListener('pointerdown', showBubble);
		for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture', 'change']) sl.sliderEl.addEventListener(ev, () => hideBubble(150));
		bubbleHooks.show = showBubble;
		bubbleHooks.hide = hideBubble;
		bubbleHooks.bubble = bubble;
		row.appendChild(wrap);
		row.appendChild(makeBtn('+', 1, 'Increase by one step'));
		row.appendChild(readout);
		// Anything else Obsidian put next to the slider (its own value label) would repeat our number: hide it.
		for (const k of Array.from(ctl.children)) if (k !== row) k.style.display = 'none';
		const item = ctl.closest('.setting-item');
		if (item) item.addClass('nm-slider-setting');

		// Keep the number right when the slider is dragged, or set from code (the reset button glides it).
		sl.sliderEl.addEventListener('input', show);
		const setValue = sl.setValue.bind(sl);
		sl.setValue = (v) => {
			const r = setValue(v);
			show();
			return r;
		};
		show();
	}

	// Adds a reset button that puts the given settings back to their defaults. The icon spins and the
	// slider glides to its default value instead of jumping.
	withReset(setting, keys, comps) {
		const p = this.plugin;
		setting.addExtraButton((b) =>
			b
				.setIcon('rotate-ccw')
				.setTooltip('Reset to default')
				.onClick(async () => {
					const btn = b.extraSettingsEl;
					btn.removeClass('nm-reset-spin');
					void btn.offsetWidth; // restart the animation if clicked again
					btn.addClass('nm-reset-spin');
					window.setTimeout(() => btn.removeClass('nm-reset-spin'), 600);

					for (const k of keys) {
						const sl = comps && comps[k];
						p.settings[k] = DEFAULTS[k];
						if (!sl || !sl.sliderEl) continue;
						const from = Number(sl.getValue());
						const to = typeof DEFAULTS[k] === 'number' ? DEFAULTS[k] : k === 'thumbWidth' ? p.barWidth() : p.inset(k);
						sl.sliderEl.addClass('nm-slider-gliding');
						const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
						const dur = reduce || from === to ? 0 : 380;
						const t0 = performance.now();
						const step = (now) => {
							const t = dur ? Math.min(1, (now - t0) / dur) : 1;
							const e = 1 - Math.pow(1 - t, 3); // ease-out
							sl.setValue(from + (to - from) * e);
							if (t < 1) requestAnimationFrame(step);
							else {
								sl.setValue(to);
								sl.sliderEl.removeClass('nm-slider-gliding');
							}
						};
						requestAnimationFrame(step);
					}
					await p.saveSettings();
				})
		);
		return setting;
	}

	// One colour setting. A row with "Auto" and "Custom" switches between following the theme and using your own
	// colour. Custom opens a panel holding the hex box, the picker and the quick picks. Typing a code or tapping a
	// colour makes it Custom; tapping Auto goes back to the theme, and tapping Custom again brings back the last
	// custom colour.
	addColorSetting(containerEl, { name, desc, key, fallback }) {
		const p = this.plugin;
		let picker = null;
		let text = null;
		if (!p._lastCustomColour) p._lastCustomColour = {};
		const remember = (hex) => {
			if (hex) p._lastCustomColour[key] = hex;
		};
		remember(p.settings[key]);

		const swatchButtons = []; // { btn, hex, tick } for the quick picks
		let autoBtn = null;
		let customBtn = null;
		let customDot = null;
		let panel = null;
		// Custom was tapped but no colour has been chosen yet: the panel is open with an empty box, and the colour
		// stays on the theme until a code is typed or a colour is picked.
		let pendingCustom = false;
		let panelOpen = null; // unknown until the first draw, which sets it without animating
		let panelAnim = null;
		let inner = null;

		// Opens or closes the panel. Opening: the page layout changes once and the contents fade and slide in (cheap on
		// a phone). Closing: the panel shrinks back to its small size over a longer, softer curve. While it shrinks the
		// settings below it are given their own graphics layers, so they glide up without being redrawn on every frame.
		let endClose = null; // stops a close that is still running and puts everything back
		const setPanelOpen = (open) => {
			if (!panel || open === panelOpen) return;
			const first = panelOpen === null;
			panelOpen = open;
			if (endClose) endClose(false);
			if (panelAnim) {
				panelAnim.onfinish = null;
				panelAnim.cancel();
				panelAnim = null;
			}
			const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
			if (first || reduced || !inner.animate || !panel.animate) {
				panel.toggleClass('is-closed', !open);
				return;
			}
			if (open) {
				panel.removeClass('is-closed');
				panelAnim = inner.animate(
					[
						{ opacity: 0, transform: 'translateY(-14px)' },
						{ opacity: 1, transform: 'translateY(0)' },
					],
					{ duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
				);
				panelAnim.onfinish = () => {
					panelAnim = null;
				};
				return;
			}

			const full = panel.offsetHeight;
			const below = [];
			for (let n = setting.settingEl.nextElementSibling; n && below.length < 40; n = n.nextElementSibling) below.push(n);
			for (const n of below) n.style.willChange = 'transform';
			panel.addClass('nm-colour-collapsing');
			const hAnim = panel.animate([{ height: full + 'px', marginTop: '0px' }, { height: '0px', marginTop: '-12px' }], {
				duration: 460,
				easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
				fill: 'forwards',
			});
			const fAnim = inner.animate(
				[
					{ opacity: 1, transform: 'translateY(0)' },
					{ opacity: 0, transform: 'translateY(-18px)' },
				],
				{ duration: 300, easing: 'ease-in', fill: 'forwards' }
			);
			panelAnim = hAnim;
			endClose = (finished) => {
				endClose = null;
				hAnim.onfinish = null;
				panel.toggleClass('is-closed', finished);
				hAnim.cancel();
				fAnim.cancel();
				panel.removeClass('nm-colour-collapsing');
				for (const n of below) n.style.willChange = '';
				if (panelAnim === hAnim) panelAnim = null;
			};
			hAnim.onfinish = () => endClose && endClose(true);
		};

		const markSelected = () => {
			const cur = p.settings[key] || '';
			const custom = cur !== '' || pendingCustom;
			for (const { btn, hex, tick } of swatchButtons) {
				const on = hex === cur;
				btn.toggleClass('is-selected', on);
				btn.setAttr('aria-pressed', on ? 'true' : 'false');
				lockStyle(btn, {
					outline: on ? '2px solid var(--text-normal)' : 'none',
					'outline-offset': '2px',
				});
				lockStyle(tick, { display: on ? 'inline-flex' : 'none' });
			}
			if (autoBtn) {
				autoBtn.toggleClass('is-selected', !custom);
				autoBtn.setAttr('aria-pressed', custom ? 'false' : 'true');
			}
			if (customBtn) {
				customBtn.toggleClass('is-selected', custom);
				customBtn.setAttr('aria-pressed', custom ? 'true' : 'false');
				if (customDot) customDot.style.background = custom ? cur : 'transparent';
			}
			setPanelOpen(custom);
		};

		// Sets a custom colour from anywhere (hex box, picker, quick pick, the Custom button).
		const setColour = async (hex) => {
			pendingCustom = false;
			p.settings[key] = hex;
			remember(hex);
			if (text) {
				text.setValue(hex);
				text.inputEl.removeClass('nm-input-error');
			}
			if (picker) picker.setValue(hex);
			markSelected();
			await p.saveSettings();
		};

		const setAuto = async () => {
			pendingCustom = false;
			p.settings[key] = '';
			if (text) {
				text.setValue('');
				text.inputEl.removeClass('nm-input-error');
			}
			markSelected();
			await p.saveSettings();
		};

		const setting = new Setting(containerEl).setName(name).setDesc(desc);
		setting.settingEl.addClass('nm-swatch-setting');
		lockStyle(setting.settingEl, { 'flex-direction': 'column', 'align-items': 'stretch', gap: '8px' });
		lockStyle(setting.controlEl, {
			display: 'flex',
			'flex-direction': 'column',
			'align-items': 'stretch',
			'justify-content': 'flex-start',
			width: '100%',
			gap: '12px',
		});

		// Auto / Custom switch.
		const modes = setting.controlEl.createDiv({ cls: 'nm-colour-modes' });
		autoBtn = modes.createEl('button', {
			cls: 'nm-colour-mode',
			attr: { type: 'button', 'aria-label': 'Follow the theme' },
		});
		autoBtn.createSpan({ text: 'Auto' });
		setIcon(autoBtn.createSpan({ cls: 'nm-swatch-tick' }), 'check');
		autoBtn.addEventListener('click', () => {
			if (p.settings[key] || pendingCustom) setAuto();
		});

		customBtn = modes.createEl('button', {
			cls: 'nm-colour-mode',
			attr: { type: 'button', 'aria-label': 'Use a custom colour' },
		});
		customDot = customBtn.createSpan({ cls: 'nm-colour-dot' });
		customBtn.createSpan({ text: 'Custom' });
		setIcon(customBtn.createSpan({ cls: 'nm-swatch-tick' }), 'check');
		customBtn.addEventListener('click', () => {
			if (p.settings[key] || pendingCustom) return;
			const last = p._lastCustomColour[key];
			if (last) {
				setColour(last); // going back to a custom colour you already chose
			} else {
				pendingCustom = true; // first time: an empty box waiting for a code
				if (text) text.setValue('');
				markSelected();
			}
		});

		// Custom panel: it opens and closes with a slide.
		panel = setting.controlEl.createDiv({ cls: 'nm-colour-panel' });
		inner = panel.createDiv({ cls: 'nm-colour-panel-inner' });
		const inputs = inner.createDiv({ cls: 'nm-colour-inputs' });

		setting.addText((t) => {
			text = t;
			const el = t.inputEl;
			el.addClass('nm-hex-input');
			// Stop the keyboard from "helping": no suggestions, no auto-correct, no capitals.
			el.setAttribute('autocomplete', 'off');
			el.setAttribute('autocorrect', 'off');
			el.setAttribute('autocapitalize', 'off');
			el.setAttribute('spellcheck', 'false');
			el.setAttribute('maxlength', '7');
			el.setAttribute('enterkeyhint', 'done');
			inputs.appendChild(el);

			// Typing never rewrites what you typed. Only a complete 6-digit code is applied
			// while typing; a short code like "cac" is left alone until you finish (blur / Enter).
			t.setPlaceholder('Input hex code')
				.setValue(p.settings[key] || '')
				.onChange(async (v) => {
					const raw = v.trim();
					if (raw === '') {
						el.removeClass('nm-input-error');
						return; // an empty box while typing changes nothing; Auto is its own button
					}
					const body = raw.replace(/^#/, '');
					if (!/^[0-9a-fA-F]*$/.test(body) || body.length > 6) {
						el.addClass('nm-input-error');
						return;
					}
					if (body.length === 6) {
						await setColour('#' + body.toLowerCase());
						return;
					}
					el.removeClass('nm-input-error'); // still typing
				});

			const finish = async () => {
				const raw = el.value.trim();
				if (raw === '') {
					el.value = p.settings[key] || ''; // nothing typed: put the current colour back
					el.removeClass('nm-input-error');
					return;
				}
				const hex = normalizeHex(raw);
				if (!hex) {
					el.addClass('nm-input-error');
					return;
				}
				el.value = hex; // 3-digit shorthand is expanded only now
				await setColour(hex);
			};
			el.addEventListener('blur', finish);
			el.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') {
					e.preventDefault();
					el.blur();
				}
			});
		});

		setting.addColorPicker((c) => {
			picker = c;
			c.setValue(p.settings[key] || p._lastCustomColour[key] || fallback).onChange(async (v) => {
				await setColour(v);
			});
			inputs.appendChild(c.colorPickerEl);
		});

		// Quick picks inside the panel: tap a swatch to use that colour. Read from the live theme, so they follow it.
		const addSwatch = (grid, hex, label) => {
			const btn = grid.createEl('button', {
				cls: 'nm-swatch',
				attr: {
					type: 'button',
					'aria-label': label + ' ' + hex,
					title: label + ' ' + hex,
				},
			});
			// Fixed-size pill. Set inline (and !important) so theme or mobile button styles, or a stale
			// stylesheet, cannot stretch it.
			lockStyle(btn, {
				display: 'inline-flex',
				'align-items': 'center',
				'justify-content': 'center',
				'box-sizing': 'border-box',
				flex: '0 0 auto',
				width: '64px',
				'min-width': '64px',
				'max-width': '64px',
				height: '36px',
				margin: '0',
				padding: '0',
				'border-radius': '999px',
				border: '1px solid var(--background-modifier-border)',
				'box-shadow': 'none',
				cursor: 'pointer',
				'font-size': '12px',
				'font-weight': '600',
			});
			return btn;
		};

		let groups = [];
		try {
			groups = collectSwatchGroups(inner);
		} catch (e) {
			console.error('My Note Minimap: could not read theme colours', e);
		}

		for (const g of groups) {
			const group = inner.createDiv({ cls: 'nm-swatch-group' });
			lockStyle(group, { width: '100%' });
			const label = group.createDiv({ cls: 'nm-swatch-label', text: g.label });
			lockStyle(label, { 'text-align': 'left', width: '100%', 'margin-bottom': '6px' });
			const grid = group.createDiv({ cls: 'nm-swatch-grid' });
			lockStyle(grid, {
				display: 'flex',
				'flex-flow': 'row wrap',
				'justify-content': 'flex-start',
				'align-items': 'center',
				gap: '10px',
				width: '100%',
			});
			for (const item of g.items) {
				const btn = addSwatch(grid, item.hex, item.name);
				lockStyle(btn, { background: item.hex, color: readableOn(item.hex) });
				const tick = btn.createSpan({ cls: 'nm-swatch-tick' });
				setIcon(tick, 'check');
				btn.addEventListener('click', () => setColour(item.hex));
				swatchButtons.push({ btn, hex: item.hex, tick });
			}
		}

		markSelected();
	}

	renderExclusions(containerEl) {
		const p = this.plugin;
		const ex = new Setting(containerEl)
			.setName('Exclusions')
			.setDesc('Files or folders that should not show the bar.');
		ex.settingEl.addClass('nm-exclusion-setting');

		const wrap = ex.controlEl.createDiv({ cls: 'nm-exclusion-input-wrap nm-validation-relative' });
		const input = wrap.createEl('input', {
			type: 'text',
			cls: 'nm-exclusion-input',
			placeholder: 'Folder/Note.md',
		});
		let tip = null;
		const clearError = () => {
			input.removeClass('nm-input-error');
			if (tip) {
				tip.remove();
				tip = null;
			}
		};
		input.addEventListener('input', clearError);

		const tags = ex.settingEl.createDiv({ cls: 'nm-exclusion-tags' });
		const drawTags = () => {
			tags.empty();
			if (!p.settings.exclusions.length) {
				tags.createDiv({ cls: 'nm-exclusion-empty', text: 'No exclusions.' });
				return;
			}
			for (const path of p.settings.exclusions) {
				const tag = tags.createDiv({ cls: 'nm-exclusion-tag' });
				tag.createSpan({ cls: 'nm-exclusion-tag-text', text: path });
				const rm = tag.createEl('button', { cls: 'nm-exclusion-tag-remove', text: '×' });
				rm.addEventListener('click', async () => {
					p.settings.exclusions = p.settings.exclusions.filter((x) => x !== path);
					await p.saveSettings();
					drawTags();
				});
			}
		};

		ex.addButton((b) =>
			b.setButtonText('Add exclusion').onClick(async () => {
				const v = input.value.trim();
				if (!v) {
					input.addClass('nm-input-error');
					if (!tip) tip = wrap.createDiv({ cls: 'nm-validation-tooltip', text: 'Enter a file or folder path.' });
					return;
				}
				if (!p.settings.exclusions.includes(v)) p.settings.exclusions.push(v);
				input.value = '';
				clearError();
				await p.saveSettings();
				drawTags();
			})
		);

		drawTags();
		this.mountAttachmentSettings(); // nothing is drawn unless it was switched on from the search box
		this.runSearch(this._query || '', true);
	}
}

NoteMinimapPlugin.classify = (text) => classify(text, 0).items;
NoteMinimapPlugin.FullScreenGuard = FullScreenGuard;
NoteMinimapPlugin.PageBookmarks = PageBookmarks;
NoteMinimapPlugin.TabArrows = TabArrows;
NoteMinimapPlugin.TabIndicator = TabIndicator;
NoteMinimapPlugin.NativeNav = NativeNav;
NoteMinimapPlugin.MenuFit = MenuFit;
NoteMinimapPlugin.OutlineSearch = OutlineSearch;
NoteMinimapPlugin.RotationFix = RotationFix;
NoteMinimapPlugin.NativeHeader = NativeHeader;
NoteMinimapPlugin.SearchFind = SearchFind;
NoteMinimapPlugin.FindStyle = FindStyle;
NoteMinimapPlugin.OutlineSearch = OutlineSearch;
NoteMinimapPlugin.NoteZoom = NoteZoom;
module.exports = NoteMinimapPlugin;

/* nosourcemap */
/* nosourcemap */