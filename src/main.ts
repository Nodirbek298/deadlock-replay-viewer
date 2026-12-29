import './style.css';
import './transport.css';

import { findFights } from './replay/fights.ts';
import type { Fight } from './replay/fights.ts';
import { Playback, replayEvents } from './replay/playback.ts';
import type { Object3D } from 'three';

import type { Replay, WorkerMessage } from './replay/types.ts';
import { loadMap } from './viewer/map.ts';
import { switchPlayer, teamOrder } from './replay/spectator.ts';
import type { SpectatorAction } from './replay/spectator.ts';
import { createReplayAudio } from './viewer/audio.ts';
import { createRecording } from './viewer/recording.ts';
import { effectLabel, killDescription, labelsReady, transactionLabel } from './viewer/labels.ts';
import { overlayFrames, replayFrames, watchSize, write } from './viewer/frames.ts';
import { forgetFigures } from './viewer/figureModel.ts';
import type { Opening } from './viewer/figures.ts';
import { forgetModels, hasModel, hurryHero, isHere, releaseTextures, renewTextures } from './viewer/heroModel.ts';
import { createHud } from './viewer/hud.ts';
import { abilityImage } from './viewer/icons.ts';
import { createMinimap, MAP_INSET, minimapHeroAt } from './viewer/minimap.ts';
import { createView, preloadModels, teamColor } from './viewer/scene.ts';
import { createStage } from './viewer/stage.ts';
import type { Stage } from './viewer/stage.ts';

const TEAM_NAMES = ['Amber', 'Sapphire'];
const ARROW_SEEK_SECONDS = 5;
const MESSAGE_MS = 6000;
const MAP_MISSING = 'Part of the map could not be downloaded. Reload the page to try again.';
// The match starts without the map and heroes if they take longer than this.
const MODELS_MS = 30000;
// The first two or three minutes of a match, which open while the rest is still being read.
const FIRST_PART = 30e6;
const WATCHABLE_SECONDS = 30;
const DOUBLE_CLICK_MS = 500;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const viewport = $('viewport');
const status = $('status');
const notice = $('notice');
const progress = $<HTMLProgressElement>('progress');
const fileInput = $<HTMLInputElement>('file');
const hud = $('hud');
const minimap = $<HTMLCanvasElement>('minimap');
const mapButton = $('map-view');
const timeline = $('timeline');
const playButton = $('play');
const sound = $('sound');
const volume = $<HTMLInputElement>('volume');
const audio = createReplayAudio();
const recordingFile = $<HTMLInputElement>('recording');
const audioSource = $('audio-source');
const recordingError = $('recording-error');
const audioStart = $<HTMLInputElement>('audio-start');
const detach = $('detach-audio');
let recording: ReturnType<typeof createRecording> | undefined;
const clock = $('clock');
const markers = $('markers');
const scrub = $<HTMLInputElement>('scrub');
const speed = $<HTMLSelectElement>('speed');
const slower = $<HTMLButtonElement>('slower');
const faster = $<HTMLButtonElement>('faster');
const eventType = $<HTMLSelectElement>('event-type');
const effectOption = eventType.querySelector('option[value=effect]')!;
const prevEvent = $<HTMLButtonElement>('prev-event');
const nextEvent = $<HTMLButtonElement>('next-event');
const cameraButton = $('camera');
const tools = $('tools');
const review = $('review');
const markIn = $<HTMLButtonElement>('mark-in');
const loop = $('loop');
const hoverTime = $('hover-time');
const tickReadout = $('tick');
const range = $('range');
const markOut = $<HTMLButtonElement>('mark-out');
const clearLoop = $<HTMLButtonElement>('clear-loop');

let fights: Fight[] = [];
let events: ReturnType<typeof replayEvents> = [];
let workers: Worker[] = [];
let playback: Playback | undefined;
let view: ReturnType<typeof createView> | undefined;
let stage: Stage | undefined;
let restoring: Promise<void> | undefined;
let map: Object3D | undefined;
let mapReading: AbortController | undefined;
let mapShown: Promise<void>;
let mapMissing = false;
let drawMinimap: ReturnType<typeof createMinimap> | undefined;
let drawHud: ReturnType<typeof createHud> | undefined;
let selected = -1;
let shoulder = true;
const requestDraw = replayFrames(frame);
const minimapSize = watchSize(minimap, requestDraw);

const el = (tag: string, text = '') => Object.assign(document.createElement(tag), { textContent: text });
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Shows a message on the start screen or, while a replay is open, above the playback bar until `gone`. */
function tell(message: string, gone: Promise<unknown> = wait(MESSAGE_MS)) {
  if (document.body.dataset.state === 'empty') {
    status.textContent = message;
    return;
  }
  notice.textContent = message;
  gone.then(() => {
    if (notice.textContent === message) notice.textContent = '';
  });
}

function stopWorkers() {
  for (const worker of workers) worker.terminate();
  workers = [];
}

