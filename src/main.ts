import './style.css';

import { findFights } from './replay/fights.ts';
import type { Fight } from './replay/fights.ts';
import { Playback } from './replay/playback.ts';
import type { Object3D } from 'three';

import type { Replay, WorkerMessage } from './replay/types.ts';
import { loadMap } from './viewer/map.ts';
import { createHud } from './viewer/hud.ts';
import { createMinimap } from './viewer/minimap.ts';
import { createView, teamColor } from './viewer/scene.ts';

const TEAM_NAMES = ['Amber', 'Sapphire'];
const MARKER_LEAD_SECONDS = 3;
const ARROW_SEEK_SECONDS = 5;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const viewport = $('viewport');
const status = $('status');
const progress = $<HTMLProgressElement>('progress');
const fileInput = $<HTMLInputElement>('file');
const hud = $('hud');
const minimap = $<HTMLCanvasElement>('minimap');
const playButton = $('play');
const clock = $('clock');
const markers = $('markers');
const scrub = $<HTMLInputElement>('scrub');
const speed = $<HTMLSelectElement>('speed');
const cameraButton = $('camera');
const tools = $('tools');
const review = $('review');
const markIn = $<HTMLButtonElement>('mark-in');
const loop = $('loop');
const tickReadout = $('tick');
const range = $('range');
const markOut = $<HTMLButtonElement>('mark-out');
const clearLoop = $<HTMLButtonElement>('clear-loop');

let worker: Worker | undefined;
let playback: Playback | undefined;
let view: ReturnType<typeof createView> | undefined;
let map: Object3D | null = null;
let drawMinimap: ReturnType<typeof createMinimap> | undefined;
let drawHud: ReturnType<typeof createHud> | undefined;
let selected = -1;
let shoulder = true;

const el = (tag: string, text = '') => Object.assign(document.createElement(tag), { textContent: text });

function stopWorker() {
  worker?.terminate();
  worker = undefined;
}

function load(file: File) {
  stopWorker();
  setClean(false);
  view?.dispose();
  view = playback = drawHud = drawMinimap = undefined;
  hud.replaceChildren();
  markers.replaceChildren();
  tap = undefined;
  worker = new Worker(new URL('./replay/worker.ts', import.meta.url), { type: 'module' });
  const fail = (message: string) => {
    stopWorker();
    document.body.dataset.state = 'empty';
    status.textContent = `Could not read ${file.name}: ${message}`;
  };
  worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
    if (data.type === 'progress') progress.value = data.percent;
    else if (data.type === 'error') fail(data.message);
    else start(data.replay);
  };
  worker.onerror = (event) => fail(event.message);
  progress.value = 0;
  status.textContent = `Parsing ${file.name}…`;
  document.body.dataset.state = 'loading';
  worker.postMessage(file);
}

function start(replay: Replay) {
  stopWorker();
  playback = new Playback(replay);
  selected = -1;
  document.body.dataset.camera = 'orbit';
  scrub.max = String(playback.lastTick);
  // The canvas must be laid out before the minimap reads its size.
  document.body.dataset.state = 'ready';
  const fights = findFights(replay);
  view = createView(viewport, replay, fights, select);
  view.setMap(map);
  view.setShoulder(shoulder);
  cameraButton.hidden = true;
  drawMinimap = createMinimap(minimap, replay, fights);
  drawHud = createHud(hud, replay, select);
  buildMarkers(playback, fights);
  updateReview(playback);
  playback.toggle();
}

loadMap().then((loaded) => {
  map = loaded;
  view?.setMap(map);
});

function buildMarkers(player: Playback, fights: Fight[]) {
  const { heroes, kills, objectives, tickRate } = player.replay;
  const lastTick = Math.max(1, player.lastTick);
  const marker = (at: number, className: string, scoringTeam: number, text: string) => {
    const button = el('button');
    button.className = className;
    button.tabIndex = -1;
    button.title = `${player.clockAt(at)}  ${text}`;
    button.style.left = `${(100 * at) / lastTick}%`;
    button.style.background = teamColor(scoringTeam);
    button.addEventListener('click', () => player.seek(at - MARKER_LEAD_SECONDS * tickRate));
    return button;
  };
  const describe = (index: number) => (heroes[index] ? `${heroes[index].hero} (${heroes[index].player})` : 'The map');

  markers.replaceChildren(
    loop,
    ...fights.map((fight) => {
      const button = marker(
        fight.startTick,
        'fight',
        fight.damage[0] < fight.damage[1] ? 0 : 1,
        `Fight: ${fight.heroes.length} heroes, ${fight.kills.length} kills`,
      );
      button.style.width = `${(100 * (fight.endTick - fight.startTick)) / lastTick}%`;
      return button;
    }),
    ...kills.map((kill) =>
      marker(kill.tick, 'kill', 1 - heroes[kill.victim].team, `${describe(kill.killer)} killed ${describe(kill.victim)}`),
    ),
    ...objectives
      .filter((objective) => objective.destroyedTick !== null)
      .map((objective) =>
        marker(
          objective.destroyedTick!,
          'objective',
          objective.team < 0 ? -1 : 1 - objective.team,
          `${TEAM_NAMES[objective.team] ?? ''} ${objective.kind} destroyed`.trim(),
        ),
      ),
  );
}

