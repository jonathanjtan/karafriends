// One song's piano roll on one canvas: the note quads, the free-time bands,
// the "now" cursor, and a sung-pitch trail per mic.
//
// Both surfaces drive this. The big screen feeds it raw pitch estimates from
// the mics it owns (pushPitch); the remocon's lyrics panel feeds it the values
// the big screen already plotted, mirrored over GraphQL (pushPitchValue). The
// drawing itself happens in exactly one place so the phone can't drift from
// the TV.

import convert from "color-convert";

import {
  midiNumberToYCoord,
  PitchDetectionBuffer,
  quadToTriangles,
} from "./geometry";
import { PianoRollLayout } from "./layout";
import {
  FreeTimeProgram,
  NoteProgram,
  PitchProgram,
  SeekProgram,
} from "./programs";

export class PianoRollScene {
  private readonly canvas: HTMLCanvasElement;
  private readonly layout: PianoRollLayout;
  // Null when there is no usable WebGL2 context: the browser has none to give,
  // or this canvas's is currently lost (see useGlContextEpoch). Asking a lost
  // context for a pipeline throws, and an effect that throws takes the whole
  // React root with it, so the scene keeps collecting trails and draws nothing.
  private readonly pipeline: {
    gl: WebGL2RenderingContext;
    note: NoteProgram;
    seek: SeekProgram;
    freeTime: FreeTimeProgram;
    pitch: PitchProgram[];
  } | null;
  private readonly hasNotes: boolean;
  private readonly hasFreeTime: boolean;
  private readonly trails: PitchDetectionBuffer[];
  // Where in the guide melody the most recent pitch estimate landed. Shared by
  // every mic (they are all singing the same song) and rewound whenever the
  // trails are cleared.
  private currentNoteIndex = 0;
  // The time last drawn, null before the first frame.
  private drawnTime: number | null = null;
  private disposed = false;

  constructor(
    canvas: HTMLCanvasElement,
    layout: PianoRollLayout,
    micCount: number,
  ) {
    this.canvas = canvas;
    this.layout = layout;
    const gl = canvas.getContext("webgl2", {
      antialias: true,
      premultipliedAlpha: false,
    });

    const { medianMidiNumber, spanSemis } = layout;

    const notePositions = layout.notes
      .map((note) =>
        quadToTriangles(
          note.startTime,
          midiNumberToYCoord(note.midiNumber + 1, medianMidiNumber, spanSemis),
          note.endTime,
          midiNumberToYCoord(note.midiNumber - 1, medianMidiNumber, spanSemis),
        ),
      )
      .flat();

    const freeTimePositions = layout.freeTimeIntervals
      .map(({ startTime, endTime }) =>
        quadToTriangles(startTime, 1.0, endTime, 0.0),
      )
      .flat();

    this.hasNotes = notePositions.length > 0;
    this.hasFreeTime = freeTimePositions.length > 0;

    this.trails = Array.from(
      { length: micCount },
      () => new PitchDetectionBuffer(spanSemis),
    );

    if (gl === null || gl.isContextLost()) {
      this.pipeline = null;
      return;
    }

    this.pipeline = {
      gl,
      note: new NoteProgram(gl, notePositions),
      seek: new SeekProgram(gl),
      freeTime: new FreeTimeProgram(gl, freeTimePositions),
      pitch: this.trails.map(
        (_, i) =>
          new PitchProgram(
            gl,
            convert.hsv
              .rgb([(360 / micCount) * i, 30, 100])
              .map((channel) => channel / 255) as [number, number, number],
          ),
      ),
    };

    gl.clearColor(0.0, 0.0, 0.0, 0.0);
    this.resize();
  }

  // A raw detected pitch from a mic this process owns. Folds it onto the
  // octave of the note being sung, and returns the value it plotted so the big
  // screen can mirror exactly that to the phones.
  pushPitch(micIndex: number, pitchMidiNumber: number, time: number): number {
    const trail = this.trails[micIndex];
    const { notes, medianMidiNumber } = this.layout;
    if (!trail || notes.length === 0) return pitchMidiNumber;

    while (
      notes[this.currentNoteIndex].endTime < time &&
      this.currentNoteIndex < notes.length - 1
    ) {
      this.currentNoteIndex++;
    }

    return trail.push(
      pitchMidiNumber,
      medianMidiNumber,
      notes[this.currentNoteIndex].midiNumber,
      time,
    );
  }

  // A value another process already folded and plotted.
  pushPitchValue(micIndex: number, value: number, time: number) {
    const trail = this.trails[micIndex];
    if (!trail) return;
    trail.pushValue(value, this.layout.medianMidiNumber, time);
  }

  clearPitch() {
    this.currentNoteIndex = 0;
    this.trails.forEach((trail) => trail.clear());
  }

  // Matches the backing store to the element's CSS box. Cheap enough to call
  // from a ResizeObserver on every change. Resizing a canvas empties it, and an
  // observer runs after the frame was drawn, so the roll is drawn once more, or
  // it would be gone for as long as the sidebar takes to slide.
  resize() {
    if (this.disposed || this.pipeline === null) return;
    this.canvas.width = this.canvas.clientWidth * window.devicePixelRatio;
    this.canvas.height = this.canvas.clientHeight * window.devicePixelRatio;
    this.pipeline.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    if (this.drawnTime !== null) this.draw(this.drawnTime);
  }

  // Draws the roll at media time `time`. Returns whether that time is inside
  // (or a second ahead of) a "pog" window, which the big screen turns into a
  // glow; the phone ignores it.
  draw(time: number): boolean {
    if (this.disposed || this.pipeline === null) return false;
    this.drawnTime = time;
    const { gl, note, seek, freeTime, pitch } = this.pipeline;
    const canvasWidth = this.canvas.width;

    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.hasFreeTime) freeTime.draw(time, canvasWidth);
    if (this.hasNotes) note.draw(time, canvasWidth);

    this.trails.forEach(({ positions }, i) => {
      if (positions.length > 0) pitch[i].draw(time, canvasWidth, positions);
    });

    seek.draw();

    return this.layout.pogIntervals.some(
      ({ startTime, endTime }) => time >= startTime - 1 && time <= endTime,
    );
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.pipeline === null) return;
    const { note, seek, freeTime, pitch } = this.pipeline;
    [note, seek, freeTime, ...pitch].forEach((program) => program.dispose());
  }
}