/** The scene without the replay, set up while the worker is still parsing. */
function openStage() {
  if (stage) return stage;
  const opened = stage = createStage(viewport);
  const canvas = opened.renderer.domElement;
  canvas.addEventListener('webglcontextlost', () => {
    if (stage !== opened) return;
    mapReading?.abort();
    mapReading = undefined;
    releaseTextures();
    suspendPlayback();
    const ready = new Promise<void>(resolve => canvas.addEventListener('webglcontextrestored', () => resolve(), { once: true }))
      .then(async () => {
        if (stage !== opened || restoring !== ready) return;
        opened.renewing = renewTextures();
        readMap(true);
        const [restored] = await Promise.allSettled([mapShown, opened.renewing]);
        if (restoring !== ready) return;
        opened.renewing = restoring = undefined;
        if (restored.status === 'rejected') tell(MAP_MISSING);
        requestDraw();
      });
    restoring = ready;
    tell('Restoring the map and heroes…', ready);
  });
  if (map) stage.setMap(map);
  return stage;
}

function setHud(replay?: Replay) {
  drawHud?.dispose();
  drawHud = replay && createHud(hud, [minimap, mapButton, timeline], replay, select, spectate, requestDraw);
}

function closeStage() {
  setHud();
  if (!stage) return;
  if (view) view.dispose();
  else stage.dispose();
  view = stage = restoring = undefined;
  forgetModels();
  forgetFigures();
  readMap();
}

let picks = 0;
let opened = 0;

async function load(file: File) {
  const pick = ++picks;
  const head = await file.slice(0, 7).text().catch(() => undefined);
  if (pick < opened) return;
  if (head !== 'PBDEMS2') {
    tell(file.name + (head === undefined ? ' could not be read.'
      : /^(BZh|PK)/.test(head) ? ' is compressed. Extract the .dem from it first.' : ' is not a Deadlock replay (.dem).'));
    return;
  }
  const endTick = await endOf(file);
  if (pick < opened) return;
  opened = pick;
  notice.textContent = '';
  linkRecording();
  stopWorkers();
  setClean(false);
  closeStage();
  if (mapMissing) readMap();
  playback = drawMinimap = undefined;
  hud.replaceChildren();
  hud.classList.remove('following');
  hud.style.removeProperty('--team');
  markers.replaceChildren();
  fights = [];
  events = [];
  tap = undefined;
  clicked = null;
  let whole: Replay | undefined;
  let opening: Promise<void> | undefined;
  let extended = () => {};
  const fail = (message: string) => {
    stopWorkers();
    if (opening) {
      opening.then(() => {
        if (pick !== opened || !playback) return;
        setPlayback(new Playback(playback.replay), true);
        tell(`The rest of ${file.name} could not be read: ${message}`);
      });
      return;
    }
    closeStage();
    document.body.dataset.state = 'empty';
    tell(`Could not open ${file.name}: ${message}`);
  };
  const open = async (replay: Replay) => {
    status.textContent = 'Loading the map and heroes…';
    progress.removeAttribute('value');
    const at = openingOf(replay), side = replay.heroes[at.hero]?.team;
    const first = replay.heroes.filter(({ team }) => team === (side ?? team));
    // They were asked for as the other side's.
    if (side) first.forEach(hurryHero);
    const models = replay.heroes.map(({ heroId }) => hasModel(heroId));
    const heroes = Promise.all(models);
    // Of the other side, only those that have come down by then.
    const shown = Promise.all([mapShown, ...models.filter((_, i) => first.includes(replay.heroes[i]))])
      .then(() => Promise.all(models.filter((_, i) => isHere(replay.heroes[i].heroId))));
    // Clips come after the map, but a match had better open without the map than with plain shapes.
    wait(MODELS_MS * 2 / 3).then(() => { if (pick === opened) first.forEach(hurryHero); });
    const late = await Promise.race([shown.then(() => false), wait(MODELS_MS).then(() => true)]);
    if (pick !== opened) return;
    await start(whole ?? replay, at, endTick);
    if (pick !== opened) return;
    if (!whole) tell('Reading the rest of the match…', new Promise<void>((resolve) => { extended = resolve; }));
    if (late) tell('Still loading the map and heroes…', Promise.all([heroes, mapShown]));
    if (mapMissing) tell(MAP_MISSING);
    heroes.then((all) => {
      if (!all.includes(false) || pick !== opened) return;
      tell((mapMissing ? MAP_MISSING + ' ' : '') + 'Some heroes are plain shapes because their models could not be loaded.');
    });
  };
  const known = new Set<number>();
  const read = (part: Blob, done: (replay: Replay) => void, fail: (message: string) => void, progressed?: (percent: number) => void) => {
    const worker = new Worker(new URL('./replay/worker.ts', import.meta.url), { type: 'module' });
    workers.push(worker);
    worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
      if (pick !== opened) return;
      if (data.type === 'progress') progressed?.(data.percent);
      else if (data.type === 'hero') {
        if (known.has(data.heroId)) return;
        known.add(data.heroId);
        preloadModels(openStage(), data.heroId, data.team);
      } else {
        worker.terminate();
        if (data.type === 'error') fail(data.message);
        else done(data.replay);
      }
    };
    // A script that cannot be fetched, as after a new version of the site, fails without a message.
    worker.onerror = (event) => {
      if (pick === opened) fail(event.message ?? 'the page is out of date or offline. Reload it and try again.');
    };
    worker.postMessage(part);
  };
  let inParts = !!endTick && file.size > 3 * FIRST_PART;
  read(file, async (replay) => {
    whole = replay;
    stopWorkers();
    if (!opening) return open(replay);
    await opening;
    if (pick === opened && playback && playback.replay !== replay) await extend(replay);
    extended();
  }, fail, (percent) => { if (!inParts) progress.value = percent; });
  if (inParts) {
    const giveUp = () => { inParts = false; };
    read(file.slice(0, FIRST_PART), (replay) => {
      if (isWatchable(replay)) opening = open(replay);
      else giveUp();
    }, giveUp, (percent) => { progress.value = percent; });
  }
  progress.value = 0;
  status.textContent = `Parsing ${file.name}…`;
  document.body.dataset.state = 'loading';
  // Lets the page show that it is loading first.
  setTimeout(() => {
    if (pick !== opened || !workers.length) return;
    try {
      preloadModels(openStage());
    } catch {
      fail('this browser could not start WebGL 2. Turn on hardware acceleration and try again.');
    }
  });
}

