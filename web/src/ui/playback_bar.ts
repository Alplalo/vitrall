// The playback bar: play and step buttons, the frame slider with the numbers of round frames under it, its label, which
// pressed is a field to type a frame in, and the speed menu. It follows the Playback's events, its controls dispatch
// command lines, and it shows, at the top of the dock (ui/dock.ts), while a trajectory (or an optimization, whose label
// has each frame's energy) is open, whatever the console does.
import { frameLabel, numberedFrames } from "../core/frames.ts";
import type { Playback } from "../session/playback.ts";
import { $ } from "./dom.ts";

/** The room of the frame label when a trajectory opens, in characters; it grows to the longest label shown since, and
 * does not shrink while that trajectory is open. */
export const LABEL_ROOM = 32;

export interface PlaybackBarOptions {
  /** The trajectory's playback: the bar follows its events. */
  readonly playback: Playback;
  /** Run a panel action's command line. */
  readonly dispatch: (line: string) => void;
  /** Run the line of the frame typed, which is refused when there is no such frame: said on the strip, nothing thrown. */
  readonly typed: (line: string) => void;
}

/** The width of the slider's mark (px), the skin's `--mark`: its middle goes the rule's width less this. */
const MARK = 10;

export interface PlaybackBar {
  /** The frames per second chosen in the speed menu. */
  fps(): number;
}

/** Wire the bar's elements, found by their DOM ids, and subscribe it to the Playback. */
export function mountPlaybackBar({ playback, dispatch, typed }: PlaybackBarOptions): PlaybackBar {
  const bar = $("playback");
  const playButton = $<HTMLButtonElement>("play");
  const frameInput = $<HTMLInputElement>("frame");
  const ticks = $("frame-ticks");
  const goButton = $<HTMLButtonElement>("frame-go");
  const frameText = $("frame-label");
  const goInput = $<HTMLInputElement>("frame-number");
  const speedSelect = $<HTMLSelectElement>("speed");

  /** The label's room, in characters: the slider beside it moves only when a longer label than any before comes. Where the
   * bar has not that much, the slider at its least, the skin cuts the label, which its title says whole. */
  let room = 0;
  const makeRoom = (characters: number) => {
    room = characters;
    frameText.style.width = `${room}ch`; // here, not in a skin's sheet: it holds in every skin
    goInput.style.width = `${room}ch`; // the field in its place, as wide
  };
  const say = (label: string) => {
    if (label.length > room) makeRoom(label.length);
    frameText.textContent = label;
    frameText.title = `${label}\n${goButton.title}`;
  };

  /** The label, of the frame shown: its time came with it (or it is the first). The slider is at it too, but while
   * another is sought by hand: then it stays at that one, where it was put. */
  const showFrame = () => {
    const t = playback.trajectory!;
    const k = t.shown;
    frameInput.value = String(playback.seeking ? t.requested : k);
    say(frameLabel(k, t.stream.frames, t.stream.time(k), t.energies?.[k] ?? null));
  };

  /** The rule's width when last seen: hidden, it measures nothing. */
  let ruleWidth = 0;
  /** Number the frames under the slider, each at its share of the way, `--at`: the skin puts it where the mark stands. */
  const drawTicks = () => {
    ruleWidth = ticks.clientWidth || ruleWidth;
    const n = playback.trajectory?.stream.frames;
    if (n === undefined) return;
    ticks.replaceChildren(...numberedFrames(n, ruleWidth - MARK).map((k) => {
      const number = document.createElement("span");
      number.textContent = String(k);
      number.style.setProperty("--at", String(k === 1 ? 0 : (k - 1) / (n - 1)));
      return number;
    }));
  };
  // As the bar shows for the first time too: until then the rule has no width.
  new ResizeObserver(drawTicks).observe(ticks);

  /** The label in its place again, whatever was typed in the field. */
  const putLabelBack = () => {
    goInput.hidden = true;
    goButton.hidden = false;
  };

  playback.on("open", () => {
    frameInput.max = String(playback.trajectory!.stream.frames - 1);
    putLabelBack();
    makeRoom(LABEL_ROOM);
    showFrame();
    drawTicks();
    playButton.textContent = "Play";
    playButton.setAttribute("aria-pressed", "false");
    bar.hidden = false;
  });
  playback.on("close", () => {
    bar.hidden = true;
    putLabelBack();
  });
  playback.on("frame", showFrame);
  playback.on("playing", () => {
    playButton.textContent = playback.playing ? "Pause" : "Play";
    // The on state, for the skins that draw it.
    playButton.setAttribute("aria-pressed", String(playback.playing));
    // Paused before the frame sought came, which Play had taken over: it is not shown, and the slider goes back.
    if (!playback.playing && !playback.seeking) frameInput.value = String(playback.trajectory!.shown);
  });
  playback.on("revert", () => {
    frameInput.value = String(playback.trajectory!.shown);
  });

  playButton.onclick = () => dispatch(playback.playing ? "pause" : "play");
  $("step-back").onclick = () => dispatch("step -1");
  $("step-forward").onclick = () => dispatch("step 1");
  // Frames count from 1 in the command, as the label shows them.
  frameInput.oninput = () => dispatch(`frame ${Number(frameInput.value) + 1}`);

  goButton.onclick = () => {
    goInput.value = String(playback.trajectory!.shown + 1);
    goButton.hidden = true;
    goInput.hidden = false;
    goInput.focus();
    goInput.select();
  };
  // A key held down in the field, which gave the focus back here: Enter does not open it again, Escape does not go on to
  // clear the pick.
  goButton.onkeydown = (e) => {
    if (!e.repeat) return;
    if (e.key === "Enter") e.preventDefault();
    else if (e.key === "Escape") e.stopPropagation();
  };
  goInput.onblur = putLabelBack;
  goInput.onkeydown = (e) => {
    if (e.key !== "Enter" && e.key !== "Escape") return;
    // Stopped here: the label, focused next, is not pressed by it, nor the pick cleared.
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return; // held down on the label, which it pressed
    const frame = goInput.value;
    putLabelBack();
    goButton.focus();
    if (e.key === "Enter") typed(`frame ${frame}`);
  };
  return { fps: () => Number(speedSelect.value) };
}
