import { InterceptorStage, Logger, MessagePacketType, Parser, ParserConfiguration } from '@deademx/deadlock';
import type { Entity } from '@deademx/deadlock';

import { HERO_NAMES } from './heroNames.ts';
import type { Cast, Hit, Kill, Objective, Replay, ReplayParser, Team, Zipline } from './types.ts';

// 16 samples per second at the 64-tick server rate; the viewer interpolates between them.
const TICKS_PER_SAMPLE = 4;

const GAME_STATE_IN_PROGRESS = 7;

const OBJECTIVE_KINDS: Record<string, string> = {
  CNPC_TrooperBoss: 'Guardian',
  CNPC_Boss_Tier2: 'Walker',
  CNPC_BarrackBoss: 'Base Guardian',
  CCitadel_Destroyable_Building: 'Shrine',
  CNPC_Boss_Tier3: 'Patron',
  CNPC_MidBoss: 'Mid Boss',
};

const ORIGIN = 'CBodyComponent.m_skeletonInstance.m_vecOrigin';
const AXES = ['X', 'Y', 'Z'].map((axis) => [`${ORIGIN}.m_cell${axis}`, `${ORIGIN}.m_vec${axis}`]);

// The origin is networked as a 512-unit cell index (64 is world zero) plus an offset.
const coord = (entity: Entity, axis: number) =>
  (entity.getField<number>(AXES[axis][0])! - 64) * 512 + entity.getField<number>(AXES[axis][1])!;

const ROTATION = 'CBodyComponent.m_skeletonInstance.m_angRotation';
// m_vecConnectionDir of a link to the node after this one; 2 links back.
const ZIPLINE_NEXT = 3;

const toTeam = (teamNum: number | undefined): Team => (teamNum === 2 ? 0 : teamNum === 3 ? 1 : -1);

interface TrackBuilder {
  player: string;
  heroId: number;
  hero: string;
  team: Team;
  pos: number[];
  ang: number[];
  health: number[];
  maxHealth: number[];
  souls: number[];
}