/** The last tick of a demo. Its header points to the summary at its end, which a partial download lacks. */
async function endOf(file: File) {
  const header = await file.slice(8, 12).arrayBuffer();
  const summary = header.byteLength === 4 ? new DataView(header).getInt32(0, true) : 0;
  if (summary <= 0 || summary >= file.size) return;
  // The number of the message, then the tick, seven bits to a byte.
  const [, ...bytes] = new Uint8Array(await file.slice(summary, summary + 6).arrayBuffer());
  const last = bytes.findIndex((byte) => byte < 128);
  return bytes.slice(0, last + 1).reduce((tick, byte, i) => tick + (byte & 127) * 2 ** (7 * i), 0);
}

/** Whether the first part of a match has gone on for long enough to be shown before the rest. */
function isWatchable(replay: Replay) {
  const { tick, hero } = openingOf(replay);
  return hero >= 0 && replay.sampleCount * replay.ticksPerSample - tick > WATCHABLE_SECONDS * replay.tickRate;
}

function openingOf(replay: Replay): Opening {
  const { heroes, clock, ticksPerSample } = replay;
  // Nobody has spawned yet in the first ticks.
  const spawned = clock.findIndex((_, i) => heroes.some(({ health }) => health[i]));
  const sample = Math.max(spawned, Math.ceil(new Playback(replay).tick / ticksPerSample));
  const hero = [0, 1].flatMap((team) => teamOrder(heroes, team)).find((i) => heroes[i].health[sample]) ?? -1;
  return { tick: sample * ticksPerSample, hero };
}

async function start(replay: Replay, opening: Opening, endTick?: number) {
  selected = -1;
  document.body.dataset.camera = 'orbit';
  fights = findFights(replay);
  setHud(replay);
  setZoom(0);
  const opened = view = createView(viewport, openStage(), replay, fights, select, requestDraw, setZoom, opening);
  view.setShoulder(shoulder);
  await view.prepare();
  if (view !== opened) return;
  view.show();
  setPlayback(new Playback(replay, endTick), endTick === undefined);
  document.body.dataset.state = 'ready';
  drawMinimap = createMinimap(minimap, replay, fights, requestDraw, minimapSize);
  playback!.seek(opening.tick);
  watch(opening.hero);
  updateReview(playback!);
  playback!.toggle();
  requestDraw();
}

function setPlayback(next: Playback, incomplete = false) {
  const previous = playback;
  if (previous) next.goOn(previous);
  playback = next;
  const { matchId } = next.replay;
  $('match-id').textContent = [matchId && 'Match ' + matchId, incomplete && 'Incomplete file'].filter(Boolean).join(' · ');
  scrub.min = String(next.firstTick);
  scrub.max = String(next.endTick);
  scrub.style.setProperty('--read', 100 * next.progress(next.lastTick) + '%');
  if (previous) {
    buildMarkers();
    requestDraw();
  }
}

/** Goes on with the whole match from where its first part is. */
async function extend(replay: Replay) {
  const before = view!, found = findFights(replay);
  const next = createView(viewport, openStage(), replay, found, select, requestDraw, setZoom, { tick: playback!.tick, hero: selected });
  const map = createMinimap(minimap, replay, found, requestDraw, minimapSize);
  await next.prepare(true);
  if (view !== before) return next.leave();
  const look = before.look;
  before.leave();
  next.show(look);
  view = next;
  fights = found;
  setHud(replay);
  drawMinimap = map;
  setPlayback(new Playback(replay));
}

