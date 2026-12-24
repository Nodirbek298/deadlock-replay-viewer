import './style.css';
import './transport.css';

import { findFights } from './replay/fights.ts';
import type { Fight } from './replay/fights.ts';
import { Playback, replayEvents } from './replay/playback.ts';
import type { Object3D } from 'three';

import type { Replay, WorkerMessage } from './replay/types.ts';
import { loadMap } from './viewer/map.ts';
import { switchPlayer } from './replay/spectator.ts';
import type { SpectatorAction } from './replay/spectator.ts';
import { createReplayAudio } from './viewer/audio.ts';
import { createRecording } from './viewer/recording.ts';
import { effectLabel, killDescription, labelsReady, transactionLabel } from './viewer/labels.ts';
import { replayFrames } from './viewer/frames.ts';
import { createHud } from './viewer/hud.ts';
import { abilityImage } from './viewer/icons.ts';
import { createMinimap, minimapHeroAt } from './viewer/minimap.ts';
import { preloadHero } from './viewer/heroModel.ts';
import { createView, preloadModels, teamColor } from './viewer/scene.ts';
import { createStage } from './viewer/stage.ts';
import type { Stage } from './viewer/stage.ts';

const TEAM_NAMES = ['Amber', 'Sapphire'];
const ARROW_SEEK_SECONDS = 5;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const viewport = $('viewport');
const status = $('status');
const progress = $<HTMLProgressElement>('progress');
const fileInput = $<HTMLInputElement>('file');
const hud = $('hud');
const minimap = $<HTMLCanvasElement>('minimap');
const mapButton = $('map-view');
const playButton = $('play');
const sound = $('sound');
const volume = $<HTMLInputElement>('volume');
const audio = createReplayAudio();
const recordingFile = $<HTMLInputElement>('recording');
const audioSource = $('audio-source');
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
const tickReadout = $('tick');
const range = $('range');
const markOut = $<HTMLButtonElement>('mark-out');
const clearLoop = $<HTMLButtonElement>('clear-loop');

let fights: Fight[] = [];
let events: ReturnType<typeof replayEvents> = [];
let worker: Worker | undefined;
let playback: Playback | undefined;
let view: ReturnType<typeof createView> | undefined;
let stage: Stage | undefined;
let map: Object3D | undefined;
let mapReading: object | undefined;
let drawMinimap: ReturnType<typeof createMinimap> | undefined;
let drawHud: ReturnType<typeof createHud> | undefined;
let selected = -1;
let shoulder = true;
const requestDraw = replayFrames(frame);

const el = (tag: string, text = '') => Object.assign(document.createElement(tag), { textContent: text });

function stopWorker() {
  worker?.terminate();
  worker = undefined;
}

/** The scene without the replay, set up while the worker is still parsing. */
function openStage() {
  if (stage) return stage;
  stage = createStage(viewport);
  stage.renderer.domElement.addEventListener('webglcontextrestored', readMap);
  if (map) {
    stage.setMap(map);
    stage.prepare();
  }
  return stage;
}

function closeStage() {
  if (!stage) return;
  if (view) view.dispose();
  else stage.dispose();
  view = stage = undefined;
  readMap();
}

function load(file: File) {
  linkRecording();
  stopWorker();
  setClean(false);
  closeStage();
  playback = drawHud = drawMinimap = undefined;
  hud.replaceChildren();
  hud.classList.remove('following');
  hud.style.removeProperty('--team');
  markers.replaceChildren();
  fights = [];
  events = [];
  tap = undefined;
  worker = new Worker(new URL('./replay/worker.ts', import.meta.url), { type: 'module' });
  const fail = (message: string) => {
    stopWorker();
    closeStage();
    document.body.dataset.state = 'empty';
    status.textContent = `Could not read ${file.name}: ${message}`;
  };
  worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
    if (data.type === 'progress') progress.value = data.percent;
    else if (data.type === 'hero') preloadHero(data.heroId);
    else if (data.type === 'error') fail(data.message);
    else start(data.replay);
  };
  worker.onerror = (event) => fail(event.message);
  progress.value = 0;
  status.textContent = `Parsing ${file.name}…`;
  document.body.dataset.state = 'loading';
  worker.postMessage(file);
  preloadModels();
  // Lets the page show that it is loading first.
  setTimeout(() => { if (worker) openStage(); });
}

