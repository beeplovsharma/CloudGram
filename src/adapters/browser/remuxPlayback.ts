/**
 * Plays a video with the audio track the viewer picks, in any browser.
 *
 * Chrome and Firefox play a file's default audio track and offer no way to
 * pick another. Here the file is read with Mediabunny (MP4, MOV, MKV, WebM and
 * more), the picture and the chosen audio track are copied, unchanged, into
 * fragmented MP4 as it plays, and that is fed to the <video> through Media
 * Source Extensions. Nothing is re-encoded, so it is light on the device,
 * but the browser must be able to play each codec: most play H.264, HEVC
 * (with hardware support), VP9, AV1, AAC, MP3, Opus and FLAC; AC-3, E-AC-3
 * and DTS mostly only Safari and Edge, or not at all.
 *
 * It reads only what it plays: about a minute ahead, from Telegram, by range.
 */

export interface ByteSource {
  size: number;
  /** Bytes `start` up to `end` (exclusive), in order. */
  read(start: number, end: number, signal: AbortSignal): AsyncIterable<Uint8Array>;
}

export interface RemuxAudioTrack {
  index: number;
  /** The name stored in the file, such as "Director's commentary". */
  name: string | null;
  /** ISO 639 code, or null when the file doesn't say. */
  language: string | null;
  /** "aac", "ac3", … */
  codec: string;
  channels: number;
  /** False when this browser can't play its codec. */
  playable: boolean;
  /** The one players pick by default. */
  primary: boolean;
}

export interface Remuxer {
  audioTracks: RemuxAudioTrack[];
  /**
   * Plays the video on `element` from `startAt` seconds with audio track
   * `audio` (an index into audioTracks). Returns a function that stops it.
   */
  attach(element: HTMLVideoElement, audio: number, startAt: number, onError: (error: unknown) => void): () => void;
  dispose(): void;
}

/** Seconds of video kept ready ahead of what's playing, and behind it. */
const AHEAD_S = 60;
const BEHIND_S = 30;

type MediaSourceClass = typeof MediaSource;

/** MediaSource, or Safari's ManagedMediaSource on iPhone. */
function mediaSourceClass(): { MS: MediaSourceClass; managed: boolean } | null {
  const scope = globalThis as unknown as { MediaSource?: MediaSourceClass; ManagedMediaSource?: MediaSourceClass };
  if (scope.MediaSource) return { MS: scope.MediaSource, managed: false };
  if (scope.ManagedMediaSource) return { MS: scope.ManagedMediaSource, managed: true };
  return null;
}