function readMap(restoringWorld = false) {
  mapReading?.abort();
  const reading = mapReading = new AbortController();
  map?.removeFromParent();
  map = undefined;
  mapMissing = false;
  mapShown = new Promise((resolve) => {
    let shown: Promise<void> | undefined;
    loadMap((loaded) => {
      map = loaded;
      shown = stage?.setMap(map).then(() => view?.useMap());
      if (!restoringWorld) resolve();
    }, reading.signal).then((complete) => {
      resolve(shown);
      if (complete || reading !== mapReading) return;
      if (!map) reading.abort();
      mapMissing = true;
      // A replay that is still loading says so once it is open.
      if (document.body.dataset.state !== 'loading') tell(MAP_MISSING);
    });
  });
}
readMap();

labelsReady.then(() => {
  if (['effect', 'kill', 'shop', 'all'].includes(eventType.value)) buildMarkers();
});

const choices = timeline.appendChild(el('section'));
choices.id = 'event-choices';
choices.popover = 'auto';
choices.setAttribute('aria-label', 'Nearby events');

function chooseMarker(nearby: number[], x: number, tick: number) {
  const player = playback!;
  const seek = el('button', 'Seek to ' + player.clockAt(tick));
  seek.onclick = () => player.seek(tick);
  const header = el('header');
  header.append(seek, el('button', 'Close'));
  const buttons = markers.querySelectorAll('button');
  const rows = nearby.map((index) => {
    const event = events[index];
    const time = el('time', player.clockAt(event.tick));
    time.append(el('small', '#' + event.tick));
    const row = el('button');
    row.append(time);
    if ('transaction' in event) row.append(abilityImage(event.transaction.item, ''));
    row.append(buttons[index].dataset.description!);
    row.onclick = () => player.seekMarker(event);
    return row;
  });
  const distance = (i: number) => Math.abs(events[i].tick - tick);
  const nearest = nearby.reduce((a, b) => distance(a) <= distance(b) ? a : b);
  const anchor = rows[nearby.indexOf(nearest)];
  anchor.className = 'nearest';
  choices.replaceChildren(header, ...rows);
  choices.style.setProperty('--at', x + 'px');
  choices.showPopover();
  choices.scrollTop = anchor.offsetTop - choices.clientHeight / 2;
}

choices.addEventListener('click', (event) => {
  if (event.target instanceof Element && event.target.closest('button')) choices.hidePopover();
});
choices.addEventListener('beforetoggle', (event) => {
  if (event.newState === 'closed') choices.replaceChildren();
});

const track = $('track');
let press: { x: number; y: number; drag: boolean; nearby: number[] } | undefined;
track.addEventListener('touchstart', (event) => {
  press = undefined;
  if (!playback || event.touches.length !== 1) return;
  if (choices.matches(':popover-open')) choices.hidePopover();
  const { clientX: x, clientY: y } = event.touches[0];
  const nearby: number[] = [];
  markers.querySelectorAll('button').forEach((marker, index) => {
    const rect = marker.getBoundingClientRect();
    if (rect.left <= x + 10 && rect.right >= x - 10) nearby.push(index);
  });
  if (event.target === scrub && nearby.length < 2) return;
  event.preventDefault();
  press = { x, y, drag: false, nearby };
}, { passive: false });

function tickAt(x: number) {
  const { left, width } = markers.getBoundingClientRect();
  const { firstTick, endTick } = playback!;
  return Math.round(firstTick + (x - left) / width * (endTick - firstTick));
}

function touchTrack(event: TouchEvent) {
  if (!playback || !press) return;
  const { clientX, clientY } = event.changedTouches[0];
  if (Math.abs(clientX - press.x) >= 6) press.drag = true;
  const tick = tickAt(clientX);
  if (press.drag) {
    playback.seek(tick);
    requestDraw();
  } else if (event.type === 'touchend' && Math.abs(clientY - press.y) < 10) {
    if (press.nearby.length > 1) chooseMarker(press.nearby, press.x, tick);
    else if (press.nearby.length) {
      playback.seekMarker(events[press.nearby[0]]);
      requestDraw();
    }
  }
  if (event.type === 'touchend') press = undefined;
}

track.addEventListener('touchmove', touchTrack);
track.addEventListener('touchend', touchTrack);
track.addEventListener('touchcancel', () => { press = undefined; });
track.addEventListener('pointermove', (event) => {
  if (playback) hoverTime.textContent = playback.clockAt(tickAt(event.clientX));
});
track.addEventListener('pointerleave', () => { hoverTime.textContent = ''; });