function select(index: number) {
  selected = index === selected ? -1 : index;
  view?.follow(selected);
  cameraButton.hidden = selected < 0;
  document.body.dataset.camera = selected >= 0 && shoulder ? 'shoulder' : 'orbit';
}

function setShoulder(next: boolean) {
  shoulder = next;
  view?.setShoulder(shoulder);
  cameraButton.textContent = shoulder ? 'Orbit camera' : 'Hero camera';
  document.body.dataset.camera = selected >= 0 && shoulder ? 'shoulder' : 'orbit';
}

function setClean(clean: boolean) {
  if (tools.matches(':popover-open')) tools.hidePopover();
  document.body.toggleAttribute('data-clean', clean);
  view?.setOverlays(!clean);
}

function updateReview(player: Playback) {
  const { reviewTick, loopStart, loopEnd, lastTick } = player;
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
  requestAnimationFrame(frame);
  if (!playback || !view || !drawMinimap) return;

  const tick = playback.advance(now, Number(speed.value));
  scrub.value = String(playback.reviewTick);
  const symbol = playback.playing ? '❚❚' : '▶';
  if (playButton.textContent !== symbol) playButton.textContent = symbol;
  view.update(tick);
  if (document.body.hasAttribute('data-clean')) return;
  updateReview(playback);
  drawMinimap(tick, selected);
  clock.textContent = `${playback.clockAt(tick)} / ${playback.clockAt(playback.lastTick)}`;
  drawHud?.update(tick, selected);
}
requestAnimationFrame(frame);

const shortcuts = new Map<string, () => void>();
function bind(id: string, code: string, action: () => void) {
  $(id).addEventListener('click', action);
  shortcuts.set(code, action);
}

bind('prev', 'Comma', () => playback?.step(-1));
bind('next', 'Period', () => playback?.step(1));
bind('mark-in', 'KeyI', () => playback?.markIn());
bind('mark-out', 'KeyO', () => playback?.markOut());
bind('clear-loop', 'KeyL', () => playback?.clearLoop());
bind('clean', 'KeyH', () => setClean(!document.body.hasAttribute('data-clean')));

let tap: PointerEvent | undefined;
viewport.addEventListener('pointerdown', (event) => {
  if (document.body.hasAttribute('data-clean') && event.isPrimary && event.button === 0) tap = event;
});
viewport.addEventListener('pointerup', (event) => {
  if (tap?.pointerId === event.pointerId && Math.hypot(tap.clientX - event.clientX, tap.clientY - event.clientY) < 5) {
    setClean(false);
  }
  tap = undefined;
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
  if (file) load(file);
});

addEventListener('keydown', (event) => {
  if (!playback || event.ctrlKey || event.altKey || event.metaKey) return;
  const action = shortcuts.get(event.code);
  if (action) {
    event.preventDefault();
    if (!event.repeat || event.code === 'Comma' || event.code === 'Period') action();
  } else if (event.code === 'Escape' && document.body.hasAttribute('data-clean')) {
    setClean(false);
  } else if (event.target instanceof HTMLSelectElement) {
    return;
  } else if (event.code === 'Space') {
    // Blur first, or a focused button would also fire its own click on keyup.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    event.preventDefault();
    playback.toggle();
  } else if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
    event.preventDefault();
    playback.seek(playback.tick + (event.code === 'ArrowLeft' ? -1 : 1) * ARROW_SEEK_SECONDS * playback.replay.tickRate);
  } else if (event.code === 'KeyC' && selected >= 0) {
    setShoulder(!shoulder);
  } else if (event.code === 'Escape' && selected >= 0 && !tools.matches(':popover-open')) {
    select(selected);
  }
});