async function collect(chunks: AsyncIterable<Uint8Array>, length: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(length);
  let at = 0;
  for await (const chunk of chunks) {
    bytes.set(chunk.subarray(0, length - at), at);
    at += chunk.length;
    if (at >= length) break;
  }
  return at >= length ? bytes : bytes.subarray(0, at);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function updated(buffer: SourceBuffer): Promise<void> {
  if (!buffer.updating) return Promise.resolve();
  return new Promise((resolve) => buffer.addEventListener("updateend", () => resolve(), { once: true }));
}

/**
 * Reads the file's tracks. Null when it can't be played this way: no
 * MediaSource, a format Mediabunny can't read, or a picture this browser can't
 * play through MediaSource.
 */
export async function openRemuxer(source: ByteSource): Promise<Remuxer | null> {
  const media = mediaSourceClass();
  if (!media) return null;
  const { MS, managed } = media;
  const mb = await import("mediabunny");
  const reads = new AbortController();
  const input = new mb.Input({
    formats: mb.ALL_FORMATS,
    source: new mb.CustomSource({
      getSize: () => source.size,
      read: (start, end) => collect(source.read(start, end, reads.signal), end - start),
      prefetchProfile: "network",
      maxCacheSize: 32 * 1024 * 1024,
    }),
  });
  const dispose = () => {
    reads.abort();
    input.dispose();
  };

  try {
    const video = await input.getPrimaryVideoTrack();
    const videoCodec = await video?.getCodec();
    const videoString = await video?.getCodecParameterString();
    const muxable = new mb.Mp4OutputFormat().getSupportedCodecs() as string[];
    if (!video || !videoCodec || !videoString || !muxable.includes(videoCodec)) return void dispose(), null;
    if (!MS.isTypeSupported(`video/mp4; codecs="${videoString}"`)) return void dispose(), null;
    const videoConfig = await video.getDecoderConfig();
    const rotation = await video.getRotation();

    const audios = await input.getAudioTracks();
    const primary = await input.getPrimaryAudioTrack();
    const audioInfo = await Promise.all(
      audios.map(async (track) => {
        const codec = await track.getCodec();
        const codecString = await track.getCodecParameterString();
        const playable =
          Boolean(codec && codecString && muxable.includes(codec)) &&
          MS.isTypeSupported(`video/mp4; codecs="${videoString}, ${codecString}"`);
        return { track, codec, codecString, config: playable ? await track.getDecoderConfig() : null, playable };
      })
    );
    const audioTracks: RemuxAudioTrack[] = await Promise.all(
      audioInfo.map(async ({ track, codec, playable }, index) => {
        const language = await track.getLanguageCode();
        return {
          index,
          name: await track.getName(),
          language: language && language !== "und" ? language : null,
          codec: codec ?? "unknown",
          channels: await track.getNumberOfChannels(),
          playable,
          primary: track === primary,
        };
      })
    );
    const duration = (await input.getDurationFromMetadata()) ?? (await input.computeDuration());
    const videoSink = new mb.EncodedPacketSink(video);

    return {
      audioTracks,
      dispose,
      attach(element, audioIndex, startAt, onError) {
        const audio = audioInfo[audioIndex]?.playable ? audioInfo[audioIndex] : null;
        const mime = `video/mp4; codecs="${videoString}${audio ? `, ${audio.codecString}` : ""}"`;
        const audioSink = audio && new mb.EncodedPacketSink(audio.track);
        const mediaSource = new MS();
        const url = URL.createObjectURL(mediaSource);
        // Safari's ManagedMediaSource plays only with AirPlay turned off, or another source offered.
        if (managed) element.disableRemotePlayback = true;
        element.src = url;

        let buffer: SourceBuffer | null = null;
        let stopped = false;
        /** The run feeding the buffer: replaced on a seek outside what it covers. */
        let run: { from: number; reached: number; cancelled: boolean; done: Promise<void> } | null = null;

        const buffered = (time: number) => {
          const ranges = element.buffered;
          for (let i = 0; i < ranges.length; i++) if (ranges.start(i) <= time + 0.1 && ranges.end(i) >= time) return true;
          return false;
        };

        /** Appends one piece of fragmented MP4, making room if the buffer is full. */
        const append = async (data: Uint8Array<ArrayBuffer>, current: NonNullable<typeof run>) => {
          for (;;) {
            if (current.cancelled || stopped || !buffer) throw new Error("Stopped");
            await updated(buffer);
            try {
              buffer.appendBuffer(data);
              await updated(buffer);
              return;
            } catch (error) {
              if ((error as DOMException).name !== "QuotaExceededError") throw error;
              const behind = element.currentTime - 5;
              if (behind > 0) {
                buffer.remove(0, behind);
                await updated(buffer);
              }
              await sleep(1000);
            }
          }
        };

        /** Waits while enough is ready ahead, dropping what's long played. */
        const room = async (current: NonNullable<typeof run>) => {
          while (!current.cancelled && !stopped && current.reached - element.currentTime > AHEAD_S) {
            const ranges = element.buffered;
            if (buffer && ranges.length && ranges.start(0) < element.currentTime - BEHIND_S * 2) {
              await updated(buffer);
              buffer.remove(0, element.currentTime - BEHIND_S);
              await updated(buffer);
            }
            await sleep(500);
          }
        };

        const start = (from: number) => {
          const previous = run;
          if (previous) previous.cancelled = true;
          const current = { from, reached: from, cancelled: false, done: Promise.resolve() };
          run = current;
          current.done = (async () => {
            await previous?.done;
            if (current.cancelled || stopped || !buffer) return;
            // Start clean: a cancelled run may have left half a fragment.
            await updated(buffer);
            if (mediaSource.readyState === "open") buffer.abort();
            if (buffer.buffered.length) {
              buffer.remove(0, Infinity);
              await updated(buffer);
            }

            const key =
              (await videoSink.getKeyPacket(from, { verifyKeyPackets: true })) ?? (await videoSink.getFirstPacket());
            if (!key || current.cancelled) return;
            current.from = Math.min(from, key.timestamp);
            const firstAudio = audioSink && ((await audioSink.getPacket(key.timestamp)) ?? (await audioSink.getFirstPacket()));

            const output = new mb.Output({
              format: new mb.Mp4OutputFormat({ fastStart: "fragmented", minimumFragmentDuration: 0.5 }),
              target: new mb.StreamTarget(new WritableStream({ write: (chunk) => append(chunk.data, current) })),
            });
            const videoOut = new mb.EncodedVideoPacketSource(videoCodec);
            output.addVideoTrack(videoOut, { rotation });
            const audioOut = audio?.codec ? new mb.EncodedAudioPacketSource(audio.codec) : null;
            if (audioOut) output.addAudioTrack(audioOut);
            await output.start();

            const videoPackets = videoSink.packets(key);
            const audioPackets = firstAudio && audioSink ? audioSink.packets(firstAudio) : null;
            try {
              let nextVideo = (await videoPackets.next()).value ?? null;
              let nextAudio = (audioPackets && (await audioPackets.next()).value) ?? null;
              let firstVideo = true;
              let firstAudioPacket = true;
              while ((nextVideo || nextAudio) && !current.cancelled && !stopped) {
                if (nextVideo && (!nextAudio || nextVideo.timestamp <= nextAudio.timestamp)) {
                  await videoOut.add(nextVideo, firstVideo && videoConfig ? { decoderConfig: videoConfig } : undefined);
                  firstVideo = false;
                  current.reached = Math.max(current.reached, nextVideo.timestamp);
                  nextVideo = (await videoPackets.next()).value ?? null;
                } else if (nextAudio && audioOut && audioPackets) {
                  await audioOut.add(nextAudio, firstAudioPacket && audio?.config ? { decoderConfig: audio.config } : undefined);
                  firstAudioPacket = false;
                  nextAudio = (await audioPackets.next()).value ?? null;
                }
                await room(current);
              }
              if (current.cancelled || stopped) {
                await output.cancel();
                return;
              }
              await output.finalize();
              await updated(buffer);
              if (mediaSource.readyState === "open" && run === current) mediaSource.endOfStream();
            } catch (error) {
              await output.cancel().catch(() => {});
              if (!current.cancelled && !stopped) throw error;
            } finally {
              void videoPackets.return(undefined);
              void audioPackets?.return(undefined);
            }
          })().catch((error) => {
            if (!current.cancelled && !stopped) onError(error);
          });
        };

        const onSeeking = () => {
          const time = element.currentTime;
          const current = run;
          // Still covered when it's in what's loaded, or just ahead of where the run has got to.
          const covered =
            current && !current.cancelled && time >= current.from && (buffered(time) || time <= current.reached + 5);
          if (!covered) start(time);
        };

        mediaSource.addEventListener(
          "sourceopen",
          () => {
            if (stopped) return;
            try {
              mediaSource.duration = duration;
              buffer = mediaSource.addSourceBuffer(mime);
            } catch (error) {
              onError(error);
              return;
            }
            element.currentTime = startAt;
            start(startAt);
            element.addEventListener("seeking", onSeeking);
          },
          { once: true }
        );

        return () => {
          stopped = true;
          if (run) run.cancelled = true;
          element.removeEventListener("seeking", onSeeking);
          URL.revokeObjectURL(url);
        };
      },
    };
  } catch {
    dispose();
    return null;
  }
}