function start(replay: Replay) {
  stopWorker();
  playback = new Playback(replay);
  selected = -1;
  document.body.dataset.camera = 'orbit';
  scrub.max = String(playback.lastTick);
  // The canvas must be laid out before the minimap reads its size.
  document.body.dataset.state = 'ready';
  fights = findFights(replay);
  drawHud = createHud(hud, replay, select, spectate, requestDraw);
  view = createView(viewport, openStage(), replay, fights, select, requestDraw,
    drawHud.upperPanels, [$('timeline'), minimap, ...drawHud.lowerPanels]);
  view.setShoulder(shoulder);
  cameraButton.hidden = true;
  drawMinimap = createMinimap(minimap, replay, fights, requestDraw);
  $('match-id').textContent = replay.matchId ? 'Match ' + replay.matchId : '';
  buildMarkers();
  updateReview(playback);
  playback.toggle();
  requestDraw();
}

function readMap() {
  const reading = mapReading = {};
  map?.removeFromParent();
  map = undefined;
  loadMap((loaded) => {
    if (reading !== mapReading) return;
    map = loaded;
    if (view) view.setMap(map);
    else if (stage) {
      stage.setMap(map);
      stage.prepare();
    }
  });
}
readMap();

labelsReady.then(() => {
  if (['effect', 'kill', 'shop', 'all'].includes(eventType.value)) buildMarkers();
});

const choices = $('timeline').appendChild(el('section'));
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

