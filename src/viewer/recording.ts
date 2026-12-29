import type { Playback } from '../replay/playback.ts';

export function createRecording(file: File, failed: (message: string) => void, ready?: () => void) {
  const media = new Audio();
  const url = URL.createObjectURL(file);
  let lastTick = -1;
  let closed = false;
  media.onerror = () => failed('Cannot read this recording. Choose a playable audio or video file.');
  media.oncanplay = () => {
    media.oncanplay = null;
    ready?.();
  };
  media.src = url;

  function pause() {
    if (!media.paused) media.pause();
    lastTick = -1;
  }

  function update(player: Playback, from: number, speed: number, volume: number, start: number) {
    const time = (player.tick - start) / player.replay.tickRate;
    if (!volume || !player.playing || document.hidden || !media.readyState || !(time >= 0 && time < media.duration)) {
      pause();
      return;
    }
    if (media.volume !== volume) media.volume = volume;
    if (media.playbackRate !== speed) media.playbackRate = speed;
    const jump = lastTick !== from || player.tick < from || player.wraps > 0;
    lastTick = player.tick;
    if (jump || (!media.seeking && Math.abs(media.currentTime - time) > 0.09 * Math.max(1, speed))) {
      media.currentTime = time;
    } else if (media.ended) {
      // The recording can finish a frame early. Calling play() then restarts it at zero.
      return;
    }
    if (media.paused) {
      media.play().catch((error) => {
        // Browsers refuse sound until the first click on the page, which dropping a file is not. The next frame tries again.
        if (!closed && error.name !== 'AbortError' && error.name !== 'NotAllowedError') {
          failed('Playback blocked. Try another audio file.');
        }
      });
    }
  }

  function dispose() {
    closed = true;
    media.onerror = media.oncanplay = null;
    pause();
    media.removeAttribute('src');
    media.load();
    URL.revokeObjectURL(url);
  }

  return { name: file.name, update, pause, dispose };
}
