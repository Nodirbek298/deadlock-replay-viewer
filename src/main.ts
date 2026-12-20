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

let worker: Worker | undefined;
let playback: Playback | undefined;
let view: ReturnType<typeof createView> | undefined;
let map: Object3D | null = null;
let drawMinimap: ReturnType<typeof createMinimap> | undefined;
let drawHud: ReturnType<typeof createHud> | undefined;
let selected = -1;
let shoulder = true;

const el = (tag: string, text = '') => Object.assign(document.createElement(tag), { textContent: text });

function load(file: File) {
  worker?.terminate();
  view?.dispose();
  view = playback = undefined;
  worker = new Worker(new URL('./replay/worker.ts', import.meta.url), { type: 'module' });
  const fail = (message: string) => {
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
  worker?.terminate();
  playback = new Playback(replay);
  selected = -1;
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

function frame(now: number) {
  requestAnimationFrame(frame);
  if (!playback || !view || !drawMinimap) return;

  const tick = playback.advance(now, Number(speed.value));
  scrub.value = String(tick);
  const symbol = playback.playing ? '❚❚' : '▶';
  if (playButton.textContent !== symbol) playButton.textContent = symbol;
  view.update(tick);
  drawMinimap(tick, selected);
  clock.textContent = `${playback.clockAt(tick)} / ${playback.clockAt(playback.lastTick)}`;
  drawHud?.update(tick, selected);
}
requestAnimationFrame(frame);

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
  if (!playback || event.target instanceof HTMLSelectElement) return;
  if (event.code === 'Space') {
    // Blur first, or a focused button would also fire its own click on keyup.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    event.preventDefault();
    playback.toggle();
  } else if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
    event.preventDefault();
    playback.seek(playback.tick + (event.code === 'ArrowLeft' ? -1 : 1) * ARROW_SEEK_SECONDS * playback.replay.tickRate);
  } else if (event.code === 'KeyC' && selected >= 0) {
    setShoulder(!shoulder);
  } else if (event.code === 'Escape' && selected >= 0) {
    select(selected);
  }
});