export const deademParser: ReplayParser = {
  async parse(file, onProgress) {
    const parser = new Parser(
      new ParserConfiguration({
        messagePacketTypes: [
          MessagePacketType.SVC_PACKET_ENTITIES,
          MessagePacketType.CITADEL_USER_MESSAGE_HERO_KILLED,
          MessagePacketType.CITADEL_USER_MESSAGE_BOSS_KILLED,
          MessagePacketType.CITADEL_USER_MESSAGE_DAMAGE,
          MessagePacketType.CITADEL_USER_MESSAGE_IMPORTANT_ABILITY_USED,
        ],
        entityClasses: [
          'CCitadelGameRulesProxy',
          'CCitadelPlayerController',
          'CCitadelPlayerPawn',
          'CCitadelZipLineNode',
          ...Object.keys(OBJECTIVE_KINDS),
        ],
      }),
      Logger.CONSOLE_WARN,
    );
    const demo = parser.getDemo();

    const tracks: TrackBuilder[] = [];
    const trackByController = new Map<number, TrackBuilder>();
    const liveObjectives = new Map<number, Objective>();
    const clock: number[] = [];
    const kills: Kill[] = [];
    const hits: Hit[] = [];
    const lastHit = new Map<number, Hit>();
    const casts: Cast[] = [];
    const objectives: Objective[] = [];
    const ziplines: Zipline[] = [];
    let tick = 0;

    // Ziplines do not move, so the first nodes seen are all of them.
    const readZiplines = () => {
      for (const node of demo.getEntitiesByClassName('CCitadelZipLineNode')) {
        const from = [0, 1, 2].map((axis) => coord(node, axis));
        const out = node.getField<number[]>('m_vTangentOut')!;
        for (let i = 0; ; i++) {
          const slot = String(i).padStart(4, '0');
          const handle = node.getField<number>(`m_vecConnections.${slot}`);
          if (handle === undefined) break;
          if (node.getField<number>(`m_vecConnectionDir.${slot}`) !== ZIPLINE_NEXT) continue;
          const next = demo.getEntityByHandle(handle);
          if (!next) continue;
          const to = [0, 1, 2].map((axis) => coord(next, axis));
          const into = next.getField<number[]>('m_vTangentIn')!;
          ziplines.push({
            team: toTeam(node.getField('m_iTeamNum')),
            curve: [...from, ...from.map((c, k) => c + out[k]), ...to.map((c, k) => c + into[k]), ...to],
          });
        }
      }
    };

    const matchClock = () => {
      const rules = demo.getEntitiesByClassName('CCitadelGameRulesProxy')[0];
      if (!rules || !demo.server || demo.serverTick === null) return 0;
      const atUpdate = rules.getField<number>('m_pGameRules.m_flMatchClockAtLastUpdate') ?? 0;
      const running =
        !rules.getField('m_pGameRules.m_bGamePaused') &&
        rules.getField('m_pGameRules.m_eGameState') === GAME_STATE_IN_PROGRESS;
      if (!running) return atUpdate;
      const updateTick = rules.getField<number>('m_pGameRules.m_nMatchClockUpdateTick') ?? demo.serverTick;
      return atUpdate + (demo.serverTick - updateTick) * demo.server.tickInterval;
    };

    /** Index into tracks of the hero whose pawn has this entity index, or -1 for anything else. */
    const heroOfPawn = (pawnIndex: number | undefined) => {
      const pawn = pawnIndex === undefined ? null : demo.getEntity(pawnIndex);
      if (pawn?.class.name !== 'CCitadelPlayerPawn') return -1;
      // m_hController is cleared while the hero is dead; the owner handle is not.
      const controller = demo.getEntityByHandle(pawn.getField<number>('m_hOwnerEntity')!);
      return controller ? tracks.indexOf(trackByController.get(controller.index)!) : -1;
    };

    const sample = () => {
      const n = clock.length;
      clock.push(matchClock());

      for (const controller of demo.getEntitiesByClassName('CCitadelPlayerController')) {
        let track = trackByController.get(controller.index);
        if (!track) {
          const team = toTeam(controller.getField('m_iTeamNum'));
          const heroId = controller.getField<number>('m_PlayerDataGlobal.m_nHeroID');
          if (team < 0 || !heroId) continue;
          track = {
            player: controller.getField<string>('m_iszPlayerName') ?? '',
            heroId,
            hero: HERO_NAMES[heroId] ?? `Hero ${heroId}`,
            team,
            pos: new Array(n * 3).fill(0),
            ang: new Array(n * 2).fill(0),
            health: new Array(n).fill(0),
            maxHealth: new Array(n).fill(0),
            souls: new Array(n).fill(0),
          };
          trackByController.set(controller.index, track);
          tracks.push(track);
        }
        const pawn = demo.getEntityByHandle(controller.getField<number>('m_hHeroPawn')!);
        if (!pawn) continue;
        const eye = pawn.getField<ArrayLike<number>>('m_angEyeAngles');
        const alive = controller.getField('m_PlayerDataGlobal.m_bAlive');
        track.pos.push(coord(pawn, 0), coord(pawn, 1), coord(pawn, 2));
        track.ang.push(eye?.[0] ?? 0, eye?.[1] ?? 0);
        track.health.push(alive ? (controller.getField<number>('m_PlayerDataGlobal.m_iHealth') ?? 0) : 0);
        track.maxHealth.push(controller.getField<number>('m_PlayerDataGlobal.m_iHealthMax') ?? 0);
        track.souls.push(controller.getField<number>('m_PlayerDataGlobal.m_iGoldNetWorth') ?? 0);
      }

      // A hero without a pawn (disconnected, mid hero swap) holds its last position, dead.
      for (const track of tracks) {
        if (track.health.length > n) continue;
        track.pos.push(...(n ? track.pos.slice(-3) : [0, 0, 0]));
        track.ang.push(...(n ? track.ang.slice(-2) : [0, 0]));
        track.health.push(0);
        track.maxHealth.push(0);
        track.souls.push(n ? track.souls[n - 1] : 0);
      }

      if (!ziplines.length) readZiplines();

      for (const className in OBJECTIVE_KINDS) {
        for (const entity of demo.getEntitiesByClassName(className)) {
          // Health guards against re-adding a corpse that lingers after its kill message.
          if (liveObjectives.has(entity.index) || !(entity.getField<number>('m_iHealth')! > 0)) continue;
          const objective: Objective = {
            kind: OBJECTIVE_KINDS[className],
            team: toTeam(entity.getField('m_iTeamNum')),
            x: coord(entity, 0),
            y: coord(entity, 1),
            z: coord(entity, 2),
            yaw: entity.getField<number[]>(ROTATION)?.[1] ?? 0,
            spawnTick: tick,
            destroyedTick: null,
          };
          liveObjectives.set(entity.index, objective);
          objectives.push(objective);
        }
      }
    };

    parser.registerPostInterceptor(InterceptorStage.MESSAGE_PACKET, (_demoPacket, messagePacket) => {
      if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_HERO_KILLED)) {
        const { entindexVictim, entindexScorer, entindexAttacker } = messagePacket.data;
        const victim = heroOfPawn(entindexVictim);
        if (victim >= 0) kills.push({ tick, victim, killer: heroOfPawn(entindexScorer ?? entindexAttacker) });
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_DAMAGE)) {
        const { entindexAttacker, entindexVictim, damage } = messagePacket.data;
        const attacker = heroOfPawn(entindexAttacker);
        const victim = heroOfPawn(entindexVictim);
        if (attacker < 0 || victim < 0 || attacker === victim || !damage) return;
        // Weapons hit many times a second; one hit per pair per sample is plenty to draw.
        const key = attacker * 64 + victim;
        const previous = lastHit.get(key);
        if (previous && Math.floor(previous.tick / TICKS_PER_SAMPLE) === Math.floor(tick / TICKS_PER_SAMPLE)) {
          previous.damage += damage;
        } else {
          const hit = { tick, attacker, victim, damage };
          hits.push(hit);
          lastHit.set(key, hit);
        }
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_IMPORTANT_ABILITY_USED)) {
        const { caster, abilityName } = messagePacket.data;
        const pawn = demo.getEntityByHandle(caster);
        const hero = pawn ? heroOfPawn(pawn.index) : -1;
        if (hero >= 0 && abilityName) casts.push({ tick, hero, ability: abilityName });
      } else if (messagePacket.is(MessagePacketType.CITADEL_USER_MESSAGE_BOSS_KILLED)) {
        const entity = demo.getEntityByHandle(messagePacket.data.entityKilled);
        const objective = entity && liveObjectives.get(entity.index);
        if (entity && objective) {
          objective.destroyedTick = tick;
          liveObjectives.delete(entity.index);
        }
      }
    });

    parser.registerPreInterceptor(InterceptorStage.DEMO_PACKET, (demoPacket) => {
      // Signon packets carry tick -1.
      if (demoPacket.tick >= 0) tick = demoPacket.tick;
    });

    parser.registerPostInterceptor(InterceptorStage.DEMO_PACKET, () => {
      while (clock.length * TICKS_PER_SAMPLE <= tick) sample();
    });

    let bytesRead = 0;
    const counted = file.stream().pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          bytesRead += chunk.byteLength;
          onProgress(bytesRead / file.size);
          controller.enqueue(chunk);
        },
      }),
    );

    try {
      await parser.parse(counted);
      if (!demo.server || !tracks.length) throw new Error('No heroes found. Is this a Deadlock replay?');

      return {
        tickRate: demo.server.tickRate,
        ticksPerSample: TICKS_PER_SAMPLE,
        sampleCount: clock.length,
        clock: new Float32Array(clock),
        heroes: tracks.map((track) => ({
          ...track,
          pos: new Float32Array(track.pos),
          ang: new Float32Array(track.ang),
          health: new Uint16Array(track.health),
          maxHealth: new Uint16Array(track.maxHealth),
          souls: new Uint32Array(track.souls),
        })),
        kills,
        hits,
        casts,
        objectives,
        ziplines,
      };
    } finally {
      await parser.dispose();
    }
  },
};