function arrangeMarkers() {
  const limits = { effect: 8, kill: 8, fight: 3, objective: 1 };
  const lanes = Object.entries(limits).flatMap(([type, limit]) => {
    let ends: number[] = [];
    const selector = type === 'kill' ? '.kill, .transaction' : '.' + type;
    return Array.from(markers.querySelectorAll<HTMLButtonElement>(selector), (button) => {
      const left = button.offsetLeft;
      if (ends.every((end) => end < left)) ends = [];
      let lane = ends.findIndex((end) => end < left);
      if (lane === -1) lane = ends.length;
      // Stagger crowded markers horizontally before their rows shrink below a pixel.
      if (lane >= limit) lane = ends.indexOf(Math.min(...ends));
      const shift = Math.max(0, (ends[lane] ?? -1) + 1 - left);
      ends[lane] = left + shift + (type === 'objective' ? 0 : button.offsetWidth);
      return { button, lane, ends, type, shift };
    });
  });
  for (const { button, lane, ends, type, shift } of lanes) {
    const sides = type === 'effect' ? 2 : 1;
    button.style.setProperty('--rows', String(Math.ceil(ends.length / sides)));
    button.style.setProperty('--row', String(Math.floor(lane / sides)));
    button.style.translate = shift ? shift + 'px' : '';
    button.classList.toggle('above', lane % sides === 1);
  }
}
new ResizeObserver(arrangeMarkers).observe(markers);

function buildMarkers() {
  press = undefined;
  if (choices.matches(':popover-open')) choices.hidePopover();
  const player = playback;
  if (!player) return;
  const { heroes, tickRate } = player.replay;
  const percent = (from: number, to: number) => 100 * (player.progress(to) - player.progress(from)) + '%';
  const describe = (index: number) => (heroes[index] ? `${heroes[index].hero} (${heroes[index].player})` : 'The map');
  events = replayEvents(player.replay, fights, eventType.value, selected);
  const scope = selected >= 0 && ['kill', 'effect', 'shop'].includes(eventType.value) ? heroes[selected].hero : 'All heroes';
  eventType.title = `${scope} · ${events.length} events`;
  effectOption.textContent = eventType.value === 'effect' && !events.length ? 'No effects' : 'Effects';
  markers.replaceChildren(loop, ...events.map((event) => {
    const { tick } = event;
    const button = el('button');
    button.tabIndex = -1;
    button.style.left = percent(player.firstTick, tick);
    button.addEventListener('click', () => player.seekMarker(event));
    let description: string;
    if ('fight' in event) {
      const { fight } = event;
      button.className = 'fight';
      button.style.background = teamColor(fight.damage[0] < fight.damage[1] ? 0 : 1);
      button.style.width = percent(tick, fight.endTick);
      description = `Fight: ${fight.heroes.length} heroes, ${fight.kills.length} kills`;
    } else if ('kill' in event) {
      button.className = selected >= 0 && event.kill.killer === selected ? 'kill own' : 'kill';
      description = killDescription(event.kill, describe);
    } else if ('transaction' in event) {
      const { transaction } = event;
      button.className = 'transaction';
      button.style.background = transaction.sell ? '#ffa783' : 'var(--souls)';
      description = heroes[transaction.hero].hero + ' · ' + transactionLabel(transaction);
    } else if ('effect' in event) {
      const { from, to, end } = event.effect;
      button.className = 'effect';
      button.style.width = percent(tick, end);
      button.style.background = teamColor(heroes[from].team);
      const target = to === undefined || from === to ? '' : ' → ' + heroes[to].hero;
      description = effectLabel(event.effect) + ' · ' + heroes[from].hero + target +
        ' · ' + ((end - tick) / tickRate).toFixed(2) + ' s';
    } else {
      const { team, kind } = event.objective;
      button.className = 'objective';
      button.style.background = teamColor(team < 0 ? -1 : 1 - team);
      const action = event.transition ? 'begins transforming' : 'destroyed';
      description = `${TEAM_NAMES[team] ?? ''} ${kind} ${action}`.trim();
    }
    button.dataset.description = description;
    button.title = `${player.clockAt(tick)}  ${description}`;
    button.setAttribute('aria-label', button.title);
    return button;
  }));
  arrangeMarkers();
}

function select(index: number) {
  setMapView(false);
  if (index !== selected) watch(index);
  // The shoulder view has nowhere to leave the camera, and a double click means to stay.
  else if (!shoulder && !doubleClick) watch(-1);
}

function watch(index: number) {
  selected = index;
  view?.follow(index);
  buildMarkers();
  cameraButton.hidden = selected < 0;
  document.body.dataset.camera = selected >= 0 && shoulder ? 'shoulder' : 'orbit';
}

function spectate(action: SpectatorAction) {
  if (!playback) return;
  if (action === 'camera') setShoulder(!shoulder);
  else if (action === 'out' || action === 'in') view?.zoom(action === 'out' ? 1 : -1);
  else if (action === 'hide') setClean(true);
  else {
    const next = switchPlayer(playback.replay.heroes, selected, action);
    if (next !== selected) select(next);
  }
}

