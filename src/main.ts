import './style.css';

import { findFights } from './replay/fights.ts';
import type { Fight } from './replay/fights.ts';
import { formatClock, sampleHero } from './replay/sample.ts';
import type { Object3D } from 'three';

import type { HeroState } from './replay/sample.ts';
import type { Replay, WorkerMessage } from './replay/types.ts';
import { loadMap } from './viewer/map.ts';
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
const roster = $('roster');
const minimap = $<HTMLCanvasElement>('minimap');
const playButton = $('play');
const clock = $('clock');
const markers = $('markers');
const scrub = $<HTMLInputElement>('scrub');
const speed = $<HTMLSelectElement>('speed');

let worker: Worker | undefined;
let replay: Replay | undefined;
let view: ReturnType<typeof createView> | undefined;
let map: Object3D | null = null;
let drawMinimap: ReturnType<typeof createMinimap> | undefined;
let rosterRows: { row: HTMLElement; hpFill: HTMLElement }[] = [];
let tick = 0;
let lastTick = 0;
let playing = false;
let selected = -1;

const el = (tag: string, text = '') => Object.assign(document.createElement(tag), { textContent: text });

function load(file: File) {
  worker?.terminate();
  view?.dispose();
  view = replay = undefined;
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

function start(next: Replay) {
  worker?.terminate();
  replay = next;
  lastTick = (replay.sampleCount - 1) * replay.ticksPerSample;
  tick = 0;
  selected = -1;
  scrub.max = String(lastTick);
  // The canvas must be laid out before the minimap reads its size.
  document.body.dataset.state = 'ready';
  const fights = findFights(replay);
  view = createView(viewport, replay, fights, select);
  view.setMap(map);
  drawMinimap = createMinimap(minimap, replay, fights);
  buildRoster(replay);
  buildMarkers(replay, fights);
  setPlaying(true);
}

loadMap().then((loaded) => {
  map = loaded;
  view?.setMap(map);
});

function buildRoster({ heroes }: Replay) {
  rosterRows = heroes.map((hero, index) => {
    const row = el('button');
    row.className = 'hero';
    row.style.setProperty('--team', teamColor(hero.team));
    const hp = el('i');
    hp.className = 'hp';
    const hpFill = hp.appendChild(el('i'));
    row.append(el('b', hero.hero), el('span', hero.player), hp);
    row.addEventListener('click', () => select(index));
    return { row, hpFill };
  });
  roster.replaceChildren(
    ...TEAM_NAMES.map((_, team) => {
      const group = el('div');
      group.append(...rosterRows.filter((_, index) => heroes[index].team === team).map(({ row }) => row));
      return group;
    }),
  );
}

function buildMarkers({ heroes, kills, objectives, tickRate }: Replay, fights: Fight[]) {
  const marker = (at: number, className: string, scoringTeam: number, text: string) => {
    const button = el('button');
    button.className = className;
    button.tabIndex = -1;
    button.title = `${clockAt(at)}  ${text}`;
    button.style.left = `${(100 * at) / lastTick}%`;
    button.style.background = teamColor(scoringTeam);
    button.addEventListener('click', () => seek(at - MARKER_LEAD_SECONDS * tickRate));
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

function clockAt(at: number) {
  if (!replay) return '';
  return formatClock(replay.clock[Math.min(Math.floor(at / replay.ticksPerSample), replay.sampleCount - 1)]);
}

function setPlaying(next: boolean) {
  // Pressing play at the end restarts.
  if (next && tick >= lastTick) tick = 0;
  playing = next;
  playButton.textContent = playing ? '❚❚' : '▶';
}

function seek(to: number) {
  tick = Math.min(Math.max(to, 0), lastTick);
  scrub.value = String(tick);
}

function select(index: number) {
  selected = index === selected ? -1 : index;
  view?.follow(selected);
  rosterRows.forEach(({ row }, i) => row.classList.toggle('selected', i === selected));
}

const state = {} as HeroState;
let previous = performance.now();

function frame(now: number) {
  requestAnimationFrame(frame);
  // Clamped so returning to a background tab does not skip ahead.
  const elapsed = Math.min((now - previous) / 1000, 0.1);
  previous = now;
  if (!replay || !view || !drawMinimap) return;

  if (playing) {
    seek(tick + elapsed * replay.tickRate * Number(speed.value));
    if (tick >= lastTick) setPlaying(false);
  }
  view.update(tick);
  drawMinimap(tick, selected);
  clock.textContent = `${clockAt(tick)} / ${clockAt(lastTick)}`;
  replay.heroes.forEach((hero, index) => {
    const { row, hpFill } = rosterRows[index];
    sampleHero(replay!, hero, tick, state);
    row.classList.toggle('dead', !state.health);
    hpFill.style.width = `${(100 * state.health) / Math.max(state.maxHealth, state.health, 1)}%`;
  });
}
requestAnimationFrame(frame);

playButton.addEventListener('click', () => setPlaying(!playing));
scrub.addEventListener('input', () => seek(Number(scrub.value)));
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
  if (!replay || event.target instanceof HTMLSelectElement) return;
  if (event.code === 'Space') {
    // Blur first, or a focused button would also fire its own click on keyup.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    event.preventDefault();
    setPlaying(!playing);
  } else if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
    event.preventDefault();
    seek(tick + (event.code === 'ArrowLeft' ? -1 : 1) * ARROW_SEEK_SECONDS * replay.tickRate);
  } else if (event.code === 'Escape' && selected >= 0) {
    select(selected);
  }
});