function touchTrack(event: TouchEvent) {
  if (!playback || !press) return;
  const { clientX, clientY } = event.changedTouches[0];
  if (Math.abs(clientX - press.x) >= 6) press.drag = true;
  const { left, width } = markers.getBoundingClientRect();
  const tick = Math.round((clientX - left) / width * playback.lastTick);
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
  const lastTick = Math.max(1, player.lastTick);
  const describe = (index: number) => (heroes[index] ? `${heroes[index].hero} (${heroes[index].player})` : 'The map');
  events = replayEvents(player.replay, fights, eventType.value, selected);
  const scope = selected >= 0 && ['kill', 'effect', 'shop'].includes(eventType.value) ? heroes[selected].hero : 'All heroes';
  eventType.title = `${scope} · ${events.length} events`;
  effectOption.textContent = eventType.value === 'effect' && !events.length ? 'No effects' : 'Effects';
  markers.replaceChildren(loop, ...events.map((event) => {
    const { tick } = event;
    const button = el('button');
    button.tabIndex = -1;
    button.style.left = `${(100 * tick) / lastTick}%`;
    button.addEventListener('click', () => player.seekMarker(event));
    let description: string;
    if ('fight' in event) {
      const { fight } = event;
      button.className = 'fight';
      button.style.background = teamColor(fight.damage[0] < fight.damage[1] ? 0 : 1);
      button.style.width = `${100 * (fight.endTick - tick) / lastTick}%`;
      description = `Fight: ${fight.heroes.length} heroes, ${fight.kills.length} kills`;
    } else if ('kill' in event) {
      button.className = 'kill';
      description = killDescription(event.kill, describe);
    } else if ('transaction' in event) {
      const { transaction } = event;
      button.className = 'transaction';
      button.style.background = transaction.sell ? '#ffa783' : 'var(--souls)';
      description = heroes[transaction.hero].hero + ' · ' + transactionLabel(transaction);
    } else if ('effect' in event) {
      const { from, to, end } = event.effect;
      button.className = 'effect';
      button.style.width = (100 * (end - tick) / lastTick) + '%';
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
  selected = index === selected ? -1 : index;
  view?.follow(selected);
  buildMarkers();
  cameraButton.hidden = selected < 0;
  document.body.dataset.camera = selected >= 0 && shoulder ? 'shoulder' : 'orbit';
}

function spectate(action: SpectatorAction) {
  if (!playback) return;
  if (action === 'camera') setShoulder(!shoulder);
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

let mapPointer: { x: number; y: number } | undefined;

function setMapView(open: boolean) {
  mapPointer = undefined;
  if (choices.matches(':popover-open')) choices.hidePopover();
  requestDraw();
  document.body.toggleAttribute('data-map', open);
  mapButton.textContent = open ? 'Close Map' : 'Map View';
  mapButton.setAttribute('aria-expanded', String(open));
}

function inspectMap(event: PointerEvent) {
  if (!playback || !document.body.hasAttribute('data-map')) return;
  mapPointer = event.type === 'pointerleave' ? undefined : { x: event.offsetX, y: event.offsetY };
  if (!playback.playing) drawMinimap?.(playback.tick, selected, true, mapPointer);
}
minimap.addEventListener('pointermove', inspectMap);
minimap.addEventListener('pointerleave', inspectMap);

minimap.addEventListener('click', (event) => {
  if (!playback) return;
  const width = minimap.clientWidth;
  const index = minimapHeroAt(playback.replay, playback.tick, event.offsetX / width, event.offsetY / width,
    Math.max(0.04, 9 / width));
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
  const { reviewTick, loopStart, loopEnd, lastTick } = player;
  prevEvent.disabled = !events.length || player.tick <= events[0].tick;
  nextEvent.disabled = !events.length || player.tick >= events[events.length - 1].tick;
  const label = loopStart === undefined ? 'Review' : loopEnd === undefined ? 'Loop…' : 'Loop';
  if (review.textContent !== label) review.textContent = label;
  loop.hidden = loopStart === undefined;
  if (loopStart !== undefined) {
    loop.style.left = (100 * loopStart) / lastTick + '%';
    loop.style.width = (100 * ((loopEnd ?? loopStart) - loopStart)) / lastTick + '%';
  }
  if (!tools.matches(':popover-open')) return;
  tickReadout.textContent = `Tick ${reviewTick} / ${lastTick}`;
  markIn.disabled = reviewTick === lastTick;
  markOut.disabled = loopStart === undefined || reviewTick <= loopStart;
  clearLoop.disabled = loopStart === undefined;
  const description = loopStart === undefined ? 'Set a start and end to repeat a section.'
    : loopEnd === undefined ? `Start at tick ${loopStart}. Seek ahead to set an end.`
    : `Ticks ${loopStart} – ${loopEnd} · ${((loopEnd - loopStart) / player.replay.tickRate).toFixed(2)} s`;
  if (range.textContent !== description) range.textContent = description;
}

function frame(now: number) {
  if (!playback || !view || !drawMinimap) return false;

  const from = playback.tick;
  const rate = Number(speed.value);
  const tick = playback.advance(now, rate);
  scrub.value = String(playback.reviewTick);
  playButton.classList.toggle('playing', playback.playing);
  scrub.style.setProperty('--progress', playback.tick / Math.max(1, playback.lastTick) * 100 + '%');
  view.update(tick, playback.playing);
  if (recording) recording.update(playback, from, rate, volume.valueAsNumber / 100, audioStart.valueAsNumber);
  else if (volume.valueAsNumber) audio.update(playback, selected, from, view.listener);
  if (!document.body.hasAttribute('data-clean')) {
    updateReview(playback);
    drawMinimap(tick, selected, document.body.hasAttribute('data-map'), mapPointer);
    clock.textContent = `${playback.clockAt(tick)} / ${playback.clockAt(playback.lastTick)}`;
    drawHud?.update(tick, selected);
  }
  return playback.playing;
}

for (const event of ['click', 'input', 'change', 'toggle']) {
  document.addEventListener(event, requestDraw, true);
}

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

let tap: PointerEvent | undefined;
viewport.addEventListener('pointerdown', (event) => {
  if (!event.isPrimary || !(event.target instanceof HTMLCanvasElement)) return;
  const dismiss = document.body.matches('[data-clean], [data-map]');
  if (dismiss ? event.button === 0 : selected >= 0 && shoulder && (event.button === 0 || event.button === 2)) tap = event;
});
viewport.addEventListener('pointerup', (event) => {
  if (tap?.pointerId === event.pointerId && Math.hypot(tap.clientX - event.clientX, tap.clientY - event.clientY) < 5) {
    if (document.body.hasAttribute('data-clean')) setClean(false);
    else if (document.body.hasAttribute('data-map')) setMapView(false);
    else if (selected >= 0 && shoulder) spectate(tap.button === 0 ? 'next' : 'previous');
  }
  tap = undefined;
});

function changeSpeed(delta: number) {
  const last = speed.options.length - 1;
  speed.selectedIndex = Math.max(0, Math.min(last, speed.selectedIndex + delta));
  slower.disabled = speed.selectedIndex === 0;
  faster.disabled = speed.selectedIndex === last;
}

function jump(direction: -1 | 1) {
  if (playback) playback.seek(playback.tick + direction * ARROW_SEEK_SECONDS * playback.replay.tickRate);
}

changeSpeed(0);
slower.addEventListener('click', () => changeSpeed(-1));
faster.addEventListener('click', () => changeSpeed(1));
speed.addEventListener('change', () => changeSpeed(0));
eventType.addEventListener('change', buildMarkers);
prevEvent.addEventListener('click', () => playback?.seekEvent(events, -1));
nextEvent.addEventListener('click', () => playback?.seekEvent(events, 1));
$('step-back').addEventListener('click', () => playback?.step(-1));
$('step-ahead').addEventListener('click', () => playback?.step(1));
$('rewind').addEventListener('click', () => jump(-1));
$('forward').addEventListener('click', () => jump(1));
$('open').addEventListener('click', () => fileInput.click());
viewport.addEventListener('contextmenu', (event) => {
  if (selected >= 0 && shoulder && event.target instanceof HTMLCanvasElement) event.preventDefault();
});
viewport.addEventListener('pointercancel', () => { tap = undefined; });

function linkRecording(file?: File) {
  const wasLinked = !!recording;
  audio.reset();
  recording?.dispose();
  recording = undefined;
  detach.hidden = $('audio-sync').hidden = !file;
  $('attach-audio').textContent = file ? 'Change recording…' : 'Attach recording…';
  audioSource.textContent = file?.name ?? 'Synthesized effects';
  audioSource.title = file?.name ?? 'Choose an audio or video file to replace synthesized effects.';
  audioStart.value = '0';
  if (file) recording = createRecording(file, (message) => {
    setVolume(0);
    linkRecording();
    audioSource.textContent = message;
  });
  else if (wasLinked) setVolume(volume.valueAsNumber);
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
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    audio.reset();
    recording?.pause();
  } else requestDraw();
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

addEventListener('keydown', (event) => {
  if (!playback || event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.target === audioStart) return;
  if (choices.matches(':popover-open') && (event.code === 'Escape' || event.code === 'Space')) return;
  requestDraw();
  const action = shortcuts.get(event.code);
  if (action) {
    event.preventDefault();
    if (!event.repeat || event.code === 'Comma' || event.code === 'Period') action();
  } else if (event.code === 'Escape' && document.body.hasAttribute('data-clean')) {
    setClean(false);
  } else if (event.code === 'Escape' && document.body.hasAttribute('data-map') && !tools.matches(':popover-open')) {
    setMapView(false);
  } else if (event.target === volume || event.target instanceof HTMLSelectElement) {
    return;
  } else if (event.code === 'Space') {
    // Blur first, or a focused button would also fire its own click on keyup.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    event.preventDefault();
    playback.toggle();
  } else if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
    event.preventDefault();
    jump(event.code === 'ArrowLeft' ? -1 : 1);
  } else if (event.code === 'KeyC' && selected >= 0) {
    setShoulder(!shoulder);
  } else if (event.code === 'Escape' && selected >= 0 && !tools.matches(':popover-open')) {
    select(selected);
  }
});