function setShoulder(next: boolean) {
  shoulder = next;
  view?.setShoulder(shoulder);
  cameraButton.textContent = shoulder ? 'Orbit camera' : 'Hero camera';
  document.body.dataset.camera = selected >= 0 && shoulder ? 'shoulder' : 'orbit';
}

function setZoom(share: number) {
  document.body.dataset.zoom = share === 1 ? 'far' : share ? 'between' : 'near';
}

let mapPointer: { x: number; y: number } | undefined;

function setMapView(open: boolean) {
  if (open) drawHud?.dismissItem();
  mapPointer = undefined;
  if (choices.matches(':popover-open')) choices.hidePopover();
  requestDraw();
  document.body.toggleAttribute('data-map', open);
  mapButton.textContent = open ? 'Close Map' : 'Map View';
  mapButton.setAttribute('aria-expanded', String(open));
}

function mapPoint({ offsetX, offsetY }: MouseEvent) {
  const inset = minimap.clientWidth * MAP_INSET;
  return { x: offsetX - inset, y: offsetY - inset, size: minimap.clientWidth - 2 * inset };
}

function inspectMap(event: PointerEvent) {
  if (!playback || !document.body.hasAttribute('data-map')) return;
  mapPointer = event.type === 'pointerleave' ? undefined : mapPoint(event);
  if (!playback.playing) drawMinimap?.(playback.tick, selected, true, mapPointer);
}
minimap.addEventListener('pointermove', inspectMap);
minimap.addEventListener('pointerleave', inspectMap);

minimap.addEventListener('click', (event) => {
  if (!playback) return;
  const { x, y, size } = mapPoint(event);
  const index = minimapHeroAt(playback.replay, playback.tick, x / size, y / size, Math.max(0.04, 9 / size));
  if (index < 0) setMapView(!document.body.hasAttribute('data-map'));
  else if (index !== selected) select(index);
  else setMapView(false);
});

function setClean(clean: boolean) {
  setMapView(false);
  if (tools.matches(':popover-open')) tools.hidePopover();
  document.body.toggleAttribute('data-clean', clean);
  view?.setOverlays(!clean);
}

function updateReview(player: Playback) {
  const { reviewTick, loopStart, loopEnd, endTick } = player;
  prevEvent.disabled = !player.adjacentEvent(events, -1, Number(speed.value));
  nextEvent.disabled = !player.adjacentEvent(events, 1, Number(speed.value));
  const label = loopStart === undefined ? 'Review' : loopEnd === undefined ? 'Loop…' : 'Loop';
  if (review.textContent !== label) review.textContent = label;
  loop.hidden = loopStart === undefined;
  if (loopStart !== undefined) {
    loop.style.left = 100 * player.progress(loopStart) + '%';
    loop.style.width = 100 * (player.progress(loopEnd ?? loopStart) - player.progress(loopStart)) + '%';
  }
  if (!tools.matches(':popover-open')) return;
  tickReadout.textContent = `Tick ${reviewTick} / ${endTick}`;
  markIn.disabled = reviewTick === endTick;
  markOut.disabled = loopStart === undefined || reviewTick <= loopStart;
  clearLoop.disabled = loopStart === undefined;
  const description = loopStart === undefined ? 'Set a start and end to repeat a section.'
    : loopEnd === undefined ? `Start at tick ${loopStart}. Seek ahead to set an end.`
    : `Ticks ${loopStart} – ${loopEnd} · ${((loopEnd - loopStart) / player.replay.tickRate).toFixed(2)} s`;
  if (range.textContent !== description) range.textContent = description;
}

const overlays = overlayFrames();

function frame(now: number) {
  if (restoring || !playback || !view || !drawMinimap) return false;

  const from = playback.tick;
  const rate = Number(speed.value);
  const tick = playback.advance(now, rate);
  // Finer steps than the eye can see would have the browser lay the bar out every frame.
  const place = (100 * playback.progress(playback.aim)).toFixed(2) + '%';
  if (!playback.playing || place !== scrub.style.getPropertyValue('--progress')) {
    scrub.value = String(Math.floor(playback.aim));
    scrub.style.setProperty('--progress', place);
  }
  const time = playback.clockAt(playback.aim);
  if (scrub.ariaValueText !== time) scrub.ariaValueText = time;
  playButton.classList.toggle('playing', playback.willPlay);
  const press = playback.willPlay ? 'Pause' : 'Play';
  if (playButton.ariaLabel !== press) playButton.ariaLabel = press;
  const advancing = playback.playing && !playback.wraps && tick > from;
  view.update(tick, playback.playing, advancing, drawHud?.reserved);
  if (recording) recording.update(playback, from, rate, volume.valueAsNumber / 100, audioStart.valueAsNumber);
  else if (volume.valueAsNumber) audio.update(playback, selected, from, view.listener);
  const draw = overlays(document.body.hasAttribute('data-clean') ? undefined : selected, advancing);
  if (draw) {
    updateReview(playback);
    if (draw !== 'hud') drawMinimap(tick, selected, document.body.hasAttribute('data-map'), mapPointer);
    if (draw !== 'map') drawHud?.update(tick, selected);
    write(clock, `${time} / ${playback.clockAt(playback.endTick)}`);
  }
  return playback.playing;
}

for (const event of ['click', 'input', 'change', 'toggle']) {
  document.addEventListener(event, requestDraw, true);
}

let doubleClick = false;
let clicked: EventTarget | null = null;
// When the first click of a double click picks a hero or closes something, the second can land on the view behind it.
let settled = -Infinity;
document.addEventListener('click', (event) => {
  const { target, detail, timeStamp } = event;
  const hit = target instanceof Element && target.closest('button') || target;
  doubleClick = detail > 1;
  // The first click can move something else under the pointer, such as another hero's name.
  if (doubleClick && hit !== clicked) {
    event.preventDefault();
    event.stopPropagation();
  }
  if (detail) clicked = hit;
  if (!(target instanceof HTMLCanvasElement) || target === minimap) settled = timeStamp;
  // A button used with the mouse would otherwise take the next Space and show a focus ring.
  if (detail && document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
}, true);

const shortcuts = new Map<string, () => void>();
function bind(id: string, code: string, action: () => void) {
  $(id).addEventListener('click', action);
  shortcuts.set(code, action);
}

bind('map-view', 'KeyM', () => setMapView(!document.body.hasAttribute('data-map')));
bind('prev', 'Comma', () => playback?.step(-1));
bind('next', 'Period', () => playback?.step(1));
bind('mark-in', 'KeyI', () => playback?.markIn());
bind('mark-out', 'KeyO', () => playback?.markOut());
bind('clear-loop', 'KeyL', () => playback?.clearLoop());
bind('clean', 'KeyH', () => setClean(!document.body.hasAttribute('data-clean')));

shortcuts.set('BracketRight', () => spectate('next'));
shortcuts.set('BracketLeft', () => spectate('previous'));
shortcuts.set('KeyT', () => spectate('team'));
shortcuts.set('KeyC', () => { if (selected >= 0) setShoulder(!shoulder); });
shortcuts.set('Space', () => playback?.toggle());
shortcuts.set('ArrowLeft', () => jump(-ARROW_SEEK_SECONDS));
shortcuts.set('ArrowRight', () => jump(ARROW_SEEK_SECONDS));
shortcuts.set('Escape', () => {
  if (document.body.hasAttribute('data-clean')) setClean(false);
  else if (tools.matches(':popover-open')) return;
  else if (document.body.hasAttribute('data-map')) setMapView(false);
  else {
    watch(-1);
    view?.overview();
  }
});

let tap: PointerEvent | undefined;
viewport.addEventListener('pointerdown', (event) => {
  if (!event.isPrimary || !(event.target instanceof HTMLCanvasElement)) return;
  if (drawHud?.dismissItem() || document.querySelector(':popover-open')) settled = event.timeStamp;
  if (event.timeStamp - settled < DOUBLE_CLICK_MS) return;
  const dismiss = document.body.matches('[data-clean], [data-map]');
  if (dismiss ? event.button === 0 : selected >= 0 && shoulder && (event.button === 0 || event.button === 2)) tap = event;
});
viewport.addEventListener('pointerup', (event) => {
  if (tap?.pointerId === event.pointerId && Math.hypot(tap.clientX - event.clientX, tap.clientY - event.clientY) < 5) {
    if (document.body.matches('[data-clean], [data-map]')) {
      settled = event.timeStamp;
      if (document.body.hasAttribute('data-clean')) setClean(false);
      else setMapView(false);
    } else if (selected >= 0 && shoulder) spectate(tap.button === 0 ? 'next' : 'previous');
  }
  tap = undefined;
});

function changeSpeed(delta: number) {
  const last = speed.options.length - 1;
  speed.selectedIndex = Math.max(0, Math.min(last, speed.selectedIndex + delta));
  slower.disabled = speed.selectedIndex === 0;
  faster.disabled = speed.selectedIndex === last;
}

function jump(seconds: number) {
  if (playback) playback.seek(playback.aim + seconds * playback.replay.tickRate);
}

const jumpToEvent = (direction: -1 | 1) => playback?.seekEvent(events, direction, Number(speed.value));

changeSpeed(0);
slower.addEventListener('click', () => changeSpeed(-1));
faster.addEventListener('click', () => changeSpeed(1));
speed.addEventListener('change', () => changeSpeed(0));
eventType.addEventListener('change', buildMarkers);
prevEvent.addEventListener('click', () => jumpToEvent(-1));
nextEvent.addEventListener('click', () => jumpToEvent(1));
for (const button of document.querySelectorAll<HTMLElement>('[data-skip]')) {
  button.addEventListener('click', () => jump(Number(button.dataset.skip)));
}
$('open').addEventListener('click', () => fileInput.click());
viewport.addEventListener('contextmenu', (event) => {
  if (selected >= 0 && shoulder && event.target instanceof HTMLCanvasElement) event.preventDefault();
});
viewport.addEventListener('pointercancel', () => { tap = undefined; });

// The sound was turned on by attaching a recording, not by the user.
let raised = false;
let pendingRecording: typeof recording;

function linkRecording(file?: File) {
  pendingRecording?.dispose();
  pendingRecording = undefined;
  recordingError.hidden = true;
  if (!file) return useRecording();
  const track = createRecording(file, (message) => {
    if (track === recording) useRecording();
    else {
      track.dispose();
      pendingRecording = undefined;
    }
    recordingError.textContent = message;
    recordingError.hidden = false;
  }, () => {
    pendingRecording = undefined;
    useRecording(track);
  });
  pendingRecording = track;
}

function useRecording(track?: typeof recording) {
  const wasLinked = !!recording;
  audio.reset();
  recording?.dispose();
  recording = track;
  recordingError.hidden = true;
  detach.hidden = $('audio-sync').hidden = !track;
  $('attach-audio').textContent = track ? 'Change recording…' : 'Attach recording…';
  audioSource.textContent = track?.name ?? 'Synthesized effects';
  audioSource.title = track?.name ?? 'Choose an audio or video file to replace synthesized effects.';
  audioStart.value = '0';
  if (track && !wasLinked && !volume.valueAsNumber) {
    setVolume(lastVolume);
    raised = true;
  } else if (!track && wasLinked) setVolume(raised ? 0 : volume.valueAsNumber);
}

$('attach-audio').addEventListener('click', () => recordingFile.click());
recordingFile.addEventListener('change', () => {
  if (recordingFile.files?.[0]) linkRecording(recordingFile.files[0]);
  recordingFile.value = '';
});
detach.addEventListener('click', () => linkRecording());
$('align-audio').addEventListener('click', () => {
  if (playback) audioStart.valueAsNumber = playback.reviewTick;
  recording?.pause();
});
audioStart.addEventListener('input', () => recording?.pause());

let lastVolume = 25;
async function setVolume(value: number) {
  raised = false;
  if (value) lastVolume = value;
  else recording?.pause();
  volume.valueAsNumber = value;
  sound.setAttribute('aria-pressed', String(value > 0));
  sound.title = (value ? 'Mute sound' : 'Enable sound') + ' · Volume in Review';
  if (recording) return;
  try {
    await audio.setVolume(value / 100);
  } catch {
    if (recording || volume.valueAsNumber !== value) return;
    await audio.setVolume(0);
    volume.valueAsNumber = 0;
    sound.setAttribute('aria-pressed', 'false');
    sound.title = 'Replay sound unavailable in this browser';
  }
}

sound.addEventListener('click', () => setVolume(volume.valueAsNumber ? 0 : lastVolume));
volume.addEventListener('input', () => setVolume(volume.valueAsNumber));
function suspendPlayback() {
  playback?.suspend();
  audio.reset();
  recording?.pause();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) suspendPlayback();
  else requestDraw();
});

playButton.addEventListener('click', () => playback?.toggle());
cameraButton.addEventListener('click', () => setShoulder(!shoulder));
setShoulder(shoulder);
scrub.addEventListener('input', () => playback?.seek(Number(scrub.value)));
fileInput.addEventListener('change', () => {
  if (fileInput.files?.[0]) load(fileInput.files[0]);
  fileInput.value = '';
});

addEventListener('dragover', (event) => event.preventDefault());
addEventListener('drop', (event) => {
  event.preventDefault();
  const file = event.dataTransfer?.files[0];
  if (file && playback && (/^(audio|video)\//.test(file.type) || /\.(mp3|wav|ogg|flac|m4a|mp4|webm|mkv|mov)$/i.test(file.name))) {
    linkRecording(file);
    if (!tools.matches(':popover-open')) tools.showPopover();
  } else if (file) load(file);
});

// Controls keep their keys for someone who tabs to them, but not after use with the mouse.
const setPointed = (pointed: boolean) => document.body.toggleAttribute('data-pointed', pointed);
addEventListener('pointerdown', () => setPointed(true), true);

addEventListener('keydown', (event) => {
  const { target, code } = event;
  if (code === 'Tab') setPointed(false);
  const action = shortcuts.get(code);
  if (!playback || !action || event.ctrlKey || event.altKey || event.metaKey || target === audioStart) return;
  if (choices.matches(':popover-open') && (code === 'Escape' || code === 'Space')) return;
  if (code === 'Escape' && drawHud?.dismissItem()) return;
  if (document.body.hasAttribute('data-pointed')) (document.activeElement as HTMLElement | null)?.blur();
  else if (target === volume || target instanceof HTMLSelectElement) return;
  else if (code === 'Space' && target instanceof HTMLButtonElement) return;
  // Escape also closes the panels the browser manages.
  if (code !== 'Escape') event.preventDefault();
  if (!event.repeat || /^(Comma|Period|Arrow)/.test(code)) action();
  requestDraw();
});
